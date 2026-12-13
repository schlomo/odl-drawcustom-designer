"""Websocket subscription the panel uses to learn about the stock displays.

A subscription, not a one-shot read: the companion no longer waits for stock
(`opendisplay` is not in `after_dependencies`), so the panel may be open while
stock entries are still setting up. The current list is sent at once, and a
fresh one whenever a stock entry is added, removed, loads, unloads or changes
its data, or one of its devices changes in the device registry (a renamed
display), or stock opens or closes a repair issue. Building the list never
fails as a whole: a display that cannot be described is left out and named in
the event's `error`.

No stock display is ever left out without a word: one that stock has not set
up (yet) is named in the event's `notes` with the reason, and so is one that
is offered while stock has a repair open for it.

A display's `id` is the id of its device in Home Assistant's device registry:
the panel sends to it and opens its device page with it. A note carries the
same id as `device_id`; for a display that is not offered, only when its entry
has exactly one device, else `None`.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from homeassistant.components import websocket_api
from homeassistant.config_entries import (
    SIGNAL_CONFIG_ENTRY_CHANGED,
    ConfigEntry,
    ConfigEntryChange,
)
from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.helpers import device_registry as dr, issue_registry as ir
from homeassistant.helpers.dispatcher import async_dispatcher_connect

from . import stock
from .capabilities import async_display_spec
from .const import DOMAIN

_LOGGER = logging.getLogger(__name__)


OPEN_REPAIR_NOTE = (
    "OpenDisplay has a repair open for it under Settings > Repairs and refuses "
    "to send to it until the repair is done"
)


def _by_label(item: dict[str, Any]) -> str:
    return item["label"].casefold()


def _not_offered_note(
    hass: HomeAssistant, entry: ConfigEntry, reason: str
) -> dict[str, Any]:
    """Return the note for a display stock has not set up, named as the user knows it.

    Nothing here relies on how stock describes the device: the name is the
    first one any of the entry's devices has, and the device is named only
    when the entry has exactly one, so it cannot be the wrong one.
    """
    devices = dr.async_entries_for_config_entry(dr.async_get(hass), entry.entry_id)
    names = (device.name_by_user or device.name for device in devices)
    return {
        "label": next(filter(None, names), entry.title),
        "offered": False,
        "reason": reason,
        "device_id": devices[0].id if len(devices) == 1 else None,
    }


async def async_list_displays(
    hass: HomeAssistant,
) -> tuple[list[dict[str, Any]], dict[str, str], list[dict[str, Any]]]:
    """Return the stock displays as designer targets, the ones that failed, and notes.

    One display that cannot be described never hides the others: it is left
    out, and its problem is returned keyed by its config entry id. The notes
    name every display that is not offered because stock has not set it up,
    and every offered one that stock has a repair open for.
    """
    targets = []
    problems: dict[str, str] = {}
    notes: list[dict[str, Any]] = []
    for entry in stock.entries(hass):
        try:
            if (reason := stock.not_offered_reason(entry)) is not None:
                notes.append(_not_offered_note(hass, entry, reason))
                continue
            config = stock.display_config(entry)
            device = stock.device_for_entry(hass, entry)
            spec = await async_display_spec(hass, config.displays[0])
            blocked = stock.send_is_blocked_by_repair(hass, entry)
        except stock.StockLayoutError as err:
            problems[entry.entry_id] = str(err)
            continue
        except Exception as err:
            _LOGGER.debug(
                "Stock entry %s cannot be shown", entry.entry_id, exc_info=True
            )
            problems[entry.entry_id] = (
                f"OpenDisplay entry '{entry.title}' cannot be shown: "
                f"{type(err).__name__}: {err}"
            )
            continue
        label = device.name_by_user or device.name or entry.title
        targets.append({"id": device.id, "label": label, "display": spec})
        if blocked:
            notes.append(
                {
                    "label": label,
                    "offered": True,
                    "reason": OPEN_REPAIR_NOTE,
                    "device_id": device.id,
                }
            )
    return sorted(targets, key=_by_label), problems, sorted(notes, key=_by_label)


async def async_displays_message(
    hass: HomeAssistant,
) -> tuple[dict[str, Any], dict[str, str]]:
    """Return one displays event, and its problems keyed by config entry id."""
    try:
        displays, problems, notes = await async_list_displays(hass)
    except Exception as err:
        _LOGGER.debug("Cannot list the OpenDisplay displays", exc_info=True)
        displays, notes = [], []
        problems = {"": f"cannot list the displays: {type(err).__name__}: {err}"}
    message = {
        "displays": displays,
        # For expanding /local/ in what the panel sends to drawcustom.
        "www_dir": hass.config.path("www"),
        "error": "; ".join(problems.values()) or None,
        "notes": notes,
    }
    return message, problems


@websocket_api.websocket_command({"type": f"{DOMAIN}/subscribe_displays"})
@websocket_api.async_response
async def ws_subscribe_displays(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Send the displays the panel may target, now and on every change."""
    if not hass.config_entries.async_loaded_entries(DOMAIN):
        connection.send_error(
            msg["id"], "not_loaded", "Visual Designer for OpenDisplay is not set up"
        )
        return

    # Coalesced: one build runs at a time, and any number of changes during
    # it cause exactly one more build, which reads the state current when it
    # starts -- so the last event is always the latest list. An unchanged
    # list is not resent.
    last: dict[str, Any] | None = None
    reported: set[str] = set()  # logged once while they persist
    stale = False
    builder: asyncio.Task[None] | None = None

    async def build() -> None:
        nonlocal last, stale
        while stale:
            stale = False
            message, problems = await async_displays_message(hass)
            if msg["id"] not in connection.subscriptions:
                return
            for entry_id, problem in problems.items():
                if problem not in reported:
                    _LOGGER.error(
                        "Display of stock entry %s: %s", entry_id or "-", problem
                    )
            reported.clear()
            reported.update(problems.values())
            if message != last:
                last = message
                connection.send_message(websocket_api.event_message(msg["id"], message))

    @callback
    def schedule() -> None:
        nonlocal stale, builder
        stale = True
        if builder is None or builder.done():
            builder = hass.async_create_task(build(), eager_start=False)

    @callback
    def entry_changed(_change: ConfigEntryChange, entry: ConfigEntry) -> None:
        if entry.domain == stock.STOCK_DOMAIN:
            schedule()

    @callback
    def device_changed(event: Event[dr.EventDeviceRegistryUpdatedData]) -> None:
        if stock.is_stock_device_event(hass, event.data):
            schedule()

    @callback
    def issue_changed(event: Event[ir.EventIssueRegistryUpdatedData]) -> None:
        if stock.is_stock_issue_event(event.data):
            schedule()

    unsubscribers = [
        async_dispatcher_connect(hass, SIGNAL_CONFIG_ENTRY_CHANGED, entry_changed),
        hass.bus.async_listen(dr.EVENT_DEVICE_REGISTRY_UPDATED, device_changed),
        hass.bus.async_listen(ir.EVENT_REPAIRS_ISSUE_REGISTRY_UPDATED, issue_changed),
    ]

    @callback
    def unsubscribe() -> None:
        for unsub in unsubscribers:
            unsub()
        if builder is not None:
            builder.cancel()

    connection.subscriptions[msg["id"]] = unsubscribe
    connection.send_result(msg["id"])
    schedule()


def async_register(hass: HomeAssistant) -> None:
    """Register the websocket commands (idempotent: re-registering replaces)."""
    websocket_api.async_register_command(hass, ws_subscribe_displays)

"""Websocket subscription the panel uses to learn about the stock displays.

A subscription, not a one-shot read: the companion no longer waits for stock
(`opendisplay` is not in `after_dependencies`), so the panel may be open while
stock entries are still setting up. The current list is sent at once, and a
fresh one whenever a stock entry is added, removed, loads, unloads or changes
its data, or one of its devices changes in the device registry (a renamed
display). Building the list never fails as a whole: a display that cannot be
described is left out and named in the event's `error`.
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
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.dispatcher import async_dispatcher_connect

from . import stock
from .capabilities import async_display_spec
from .const import DOMAIN

_LOGGER = logging.getLogger(__name__)


async def async_list_displays(
    hass: HomeAssistant,
) -> tuple[list[dict[str, Any]], dict[str, str]]:
    """Return every loaded stock display as a designer target, and the ones that failed.

    One display that cannot be described never hides the others: it is left
    out, and its problem is returned keyed by its config entry id.
    """
    targets = []
    problems: dict[str, str] = {}
    for entry in stock.loaded_entries(hass):
        try:
            config = stock.display_config(entry)
            device = stock.device_for_entry(hass, entry)
            spec = await async_display_spec(hass, config.displays[0])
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
        targets.append(
            {
                "id": device.id,
                "label": device.name_by_user or device.name or entry.title,
                "display": spec,
            }
        )
    return sorted(targets, key=lambda target: target["label"].casefold()), problems


async def async_displays_message(
    hass: HomeAssistant,
) -> tuple[dict[str, Any], dict[str, str]]:
    """Return one displays event, and its problems keyed by config entry id."""
    try:
        displays, problems = await async_list_displays(hass)
    except Exception as err:
        _LOGGER.debug("Cannot list the OpenDisplay displays", exc_info=True)
        displays = []
        problems = {"": f"cannot list the displays: {type(err).__name__}: {err}"}
    message = {
        "displays": displays,
        # For expanding /local/ in what the panel sends to drawcustom.
        "www_dir": hass.config.path("www"),
        "error": "; ".join(problems.values()) or None,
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

    unsubscribers = [
        async_dispatcher_connect(hass, SIGNAL_CONFIG_ENTRY_CHANGED, entry_changed),
        hass.bus.async_listen(dr.EVENT_DEVICE_REGISTRY_UPDATED, device_changed),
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

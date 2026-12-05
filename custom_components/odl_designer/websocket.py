"""Websocket subscription the panel uses to learn about the stock displays.

A subscription, not a one-shot read: the companion no longer waits for stock
(`opendisplay` is not in `after_dependencies`), so the panel may be open while
stock entries are still setting up. The current list is sent at once, and a
fresh one whenever a stock entry is added, removed, loads, unloads or changes
its data, or the device registry changes (a renamed display).
"""

from __future__ import annotations

import asyncio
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


async def async_list_displays(hass: HomeAssistant) -> list[dict[str, Any]]:
    """Return every loaded stock display as a designer target (id, label, display spec)."""
    targets = []
    for entry in stock.loaded_entries(hass):
        config = stock.display_config(entry)
        device = stock.device_for_entry(hass, entry)
        targets.append(
            {
                "id": device.id,
                "label": device.name_by_user or device.name or entry.title,
                "display": await async_display_spec(hass, config.displays[0]),
            }
        )
    return sorted(targets, key=lambda target: target["label"].casefold())


async def async_displays_message(hass: HomeAssistant) -> dict[str, Any]:
    """Return one displays event: the targets, or why there are none."""
    try:
        displays, error = await async_list_displays(hass), None
    except stock.StockLayoutError as err:
        displays, error = [], str(err)
    return {
        "displays": displays,
        # For expanding /local/ in what the panel sends to drawcustom.
        "www_dir": hass.config.path("www"),
        "error": error,
    }


@websocket_api.websocket_command({"type": f"{DOMAIN}/subscribe_displays"})
@websocket_api.async_response
async def ws_subscribe_displays(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Send the displays the panel may target, now and on every change."""
    if not hass.config_entries.async_loaded_entries(DOMAIN):
        connection.send_error(msg["id"], "not_loaded", "ODL Designer is not set up")
        return

    # One send at a time, each reading the state current when it runs: the
    # last event is always the latest list, and an unchanged list is skipped.
    lock = asyncio.Lock()
    last: dict[str, Any] | None = None

    async def send() -> None:
        nonlocal last
        async with lock:
            message = await async_displays_message(hass)
            if message != last and msg["id"] in connection.subscriptions:
                last = message
                connection.send_message(websocket_api.event_message(msg["id"], message))

    @callback
    def schedule() -> None:
        hass.async_create_task(send(), eager_start=False)

    @callback
    def entry_changed(_change: ConfigEntryChange, entry: ConfigEntry) -> None:
        if entry.domain == stock.STOCK_DOMAIN:
            schedule()

    @callback
    def device_changed(_event: Event) -> None:
        schedule()

    unsubscribers = [
        async_dispatcher_connect(hass, SIGNAL_CONFIG_ENTRY_CHANGED, entry_changed),
        hass.bus.async_listen(dr.EVENT_DEVICE_REGISTRY_UPDATED, device_changed),
    ]

    @callback
    def unsubscribe() -> None:
        for unsub in unsubscribers:
            unsub()

    connection.subscriptions[msg["id"]] = unsubscribe
    connection.send_result(msg["id"])
    await send()


def async_register(hass: HomeAssistant) -> None:
    """Register the websocket commands (idempotent: re-registering replaces)."""
    websocket_api.async_register_command(hass, ws_subscribe_displays)

"""Websocket commands the panel uses to learn about the stock displays."""

from __future__ import annotations

from typing import Any

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant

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


@websocket_api.websocket_command({"type": f"{DOMAIN}/displays"})
@websocket_api.async_response
async def ws_displays(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Answer the displays the panel may target, plus what it needs to send to them."""
    if not hass.config_entries.async_loaded_entries(DOMAIN):
        connection.send_error(msg["id"], "not_loaded", "ODL Designer is not set up")
        return
    try:
        displays = await async_list_displays(hass)
    except stock.StockLayoutError as err:
        connection.send_error(msg["id"], "stock_layout", str(err))
        return
    connection.send_result(
        msg["id"],
        {
            "displays": displays,
            # For expanding /local/ in what the panel sends to drawcustom.
            "www_dir": hass.config.path("www"),
        },
    )


def async_register(hass: HomeAssistant) -> None:
    """Register the websocket commands (idempotent: re-registering replaces)."""
    websocket_api.async_register_command(hass, ws_displays)

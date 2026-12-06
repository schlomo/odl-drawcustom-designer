"""Everything behind the panel that needs stock's libraries.

Imported only by `async_setup_entry`, after `stock.async_stock_problem` has
proven those libraries load (stock.STOCK_LIBRARIES).
"""

from __future__ import annotations

from homeassistant.components.http import StaticPathConfig
from homeassistant.core import HomeAssistant
from homeassistant.util.hass_dict import HassKey

from . import websocket
from .const import DOMAIN, FRONTEND_DIR, STATIC_URL
from .views import AssetView, RenderView

# Static paths and HTTP views cannot be unregistered: register them once per
# Home Assistant run, across entry reloads.
_HTTP_REGISTERED: HassKey[bool] = HassKey(f"{DOMAIN}_http_registered")


async def async_register(hass: HomeAssistant) -> None:
    """Register the static frontend, the HTTP views and the websocket commands."""
    if not hass.data.get(_HTTP_REGISTERED):
        await hass.http.async_register_static_paths(
            [StaticPathConfig(STATIC_URL, str(FRONTEND_DIR), cache_headers=True)]
        )
        hass.http.register_view(RenderView(hass))
        hass.http.register_view(AssetView(hass))
        hass.data[_HTTP_REGISTERED] = True
    websocket.async_register(hass)

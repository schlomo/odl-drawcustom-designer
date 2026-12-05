"""ODL Designer: a design panel for the stock OpenDisplay integration's displays.

Installs beside, never inside, the stock `opendisplay` integration
(docs/adr/ADR-019-ha-companion.md): it reads the stock displays through
`stock.py`, renders previews itself (`render.py`), and sends by calling the
public `opendisplay.drawcustom` action from the panel.
"""

from __future__ import annotations

from homeassistant.components import frontend, panel_custom
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryError
from homeassistant.helpers import issue_registry as ir
from homeassistant.util.hass_dict import HassKey

from . import stock, websocket
from .const import (
    DOMAIN,
    FRONTEND_DIR,
    PANEL_ELEMENT,
    PANEL_ICON,
    PANEL_URL_PATH,
    STATIC_URL,
    TITLE,
)
from .frontend_build import load_frontend_build
from .views import AssetView, RenderView

# Static paths and HTTP views cannot be unregistered: register them once per
# Home Assistant run, across entry reloads.
_HTTP_REGISTERED: HassKey[bool] = HassKey(f"{DOMAIN}_http_registered")
STOCK_ISSUE = "stock_missing"


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Register the panel and its endpoints."""
    if (problem := await stock.async_stock_problem(hass)) is not None:
        ir.async_create_issue(
            hass,
            DOMAIN,
            STOCK_ISSUE,
            is_fixable=False,
            severity=ir.IssueSeverity.ERROR,
            translation_key=STOCK_ISSUE,
            translation_placeholders={"problem": problem},
            learn_more_url="https://github.com/schlomo/odl-drawcustom-designer/blob/main/docs/ha-companion.md",
        )
        raise ConfigEntryError(
            translation_domain=DOMAIN,
            translation_key=STOCK_ISSUE,
            translation_placeholders={"problem": problem},
        )
    ir.async_delete_issue(hass, DOMAIN, STOCK_ISSUE)

    build = await hass.async_add_executor_job(load_frontend_build)
    if not hass.data.get(_HTTP_REGISTERED):
        await hass.http.async_register_static_paths(
            [StaticPathConfig(STATIC_URL, str(FRONTEND_DIR), cache_headers=True)]
        )
        hass.http.register_view(RenderView(hass))
        hass.http.register_view(AssetView(hass))
        hass.data[_HTTP_REGISTERED] = True
    websocket.async_register(hass)

    await panel_custom.async_register_panel(
        hass,
        frontend_url_path=PANEL_URL_PATH,
        webcomponent_name=PANEL_ELEMENT,
        sidebar_title=TITLE,
        sidebar_icon=PANEL_ICON,
        module_url=build.panel_module_url,
        # Every endpoint behind the panel requires a logged-in user, and
        # sending goes through `opendisplay.drawcustom`, which any user can
        # already call; restricting the panel is done per HA user.
        require_admin=False,
    )
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Remove the panel; the endpoints answer 404 while no entry is loaded."""
    frontend.async_remove_panel(hass, PANEL_URL_PATH)
    return True

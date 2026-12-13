"""The sidebar panel and its static files."""

from __future__ import annotations

import json

from homeassistant.components.frontend import DATA_PANELS
from homeassistant.config_entries import ConfigEntry, ConfigEntryState
from homeassistant.core import HomeAssistant
from pytest_homeassistant.typing import ClientSessionGenerator

from .conftest import ASSEMBLED


def _token() -> str:
    return json.loads((ASSEMBLED / "frontend" / "build.json").read_text())["token"]


async def test_panel_registered_for_every_user(
    hass: HomeAssistant, companion: ConfigEntry
) -> None:
    """The panel loads the token-versioned module and is not admin-only."""
    panel = hass.data[DATA_PANELS]["odl-designer"]
    assert panel.require_admin is False
    assert panel.sidebar_title == "Visual Designer"
    config = panel.config["_panel_custom"]
    assert config["name"] == "odl-designer-panel"
    assert (
        config["module_url"]
        == f"/odl_designer_static/odl-designer-panel.js?v={_token()}"
    )


async def test_static_modules_served_without_auth_and_versioned(
    hass: HomeAssistant,
    companion: ConfigEntry,
    hass_client_no_auth: ClientSessionGenerator,
) -> None:
    """The browser loads panel and library with matching cache tokens; no login needed for static files."""
    client = await hass_client_no_auth()
    panel = await client.get(f"/odl_designer_static/odl-designer-panel.js?v={_token()}")
    assert panel.status == 200
    assert f'from "./odl-drawcustom-designer.js?v={_token()}"' in await panel.text()
    library = await client.get(
        f"/odl_designer_static/odl-drawcustom-designer.js?v={_token()}"
    )
    assert library.status == 200
    assert "export" in await library.text()


async def test_unload_removes_panel_and_reload_restores_it(
    hass: HomeAssistant, companion: ConfigEntry, hass_client: ClientSessionGenerator
) -> None:
    """Unloading takes the panel away and switches the endpoints off; a reload brings both back."""
    client = await hass_client()
    assert await hass.config_entries.async_unload(companion.entry_id)
    assert companion.state is ConfigEntryState.NOT_LOADED
    assert "odl-designer" not in hass.data[DATA_PANELS]
    response = await client.post("/api/odl_designer/render", json={"payload": []})
    assert response.status == 404

    assert await hass.config_entries.async_setup(companion.entry_id)
    await hass.async_block_till_done()
    assert "odl-designer" in hass.data[DATA_PANELS]

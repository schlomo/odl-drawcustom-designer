"""The displays the panel can target, read from real stock entries through stock.py."""

from __future__ import annotations

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from opendisplay import ColorScheme
import pytest
from pytest_homeassistant.typing import WebSocketGenerator

from .conftest import AddStockDisplay
from .displays import BWR, BWRY, MONO, Panel


async def _displays(
    hass: HomeAssistant, ws_client: WebSocketGenerator, token: str | None = None
) -> dict:
    client = await (ws_client(hass, token) if token else ws_client(hass))
    await client.send_json_auto_id({"type": "odl_designer/displays"})
    return await client.receive_json()


@pytest.mark.usefixtures("companion")
async def test_mono_bwr_bwry_panels_become_targets(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Each loaded display arrives with its geometry and its own palette."""
    added = {panel.name: await add_stock_display(panel) for panel in (MONO, BWR, BWRY)}
    answer = await _displays(hass, hass_ws_client)
    assert answer["success"], answer
    by_label = {target["label"]: target for target in answer["result"]["displays"]}
    assert answer["result"]["www_dir"] == hass.config.path("www")

    expected_inks = {
        MONO: {"black", "white"},
        BWR: {"black", "white", "red"},
        BWRY: {"black", "white", "red", "yellow"},
    }
    for panel in (MONO, BWR, BWRY):
        target = by_label[f"OpenDisplay {panel.name}"]
        assert target["id"] == added[panel.name].device_id
        spec = target["display"]
        assert (spec["pixelWidth"], spec["pixelHeight"]) == (panel.width, panel.height)
        assert (spec["renderWidth"], spec["renderHeight"]) == (
            panel.width,
            panel.height,
        )
        assert spec["rotationDegrees"] == 0
        assert spec["colorScheme"] == panel.color_scheme.value
        assert set(spec["availableColors"]) == expected_inks[panel]
        assert set(spec["colorMap"]) == expected_inks[panel]
        assert all(
            len(hex_) == 7 and hex_.startswith("#")
            for hex_ in spec["colorMap"].values()
        )


@pytest.mark.usefixtures("companion")
async def test_mounting_rotation_swaps_the_drawing_surface(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """A panel mounted at 90 degrees is designed portrait."""
    await add_stock_display(
        Panel("Rotated BWR", 296, 128, ColorScheme.BWR, rotation=90)
    )
    (target,) = (await _displays(hass, hass_ws_client))["result"]["displays"]
    spec = target["display"]
    assert spec["rotationDegrees"] == 90
    assert (spec["renderWidth"], spec["renderHeight"]) == (128, 296)


@pytest.mark.usefixtures("companion")
async def test_non_admin_users_get_the_displays(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
) -> None:
    """The panel is for every user, so is its data."""
    await add_stock_display(BWR)
    answer = await _displays(hass, hass_ws_client, hass_read_only_access_token)
    assert answer["success"]
    assert len(answer["result"]["displays"]) == 1


@pytest.mark.usefixtures("companion")
async def test_unloaded_stock_entries_are_not_targets(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Only LOADED stock entries can be sent to, so only they are offered."""
    kept = await add_stock_display(BWR)
    gone = await add_stock_display(MONO)
    assert await hass.config_entries.async_unload(gone.entry.entry_id)
    ids = [
        t["id"] for t in (await _displays(hass, hass_ws_client))["result"]["displays"]
    ]
    assert ids == [kept.device_id]


@pytest.mark.usefixtures("companion")
async def test_unexpected_stock_layout_fails_loudly_naming_the_entry(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """A stock release that stores its device config elsewhere is an error, never a guessed display."""
    display = await add_stock_display(BWR)
    hass.config_entries.async_update_entry(
        display.entry, data={"cached_state": {"firmware": {}}}
    )
    answer = await _displays(hass, hass_ws_client)
    assert not answer["success"]
    assert answer["error"]["code"] == "stock_layout"
    assert "OpenDisplay Medium BWR" in answer["error"]["message"]
    assert "cached_state" in answer["error"]["message"]


async def test_displays_refused_while_companion_not_loaded(
    hass: HomeAssistant, companion: ConfigEntry, hass_ws_client: WebSocketGenerator
) -> None:
    """The command answers an error once the entry is unloaded."""
    assert await hass.config_entries.async_unload(companion.entry_id)
    answer = await _displays(hass, hass_ws_client)
    assert answer["error"]["code"] == "not_loaded"

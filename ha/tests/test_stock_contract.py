"""The companion lists every stock display, and says why for each one stock cannot send to.

Every stock entry here was written by the real pinned stock integration after
talking to a simulated display (simulated_display.py): set up on firmware 2,
moved to firmware 3, repaired through stock's own repair flow. Nothing in
these tests writes `cached_state`.

The contract, checked in each state a display goes through:

- every display stock's `opendisplay.drawcustom` dry run succeeds for is a
  target, and for each the companion's preview is the frame stock prepares,
  pixel for pixel, and the colour scheme is stock's;
- every other stock display is a target too, marked `unavailable` with a
  reason: no stock display is missing and none is silently unusable;
- a target without `unavailable` is one stock draws on.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from dataclasses import replace
from datetime import timedelta
from typing import Any
from unittest.mock import patch

from homeassistant.components.update import UpdateEntity
from homeassistant.config_entries import ConfigEntry, ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
from opendisplay import ColorScheme, GlobalConfig, Rotation, preview_image
from opendisplay.firmware import UpdateOutcome, UpdateResult
from opendisplay.models.enums import ICType
from PIL import Image
import pytest
from pytest_homeassistant.common import MockConfigEntry, async_fire_time_changed
from pytest_homeassistant.components.repairs import (
    process_repair_fix_flow,
    start_repair_fix_flow,
)
from pytest_homeassistant.typing import (
    ClientSessionGenerator,
    MockHAClientWebSocket,
    WebSocketGenerator,
)

from custom_components.odl_designer import stock
from custom_components.odl_designer.websocket import OPEN_REPAIR_REASON

from .displays import Panel, device_config as sleeping_device_config
from .render_client import CORNER, TEXT, assert_same_image, render
from .simulated_display import SimulatedDisplay, SimulatedDisplays

pytestmark = pytest.mark.usefixtures("companion", "config_dir")

# Panels py-opendisplay has drive data for (`opendisplay.panels`), by its id.
# Four colours; its drive data declares the modes colour16 and partial_bw.
BWRY_WITH_MODES = Panel("Four colours", 400, 300, ColorScheme.BWRY, panel_ic_type=0x3A)
# Black and white; declares a four-grey mode.
MONO_WITH_MODES = Panel("Mono", 200, 200, ColorScheme.MONO, panel_ic_type=0x1A)
# Three colours; its drive data has the stock refresh only, so no mode select.
BWR_WITHOUT_MODES = Panel(
    "Three colours", 152, 152, ColorScheme.BWR, panel_ic_type=0x0E
)
PANELS = (BWRY_WITH_MODES, MONO_WITH_MODES, BWR_WITHOUT_MODES)


def device_config(panel: Panel) -> GlobalConfig:
    """Return the config of an EFR32BG22 display that never deep-sleeps.

    The kind of display the defect was reported on: stock does not treat it
    as sleepy, so it sets it up only by talking to it, never from its cache.
    """
    config = sleeping_device_config(panel)
    return replace(
        config,
        system=replace(config.system, ic_type=ICType.EFR32BG22),
        power=replace(config.power, deep_sleep_time_seconds=0),
    )


FIRMWARE_2 = (2, 3, 0)
FIRMWARE_3 = (3, 4, 0)
PAYLOAD = [
    TEXT,
    CORNER,
    {"type": "circle", "x": 60, "y": 60, "radius": 15, "fill": "red"},
]
# Home Assistant's longest wait between two setup attempts, with room.
PAST_ANY_SETUP_RETRY = timedelta(minutes=10)


async def _set_up_by_stock(
    hass: HomeAssistant, display: SimulatedDisplay
) -> ConfigEntry:
    """Add an entry as stock's config flow leaves it: no cache, stock reads the display."""
    entry = MockConfigEntry(
        domain="opendisplay",
        title=display.name,
        unique_id=display.address,
        minor_version=2,
        data={},
    )
    entry.add_to_hass(hass)
    await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def _move_to_firmware_3(
    hass: HomeAssistant,
    entry: ConfigEntry,
    display: SimulatedDisplay,
    *,
    answers_afterwards: bool = True,
) -> None:
    """Install firmware 3 through stock's update entity.

    Stock connects to the display, hands the image to py-opendisplay and then
    does what it does after an install. Only the transfer itself is stood in
    for (the simulated display has no bootloader): the display runs the new
    firmware once the image "arrived".
    """
    entity_id = er.async_get(hass).async_get_entity_id(
        "update", "opendisplay", f"{entry.unique_id}-firmware"
    )
    assert entity_id, "stock offers no firmware update entity for this display"
    update_entity = hass.data["domain_entities"]["update"][entity_id]
    assert isinstance(update_entity, UpdateEntity)

    async def transfer(*_args: Any, **_kwargs: Any) -> UpdateResult:
        display.run_firmware(*FIRMWARE_3)
        display.answers = answers_afterwards
        version = ".".join(map(str, FIRMWARE_3))
        return UpdateResult(UpdateOutcome.UPDATED, "2.3.0", version, "")

    with patch("custom_components.opendisplay.update.firmware_update", transfer):
        await update_entity._async_update_with("3.4.0", b"firmware image")
    await hass.async_block_till_done(wait_background_tasks=True)


async def _confirm_repair(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, entry: ConfigEntry
) -> None:
    """Confirm stock's "cannot draw its panel" repair, as the user does in Settings."""
    assert await async_setup_component(hass, "repairs", {})
    client = await hass_client()
    flow = await start_repair_fix_flow(
        client, "opendisplay", f"needs_migration_{entry.entry_id}"
    )
    assert flow["step_id"] in ("confirm", "confirm_untested"), flow
    done = await process_repair_fix_flow(client, flow["flow_id"], {})
    assert done["type"] == "create_entry", done


@pytest.fixture
def stock_frames() -> Iterator[list[Image.Image]]:
    """Capture every frame stock's send prepares."""
    from custom_components.opendisplay import services

    frames: list[Image.Image] = []
    real = services._prepare_frame

    def spy(*args: Any, **kwargs: Any):
        prepared, jpeg = real(*args, **kwargs)
        frames.append(prepared[2])
        return prepared, jpeg

    with patch.object(services, "_prepare_frame", spy):
        yield frames


async def _subscribe(
    hass: HomeAssistant, ws_client: WebSocketGenerator
) -> tuple[MockHAClientWebSocket, dict]:
    client = await ws_client(hass)
    await client.send_json_auto_id({"type": "odl_designer/subscribe_displays"})
    assert (await client.receive_json())["success"]
    return client, await _next(client)


async def _next(client: MockHAClientWebSocket) -> dict:
    message = await client.receive_json()
    assert message["type"] == "event", message
    return message["event"]


async def _next_with(client: MockHAClientWebSocket, labels: list[str]) -> dict:
    """Return the next event in which stock has set up exactly `labels`, none in progress."""
    async with asyncio.timeout(5):
        while True:
            event = await _next(client)
            setting_up = any(
                "setting it up" in reason for reason in _unavailable(event).values()
            )
            set_up = [
                target["label"]
                for target in event["displays"]
                if target.get("set_up", True)
            ]
            if set_up == labels and not setting_up:
                return event


def _unavailable(event: dict) -> dict[str, str]:
    """Return the reason of every display that is listed as unavailable, by label."""
    return {
        target["label"]: target["unavailable"]
        for target in event["displays"]
        if "unavailable" in target
    }


def _available(event: dict) -> list[str]:
    """Return the labels of the displays listed without a reason against them."""
    return [
        target["label"] for target in event["displays"] if "unavailable" not in target
    ]


async def _stock_can_draw(hass: HomeAssistant, device_id: str) -> bool:
    """Whether stock's own `drawcustom` accepts the panel's call for this device."""
    try:
        await hass.services.async_call(
            "opendisplay",
            "drawcustom",
            {
                "device_id": [device_id],
                "payload": PAYLOAD,
                "drive_mode": "default",
                "dry-run": True,
            },
            blocking=True,
            return_response=True,
        )
    except HomeAssistantError:
        return False
    return True


async def _assert_contract(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    hass_ws_client: WebSocketGenerator,
    frames: list[Image.Image],
) -> dict:
    """Check the module's contract now, and return the companion's displays event."""
    _, event = await _subscribe(hass, hass_ws_client)
    assert event["error"] is None
    targets = {target["id"]: target for target in event["displays"]}
    unavailable = _unavailable(event)
    registry = dr.async_get(hass)
    client = await hass_client()

    drawable: set[str] = set()
    for entry in hass.config_entries.async_entries("opendisplay"):
        (device,) = dr.async_entries_for_config_entry(registry, entry.entry_id)
        frames.clear()
        assert device.id in targets, f"{device.name} is not listed: {event}"
        if not await _stock_can_draw(hass, device.id):
            assert unavailable.get(device.name), (
                f"stock cannot draw on {device.name} and nothing says why: {event}"
            )
            continue
        drawable.add(device.id)
        assert unavailable.get(device.name) in (None, OPEN_REPAIR_REASON), (
            f"stock can draw on {device.name}, yet it is listed as unavailable"
        )
        assert targets[device.id].get("set_up", True)
        stock_config = entry.runtime_data.device_config
        spec = targets[device.id]["display"]
        assert spec["colorScheme"] == stock_config.displays[0].color_scheme
        status, preview = await render(
            client, {"device_id": device.id, "payload": PAYLOAD}
        )
        assert status == 200, preview
        assert preview.size == (spec["renderWidth"], spec["renderHeight"])
        assert_same_image(
            preview,
            preview_image(frames[-1], config=stock_config, rotate=Rotation.ROTATE_0),
        )
    available = {
        target["id"] for target in targets.values() if "unavailable" not in target
    }
    assert available <= drawable, (
        "a display stock cannot draw on is listed as available"
    )
    return event


def _has_mode_select(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    return any(
        entity.domain == "select"
        for entity in er.async_entries_for_config_entry(
            er.async_get(hass), entry.entry_id
        )
    )


@pytest.mark.parametrize("panel", PANELS, ids=lambda panel: panel.name)
async def test_a_display_stays_a_target_from_firmware_2_through_the_repair(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    hass_ws_client: WebSocketGenerator,
    displays_in_range: SimulatedDisplays,
    stock_frames: list[Image.Image],
    panel: Panel,
) -> None:
    """Firmware 2, firmware 3 before the repair, firmware 3 with drive data: one contract."""
    display = displays_in_range.add(panel.name, device_config(panel), FIRMWARE_2)
    entry = await _set_up_by_stock(hass, display)
    assert entry.state is ConfigEntryState.LOADED
    on_2 = await _assert_contract(hass, hass_client, hass_ws_client, stock_frames)
    assert _available(on_2) == [panel.name]

    await _move_to_firmware_3(hass, entry, display)
    before = await _assert_contract(hass, hass_client, hass_ws_client, stock_frames)
    assert [target["label"] for target in before["displays"]] == [panel.name]
    # Stock prepares a frame but refuses to send it: the user is told to repair.
    assert "Settings > Repairs" in _unavailable(before)[panel.name]

    await _confirm_repair(hass, hass_client, entry)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.LOADED
    assert display.config is not None
    assert display.config.display_modes, "the repair wrote no drive data"
    if panel is BWRY_WITH_MODES:
        # The blocks a real repaired display of this panel reported in stock's
        # diagnostics (firmware 3.4.0, 400x300, panel 0x3A).
        written = entry.runtime_data.device_config
        assert (
            len(written.display_modes),
            len(written.display_luts),
            len(written.display_calibrations),
            len(written.display_panels),
        ) == (3, 3, 2, 1)
    after = await _assert_contract(hass, hass_client, hass_ws_client, stock_frames)
    assert _available(after) == [panel.name]
    assert _has_mode_select(hass, entry) is (panel is not BWR_WITHOUT_MODES)


async def test_a_display_that_does_not_answer_after_its_repair_is_listed_as_unavailable(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    hass_ws_client: WebSocketGenerator,
    displays_in_range: SimulatedDisplays,
    stock_frames: list[Image.Image],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Stock reloads the entry after the repair; a redrawing display leaves it in setup retry.

    The other display stays a target throughout, and the open panel learns
    both changes from its subscription, without a reload.
    """
    steady = displays_in_range.add(
        "Steady", device_config(BWR_WITHOUT_MODES), FIRMWARE_2
    )
    await _set_up_by_stock(hass, steady)
    repaired = displays_in_range.add(
        "Repaired", device_config(BWRY_WITH_MODES), FIRMWARE_2
    )
    entry = await _set_up_by_stock(hass, repaired)
    await _move_to_firmware_3(hass, entry, repaired)
    panel_client, first = await _subscribe(hass, hass_ws_client)
    assert [target["label"] for target in first["displays"]] == ["Repaired", "Steady"]

    repaired.redraws_after_config_write = True
    # py-opendisplay keeps trying a display it knows is redrawing; stock gives
    # the whole setup 60 s. The test does not wait that long.
    monkeypatch.setattr("custom_components.opendisplay.SETUP_DEADLINE_S", 0.2)
    await _confirm_repair(hass, hass_client, entry)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.SETUP_RETRY
    # The panel that is open the whole time is told, without a reload.
    told = await _next_with(panel_client, ["Steady"])

    waiting = await _assert_contract(hass, hass_client, hass_ws_client, stock_frames)
    assert told == waiting
    assert [target["label"] for target in waiting["displays"]] == ["Repaired", "Steady"]
    assert list(_unavailable(waiting)) == ["Repaired"]
    assert "waiting for the display to answer" in _unavailable(waiting)["Repaired"]
    assert "available here as soon as" in _unavailable(waiting)["Repaired"]

    repaired.answers = True
    async_fire_time_changed(hass, dt_util.utcnow() + PAST_ANY_SETUP_RETRY)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.LOADED
    told = await _next_with(panel_client, ["Repaired", "Steady"])
    back = await _assert_contract(hass, hass_client, hass_ws_client, stock_frames)
    assert _available(back) == ["Repaired", "Steady"]
    assert told == back


async def test_a_display_gone_after_its_firmware_update_is_unavailable_until_it_is_heard_again(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    hass_ws_client: WebSocketGenerator,
    displays_in_range: SimulatedDisplays,
    stock_frames: list[Image.Image],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The reload that ends a firmware install hits the same window.

    Nothing in stock ends it: Home Assistant retries on a timer, or at once
    when its Bluetooth discovery hears the display again. An open panel
    follows both ends without a reload.
    """
    display = displays_in_range.add(
        "Updating", device_config(MONO_WITH_MODES), FIRMWARE_2
    )
    entry = await _set_up_by_stock(hass, display)
    panel_client, first = await _subscribe(hass, hass_ws_client)
    assert [target["label"] for target in first["displays"]] == ["Updating"]

    monkeypatch.setattr("custom_components.opendisplay.SETUP_DEADLINE_S", 0.2)
    await _move_to_firmware_3(hass, entry, display, answers_afterwards=False)
    assert entry.state is ConfigEntryState.SETUP_RETRY
    told = await _next_with(panel_client, [])

    event = await _assert_contract(hass, hass_client, hass_ws_client, stock_frames)
    assert _available(event) == []
    assert list(_unavailable(event)) == ["Updating"]
    assert told == event
    # What stock cached is still the firmware 2 config: readable, but stock
    # sends nothing to an entry it has not set up, so it is unavailable.
    assert stock.display_config(entry).displays[0].pixel_width == 200

    display.answers = True
    displays_in_range.advertise(display, discovered=True)
    await hass.async_block_till_done(wait_background_tasks=True)

    assert entry.state is ConfigEntryState.LOADED
    told = await _next_with(panel_client, ["Updating"])
    back = await _assert_contract(hass, hass_client, hass_ws_client, stock_frames)
    assert told == back
    assert "Settings > Repairs" in _unavailable(back)["Updating"], (
        "the open repair is the reason the display is still not sendable"
    )

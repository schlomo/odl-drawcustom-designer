"""Preview == send on a display whose "Display mode" select is not `default`.

Stock 4.2.0 added drive modes: a firmware 3 display can declare modes with
their own colour scheme, a select on the device picks one, and a `drawcustom`
call that names none is dithered for the selected one. The preview renders the
ordinary upload, so the panel's call asks for that explicitly
(`drive_mode` in tests/fixtures/ha/send-call.json).
"""

from __future__ import annotations

from collections.abc import Iterator
import json
import struct
from typing import Any
from unittest.mock import patch

from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr, entity_registry as er
from opendisplay import ColorScheme, GlobalConfig, Rotation, preview_image
from opendisplay.protocol import serialize_config
from packaging.version import Version
from PIL import Image, ImageChops
import pytest
from pytest_homeassistant.common import MockConfigEntry
from pytest_homeassistant.typing import ClientSessionGenerator

from .conftest import REPO_ROOT, STOCK_VERSION
from .displays import Panel, cached_state, device_config
from .render_client import CORNER, TEXT, render
from .test_rotation_parity import _assert_same

pytestmark = [
    pytest.mark.usefixtures("companion", "config_dir"),
    pytest.mark.skipif(
        Version(STOCK_VERSION) < Version("4.2.0"),
        reason="stock releases before 4.2.0 have no drive modes",
    ),
]

PANEL_CALL = json.loads((REPO_ROOT / "tests/fixtures/ha/send-call.json").read_text())[
    "expected"
]
# Red is what a mono drive mode cannot show: the two paths dither it differently.
PAYLOAD = [
    TEXT,
    CORNER,
    {"type": "circle", "x": 60, "y": 60, "radius": 15, "fill": "red"},
]
PANEL = Panel("Drive modes", 296, 128, ColorScheme.BWR)
MONO_MODE = "mono"
_PACKET_DISPLAY_MODE = 0xAE


def _config_with_mono_drive_mode() -> GlobalConfig:
    """Return a BWR panel config that also declares a single-pass black/white drive mode."""
    from opendisplay.models.panel_drive import LengthPrefixedPacket

    config = device_config(PANEL)
    body = struct.pack(
        "<BB12sBBbbB8s8sH",
        0,  # display instance
        1,  # mode index (0 is the stock refresh)
        MONO_MODE.encode(),
        ColorScheme.MONO.value,
        1,  # passes
        0,  # no temperature window
        0,
        0,
        b"\xff" * 8,  # no waveform slots
        b"\x00" * 8,
        1,  # sequence length
    )
    config.length_prefixed_packets.append(
        LengthPrefixedPacket(0, _PACKET_DISPLAY_MODE, body + b"\x01")
    )
    return config


@pytest.fixture
async def display_in_mono_mode(hass: HomeAssistant) -> str:
    """Set up a firmware 3 display and pick its mono drive mode on stock's select."""
    state = cached_state(PANEL) | {
        "config_tlv": serialize_config(_config_with_mono_drive_mode()).hex(),
        "firmware": {"major": 3, "minor": 1, "patch": 0, "sha": "test"},
    }
    entry = MockConfigEntry(
        domain="opendisplay",
        title="OpenDisplay Drive modes",
        unique_id="AA:BB:CC:DD:EE:D0",
        minor_version=2,
        data={"cached_state": state},
        options={"sleep_mode": "on"},
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    (select,) = (
        entity
        for entity in er.async_entries_for_config_entry(
            er.async_get(hass), entry.entry_id
        )
        if entity.domain == "select"
    )
    await hass.services.async_call(
        "select",
        "select_option",
        {"entity_id": select.entity_id, "option": MONO_MODE},
        blocking=True,
    )
    (device,) = dr.async_entries_for_config_entry(dr.async_get(hass), entry.entry_id)
    return device.id


@pytest.fixture
def stock_frames() -> Iterator[list[Image.Image]]:
    """Capture every frame the stock send prepares, on either upload path."""
    from custom_components.opendisplay import services

    frames: list[Image.Image] = []
    real_frame, real_drive_frame = (
        services._prepare_frame,
        services._prepare_drive_frame,
    )

    def spy_frame(*args: Any, **kwargs: Any):
        prepared, jpeg = real_frame(*args, **kwargs)
        frames.append(prepared[2])
        return prepared, jpeg

    def spy_drive_frame(*args: Any, **kwargs: Any):
        prepared, jpeg = real_drive_frame(*args, **kwargs)
        frames.append(prepared.processed)
        return prepared, jpeg

    with (
        patch.object(services, "_prepare_frame", spy_frame),
        patch.object(services, "_prepare_drive_frame", spy_drive_frame),
    ):
        yield frames


async def _sent_frame(
    hass: HomeAssistant, device_id: str, frames: list[Image.Image], **options: Any
) -> Image.Image:
    await hass.services.async_call(
        "opendisplay",
        "drawcustom",
        {"device_id": [device_id], "payload": PAYLOAD, "dry-run": True, **options},
        blocking=True,
        return_response=True,
    )
    return preview_image(
        frames[-1], config=_config_with_mono_drive_mode(), rotate=Rotation.ROTATE_0
    )


async def test_the_panels_send_is_what_the_preview_shows(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    display_in_mono_mode: str,
    stock_frames: list[Image.Image],
) -> None:
    """The panel's `drive_mode` keeps the send on the upload the preview renders."""
    status, preview = await render(
        await hass_client(), {"device_id": display_in_mono_mode, "payload": PAYLOAD}
    )
    assert status == 200, preview
    sent = await _sent_frame(
        hass, display_in_mono_mode, stock_frames, drive_mode=PANEL_CALL["drive_mode"]
    )
    _assert_same(preview, sent)


async def test_a_send_that_names_no_drive_mode_would_not_match(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    display_in_mono_mode: str,
    stock_frames: list[Image.Image],
) -> None:
    """Why the panel names one: stock dithers an unnamed call for the selected mode."""
    status, preview = await render(
        await hass_client(), {"device_id": display_in_mono_mode, "payload": PAYLOAD}
    )
    assert status == 200, preview
    sent = await _sent_frame(hass, display_in_mono_mode, stock_frames)
    assert sent.size == preview.size
    differing = ImageChops.difference(preview.convert("RGB"), sent.convert("RGB"))
    assert differing.getbbox() is not None
    # The mono mode has no red: the preview's red circle is where they differ.
    assert (255, 0, 0) in {colour for _, colour in preview.convert("RGB").getcolors()}
    assert (255, 0, 0) not in {colour for _, colour in sent.convert("RGB").getcolors()}

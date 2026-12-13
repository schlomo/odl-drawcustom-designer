"""Preview == send: the companion's render matches stock's own prepared frame, pixel for pixel.

For every (mounting rotation, rotate) pair, the same payload goes through
the companion's render endpoint and through the real stock
`opendisplay.drawcustom` (dry run); the frame stock prepares for upload is
captured at its `_prepare_frame`. The preview is the logical drawing surface
the designer's preview contract asks for (`src/embed/types.ts`
`HostDisplayGeometry`): stock's own `preview_image` of that frame. Turned back
by the mounting rotation plus `rotate`, it is the uploaded frame itself --
the guard that preview dithering and orientation cannot drift from what the
display receives.
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any
from unittest.mock import patch

from homeassistant.core import HomeAssistant
from opendisplay import ColorScheme, Rotation, preview_image
from PIL import Image, ImageChops
import pytest
from pytest_homeassistant.typing import ClientSessionGenerator

from .conftest import AddStockDisplay
from .displays import Panel, device_config
from .render_client import CORNER, TEXT, render

pytestmark = pytest.mark.usefixtures("companion", "config_dir")

ROTATIONS = (0, 90, 180, 270)
PAYLOAD = [
    TEXT,
    CORNER,
    {"type": "circle", "x": 60, "y": 60, "radius": 15, "fill": "red"},
]


@pytest.fixture
def stock_frames() -> Iterator[list[Image.Image]]:
    """Capture every frame the stock send path prepares."""
    from custom_components.opendisplay import services

    frames: list[Image.Image] = []
    real = services._prepare_frame

    def spy(*args: Any, **kwargs: Any):
        prepared, jpeg = real(*args, **kwargs)
        frames.append(prepared[2])
        return prepared, jpeg

    with patch.object(services, "_prepare_frame", spy):
        yield frames


async def _stock_frame(
    hass: HomeAssistant, device_id: str, rotate: int, frames: list[Image.Image]
) -> Image.Image:
    response = await hass.services.async_call(
        "opendisplay",
        "drawcustom",
        {
            "device_id": [device_id],
            "payload": PAYLOAD,
            "rotate": rotate,
            "dry-run": True,
        },
        blocking=True,
        return_response=True,
    )
    assert response["status"] == "dry_run"
    return frames[-1]


@pytest.mark.parametrize("base", ROTATIONS)
@pytest.mark.parametrize("rotate", ROTATIONS)
async def test_preview_equals_stock_prepared_frame(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_client: ClientSessionGenerator,
    stock_frames: list[Image.Image],
    base: int,
    rotate: int,
) -> None:
    """Same pixels for every mounting rotation and rotate delta."""
    panel = Panel(f"Base {base}", 296, 128, ColorScheme.BWR, rotation=base)
    display = await add_stock_display(panel)
    status, preview = await render(
        await hass_client(),
        {"device_id": display.device_id, "payload": PAYLOAD, "rotate": rotate},
    )
    assert status == 200, preview
    sent = await _stock_frame(hass, display.device_id, rotate, stock_frames)
    logical = preview_image(sent, config=device_config(panel), rotate=Rotation(rotate))
    _assert_same(preview, logical)
    # The logical surface: the payload's coordinate space, quarter turns swapped.
    if (base + rotate) % 180 == 90:
        assert preview.size == (128, 296)
    else:
        assert preview.size == (296, 128)
    _assert_same(_turn_clockwise(preview, (base + rotate) % 360), sent)


def _turn_clockwise(image: Image.Image, degrees: int) -> Image.Image:
    """Undo `preview_image`: back to the panel's own pixel grid."""
    transposes = {
        90: Image.Transpose.ROTATE_270,
        180: Image.Transpose.ROTATE_180,
        270: Image.Transpose.ROTATE_90,
    }
    return image.transpose(transposes[degrees]) if degrees else image


def _assert_same(actual: Image.Image, expected: Image.Image) -> None:
    assert actual.size == expected.size
    assert (
        ImageChops.difference(actual.convert("RGB"), expected.convert("RGB")).getbbox()
        is None
    )


async def test_quarter_turns_preview_the_same_logical_surface(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_client: ClientSessionGenerator,
) -> None:
    """90 and 270 both show the design upright -- an accepted limit (ADR-019).

    The preview cannot tell a 90 from a 270 mounting; the parity test above
    still proves each one's uploaded frame matches stock's, sign included.
    """
    display = await add_stock_display(Panel("Turns", 296, 128, ColorScheme.BWR))
    client = await hass_client()
    _, ninety = await render(
        client, {"device_id": display.device_id, "payload": PAYLOAD, "rotate": 90}
    )
    _, two_seventy = await render(
        client, {"device_id": display.device_id, "payload": PAYLOAD, "rotate": 270}
    )
    assert ninety.size == (128, 296)
    _assert_same(ninety, two_seventy)

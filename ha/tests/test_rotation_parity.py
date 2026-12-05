"""Preview == send: the companion's render matches stock's own prepared frame, pixel for pixel.

For every (mounting rotation, rotate) pair, the same payload goes through
the companion's render endpoint and through the real stock
`opendisplay.drawcustom` (dry run); the frame stock prepares for upload is
captured at its `_prepare_frame` and compared with the preview. This is the
guard that preview orientation and dithering cannot drift from what the
display receives.
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any
from unittest.mock import patch

from homeassistant.core import HomeAssistant
from opendisplay import ColorScheme
from PIL import Image, ImageChops
import pytest
from pytest_homeassistant.typing import ClientSessionGenerator

from .conftest import AddStockDisplay
from .displays import Panel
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
    display = await add_stock_display(
        Panel(f"Base {base}", 296, 128, ColorScheme.BWR, rotation=base)
    )
    status, preview = await render(
        await hass_client(),
        {"device_id": display.device_id, "payload": PAYLOAD, "rotate": rotate},
    )
    assert status == 200, preview
    sent = await _stock_frame(hass, display.device_id, rotate, stock_frames)
    assert preview.size == sent.size
    assert (
        ImageChops.difference(preview.convert("RGB"), sent.convert("RGB")).getbbox()
        is None
    )


async def test_quarter_turns_differ_in_content_not_only_shape(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_client: ClientSessionGenerator,
) -> None:
    """90 and 270 share a shape; a sign error would still pass a dimension check."""
    display = await add_stock_display(Panel("Turns", 296, 128, ColorScheme.BWR))
    client = await hass_client()
    _, ninety = await render(
        client, {"device_id": display.device_id, "payload": PAYLOAD, "rotate": 90}
    )
    _, two_seventy = await render(
        client, {"device_id": display.device_id, "payload": PAYLOAD, "rotate": 270}
    )
    assert ninety.size == two_seventy.size
    assert (
        ImageChops.difference(
            ninety.convert("RGB"), two_seventy.convert("RGB")
        ).getbbox()
        is not None
    )

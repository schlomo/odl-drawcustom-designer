"""A preview never decodes a source image larger than MAX_SOURCE_PIXELS.

A `data:` URI or a huge file in www would otherwise allocate hundreds of MB
per debounced preview. The bound is far above any real panel (the largest
OpenDisplay panels are a few megapixels), so real designs never meet it.
"""

from __future__ import annotations

import base64
import io
from pathlib import Path

from homeassistant.core import HomeAssistant
from PIL import Image
import pytest
from pytest_homeassistant.typing import ClientSessionGenerator

from custom_components.odl_designer.render import MAX_SOURCE_PIXELS

from .render_client import render

pytestmark = pytest.mark.usefixtures("companion")

# Bilevel keeps the test cheap: a few MB in memory, a tiny PNG.
HUGE = (6000, 5000)


def _png(size: tuple[int, int]) -> bytes:
    buffer = io.BytesIO()
    Image.new("1", size, 1).save(buffer, format="PNG")
    return buffer.getvalue()


def _dlimg(url: str) -> dict:
    return {"type": "dlimg", "url": url, "x": 0, "y": 0, "xsize": 8, "ysize": 8}


@pytest.mark.parametrize("where", ["data", "www"])
async def test_huge_source_images_are_refused_before_decoding(
    hass: HomeAssistant,
    config_dir: Path,
    hass_client: ClientSessionGenerator,
    where: str,
) -> None:
    """A clear error names the bound instead of decoding the image."""
    assert HUGE[0] * HUGE[1] > MAX_SOURCE_PIXELS
    if where == "data":
        url = "data:image/png;base64," + base64.b64encode(_png(HUGE)).decode()
    else:
        (config_dir / "www" / "huge.png").write_bytes(_png(HUGE))
        url = "/local/huge.png"
    status, answer = await render(
        await hass_client(),
        {"display": {"width": 20, "height": 20}, "payload": [_dlimg(url)]},
    )
    assert status == 400
    assert "6000x5000" in answer["message"]
    assert f"{MAX_SOURCE_PIXELS:,}" in answer["message"]


async def test_ordinary_images_still_render(
    hass: HomeAssistant, config_dir: Path, hass_client: ClientSessionGenerator
) -> None:
    """A photo-sized data URI is fine."""
    url = "data:image/png;base64," + base64.b64encode(_png((4000, 3000))).decode()
    status, image = await render(
        await hass_client(),
        {"display": {"width": 20, "height": 20}, "payload": [_dlimg(url)]},
    )
    assert status == 200, image


async def test_a_crafted_data_uri_is_measured_as_the_renderer_parses_it(
    hass: HomeAssistant, hass_client: ClientSessionGenerator
) -> None:
    """A comma before `;base64,` cannot hide the image from the bound.

    odl-renderer splits a data URI at the first `;base64,`, not the first `,`.
    """
    encoded = base64.b64encode(_png(HUGE)).decode()
    status, answer = await render(
        await hass_client(),
        {
            "display": {"width": 20, "height": 20},
            "payload": [_dlimg(f"data:image/png;x=a,b;base64,{encoded}")],
        },
    )
    assert status == 400
    assert "6000x5000" in answer["message"]


@pytest.mark.parametrize("where", ["data", "www"])
async def test_an_image_whose_size_cannot_be_read_is_refused(
    hass: HomeAssistant,
    config_dir: Path,
    hass_client: ClientSessionGenerator,
    where: str,
) -> None:
    """Fail closed: no size, no decode."""
    junk = b"not an image at all"
    if where == "data":
        url = "data:image/png;base64," + base64.b64encode(junk).decode()
    else:
        (config_dir / "www" / "junk.png").write_bytes(junk)
        url = "/local/junk.png"
    status, answer = await render(
        await hass_client(),
        {"display": {"width": 20, "height": 20}, "payload": [_dlimg(url)]},
    )
    assert status == 400
    assert "size cannot be read" in answer["message"]

"""A font the preview cannot find is an error naming it, as stock's send fails.

Stock 4.0.0's `drawcustom` lets odl-renderer search its font folders and then
the renderer's built-in fonts; a name found nowhere raises, so the send
fails. The preview must fail the same way and say which font is missing,
without exposing server paths.
"""

from __future__ import annotations

from pathlib import Path

from homeassistant.core import HomeAssistant
import pytest
from pytest_homeassistant.typing import ClientSessionGenerator

from .render_client import render

pytestmark = pytest.mark.usefixtures("companion")


def _text(font: str) -> dict:
    return {"type": "text", "value": "Hi", "x": 0, "y": 0, "size": 10, "font": font}


@pytest.mark.parametrize("font", ["nosuchfont.ttf", "nosuchfont"])
async def test_a_missing_font_name_is_named(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, font: str
) -> None:
    """Not a generic 'invalid payload': the message names the font, no path."""
    status, answer = await render(
        await hass_client(),
        {"display": {"width": 20, "height": 20}, "payload": [_text(font)]},
    )
    assert status == 400
    assert font in answer["message"]
    assert "not found" in answer["message"]
    assert "site-packages" not in answer["message"]
    assert hass.config.config_dir not in answer["message"]


@pytest.mark.parametrize("font", ["ppb", "ppb.ttf", "rbm.ttf"])
async def test_built_in_fonts_still_render(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, font: str
) -> None:
    """A built-in name found in no font folder falls back as stock's does."""
    status, image = await render(
        await hass_client(),
        {"display": {"width": 20, "height": 20}, "payload": [_text(font)]},
    )
    assert status == 200, image


async def test_a_missing_font_file_in_an_allowed_folder_is_named(
    hass: HomeAssistant, config_dir: Path, hass_client: ClientSessionGenerator
) -> None:
    """An administrator's absolute path to a file that is not there."""
    missing = str(config_dir / "www" / "fonts" / "gone.ttf")
    status, answer = await render(
        await hass_client(),
        {"display": {"width": 20, "height": 20}, "payload": [_text(missing)]},
    )
    assert status == 400
    assert "gone.ttf" in answer["message"]
    assert "not found" in answer["message"]

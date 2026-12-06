"""Fonts found by name are vetted on their symlink-resolved path.

odl-renderer loads a bare font name from its `font_dirs` without asking the
`allow_source` guard, so the companion resolves names itself and hands the
renderer only vetted paths. A font file must resolve into a (resolved) font
directory or pass the general policy; the asset view applies the same rule.
"""

from __future__ import annotations

from pathlib import Path
import shutil

from homeassistant.core import HomeAssistant
import odl_renderer
from PIL import Image
import pytest
from pytest_homeassistant.typing import ClientSessionGenerator

from .render_client import render

pytestmark = pytest.mark.usefixtures("companion")

REAL_FONT = Path(odl_renderer.__file__).parent / "assets" / "rbm.ttf"


@pytest.fixture
def outside(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """Hold a real font in a directory outside every allowlist."""
    directory = tmp_path_factory.mktemp("outside")
    shutil.copy(REAL_FONT, directory / "escaped.ttf")
    return directory


def _text(font: str) -> dict:
    return {"type": "text", "value": "Hi", "x": 2, "y": 2, "size": 12, "font": font}


async def _render_text(client, font: str):
    return await render(
        client, {"display": {"width": 40, "height": 20}, "payload": [_text(font)]}
    )


async def _asset(client, name: str):
    return await client.get(
        "/api/odl_designer/asset", params={"kind": "font", "name": name}
    )


async def test_symlinked_font_file_is_refused(
    hass: HomeAssistant,
    config_dir: Path,
    outside: Path,
    hass_client: ClientSessionGenerator,
) -> None:
    """A link in www/fonts to a font outside the allowlist is neither rendered nor served."""
    fonts = config_dir / "www" / "fonts"
    fonts.mkdir()
    (fonts / "escaped.ttf").symlink_to(outside / "escaped.ttf")
    client = await hass_client()
    status, answer = await _render_text(client, "escaped")
    assert status == 400, "the renderer loaded a font outside the allowlist"
    assert "escaped" in answer["message"]
    assert "allowlist_external_dirs" in answer["message"]
    assert (await _asset(client, "escaped")).status == 404


async def test_symlinked_font_dir_is_followed_for_fonts_only(
    hass: HomeAssistant,
    config_dir: Path,
    outside: Path,
    hass_client: ClientSessionGenerator,
) -> None:
    """A font directory is readable in its own right, wherever it resolves.

    Stock follows it too: placing `www/fonts` is an administrator's choice in
    the config directory. It grants fonts only -- an image behind the same
    link is still judged by the allowlist.
    """
    Image.new("RGB", (4, 4), "red").save(outside / "pic.png")
    (config_dir / "www" / "fonts").symlink_to(outside, target_is_directory=True)
    client = await hass_client()
    status, image = await _render_text(client, "escaped")
    assert status == 200, image
    assert (await _asset(client, "escaped")).status == 200
    response = await client.get(
        "/api/odl_designer/asset",
        params={"kind": "image", "name": "/local/fonts/pic.png"},
    )
    assert response.status == 404


async def test_fonts_in_the_font_dirs_still_render_for_every_user(
    hass: HomeAssistant,
    config_dir: Path,
    hass_client: ClientSessionGenerator,
    hass_read_only_access_token: str,
) -> None:
    """A real file in www/fonts renders by bare name, for a non-admin too."""
    fonts = config_dir / "www" / "fonts"
    fonts.mkdir()
    shutil.copy(REAL_FONT, fonts / "mine.ttf")
    for client in (
        await hass_client(),
        await hass_client(hass_read_only_access_token),
    ):
        status, image = await _render_text(client, "mine")
        assert status == 200, image
        assert (await _asset(client, "mine")).status == 200


@pytest.mark.usefixtures("config_dir")
async def test_bundled_fonts_still_resolve(
    hass: HomeAssistant, hass_client: ClientSessionGenerator
) -> None:
    """With no font file of that name around, the renderer's bundled font is used."""
    status, image = await _render_text(await hass_client(), "ppb")
    assert status == 200, image

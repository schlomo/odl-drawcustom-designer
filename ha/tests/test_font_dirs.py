"""Fonts in stock's font folders work in preview wherever stock finds them.

Stock's send looks fonts up by name in `<config>/www/fonts`,
`<config>/media/fonts` and `/media/fonts` without consulting Home Assistant's
allowlist, and not all of those folders are allowlisted by default:

- HA OS: `media_dirs = {"local": "/media"}`, so `<config>/media/fonts` is not
  in `allowlist_external_dirs`.
- Core in a venv: `media_dirs = {"local": "<config>/media"}`, so
  `/media/fonts` is not.

The font folders are therefore readable in their own right, for every user;
a file is still judged on its symlink-resolved path, which must lie in a
resolved font folder (or pass the general policy).
"""

from __future__ import annotations

from pathlib import Path
import shutil

from homeassistant.core import HomeAssistant
import odl_renderer
import pytest
from pytest_homeassistant.typing import ClientSessionGenerator

from .render_client import render

pytestmark = pytest.mark.usefixtures("companion")

REAL_FONT = Path(odl_renderer.__file__).parent / "assets" / "rbm.ttf"


@pytest.fixture
def system_font_dir(
    tmp_path_factory: pytest.TempPathFactory, monkeypatch: pytest.MonkeyPatch
) -> Path:
    """Stand in for `/media/fonts`, which a test cannot create."""
    from custom_components.odl_designer import access

    directory = tmp_path_factory.mktemp("system") / "fonts"
    directory.mkdir()
    monkeypatch.setattr(access, "SYSTEM_FONT_DIR", str(directory))
    return directory


@pytest.fixture(params=["haos", "core"])
def layout(
    request: pytest.FixtureRequest,
    hass: HomeAssistant,
    config_dir: Path,
    tmp_path_factory: pytest.TempPathFactory,
) -> str:
    """Shape `media_dirs` and the allowlist like HA OS or a Core venv."""
    (config_dir / "media" / "fonts").mkdir()
    (config_dir / "www" / "fonts").mkdir()
    if request.param == "haos":
        media_root = tmp_path_factory.mktemp("media-root")
        hass.config.media_dirs = {"local": str(media_root)}
        hass.config.allowlist_external_dirs = {
            str(config_dir / "www"),
            str(media_root),
        }
    else:
        hass.config.media_dirs = {"local": str(config_dir / "media")}
    return request.param


def _font_dir(where: str, config_dir: Path, system_font_dir: Path) -> Path:
    return {
        "www": config_dir / "www" / "fonts",
        "media": config_dir / "media" / "fonts",
        "system": system_font_dir,
    }[where]


@pytest.mark.usefixtures("layout")
@pytest.mark.parametrize("where", ["www", "media", "system"])
@pytest.mark.parametrize("admin", [True, False], ids=["admin", "non-admin"])
async def test_font_in_a_stock_font_dir_renders_and_is_served(
    hass: HomeAssistant,
    config_dir: Path,
    system_font_dir: Path,
    hass_client: ClientSessionGenerator,
    hass_read_only_access_token: str,
    where: str,
    admin: bool,
) -> None:
    """By bare name and by absolute path, for preview and the asset view."""
    font = _font_dir(where, config_dir, system_font_dir) / "mine.ttf"
    shutil.copy(REAL_FONT, font)
    client = await (
        hass_client() if admin else hass_client(hass_read_only_access_token)
    )
    for name in ("mine", str(font)):
        status, image = await render(
            client,
            {
                "display": {"width": 40, "height": 20},
                "payload": [
                    {"type": "text", "value": "Hi", "x": 2, "y": 2, "font": name}
                ],
            },
        )
        assert status == 200, (name, image)
        response = await client.get(
            "/api/odl_designer/asset", params={"kind": "font", "name": name}
        )
        assert response.status == 200, name

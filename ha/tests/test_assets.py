"""`resolveAsset` endpoint: what the canvas may load, within Home Assistant's allowlists."""

from __future__ import annotations

from pathlib import Path

from homeassistant.core import HomeAssistant
from PIL import Image
import pytest
from pytest_homeassistant.typing import ClientSessionGenerator

pytestmark = pytest.mark.usefixtures("companion")

FONT_BYTES = b"\x00\x01\x00\x00fake-ttf"


@pytest.fixture
def assets(config_dir: Path) -> Path:
    """Create a font in www/fonts, an image and a non-image in www."""
    (config_dir / "www" / "fonts").mkdir()
    (config_dir / "www" / "fonts" / "Tinos-Bold.ttf").write_bytes(FONT_BYTES)
    Image.new("RGB", (4, 4), "red").save(config_dir / "www" / "pic.png")
    (config_dir / "www" / "notes.txt").write_text("secret")
    (config_dir / "secrets.yaml").write_text("password: x")
    return config_dir


async def _get(client, kind: str, name: str):
    return await client.get(
        "/api/odl_designer/asset", params={"kind": kind, "name": name}
    )


@pytest.mark.usefixtures("assets")
@pytest.mark.parametrize("name", ["Tinos-Bold", "Tinos-Bold.ttf"])
async def test_font_by_bare_name(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, name: str
) -> None:
    """Resolved in the stock font directories, as the renderer resolves it."""
    response = await _get(await hass_client(), "font", name)
    assert response.status == 200
    assert response.content_type == "font/ttf"
    assert await response.read() == FONT_BYTES


async def test_image_by_local_and_absolute_path(
    hass: HomeAssistant, assets: Path, hass_client: ClientSessionGenerator
) -> None:
    """`/local/pic.png` and its absolute path are the same allowed file."""
    client = await hass_client()
    for name in ("/local/pic.png", str(assets / "www" / "pic.png")):
        response = await _get(client, "image", name)
        assert response.status == 200, name
        assert response.content_type == "image/png"


@pytest.mark.parametrize(
    ("kind", "name"),
    [
        ("font", "missing"),
        ("image", "/local/notes.txt"),
        ("image", "/etc/hosts"),
        ("image", "relative.png"),
        ("image", "https://example.com/pic.png"),
    ],
)
@pytest.mark.usefixtures("assets")
async def test_refusals_look_like_missing_files(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, kind: str, name: str
) -> None:
    """Non-images, outside the allowlist, traversal and URLs: all a plain 404."""
    response = await _get(await hass_client(), kind, name)
    assert response.status == 404


@pytest.mark.usefixtures("assets")
@pytest.mark.parametrize(
    ("kind", "name"),
    [("font", "../../secrets.yaml"), ("image", "/local/../secrets.yaml")],
)
async def test_traversal_is_refused(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, kind: str, name: str
) -> None:
    """`..` never leaves the allowed directories (Home Assistant's own filter answers 400 first)."""
    response = await _get(await hass_client(), kind, name)
    assert response.status in (400, 404)
    assert b"password" not in await response.read()


async def test_unknown_kind_and_auth(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    hass_client_no_auth: ClientSessionGenerator,
) -> None:
    """Unknown kinds are a 400; anonymous callers are refused."""
    assert (await _get(await hass_client(), "video", "x")).status == 400
    assert (await _get(await hass_client_no_auth(), "font", "x")).status == 401

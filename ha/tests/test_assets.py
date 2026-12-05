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
async def test_query_string_traversal_is_stopped_before_the_view(
    hass: HomeAssistant, hass_client: ClientSessionGenerator
) -> None:
    """`../` in a query never reaches the view: Home Assistant's own filter answers 400."""
    response = await _get(await hass_client(), "font", "../../secrets.yaml")
    assert response.status == 400


async def test_font_name_cannot_climb_out_of_the_font_dirs(
    hass: HomeAssistant, assets: Path
) -> None:
    """The view's own containment, for the day a name arrives without `../` filtering.

    Called directly: over HTTP the security filter above answers first.
    """
    from custom_components.odl_designer.views import _read_font

    (assets / "www" / "outside.ttf").write_bytes(b"outside-font")
    for is_admin in (True, False):
        assert (
            await hass.async_add_executor_job(
                _read_font, hass, "../outside.ttf", is_admin
            )
            is None
        )


async def test_symlink_escape_is_refused(
    hass: HomeAssistant,
    assets: Path,
    tmp_path_factory: pytest.TempPathFactory,
    hass_client: ClientSessionGenerator,
) -> None:
    """A link in www to a file outside every allowed directory is not served."""
    outside = tmp_path_factory.mktemp("outside") / "pic.png"
    Image.new("RGB", (4, 4), "red").save(outside)
    (assets / "www" / "escape.png").symlink_to(outside)
    response = await _get(await hass_client(), "image", "/local/escape.png")
    assert response.status == 404


@pytest.mark.parametrize(
    "url",
    ["{www}/../secret.png", "/local/%2e%2e/secret.png", "/local/..%2Fsecret.png"],
)
async def test_traversal_in_the_render_body_is_refused(
    hass: HomeAssistant,
    assets: Path,
    hass_client: ClientSessionGenerator,
    url: str,
) -> None:
    """A JSON body is not query-filtered: containment must hold on its own."""
    Image.new("RGB", (8, 8), "black").save(assets / "secret.png")
    dlimg = {
        "type": "dlimg",
        "url": url.format(www=assets / "www"),
        "x": 0,
        "y": 0,
        "xsize": 8,
        "ysize": 8,
    }
    response = await (await hass_client()).post(
        "/api/odl_designer/render",
        json={"display": {"width": 20, "height": 20}, "payload": [dlimg]},
    )
    assert response.status == 400


async def test_unknown_kind_and_auth(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    hass_client_no_auth: ClientSessionGenerator,
) -> None:
    """Unknown kinds are a 400; anonymous callers are refused."""
    assert (await _get(await hass_client(), "video", "x")).status == 400
    assert (await _get(await hass_client_no_auth(), "font", "x")).status == 401

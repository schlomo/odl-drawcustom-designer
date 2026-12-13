"""Who may read what: non-administrators see only what Home Assistant already shows them.

`<config>/www` is public (`/local/`), media is browsable by every user, and
the stock font directories hold fonts. Any other `allowlist_external_dirs`
path, and any remote URL, is readable through the companion by
administrators only -- for raw bytes (asset view) and dithered pixels
(render) alike.
"""

from __future__ import annotations

from pathlib import Path

from homeassistant.core import HomeAssistant
from PIL import Image
import pytest
from pytest_homeassistant.typing import ClientSessionGenerator

from .render_client import render

pytestmark = pytest.mark.usefixtures("companion")

FONT_BYTES = b"\x00\x01\x00\x00fake-ttf"
NON_ADMIN = "administrator"


@pytest.fixture
def private_dir(
    hass: HomeAssistant, config_dir: Path, tmp_path_factory: pytest.TempPathFactory
) -> Path:
    """Allowlist a directory that is neither www, media nor a font directory."""
    private = tmp_path_factory.mktemp("private")
    Image.new("RGB", (8, 8), "black").save(private / "pic.png")
    (private / "font.ttf").write_bytes(FONT_BYTES)
    hass.config.allowlist_external_dirs = {
        *hass.config.allowlist_external_dirs,
        str(private),
    }
    hass.config.media_dirs = {"local": str(config_dir / "media")}
    Image.new("RGB", (8, 8), "black").save(config_dir / "www" / "pic.png")
    Image.new("RGB", (8, 8), "black").save(config_dir / "media" / "pic.png")
    return private


async def _asset(client, kind: str, name: str):
    return await client.get(
        "/api/odl_designer/asset", params={"kind": kind, "name": name}
    )


def _dlimg(url: str) -> dict:
    return {"type": "dlimg", "url": url, "x": 0, "y": 0, "xsize": 8, "ysize": 8}


async def test_admin_reads_any_allowlisted_dir(
    hass: HomeAssistant, private_dir: Path, hass_client: ClientSessionGenerator
) -> None:
    """Administrators keep Home Assistant's own allowlist as the only limit."""
    client = await hass_client()
    assert (await _asset(client, "image", str(private_dir / "pic.png"))).status == 200
    assert (await _asset(client, "font", str(private_dir / "font.ttf"))).status == 200
    status, image = await render(
        client,
        {
            "display": {"width": 20, "height": 20},
            "payload": [_dlimg(str(private_dir / "pic.png"))],
        },
    )
    assert status == 200, image
    assert image.convert("RGB").getpixel((4, 4)) == (0, 0, 0)


async def test_non_admin_asset_reads_stay_in_public_dirs(
    hass: HomeAssistant,
    private_dir: Path,
    config_dir: Path,
    hass_client: ClientSessionGenerator,
    hass_read_only_access_token: str,
) -> None:
    """Serve www and media; another allowlisted dir looks like a missing file."""
    client = await hass_client(hass_read_only_access_token)
    assert (await _asset(client, "image", "/local/pic.png")).status == 200
    media = str(config_dir / "media" / "pic.png")
    assert (await _asset(client, "image", media)).status == 200
    for kind, name in (("image", "pic.png"), ("font", "font.ttf")):
        response = await _asset(client, kind, str(private_dir / name))
        assert response.status == 404
        assert FONT_BYTES not in await response.read()


async def test_non_admin_render_refuses_private_dirs_without_an_oracle(
    hass: HomeAssistant,
    private_dir: Path,
    hass_client: ClientSessionGenerator,
    hass_read_only_access_token: str,
) -> None:
    """An existing and a missing private file get the same refusal."""
    client = await hass_client(hass_read_only_access_token)
    answers = []
    for name in ("pic.png", "absent.png"):
        source = str(private_dir / name)
        status, answer = await render(
            client,
            {"display": {"width": 20, "height": 20}, "payload": [_dlimg(source)]},
        )
        assert status == 400
        assert NON_ADMIN in answer["message"]
        answers.append(answer["message"].replace(source, "<source>"))
    assert answers[0] == answers[1]


async def test_non_admin_render_reads_www(
    hass: HomeAssistant,
    private_dir: Path,
    hass_client: ClientSessionGenerator,
    hass_read_only_access_token: str,
) -> None:
    """`/local/` stays available to every user."""
    status, image = await render(
        await hass_client(hass_read_only_access_token),
        {"display": {"width": 20, "height": 20}, "payload": [_dlimg("/local/pic.png")]},
    )
    assert status == 200, image
    assert image.convert("RGB").getpixel((4, 4)) == (0, 0, 0)


async def test_non_admin_symlink_from_www_into_a_private_dir_is_refused(
    hass: HomeAssistant,
    private_dir: Path,
    config_dir: Path,
    hass_client: ClientSessionGenerator,
    hass_read_only_access_token: str,
) -> None:
    """Public-ness is decided on the resolved path, after symlinks."""
    (config_dir / "www" / "link.png").symlink_to(private_dir / "pic.png")
    client = await hass_client(hass_read_only_access_token)
    assert (await _asset(client, "image", "/local/link.png")).status == 404
    status, answer = await render(
        client,
        {
            "display": {"width": 20, "height": 20},
            "payload": [_dlimg("/local/link.png")],
        },
    )
    assert status == 400
    assert NON_ADMIN in answer["message"]


async def test_non_admin_render_fetches_no_url(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    hass_read_only_access_token: str,
) -> None:
    """Even an allowlisted URL is fetched for administrators only."""
    hass.config.allowlist_external_urls = {"https://images.example/ok/"}
    status, answer = await render(
        await hass_client(hass_read_only_access_token),
        {
            "display": {"width": 20, "height": 20},
            "payload": [_dlimg("https://images.example/ok/pic.png")],
        },
    )
    assert status == 400
    assert NON_ADMIN in answer["message"]

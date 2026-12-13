"""The companion's own preview render: real and Virtual displays, validation, isolation."""

from __future__ import annotations

from homeassistant.core import HomeAssistant
from PIL import Image
import pytest
from pytest_homeassistant.typing import ClientSessionGenerator

from .conftest import AddStockDisplay
from .displays import BWR, BWRY, MONO
from .render_client import CORNER, TEXT, render

pytestmark = pytest.mark.usefixtures("companion", "config_dir")


@pytest.mark.parametrize("panel", [MONO, BWR, BWRY], ids=lambda p: p.name)
async def test_real_display_renders_on_its_own_grid_and_palette(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_client: ClientSessionGenerator,
    panel,
) -> None:
    """The PNG has the panel's pixel size and only its inks."""
    display = await add_stock_display(panel)
    status, image = await render(
        await hass_client(), {"device_id": display.device_id, "payload": [TEXT, CORNER]}
    )
    assert status == 200, image
    assert image.size == (panel.width, panel.height)
    colours = {
        colour for _, colour in image.convert("RGB").getcolors(maxcolors=1 << 16)
    }
    assert (0, 0, 0) in colours
    assert len(colours) <= {MONO: 2, BWR: 3, BWRY: 4}[panel]


async def test_virtual_display_renders_the_requested_surface(
    hass: HomeAssistant, hass_client: ClientSessionGenerator
) -> None:
    """No device: the geometry the designer sends is the image, mono by default."""
    status, image = await render(
        await hass_client(),
        {"display": {"width": 120, "height": 60}, "payload": [CORNER]},
    )
    assert status == 200, image
    assert image.size == (120, 60)
    assert image.convert("RGB").getpixel((5, 5)) == (0, 0, 0)
    assert image.convert("RGB").getpixel((100, 50)) == (255, 255, 255)


async def test_non_admin_user_can_render(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    hass_read_only_access_token: str,
) -> None:
    """The panel is for every logged-in user."""
    status, _ = await render(
        await hass_client(hass_read_only_access_token),
        {"display": {"width": 10, "height": 10}, "payload": []},
    )
    assert status == 200


async def test_render_requires_authentication(
    hass: HomeAssistant, hass_client_no_auth: ClientSessionGenerator
) -> None:
    """Only the static files are public."""
    response = await (await hass_client_no_auth()).post(
        "/api/odl_designer/render",
        json={"display": {"width": 10, "height": 10}, "payload": []},
    )
    assert response.status == 401


@pytest.mark.parametrize(
    "body",
    [
        {"payload": []},
        {"device_id": "x", "display": {"width": 10, "height": 10}, "payload": []},
        {"display": {"width": 10, "height": 10}, "payload": [], "rotate": 45},
        {"display": {"width": 0, "height": 10}, "payload": []},
        {"display": {"width": 10, "height": 10}, "payload": [{}] * 1001},
    ],
    ids=["no-target", "both-targets", "bad-rotate", "zero-width", "too-many-elements"],
)
async def test_invalid_requests_are_refused(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, body: dict
) -> None:
    """Bad requests are 400 with a message."""
    status, answer = await render(await hass_client(), body)
    assert status == 400
    assert answer["message"]


async def test_unknown_device_is_not_found(
    hass: HomeAssistant, hass_client: ClientSessionGenerator
) -> None:
    """A device id that is not a loaded stock display is 404, in words a user can read."""
    status, answer = await render(
        await hass_client(), {"device_id": "nope", "payload": []}
    )
    assert status == 404
    assert answer["message"]
    assert "nope" not in answer["message"]


async def test_a_display_that_is_not_set_up_is_not_found_without_naming_its_device_id(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_client: ClientSessionGenerator,
) -> None:
    """The panel shows this message as it is: a raw device id tells a user nothing."""
    display = await add_stock_display(MONO)
    assert await hass.config_entries.async_unload(display.entry.entry_id)
    status, answer = await render(
        await hass_client(), {"device_id": display.device_id, "payload": []}
    )
    assert status == 404
    assert "OpenDisplay" in answer["message"]
    assert display.device_id not in answer["message"]


async def test_preview_never_touches_the_stock_image_entity(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_client: ClientSessionGenerator,
) -> None:
    """Designer play never impacts a live display: the entity picture stays as it was."""
    display = await add_stock_display(BWR)
    (entity_id,) = [
        state.entity_id
        for state in hass.states.async_all("image")
        if state.attributes.get("friendly_name", "").startswith(
            "OpenDisplay Medium BWR"
        )
    ]
    before = hass.states.get(entity_id)
    for _ in range(2):
        status, _ = await render(
            await hass_client(), {"device_id": display.device_id, "payload": [TEXT]}
        )
        assert status == 200
    await hass.async_block_till_done()
    after = hass.states.get(entity_id)
    assert after.state == before.state
    assert after.attributes == before.attributes


async def test_local_image_is_expanded_into_www(
    hass: HomeAssistant, config_dir, hass_client: ClientSessionGenerator
) -> None:
    """`/local/pic.png` is `<config>/www/pic.png`, like everywhere in Home Assistant."""
    Image.new("RGB", (20, 20), "black").save(config_dir / "www" / "pic.png")
    dlimg = {
        "type": "dlimg",
        "url": "/local/pic.png",
        "x": 0,
        "y": 0,
        "xsize": 20,
        "ysize": 20,
    }
    status, image = await render(
        await hass_client(),
        {"display": {"width": 40, "height": 40}, "payload": [dlimg]},
    )
    assert status == 200, image
    assert image.convert("RGB").getpixel((10, 10)) == (0, 0, 0)
    assert image.convert("RGB").getpixel((30, 30)) == (255, 255, 255)


@pytest.mark.parametrize(
    ("url", "setting"),
    [
        ("/etc/hosts", "allowlist_external_dirs"),
        ("/local/../secret.png", "allowlist_external_dirs"),
        ("http://192.168.1.1/admin.png", "allowlist_external_urls"),
    ],
)
async def test_sources_outside_the_allowlists_are_refused(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, url: str, setting: str
) -> None:
    """The preview is not a way around Home Assistant's own allowlists."""
    dlimg = {"type": "dlimg", "url": url, "x": 0, "y": 0, "xsize": 8, "ysize": 8}
    status, answer = await render(
        await hass_client(),
        {"display": {"width": 20, "height": 20}, "payload": [dlimg]},
    )
    assert status == 400
    assert url in answer["message"]
    assert setting in answer["message"]


async def test_symlink_out_of_www_is_refused(
    hass: HomeAssistant,
    config_dir,
    tmp_path_factory,
    hass_client: ClientSessionGenerator,
) -> None:
    """Containment is decided after symlinks resolve."""
    outside = tmp_path_factory.mktemp("outside") / "pic.png"
    Image.new("RGB", (8, 8), "black").save(outside)
    (config_dir / "www" / "link.png").symlink_to(outside)
    dlimg = {
        "type": "dlimg",
        "url": "/local/link.png",
        "x": 0,
        "y": 0,
        "xsize": 8,
        "ysize": 8,
    }
    status, answer = await render(
        await hass_client(),
        {"display": {"width": 20, "height": 20}, "payload": [dlimg]},
    )
    assert status == 400
    assert "allowlist_external_dirs" in answer["message"]


async def test_allowlisted_url_passes_the_source_guard(hass: HomeAssistant) -> None:
    """Exactly the URLs in allowlist_external_urls may be fetched.

    Checked on the guard handed to odl-renderer: Home Assistant's aiohttp
    test mock lacks the content_length the renderer's size limit reads.
    """
    from custom_components.odl_designer.render import source_guard

    hass.config.allowlist_external_urls = {"https://images.example/ok/"}
    allow = source_guard(hass, is_admin=True)
    assert allow("url", "https://images.example/ok/pic.png")
    assert not allow("url", "https://images.example/other/pic.png")
    assert not source_guard(hass, is_admin=False)(
        "url", "https://images.example/ok/pic.png"
    )


@pytest.mark.parametrize(
    ("color_scheme", "fill", "expected"),
    [
        (0, "red", None),
        (1, "red", (255, 0, 0)),
        (2, "yellow", (255, 255, 0)),
        (3, "yellow", (255, 255, 0)),
        (3, "red", (255, 0, 0)),
    ],
)
async def test_virtual_display_renders_the_chosen_colour_scheme(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    color_scheme: int,
    fill: str,
    expected: tuple[int, int, int] | None,
) -> None:
    """The Virtual display dithers onto the ideal palette of the scheme the user picked."""
    block = {**CORNER, "fill": fill}
    status, image = await render(
        await hass_client(),
        {
            "display": {"width": 60, "height": 30, "color_scheme": color_scheme},
            "payload": [block],
        },
    )
    assert status == 200, image
    pixel = image.convert("RGB").getpixel((10, 10))
    if expected is None:
        assert pixel in {(0, 0, 0), (255, 255, 255)}
    else:
        assert pixel == expected

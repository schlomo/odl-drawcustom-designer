"""Nothing the panel triggers blocks Home Assistant's event loop.

Home Assistant 2026.12 raises on blocking calls in the loop; this exercises
every companion path that touches files (palette, fonts, images) and also
asserts nothing was reported.
"""

from __future__ import annotations

import logging
from pathlib import Path

from homeassistant.core import HomeAssistant
from PIL import Image
import pytest
from pytest_homeassistant.typing import ClientSessionGenerator, WebSocketGenerator

from .conftest import AddStockDisplay
from .displays import BWRY
from .render_client import render


@pytest.mark.usefixtures("companion")
async def test_displays_render_and_assets_do_not_block(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_client: ClientSessionGenerator,
    hass_ws_client: WebSocketGenerator,
    config_dir: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Palette load, font lookup and image decode all happen off the loop."""
    (config_dir / "www" / "fonts").mkdir()
    Image.new("RGB", (8, 8), "black").save(config_dir / "www" / "pic.png")
    display = await add_stock_display(BWRY)
    caplog.set_level(logging.WARNING)

    ws = await hass_ws_client(hass)
    await ws.send_json_auto_id({"type": "odl_designer/subscribe_displays"})
    assert (await ws.receive_json())["success"]
    assert (await ws.receive_json())["event"]["displays"]

    payload = [
        {"type": "text", "value": "x", "x": 1, "y": 1, "font": "ppb.ttf"},
        {
            "type": "dlimg",
            "url": "/local/pic.png",
            "x": 0,
            "y": 0,
            "xsize": 8,
            "ysize": 8,
        },
    ]
    status, image = await render(
        await hass_client(), {"device_id": display.device_id, "payload": payload}
    )
    assert status == 200, image
    response = await (await hass_client()).get(
        "/api/odl_designer/asset", params={"kind": "image", "name": "/local/pic.png"}
    )
    assert response.status == 200
    assert not [r for r in caplog.records if "blocking call" in r.getMessage().lower()]

"""The call data the panel builds is accepted by the real stock `drawcustom` (dry run)."""

from __future__ import annotations

import json

from homeassistant.core import HomeAssistant
from opendisplay import ColorScheme
from PIL import Image
import pytest

from .conftest import REPO_ROOT, AddStockDisplay
from .displays import Panel

GOLDEN = json.loads((REPO_ROOT / "tests/fixtures/ha/send-call.json").read_text())


@pytest.mark.usefixtures("companion")
async def test_panel_send_call_is_accepted_by_stock(
    hass: HomeAssistant, add_stock_display: AddStockDisplay, config_dir
) -> None:
    """Names-only dither, rotate delta and the expanded /local/ path all pass stock's own schema and render."""
    display = await add_stock_display(
        Panel("Send target", 296, 128, ColorScheme.BWR, rotation=90)
    )
    Image.new("RGB", (20, 20), "black").save(config_dir / "www" / "pic.png")
    data = json.loads(
        json.dumps(GOLDEN["expected"])
        .replace("DEVICE_ID", display.device_id)
        .replace("/config/www", str(config_dir / "www"))
    )
    response = await hass.services.async_call(
        "opendisplay",
        "drawcustom",
        {**data, "dry-run": True},
        blocking=True,
        return_response=True,
    )
    assert response["status"] == "dry_run"
    assert response["results"][display.device_id]["status"] == "dry_run"

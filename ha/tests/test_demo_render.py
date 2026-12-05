"""The panel's Load Demo payload renders on all three panel classes.

Templates are rendered first, strictly, with the demo's variables -- the
step the panel performs through `render_template` before every preview.
"""

from __future__ import annotations

import json
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers.template import Template, is_template_string
import pytest
from pytest_homeassistant.typing import ClientSessionGenerator
import yaml

from .conftest import REPO_ROOT, AddStockDisplay
from .displays import BWR, BWRY, MONO
from .render_client import render

DEMO_DIR = REPO_ROOT / "src/ha-panel/demo"


def _typed(value: str) -> Any:
    """Coerce a variable the way the designer's preview does ("true" is True)."""
    return {"true": True, "false": False}.get(value.lower(), value)


def _prerender(hass: HomeAssistant, value: Any, variables: dict[str, Any]) -> Any:
    if isinstance(value, str):
        if is_template_string(value):
            return Template(value, hass).async_render(variables, strict=True)
        return value
    if isinstance(value, list):
        return [_prerender(hass, item, variables) for item in value]
    if isinstance(value, dict):
        return {key: _prerender(hass, item, variables) for key, item in value.items()}
    return value


@pytest.mark.usefixtures("companion", "config_dir")
@pytest.mark.parametrize("panel", [MONO, BWR, BWRY], ids=lambda p: p.name)
async def test_demo_renders(
    hass: HomeAssistant,
    add_stock_display: AddStockDisplay,
    hass_client: ClientSessionGenerator,
    panel,
) -> None:
    """Every element type, HA-only templates, no error at any geometry."""
    payload = yaml.safe_load((DEMO_DIR / "demo.yml").read_text())
    variables = {
        name: _typed(value)
        for name, value in json.loads((DEMO_DIR / "demo.json").read_text())[
            "variables"
        ].items()
    }
    display = await add_stock_display(panel)
    rendered = _prerender(hass, payload, variables)
    status, image = await render(
        await hass_client(), {"device_id": display.device_id, "payload": rendered}
    )
    assert status == 200, image
    assert image.size == (panel.width, panel.height)

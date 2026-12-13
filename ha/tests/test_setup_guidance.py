"""Every refusal about the stock integration ends with what the user does next."""

from __future__ import annotations

from homeassistant.core import HomeAssistant
from homeassistant.helpers.translation import async_get_translations
import pytest

DOMAIN = "odl_designer"
PLACEHOLDERS = {"problem": "PROBLEM-TEXT"}

# What each refusal must tell the user to do, in the user's words.
INSTALL_OPENDISPLAY = (
    'In the Marketplace (Settings > Marketplace), install "OpenDisplay"'
)
NEXT_STEPS = {
    "stock_builtin": [
        INSTALL_OPENDISPLAY,
        "confirm that it replaces the built-in",
        "Restart Home Assistant",
    ],
    "stock_missing": [INSTALL_OPENDISPLAY, "Restart Home Assistant"],
    "stock_too_old": [
        'In the Marketplace (Settings > Marketplace), update "OpenDisplay" to 4.0.0',
        "Restart Home Assistant",
    ],
    "stock_unusable": [
        "Restart Home Assistant",
        'reinstall "OpenDisplay" from the Marketplace',
    ],
    "stock_fork": [
        "Back up Home Assistant",
        "delete the folder custom_components/opendisplay",
        "Restart Home Assistant",
        "remove the fork's custom repository",
        'install "OpenDisplay"',
        "confirm that it replaces the built-in",
        "do not use Delete and uninstall",
        "docs/ha-companion.md",
    ],
    "stock_requirements": ["restart"],
}
SURFACES = ["config.abort", "exceptions", "issues"]


async def _text(hass: HomeAssistant, surface: str, key: str) -> str:
    category = surface.partition(".")[0]
    translations = await async_get_translations(hass, "en", category, [DOMAIN])
    prefix = f"component.{DOMAIN}.{surface}.{key}"
    text = translations.get(f"{prefix}.message") or translations.get(
        f"{prefix}.description"
    )
    if text is None:
        text = translations[prefix]
    return text.format_map(PLACEHOLDERS)


@pytest.mark.parametrize("surface", SURFACES)
@pytest.mark.parametrize("key", NEXT_STEPS)
async def test_every_stock_refusal_gives_next_steps(
    hass: HomeAssistant, surface: str, key: str
) -> None:
    """Abort, setup error and repair issue each carry the steps for their case."""
    text = " ".join((await _text(hass, surface, key)).split())
    missing = [step for step in NEXT_STEPS[key] if step.lower() not in text.lower()]
    assert not missing, f"{surface}.{key} lacks {missing}: {text}"


@pytest.mark.parametrize("surface", SURFACES)
@pytest.mark.parametrize("key", NEXT_STEPS)
async def test_refusals_call_the_store_the_marketplace(
    hass: HomeAssistant, surface: str, key: str
) -> None:
    """One word per concept: never HACS, never "store"."""
    text = await _text(hass, surface, key)
    assert "HACS" not in text
    assert "store" not in text.lower().replace("restore", "")

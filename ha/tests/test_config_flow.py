"""Activation: one entry, and a translated refusal without the stock integration."""

from __future__ import annotations

from homeassistant import config_entries, loader
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import issue_registry as ir
import pytest
from pytest_homeassistant.common import MockConfigEntry

DOMAIN = "odl_designer"


@pytest.fixture
async def only_builtin_opendisplay(hass: HomeAssistant) -> None:
    """Hide the custom `opendisplay`: Home Assistant's own, smaller one remains."""
    custom = await loader.async_get_custom_components(hass)
    hass.data[loader.DATA_CUSTOM_COMPONENTS] = {
        domain: integration
        for domain, integration in custom.items()
        if domain != "opendisplay"
    }
    hass.data[loader.DATA_INTEGRATIONS].pop("opendisplay", None)
    integration = await loader.async_get_integration(hass, "opendisplay")
    assert integration.is_built_in


async def test_user_flow_creates_the_single_entry(hass: HomeAssistant) -> None:
    """Confirming the form creates the entry; a second flow is refused."""
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": config_entries.SOURCE_USER}
    )
    assert result["type"] is FlowResultType.FORM
    result = await hass.config_entries.flow.async_configure(result["flow_id"], {})
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["title"] == "ODL Designer"

    again = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": config_entries.SOURCE_USER}
    )
    assert again["type"] is FlowResultType.ABORT
    assert again["reason"] == "single_instance_allowed"


@pytest.mark.usefixtures("only_builtin_opendisplay")
async def test_flow_aborts_without_the_custom_opendisplay(hass: HomeAssistant) -> None:
    """The built-in OpenDisplay has no drawcustom: the flow says what is missing."""
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": config_entries.SOURCE_USER}
    )
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "stock_missing"
    assert "built-in" in result["description_placeholders"]["problem"]


@pytest.mark.usefixtures("only_builtin_opendisplay")
async def test_setup_without_the_custom_opendisplay_fails_with_a_repair(
    hass: HomeAssistant,
) -> None:
    """An existing entry whose stock integration disappeared fails loudly and raises an issue."""
    entry = MockConfigEntry(domain=DOMAIN)
    entry.add_to_hass(hass)
    assert not await hass.config_entries.async_setup(entry.entry_id)
    assert entry.state is ConfigEntryState.SETUP_ERROR
    issue = ir.async_get(hass).async_get_issue(DOMAIN, "stock_missing")
    assert issue is not None
    assert issue.translation_key == "stock_missing"
    assert "odl-designer" not in hass.data.get("frontend_panels", {})

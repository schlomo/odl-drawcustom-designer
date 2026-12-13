"""Activation: one entry, and a translated refusal without the stock integration."""

from __future__ import annotations

import importlib
from pathlib import Path
import sys

from homeassistant import config_entries, loader
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import issue_registry as ir
import pytest
from pytest_homeassistant.common import MockConfigEntry

DOMAIN = "odl_designer"
NAME = "Visual Designer for OpenDisplay"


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


async def test_integration_is_named_for_what_it_does(hass: HomeAssistant) -> None:
    """Home Assistant lists the integration under the name that states its purpose."""
    integration = await loader.async_get_integration(hass, DOMAIN)
    assert integration.name == NAME


async def test_user_flow_creates_the_single_entry(hass: HomeAssistant) -> None:
    """Confirming the form creates the entry; a second flow is refused."""
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": config_entries.SOURCE_USER}
    )
    assert result["type"] is FlowResultType.FORM
    result = await hass.config_entries.flow.async_configure(result["flow_id"], {})
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["title"] == NAME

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
    assert result["reason"] == "stock_builtin"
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
    assert issue.translation_key == "stock_builtin"
    assert "odl-designer" not in hass.data.get("frontend_panels", {})


STOCK_LIBRARIES = ["odl_renderer", "opendisplay.models.config_json"]


@pytest.fixture(params=STOCK_LIBRARIES)
def stock_library_missing(
    request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch
) -> str:
    """Make one library the stock integration installs unimportable.

    The companion is imported afresh, as on a Home Assistant where only the
    built-in OpenDisplay (or no OpenDisplay at all) ever installed anything.
    """
    for name in [
        m for m in sys.modules if m.startswith("custom_components.odl_designer")
    ]:
        monkeypatch.delitem(sys.modules, name)
    monkeypatch.setitem(sys.modules, request.param, None)
    return request.param


@pytest.mark.usefixtures("only_builtin_opendisplay", "stock_library_missing")
async def test_flow_aborts_translated_when_stock_and_its_libraries_are_missing(
    hass: HomeAssistant,
) -> None:
    """Without stock's libraries the flow still loads and gives the translated abort."""
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": config_entries.SOURCE_USER}
    )
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "stock_builtin"
    assert "built-in" in result["description_placeholders"]["problem"]


@pytest.mark.usefixtures("only_builtin_opendisplay", "stock_library_missing")
async def test_setup_repairs_when_stock_and_its_libraries_are_missing(
    hass: HomeAssistant,
) -> None:
    """Setup without stock's libraries fails with the translated error and the repair."""
    entry = MockConfigEntry(domain=DOMAIN)
    entry.add_to_hass(hass)
    assert not await hass.config_entries.async_setup(entry.entry_id)
    assert entry.state is ConfigEntryState.SETUP_ERROR
    issue = ir.async_get(hass).async_get_issue(DOMAIN, "stock_missing")
    assert issue is not None
    assert issue.translation_key == "stock_builtin"
    assert "built-in" in issue.translation_placeholders["problem"]


async def test_flow_aborts_when_stock_is_present_but_its_library_is_not(
    hass: HomeAssistant, stock_library_missing: str
) -> None:
    """Stock found but its libraries not importable: say which one, do not crash."""
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": config_entries.SOURCE_USER}
    )
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "stock_unusable"
    assert stock_library_missing in result["description_placeholders"]["problem"]


async def test_setup_repairs_when_stock_is_present_but_its_library_is_not(
    hass: HomeAssistant, stock_library_missing: str
) -> None:
    """Same at setup: translated ConfigEntryError plus the repair, naming the library."""
    entry = MockConfigEntry(domain=DOMAIN)
    entry.add_to_hass(hass)
    assert not await hass.config_entries.async_setup(entry.entry_id)
    assert entry.state is ConfigEntryState.SETUP_ERROR
    issue = ir.async_get(hass).async_get_issue(DOMAIN, "stock_missing")
    assert issue is not None
    assert issue.translation_key == "stock_unusable"
    assert stock_library_missing in issue.translation_placeholders["problem"]
    assert "odl-designer" not in hass.data.get("frontend_panels", {})


async def test_removing_the_entry_removes_the_repair(hass: HomeAssistant) -> None:
    """A stale `stock_missing` issue goes away with the entry it belonged to."""
    entry = MockConfigEntry(domain=DOMAIN)
    entry.add_to_hass(hass)
    ir.async_create_issue(
        hass,
        DOMAIN,
        "stock_missing",
        is_fixable=False,
        severity=ir.IssueSeverity.ERROR,
        translation_key="stock_missing",
        translation_placeholders={"problem": "not installed"},
    )
    await hass.config_entries.async_remove(entry.entry_id)
    assert ir.async_get(hass).async_get_issue(DOMAIN, "stock_missing") is None


@pytest.fixture(params=["release build", "source install"])
async def designer_fork(
    hass: HomeAssistant,
    request: pytest.FixtureRequest,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """Make the installed `opendisplay` look like the designer fork."""
    integration = await loader.async_get_integration(hass, "opendisplay")
    if request.param == "release build":
        manifest = {
            **integration.manifest,
            "name": "OpenDisplay (fork: schlomo/OD_Home_Assistant_Integration)",
            "version": "4.0.0-designer-v2.42",
        }
        monkeypatch.setattr(integration, "manifest", manifest)
    else:
        (tmp_path / "designer").mkdir()
        monkeypatch.setattr(integration, "file_path", tmp_path)


@pytest.mark.usefixtures("designer_fork")
async def test_flow_names_the_designer_fork(hass: HomeAssistant) -> None:
    """The fork is not "too old": the user is pointed at the migration."""
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": config_entries.SOURCE_USER}
    )
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "stock_fork"


@pytest.mark.usefixtures("designer_fork")
async def test_setup_with_the_designer_fork_raises_the_fork_repair(
    hass: HomeAssistant,
) -> None:
    """Setup beside the fork fails with the fork's own translated repair."""
    entry = MockConfigEntry(domain=DOMAIN)
    entry.add_to_hass(hass)
    assert not await hass.config_entries.async_setup(entry.entry_id)
    issue = ir.async_get(hass).async_get_issue(DOMAIN, "stock_missing")
    assert issue is not None
    assert issue.translation_key == "stock_fork"


@pytest.fixture
async def stock_too_old(hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch) -> None:
    """Make the installed `opendisplay` report a version below 4.0.0."""
    integration = await loader.async_get_integration(hass, "opendisplay")
    monkeypatch.setattr(
        integration, "manifest", {**integration.manifest, "version": "3.9.0"}
    )


@pytest.mark.usefixtures("stock_too_old")
async def test_flow_names_a_stock_that_is_too_old(hass: HomeAssistant) -> None:
    """An old stock is neither "missing" nor the built-in one: it is updated."""
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": config_entries.SOURCE_USER}
    )
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "stock_too_old"
    assert "3.9.0" in result["description_placeholders"]["problem"]


@pytest.mark.usefixtures("stock_too_old")
async def test_setup_with_a_stock_that_is_too_old_raises_its_repair(
    hass: HomeAssistant,
) -> None:
    """Setup beside an old stock fails with the repair that says to update it."""
    entry = MockConfigEntry(domain=DOMAIN)
    entry.add_to_hass(hass)
    assert not await hass.config_entries.async_setup(entry.entry_id)
    issue = ir.async_get(hass).async_get_issue(DOMAIN, "stock_missing")
    assert issue is not None
    assert issue.translation_key == "stock_too_old"


async def test_flow_names_a_stock_that_is_not_installed_at_all(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """No `opendisplay` integration of any kind: the plain "install it" case."""

    async def not_found(hass: HomeAssistant, domain: str) -> None:
        raise loader.IntegrationNotFound(domain)

    for name in [
        m for m in sys.modules if m.startswith("custom_components.odl_designer")
    ]:
        monkeypatch.delitem(sys.modules, name)
    stock = importlib.import_module("custom_components.odl_designer.stock")
    monkeypatch.setattr(stock, "async_get_integration", not_found)
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": config_entries.SOURCE_USER}
    )
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "stock_missing"


async def test_a_failed_requirements_install_fails_until_a_restart(
    hass: HomeAssistant, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Offline at boot: a pip failure is final until HA restarts, and says so.

    Exercises HA's real requirements manager (pytest-homeassistant skips pip by
    default): it records the failure in `install_failure_history` and refuses
    every later attempt without running pip, so a setup retry could never
    succeed. The entry fails for good with a repair issue telling the user
    to restart once online; the second attempt proves pip is not re-run.
    """
    from homeassistant import requirements

    pip_runs: list[str] = []

    def offline_pip(req: str, _kwargs: object) -> bool:
        pip_runs.append(req)
        return False

    monkeypatch.setattr(hass.config, "skip_pip", False)
    monkeypatch.setattr(
        requirements.pkg_util,
        "is_installed",
        lambda req: not req.startswith("py-opendisplay"),
    )
    monkeypatch.setattr(requirements, "_install_with_retry", offline_pip)

    entry = MockConfigEntry(domain=DOMAIN)
    entry.add_to_hass(hass)
    assert not await hass.config_entries.async_setup(entry.entry_id)
    assert entry.state is ConfigEntryState.SETUP_ERROR
    assert "py-opendisplay" in (entry.reason or "")
    assert any(req.startswith("py-opendisplay") for req in pip_runs)
    issue = ir.async_get(hass).async_get_issue(DOMAIN, "stock_missing")
    assert issue is not None
    assert issue.translation_key == "stock_requirements"
    assert "py-opendisplay" in issue.translation_placeholders["problem"]

    runs_before = len(pip_runs)
    assert not await hass.config_entries.async_reload(entry.entry_id)
    assert entry.state is ConfigEntryState.SETUP_ERROR
    assert len(pip_runs) == runs_before


async def test_a_successful_setup_clears_a_stale_stock_issue(
    hass: HomeAssistant,
) -> None:
    """Once stock is usable, an issue left by an earlier failure goes away."""
    ir.async_create_issue(
        hass,
        DOMAIN,
        "stock_missing",
        is_fixable=False,
        severity=ir.IssueSeverity.ERROR,
        translation_key="stock_requirements",
        translation_placeholders={"problem": "offline"},
    )
    entry = MockConfigEntry(domain=DOMAIN)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    assert ir.async_get(hass).async_get_issue(DOMAIN, "stock_missing") is None

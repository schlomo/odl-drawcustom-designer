"""Fixtures: the ASSEMBLED companion and the pinned stock release, on a real Home Assistant.

The integrations are imported from `dist-ha/` (tools/assembleHaIntegration.ts)
and `.cache/ha-stock/<version>/` (tools/haStock.ts) -- the bytes that ship
and the bytes users install -- never from the source tree.
"""

from __future__ import annotations

from collections.abc import Awaitable, Iterator
from dataclasses import dataclass
from itertools import count
import os
from pathlib import Path
import re
import sys
from typing import Protocol

from homeassistant.config_entries import ConfigEntry, ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr
from packaging.version import Version
import pytest
from pytest_homeassistant.common import MockConfigEntry
from pytest_homeassistant.test_util.aiohttp import AiohttpClientMocker
from pytest_homeassistant.typing import RecorderInstanceContextManager

from .displays import Panel, cached_state, cached_state_4_0_0
from .simulated_display import SimulatedDisplays, simulated_displays

REPO_ROOT = Path(__file__).resolve().parents[2]
SOURCE = REPO_ROOT / "custom_components" / "odl_designer"
ASSEMBLED_ROOT = REPO_ROOT / "dist-ha"
ASSEMBLED = ASSEMBLED_ROOT / "custom_components" / "odl_designer"
# The pinned stock release, unless `npm run test:ha:latest` (tools/haStock.ts)
# asks for upstream's latest one it has just fetched.
STOCK_VERSION = (
    os.environ.get("HA_STOCK_VERSION")
    or re.search(
        r"version: '([^']+)'", (REPO_ROOT / "tools" / "haStock.ts").read_text()
    ).group(1)  # type: ignore[union-attr]
)
STOCK_ROOT = REPO_ROOT / ".cache" / "ha-stock" / STOCK_VERSION
STOCK = STOCK_ROOT / "custom_components" / "opendisplay"
# Stock 4.0.1 moved the cached device config from JSON to the config bytes and
# raised the entry's minor version to 2; it migrates older entries at setup.
STOCK_MIGRATES_CACHE = Version(STOCK_VERSION) >= Version("4.0.1")


def _assert_assembly_current() -> None:
    if not (ASSEMBLED / "frontend" / "build.json").is_file():
        pytest.exit(
            f"{ASSEMBLED} is not assembled: run `npm run build:ha`", returncode=2
        )
    for source in SOURCE.rglob("*"):
        if (
            source.is_dir()
            or "__pycache__" in source.parts
            or source.name in ("manifest.json", ".DS_Store")
        ):
            continue
        copy = ASSEMBLED / source.relative_to(SOURCE)
        if not copy.is_file() or copy.read_bytes() != source.read_bytes():
            pytest.exit(
                f"{copy} is stale against {source}: run `npm run build:ha`",
                returncode=2,
            )


def pytest_configure(config: pytest.Config) -> None:
    """Put the assembled companion and the pinned stock release on sys.path."""
    _assert_assembly_current()
    if not (STOCK / "manifest.json").is_file():
        pytest.exit(f"{STOCK} missing: run `npm run ha:stock`", returncode=2)
    for root in (STOCK_ROOT, ASSEMBLED_ROOT):
        sys.path.insert(0, str(root))


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(enable_custom_integrations: None) -> None:
    """Load integrations from custom_components."""


@pytest.fixture(autouse=True)
def mock_bluetooth(enable_bluetooth: None) -> None:
    """Stock depends on bluetooth_adapters: run the real stack, mocked adapters."""


@pytest.fixture
async def mock_recorder_before_hass(
    async_test_recorder: RecorderInstanceContextManager,
) -> None:
    """Stock depends on recorder; its db fixture must run before hass."""


@pytest.fixture(autouse=True)
def mock_recorder(recorder_mock: object) -> None:
    """Give every test an in-memory recorder."""


@dataclass(frozen=True)
class StockDisplay:
    """A loaded stock OpenDisplay entry and its device."""

    entry: ConfigEntry
    device_id: str
    panel: Panel


class AddStockDisplay(Protocol):
    """Set up a stock entry for a panel; `written_by_4_0_0` leaves it as 4.0.0 stored it."""

    def __call__(
        self, panel: Panel, *, written_by_4_0_0: bool = False
    ) -> Awaitable[StockDisplay]:
        """Return the loaded entry and its device."""


@pytest.fixture
def add_stock_display(hass: HomeAssistant) -> AddStockDisplay:
    """Set up a real stock OpenDisplay entry for a fabricated panel.

    The entry is stored the way the pinned stock release stores it, unless
    `written_by_4_0_0` asks for the entry stock 4.0.0 left behind.
    """
    serial = count(1)

    async def add(panel: Panel, *, written_by_4_0_0: bool = False) -> StockDisplay:
        address = f"AA:BB:CC:DD:EE:{next(serial):02X}"
        current = STOCK_MIGRATES_CACHE and not written_by_4_0_0
        entry = MockConfigEntry(
            domain="opendisplay",
            title=f"OpenDisplay {panel.name}",
            unique_id=address,
            minor_version=2 if current else 1,
            data={
                "cached_state": cached_state(panel)
                if current
                else cached_state_4_0_0(panel)
            },
            options={"sleep_mode": "on"},
        )
        entry.add_to_hass(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
        assert entry.state is ConfigEntryState.LOADED
        (device,) = dr.async_entries_for_config_entry(
            dr.async_get(hass), entry.entry_id
        )
        return StockDisplay(entry=entry, device_id=device.id, panel=panel)

    return add


@pytest.fixture
def displays_in_range(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker
) -> Iterator[SimulatedDisplays]:
    """Put simulated displays in range of the real stock integration (simulated_display.py).

    Stock's firmware update entity asks GitHub for releases: it gets no answer.
    """
    aioclient_mock.get(re.compile(r"https://api\.github\.com/.*"), status=404)
    with simulated_displays(hass) as displays:
        yield displays


@pytest.fixture
async def companion(hass: HomeAssistant) -> ConfigEntry:
    """Set up the Visual Designer for OpenDisplay companion entry."""
    entry = MockConfigEntry(
        domain="odl_designer", title="Visual Designer for OpenDisplay"
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.LOADED
    return entry


@pytest.fixture
def config_dir(hass: HomeAssistant, tmp_path: Path) -> Path:
    """Give hass a throwaway config dir whose www and media are the allowed directories."""
    for sub in ("www", "media"):
        (tmp_path / sub).mkdir()
    hass.config.config_dir = str(tmp_path)
    hass.config.allowlist_external_dirs = {
        str(tmp_path / "www"),
        str(tmp_path / "media"),
    }
    return tmp_path

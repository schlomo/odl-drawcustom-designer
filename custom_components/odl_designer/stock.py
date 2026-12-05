"""Everything the companion knows about the stock `opendisplay` integration.

The stock integration (github.com/OpenDisplay/Home_Assistant_Integration)
publishes no API for its displays, so the companion reads private state:
the device config the stock integration caches in its config entries. ALL
knowledge of that private layout lives in this module and nowhere else.
When the layout is not what this module expects it raises
`StockLayoutError` naming the entry and the missing piece -- it never
degrades to a guessed display. ha/tests/test_displays.py runs this
module against entries the real, pinned stock release set up.

Note the name clash: Home Assistant core ships its own, smaller
`opendisplay` integration (no `drawcustom`, no cached device config). The
companion needs the custom one, which overrides it.
"""

from __future__ import annotations

from typing import Any

from awesomeversion import AwesomeVersion
from homeassistant.config_entries import ConfigEntry, ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.device_registry import CONNECTION_BLUETOOTH
from homeassistant.loader import IntegrationNotFound, async_get_integration
from opendisplay import GlobalConfig
from opendisplay.models.config_json import config_from_json

STOCK_DOMAIN = "opendisplay"
STOCK_MIN_VERSION = AwesomeVersion("4.0.0")

_CACHED_STATE = "cached_state"
_CONFIG = "config"


class StockLayoutError(HomeAssistantError):
    """The stock integration's private state is not laid out as expected."""


class DisplayNotAvailable(HomeAssistantError):
    """A device id does not name a loaded stock display."""


async def async_stock_problem(hass: HomeAssistant) -> str | None:
    """Return why the installed stock integration is unusable, or None if it is fine."""
    try:
        integration = await async_get_integration(hass, STOCK_DOMAIN)
    except IntegrationNotFound:
        return "not installed"
    if integration.is_built_in:
        return "only the built-in Home Assistant OpenDisplay integration is installed"
    if integration.version is None or integration.version < STOCK_MIN_VERSION:
        return f"version {integration.version} is older than {STOCK_MIN_VERSION}"
    return None


def loaded_entries(hass: HomeAssistant) -> list[ConfigEntry]:
    """Return the stock config entries that are set up."""
    return hass.config_entries.async_loaded_entries(STOCK_DOMAIN)


def display_config(entry: ConfigEntry) -> GlobalConfig:
    """Return the device config the stock integration cached for `entry`."""
    cached: Any = entry.data.get(_CACHED_STATE)
    if not isinstance(cached, dict) or _CONFIG not in cached:
        raise StockLayoutError(
            f"OpenDisplay entry '{entry.title}' has no data['{_CACHED_STATE}']"
            f"['{_CONFIG}']; the installed opendisplay integration stores its "
            "device config differently than this ODL Designer version expects"
        )
    try:
        config = config_from_json(cached[_CONFIG])
    except (KeyError, TypeError, ValueError) as err:
        raise StockLayoutError(
            f"OpenDisplay entry '{entry.title}' has a cached device config "
            f"py-opendisplay cannot parse: {err!r}"
        ) from err
    if not config.displays:
        raise StockLayoutError(f"OpenDisplay entry '{entry.title}' has no display")
    return config


def device_for_entry(hass: HomeAssistant, entry: ConfigEntry) -> dr.DeviceEntry:
    """Return the device registry entry the stock integration made for `entry`."""
    address = entry.unique_id
    registry = dr.async_get(hass)
    for device in dr.async_entries_for_config_entry(registry, entry.entry_id):
        if (CONNECTION_BLUETOOTH, address) in device.connections:
            return device
    raise StockLayoutError(
        f"OpenDisplay entry '{entry.title}' has no device with Bluetooth "
        f"connection {address}"
    )


def entry_for_device(hass: HomeAssistant, device_id: str) -> ConfigEntry:
    """Return the loaded stock entry behind a device id, as `drawcustom` resolves it."""
    device = dr.async_get(hass).async_get(device_id)
    if device is None:
        raise DisplayNotAvailable(f"unknown device_id: {device_id}")
    address = next(
        (value for kind, value in device.connections if kind == CONNECTION_BLUETOOTH),
        None,
    )
    entry = (
        hass.config_entries.async_entry_for_domain_unique_id(STOCK_DOMAIN, address)
        if address
        else None
    )
    if entry is None or entry.state is not ConfigEntryState.LOADED:
        raise DisplayNotAvailable(
            f"device {device_id} is not a loaded OpenDisplay display"
        )
    return entry

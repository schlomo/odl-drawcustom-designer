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

from collections.abc import Callable, Mapping
from dataclasses import dataclass
import importlib
from typing import TYPE_CHECKING, Any

from awesomeversion import AwesomeVersion
from homeassistant.config_entries import ConfigEntry, ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr, issue_registry as ir
from homeassistant.helpers.device_registry import CONNECTION_BLUETOOTH
from homeassistant.loader import (
    Integration,
    IntegrationNotFound,
    async_get_integration,
)
from homeassistant.requirements import (
    RequirementsNotFound,
    async_get_integration_with_requirements,
)

if TYPE_CHECKING:
    from opendisplay import GlobalConfig

STOCK_DOMAIN = "opendisplay"
STOCK_MIN_VERSION = AwesomeVersion("4.0.0")
# Libraries the companion imports that only stock's requirements install.
# Nothing in this module or in the package `__init__` imports them at module
# level: the stock check must be able to run, and to say what is wrong, on
# a Home Assistant where they are absent.
STOCK_LIBRARIES = (
    "opendisplay",
    "opendisplay.models.config_json",
    "opendisplay.protocol",
    "odl_renderer",
)

_CACHED_STATE = "cached_state"


class StockLayoutError(HomeAssistantError):
    """The stock integration's private state is not laid out as expected."""


class DisplayNotAvailable(HomeAssistantError):
    """A device id does not name a loaded stock display."""


@dataclass(frozen=True)
class StockProblem:
    """Why the companion cannot work: a translation key and its `problem` text.

    Every translation key names its own next steps in strings.json
    (ha/tests/test_setup_guidance.py): a refusal without them is a bug.
    """

    translation_key: str
    problem: str


def _is_fork(integration: Integration) -> bool:
    """Recognise the designer fork, which installs under the stock domain.

    Its release builds stamp `(fork: owner/repo)` into the manifest name;
    every build of it, source installs included, carries a `designer/`
    package that stock does not have. Its versions (`4.0.0-designer-v2.42`)
    sort below 4.0.0, so without this the user would read "too old".
    """
    return "(fork:" in integration.name or (integration.file_path / "designer").is_dir()


async def async_stock_problem(hass: HomeAssistant) -> StockProblem | None:
    """Return why the stock integration is unusable, or None once it is usable.

    "Usable" includes its libraries: they are installed through stock's own
    requirements (never the built-in integration's) and then imported, so
    everything the companion imports afterwards is known to load.
    """
    try:
        integration = await async_get_integration(hass, STOCK_DOMAIN)
    except IntegrationNotFound:
        return StockProblem("stock_missing", "not installed")
    if integration.is_built_in:
        return StockProblem(
            "stock_builtin",
            "only the built-in Home Assistant OpenDisplay integration is installed",
        )
    if await hass.async_add_executor_job(_is_fork, integration):
        return StockProblem("stock_fork", f"{integration.name} {integration.version}")
    if integration.version is None or integration.version < STOCK_MIN_VERSION:
        return StockProblem(
            "stock_too_old",
            f"version {integration.version} is older than {STOCK_MIN_VERSION}",
        )
    try:
        await async_get_integration_with_requirements(hass, STOCK_DOMAIN)
    except RequirementsNotFound as err:
        # HA remembers a failed pip install (`install_failure_history`) and
        # refuses later attempts without running pip until a restart, so a
        # setup retry could never succeed: say so instead.
        return StockProblem(
            "stock_requirements", f"its requirements could not be installed: {err}"
        )
    for name in STOCK_LIBRARIES:
        try:
            await hass.async_add_import_executor_job(importlib.import_module, name)
        except ImportError as err:
            return StockProblem(
                "stock_unusable", f"its library {name} cannot be imported: {err}"
            )
    return None


def entries(hass: HomeAssistant) -> list[ConfigEntry]:
    """Return the stock config entry of every display, set up or not.

    A discovery the user ignored is an entry too, but no display; an entry the
    user disabled is a display they took out of use on purpose.
    """
    return hass.config_entries.async_entries(
        STOCK_DOMAIN, include_ignore=False, include_disabled=False
    )


def not_set_up_reason(entry: ConfigEntry) -> str | None:
    """Return why the display of `entry` cannot be sent to now; None when it is set up.

    Full sentences: the panel shows them as they are.

    Stock sets a display up by talking to it. After a firmware update or a
    repair it reloads the entry, and a display that is restarting, redrawing
    or asleep does not answer: Home Assistant then keeps the entry in setup
    retry until it does, and `opendisplay.drawcustom` refuses it meanwhile.
    """
    if entry.state is ConfigEntryState.LOADED:
        return None
    detail = f" ({entry.reason})" if entry.reason else ""
    if entry.state is ConfigEntryState.SETUP_RETRY:
        return (
            "OpenDisplay is waiting for the display to answer and retries by "
            f"itself{detail}. This is usual after a firmware update or a repair "
            "and while a battery display sleeps; it is available here as soon as "
            "OpenDisplay has set it up."
        )
    if entry.state is ConfigEntryState.SETUP_IN_PROGRESS:
        return (
            "OpenDisplay is setting it up; it is available here as soon as that is "
            "done."
        )
    return (
        f"OpenDisplay has not set it up (state: {entry.state.value}){detail}; "
        "see Settings > Devices & services > OpenDisplay."
    )


# The repair issues stock refuses to send for (stock's services.py asks for
# exactly these two, by id): a firmware 3 display without drive data for its
# panel, and a display that lost its settings.
_BLOCKING_ISSUE_PREFIXES = ("needs_migration_", "settings_lost_")


def send_is_blocked_by_repair(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Return whether stock refuses to send to the display of `entry` until a repair is done.

    Stock asks whether the issue exists, so one the user ignored still blocks.
    Its other repair issues (a new key, a move over USB) do not stop a send.
    """
    issues = ir.async_get(hass)
    return any(
        issues.async_get_issue(STOCK_DOMAIN, f"{prefix}{entry.entry_id}") is not None
        for prefix in _BLOCKING_ISSUE_PREFIXES
    )


def is_stock_issue_event(data: Mapping[str, Any]) -> bool:
    """Return whether an issue registry event concerns a stock repair issue."""
    return data.get("domain") == STOCK_DOMAIN


def _config_from_tlv(cached: str) -> GlobalConfig:
    from opendisplay.protocol import parse_config_response

    return parse_config_response(bytes.fromhex(cached), require_display=False)


def _config_from_json(cached: dict[str, Any]) -> GlobalConfig:
    from opendisplay.models.config_json import config_from_json

    return config_from_json(cached)


# Where stock keeps the device config in `cached_state`, newest layout first.
# Stock migrates an entry's cache when it sets the entry up, so an entry holds
# exactly one of them.
_CONFIG_LAYOUTS: tuple[tuple[str, Callable[[Any], GlobalConfig]], ...] = (
    # Stock 4.0.1 and later: the config bytes as the device sends them, hex.
    ("config_tlv", _config_from_tlv),
    # Stock 4.0.0: py-opendisplay's config JSON.
    ("config", _config_from_json),
)


def display_config(entry: ConfigEntry) -> GlobalConfig:
    """Return the device config the stock integration cached for `entry`."""
    cached: Any = entry.data.get(_CACHED_STATE)
    layout = next(
        (
            (key, parse)
            for key, parse in _CONFIG_LAYOUTS
            if isinstance(cached, dict) and key in cached
        ),
        None,
    )
    if layout is None:
        keys = " or ".join(f"['{key}']" for key, _ in _CONFIG_LAYOUTS)
        raise StockLayoutError(
            f"OpenDisplay entry '{entry.title}' has no data['{_CACHED_STATE}']"
            f"{keys}; the installed opendisplay integration stores its "
            "device config differently than this Visual Designer for OpenDisplay version expects"
        )
    key, parse = layout
    # Function-level: see STOCK_LIBRARIES. Imported by async_stock_problem first.
    from opendisplay import OpenDisplayError

    try:
        config = parse(cached[key])
    except (KeyError, TypeError, ValueError, OpenDisplayError) as err:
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


def is_stock_device_event(hass: HomeAssistant, data: Mapping[str, Any]) -> bool:
    """Return whether a device registry event concerns a stock entry's device.

    Checks the device's config entries now, before a removal (`device`) and
    before an update moved it (`changes`).
    """
    stock_ids = {
        entry.entry_id for entry in hass.config_entries.async_entries(STOCK_DOMAIN)
    }
    if not stock_ids:
        return False
    entries: set[str] = set()
    if (device := dr.async_get(hass).async_get(data["device_id"])) is not None:
        entries |= device.config_entries
    entries.update(data.get("device", {}).get("config_entries", ()))
    entries.update(data.get("changes", {}).get("config_entries", ()))
    return not stock_ids.isdisjoint(entries)


def entry_for_device(hass: HomeAssistant, device_id: str) -> ConfigEntry:
    """Return the loaded stock entry behind a device id, as `drawcustom` resolves it.

    What it raises is shown to the user as it is, so it names no device id.
    """
    device = dr.async_get(hass).async_get(device_id)
    if device is None:
        raise DisplayNotAvailable("Home Assistant does not know this display")
    address = next(
        (value for kind, value in device.connections if kind == CONNECTION_BLUETOOTH),
        None,
    )
    entry = (
        hass.config_entries.async_entry_for_domain_unique_id(STOCK_DOMAIN, address)
        if address
        else None
    )
    if entry is None:
        raise DisplayNotAvailable(
            f"'{_device_name(device)}' is not an OpenDisplay display"
        )
    if entry.state is not ConfigEntryState.LOADED:
        raise DisplayNotAvailable(
            f"OpenDisplay has not set up '{_device_name(device)}'"
        )
    return entry


def _device_name(device: dr.DeviceEntry) -> str:
    return device.name_by_user or device.name or "this device"

"""A simulated OpenDisplay display that the real stock integration talks to.

It answers on the wire: py-opendisplay's link (`BLEConnection`) is replaced by
`SimulatedDisplay`, and everything above it is real -- py-opendisplay's
`connect()`, its parsers and its migration planner, and the stock
integration's setup, cache, repair flow and `drawcustom`. So a stock config
entry in these tests holds what stock itself wrote after talking to a display,
never a `cached_state` this repository made up.

What it simulates is small and loud: the firmware version, READ_IDENT, reading
and writing the config. Any other command fails the test by name.

What it is NOT: firmware. Its one piece of behaviour, "a firmware 3 display
whose config has no drive data reports NEEDS_MIGRATION", restates
py-opendisplay's own rule (`models/profile.py`, `_needs_migration`); a real
display may decide differently. The firmware update itself is not simulated
either: `run_firmware` stands for its result.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Iterator
import contextlib
from dataclasses import dataclass, field
import struct
from typing import Any
from unittest.mock import patch

from homeassistant.core import HomeAssistant
from opendisplay import GlobalConfig
from opendisplay.exceptions import BLEConnectionError, OpenDisplayTimeoutError
from opendisplay.models.ident import (
    IDENT_FLAG_CONFIG_DRIVEN,
    IDENT_FLAG_NEEDS_MIGRATION,
    FirmwareTarget,
)
from opendisplay.protocol import (
    CommandCode,
    parse_config_response,
    serialize_config,
)
from pytest_homeassistant.components.bluetooth import (
    generate_advertisement_data,
    generate_ble_device,
    inject_advertisement,
)

_CHUNK = 200
_SHA = b"simulated"
_MAX_CONFIG = 4096
_MAX_SEQUENCE_STEPS = 512


# "bluetooth" matcher in stock's manifest.json.
OPENDISPLAY_MANUFACTURER_ID = 9286
ADVERTISEMENT_V1_LENGTH = 14


@dataclass
class SimulatedDisplay:
    """One display: its firmware, the config it stores, and its side of the link."""

    address: str
    name: str
    firmware: tuple[int, int, int]
    stored: bytes | None
    target: FirmwareTarget = FirmwareTarget.EFR32BG22
    # False while it restarts, redraws its panel or sleeps: connecting fails.
    answers: bool = True
    # Stop answering once the link closes after a config write, as a panel
    # does while it redraws; the test says when the redraw is over.
    redraws_after_config_write: bool = False
    _config_written: bool = False
    max_frame: int = 244
    supports_write_without_response: bool = True
    is_connected: bool = False
    _replies: asyncio.Queue[bytes] = field(default_factory=asyncio.Queue)
    _incoming: bytearray = field(default_factory=bytearray)
    _incoming_size: int = 0

    @property
    def device_name(self) -> str:
        """The advertised name."""
        return self.name

    @property
    def config(self) -> GlobalConfig | None:
        """The stored config, as py-opendisplay reads it."""
        if self.stored is None:
            return None
        return parse_config_response(self.stored, require_display=False)

    def run_firmware(self, major: int, minor: int, patch_level: int) -> None:
        """Stand for a finished firmware update: the config is kept as it was."""
        self.firmware = (major, minor, patch_level)

    async def connect(self) -> None:
        """Open the link."""
        if not self.answers:
            raise BLEConnectionError(f"{self.name} does not answer")
        self.is_connected = True

    async def disconnect(self) -> None:
        """Close the link."""
        self.is_connected = False
        if self._config_written and self.redraws_after_config_write:
            self.answers = False
        self._config_written = False

    async def clear_cache(self) -> bool:
        """There is no GATT cache."""
        return False

    def drain_notifications(self) -> int:
        """Drop what was not read."""
        dropped = self._replies.qsize()
        while not self._replies.empty():
            self._replies.get_nowait()
        return dropped

    async def read_response(self, timeout: float = 5.0) -> bytes:  # noqa: ASYNC109
        """Return the next reply, or time out as a silent display does."""
        if self._replies.empty():
            raise OpenDisplayTimeoutError(f"{self.name} sent nothing")
        return self._replies.get_nowait()

    async def write_command(
        self, data: bytes, response: bool = True, drain_stale: bool = True
    ) -> None:
        """Answer one command."""
        code, payload = int.from_bytes(data[:2], "big"), data[2:]
        echo = data[:2]
        match code:
            case CommandCode.READ_FW_VERSION:
                major, minor, patch_level = self.firmware
                self._reply(
                    echo
                    + bytes([major, minor, len(_SHA)])
                    + _SHA
                    + bytes([patch_level])
                )
            case CommandCode.READ_IDENT:
                self._reply(echo + self._ident())
            case CommandCode.READ_CONFIG:
                self._send_config(echo)
            case CommandCode.WRITE_CONFIG:
                self._incoming.clear()
                if len(payload) > _CHUNK:
                    self._incoming_size = int.from_bytes(payload[:2], "little")
                    self._incoming += payload[2:]
                else:
                    self._incoming_size = len(payload)
                    self._incoming += payload
                self._store_when_complete()
                self._reply(echo)
            case CommandCode.WRITE_CONFIG_CHUNK:
                self._incoming += payload
                self._store_when_complete()
                self._reply(echo)
            case _:
                raise NotImplementedError(
                    f"the simulated display does not answer command 0x{code:04x}"
                )

    def _reply(self, frame: bytes) -> None:
        self._replies.put_nowait(frame)

    def _store_when_complete(self) -> None:
        if len(self._incoming) >= self._incoming_size:
            self.stored = bytes(self._incoming[: self._incoming_size])
            self._config_written = True

    def _send_config(self, echo: bytes) -> None:
        if self.stored is None:
            self._reply(bytes([0xFF, CommandCode.READ_CONFIG & 0xFF, 0, 0]))
            return
        chunks = [
            self.stored[at : at + _CHUNK] for at in range(0, len(self.stored), _CHUNK)
        ]
        self._reply(
            echo + struct.pack("<HH", 0, len(self.stored)) + chunks[0],
        )
        for number, chunk in enumerate(chunks[1:], start=1):
            self._reply(echo + struct.pack("<H", number) + chunk)

    def _ident(self) -> bytes:
        config = self.config
        displays = config.displays if config is not None else []
        needs_migration = bool(
            config is not None
            and displays
            and not config.display_modes
            and not config.display_controllers
        )
        flags = IDENT_FLAG_CONFIG_DRIVEN | (
            IDENT_FLAG_NEEDS_MIGRATION if needs_migration else 0
        )
        records = b"".join(
            struct.pack(
                "<HHHB",
                display.panel_ic_type,
                display.pixel_width,
                display.pixel_height,
                display.color_scheme,
            )
            for display in displays
        )
        return (
            bytes([9, self.target, len(displays)])
            + records
            + struct.pack("<BHHB", flags, _MAX_CONFIG, _MAX_SEQUENCE_STEPS, 0x03)
        )


class SimulatedDisplays:
    """The displays in radio range of the test's Home Assistant."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Start with no display."""
        self._hass = hass
        self._displays: dict[str, SimulatedDisplay] = {}

    def add(
        self, name: str, config: GlobalConfig, firmware: tuple[int, int, int]
    ) -> SimulatedDisplay:
        """Put a display in range and let Home Assistant hear it."""
        address = f"AA:BB:CC:DD:FF:{len(self._displays) + 1:02X}"
        display = SimulatedDisplay(
            address=address,
            name=name,
            firmware=firmware,
            stored=serialize_config(config),
        )
        self._displays[address] = display
        self.advertise(display)
        return display

    def advertise(self, display: SimulatedDisplay, *, discovered: bool = False) -> None:
        """Let Home Assistant hear `display` (it is connectable from then on).

        `discovered` makes it an advertisement Home Assistant's Bluetooth
        discovery hands to stock (stock's manufacturer id, a name and payload
        stock accepts), as when a display is heard again after it was gone.
        Home Assistant does that once per address until the address was
        unavailable, so `add` advertises without.
        """
        name = (
            f"OD{display.address.replace(':', '')[-6:]}" if discovered else display.name
        )
        manufacturer_data = (
            {OPENDISPLAY_MANUFACTURER_ID: bytes(ADVERTISEMENT_V1_LENGTH)}
            if discovered
            else {}
        )
        inject_advertisement(
            self._hass,
            generate_ble_device(address=display.address, name=name, details={}),
            generate_advertisement_data(
                local_name=name, manufacturer_data=manufacturer_data
            ),
        )

    def link(self, address: str, *_args: Any, **_kwargs: Any) -> SimulatedDisplay:
        """Stand in for py-opendisplay's `BLEConnection(address, ...)`."""
        return self._displays[address]


@contextlib.contextmanager
def simulated_displays(hass: HomeAssistant) -> Iterator[SimulatedDisplays]:
    """Replace py-opendisplay's Bluetooth link, and nothing above it."""
    displays = SimulatedDisplays(hass)
    link: Callable[..., SimulatedDisplay] = displays.link
    with patch("opendisplay.device.facade.BLEConnection", link):
        yield displays

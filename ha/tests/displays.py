"""Fabricated OpenDisplay devices: real py-opendisplay configs, no Bluetooth.

A stock entry whose `cached_state` describes a deep-sleeping device is set
up by the stock integration from that cache without any connection attempt
(its own sleepy-device path) -- so these are real, LOADED stock entries.
"""

from __future__ import annotations

from dataclasses import dataclass

from opendisplay import (
    BoardManufacturer,
    ColorScheme,
    DisplayConfig,
    GlobalConfig,
    ManufacturerData,
    PowerOption,
    SystemConfig,
)
from opendisplay.models.config_json import config_to_json
from opendisplay.models.enums import PowerMode
from opendisplay.protocol import serialize_config


@dataclass(frozen=True)
class Panel:
    """One fabricated panel geometry."""

    name: str
    width: int
    height: int
    color_scheme: ColorScheme
    rotation: int = 0
    # py-opendisplay's panel id; 0 is no panel its drive data is known for.
    panel_ic_type: int = 0


MONO = Panel("Small Mono", 200, 200, ColorScheme.MONO)
BWR = Panel("Medium BWR", 296, 128, ColorScheme.BWR)
BWRY = Panel("Large BWRY", 800, 480, ColorScheme.BWRY)
PANELS = (MONO, BWR, BWRY)

_ROTATION_CODES = {0: 0, 90: 1, 180: 2, 270: 3}


def device_config(panel: Panel) -> GlobalConfig:
    """Return a syntactically real, deep-sleeping device config for `panel`."""
    return GlobalConfig(
        system=SystemConfig(
            ic_type=0,
            communication_modes=0,
            device_flags=0,
            pwr_pin=0xFF,
            reserved=b"\x00" * 15,
        ),
        manufacturer=ManufacturerData(
            manufacturer_id=BoardManufacturer.SEEED,
            board_type=0,
            board_revision=0,
            reserved=b"\x00" * 6,
        ),
        power=PowerOption(
            power_mode=PowerMode.BATTERY,
            battery_capacity_mah=(2000).to_bytes(3, "little"),
            sleep_timeout_ms=10_000,
            tx_power=0,
            sleep_flags=0,
            battery_sense_pin=0xFF,
            battery_sense_enable_pin=0xFF,
            battery_sense_flags=0,
            capacity_estimator=0,
            voltage_scaling_factor=0,
            deep_sleep_current_ua=0,
            deep_sleep_time_seconds=900,
            charge_enable_pin=0xFF,
            charge_state_pin=0xFF,
            charger_flags=0,
            min_wake_time_seconds=0,
            screen_timeout_seconds=0,
            reserved=b"\x00" * 4,
        ),
        displays=[
            DisplayConfig(
                instance_number=0,
                display_technology=0,
                panel_ic_type=panel.panel_ic_type,
                pixel_width=panel.width,
                pixel_height=panel.height,
                active_width_mm=0,
                active_height_mm=0,
                tag_type=0,
                rotation=_ROTATION_CODES[panel.rotation],
                reset_pin=0xFF,
                busy_pin=0xFF,
                dc_pin=0xFF,
                cs_pin=0xFF,
                data_pin=0,
                partial_update_support=0,
                color_scheme=panel.color_scheme.value,
                transmission_modes=0x01,
                clk_pin=0,
                reserved_pins=b"\x00" * 7,
                full_update_mC=0,
                reserved=b"\x00" * 13,
            )
        ],
    )


def _cached_state(config: dict) -> dict:
    return {
        **config,
        "firmware": {"major": 1, "minor": 0, "patch": 0, "sha": "test"},
        "is_flex": False,
        "landing_url": None,
        "board": None,
        "firmware_update_offered": False,
        "cached_at": 0,
    }


def cached_state(panel: Panel) -> dict:
    """Return the `cached_state` stock 4.0.1 and later persist for `panel`."""
    return _cached_state({"config_tlv": serialize_config(device_config(panel)).hex()})


def cached_state_4_0_0(panel: Panel) -> dict:
    """Return the `cached_state` stock 4.0.0 persisted for `panel`."""
    return _cached_state({"config": config_to_json(device_config(panel))})

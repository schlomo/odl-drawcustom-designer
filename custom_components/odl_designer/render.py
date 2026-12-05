"""The companion's own preview render: a drawcustom payload in, PNG bytes out.

"Designer play never impacts a live display": this renders with
py-opendisplay + odl-renderer directly and never calls into the stock
integration -- no `drawcustom` dry run (which overwrites the display's
image entity), no dispatch, no BLE. For a real display it reproduces what
`opendisplay.drawcustom` computes before upload: the canvas is generated at
the surface the payload is authored for, then `prepare_image` dithers it with
the send path's defaults (const.py, pinned by ha/tests/test_send_parity.py) onto
the device's own pixel grid -- ha/tests/test_rotation_parity.py compares the
result pixel for pixel with stock's own prepared frame.

Sources are held to Home Assistant's allowlists (the semantics of the stock
integration's open PR #149): an http(s) image must be in
`allowlist_external_urls`, a file in an allowed directory
(`hass.config.is_allowed_path`: www, media, `allowlist_external_dirs`).
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from enum import Enum
import functools
import io
import logging
import os
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from odl_renderer import SourceNotAllowedError, generate_image
from opendisplay import (
    BoardManufacturer,
    ColorScheme,
    DeviceCapabilities,
    DisplayConfig,
    DitherMode,
    FitMode,
    GlobalConfig,
    ManufacturerData,
    PowerOption,
    Rotation,
    SystemConfig,
    prepare_image,
)
from opendisplay.models.enums import PowerMode
from PIL import Image as PILImage
import voluptuous as vol

from .access import NON_ADMIN_REFUSAL, may_fetch_url, may_read_file
from .capabilities import base_rotation_of, color_scheme_of
from .const import (
    FONT_SUBDIRS,
    SEND_DEFAULT_BACKGROUND,
    SEND_DEFAULT_DITHER,
    SEND_DEFAULT_MEASURED_PALETTE,
    SEND_DEFAULT_REFINE_DITHERING,
    SEND_DEFAULT_TONE,
    SYSTEM_FONT_DIR,
)
from .local_paths import expand_payload_images

_LOGGER = logging.getLogger(__name__)

# A preview runs on every debounced edit; nothing legitimate is this large.
MAX_ELEMENTS = 1000


def names_only(enum_class: type[Enum]) -> Callable[[Any], Enum]:
    """Accept an enum member by lower-case name only, like `drawcustom` since 4.0."""
    members = {member.name.lower(): member for member in enum_class}

    def validate(value: Any) -> Enum:
        if not isinstance(value, str) or (member := members.get(value)) is None:
            raise vol.Invalid(
                f"invalid value: {value!r} (expected one of {', '.join(members)})"
            )
        return member

    return validate


_ROTATE = vol.All(vol.Coerce(int), vol.In([0, 90, 180, 270]))

_DISPLAY_SCHEMA = vol.Schema(
    {
        vol.Required("width"): vol.All(vol.Coerce(int), vol.Range(min=1, max=4096)),
        vol.Required("height"): vol.All(vol.Coerce(int), vol.Range(min=1, max=4096)),
        vol.Optional("color_scheme", default=ColorScheme.MONO.value): vol.All(
            vol.Coerce(int), vol.In([scheme.value for scheme in ColorScheme])
        ),
    }
)

RENDER_REQUEST_SCHEMA = vol.Schema(
    vol.All(
        {
            vol.Exclusive("device_id", "target"): str,
            vol.Exclusive("display", "target"): _DISPLAY_SCHEMA,
            vol.Required("payload"): vol.All(list, vol.Length(max=MAX_ELEMENTS)),
            vol.Optional("background", default=SEND_DEFAULT_BACKGROUND): str,
            vol.Optional("dither", default=SEND_DEFAULT_DITHER): names_only(DitherMode),
            vol.Optional("rotate", default=0): _ROTATE,
        },
        vol.Any(
            vol.Schema({vol.Required("device_id"): object}, extra=vol.ALLOW_EXTRA),
            vol.Schema({vol.Required("display"): object}, extra=vol.ALLOW_EXTRA),
            msg="exactly one of device_id or display is required",
        ),
    )
)


class RenderError(Exception):
    """A payload the renderer refused; the message is safe to show the user."""


@dataclass(frozen=True)
class RenderJob:
    """One validated preview request, resolved to a device config."""

    config: GlobalConfig
    payload: list[Any]
    background: str
    dither: DitherMode
    rotate: int
    # A real display is prepared device-facing (its own pixel grid, `rotate`
    # composed onto its base rotation); the Virtual display has no device and
    # is prepared on the logical surface.
    device_facing: bool
    # Whose request this is: decides which sources it may read (access.py).
    is_admin: bool


def virtual_config(width: int, height: int, color_scheme: int) -> GlobalConfig:
    """Build a device-less config: only displays[0]'s geometry and scheme are read."""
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
            battery_capacity_mah=(0).to_bytes(3, "little"),
            sleep_timeout_ms=0,
            tx_power=0,
            sleep_flags=0,
            battery_sense_pin=0xFF,
            battery_sense_enable_pin=0xFF,
            battery_sense_flags=0,
            capacity_estimator=0,
            voltage_scaling_factor=0,
            deep_sleep_current_ua=0,
            deep_sleep_time_seconds=0,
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
                panel_ic_type=0,
                pixel_width=width,
                pixel_height=height,
                active_width_mm=0,
                active_height_mm=0,
                tag_type=0,
                rotation=0,
                reset_pin=0xFF,
                busy_pin=0xFF,
                dc_pin=0xFF,
                cs_pin=0xFF,
                data_pin=0,
                partial_update_support=0,
                color_scheme=color_scheme,
                transmission_modes=0x01,
                clk_pin=0,
                reserved_pins=b"\x00" * 7,
                full_update_mC=0,
                reserved=b"\x00" * 13,
            )
        ],
    )


def font_search_dirs(hass: HomeAssistant) -> list[str]:
    """Return the stock integration's font directories that exist (blocking)."""
    candidates = [hass.config.path(sub) for sub in FONT_SUBDIRS] + [SYSTEM_FONT_DIR]
    return [path for path in candidates if os.path.isdir(path)]


def source_guard(hass: HomeAssistant, *, is_admin: bool) -> Callable[[str, str], bool]:
    """Return the renderer's source policy for one user (access.py)."""

    def allow_source(kind: str, source: str) -> bool:
        if kind == "url":
            return may_fetch_url(hass, source, is_admin=is_admin)
        # Resolves symlinks (disk access); odl-renderer calls file checks
        # from its drawing thread, never the event loop.
        return may_read_file(hass, source, is_admin=is_admin)

    return allow_source


class _HistoryProvider:
    """Recorder history for `plot` elements (odl-renderer's DataProvider shape)."""

    def __init__(self, hass: HomeAssistant) -> None:
        self._hass = hass

    async def get_history(
        self, entity_ids: list[str], start: Any, end: Any
    ) -> dict[str, list[dict]]:
        """Return significant states per entity, first one as a plain dict."""
        from homeassistant.components.recorder import get_instance
        from homeassistant.components.recorder.history import (
            get_significant_states,
        )

        raw = await get_instance(self._hass).async_add_executor_job(
            functools.partial(
                get_significant_states,
                self._hass,
                start,
                end,
                entity_ids,
                significant_changes_only=False,
                minimal_response=True,
                no_attributes=False,
            )
        )
        result: dict[str, list[dict]] = {}
        for entity_id, states in raw.items():
            if not states:
                result[entity_id] = []
                continue
            first = states[0]
            result[entity_id] = [
                {"state": first.state, "last_changed": str(first.last_changed)},
                *states[1:],
            ]
        return result


def _prepare(job: RenderJob, img: PILImage.Image) -> bytes:
    """Dither onto the target grid and encode PNG (CPU-bound, executor)."""
    common = {
        "dither_mode": job.dither,
        "compress": False,
        "tone": SEND_DEFAULT_TONE,
        "fit": FitMode.CONTAIN,
        "use_measured_palettes": SEND_DEFAULT_MEASURED_PALETTE,
        "dbs": SEND_DEFAULT_REFINE_DITHERING,
    }
    if job.device_facing:
        _, _, dithered = prepare_image(
            img, config=job.config, rotate=Rotation(job.rotate), **common
        )
    else:
        display = job.config.displays[0]
        _, _, dithered = prepare_image(
            img,
            config=job.config,
            capabilities=DeviceCapabilities(
                width=img.width,
                height=img.height,
                color_scheme=color_scheme_of(display),
            ),
            rotate=Rotation.ROTATE_0,
            **common,
        )
    buf = io.BytesIO()
    dithered.save(buf, format="PNG")
    return buf.getvalue()


async def async_render_png(hass: HomeAssistant, job: RenderJob) -> bytes:
    """Render `job` to PNG bytes. Raises RenderError for a payload it refuses."""
    display = job.config.displays[0]
    base = base_rotation_of(display) if job.device_facing else 0
    # The payload is authored against the final orientation: when base +
    # rotate turns a quarter, the canvas is generated transposed, exactly as
    # drawcustom does, so the device-facing fit is a 1:1 no-op.
    if (base + job.rotate) % 180 == 90:
        width, height = display.pixel_height, display.pixel_width
    else:
        width, height = display.pixel_width, display.pixel_height
    payload = expand_payload_images(job.payload, hass.config.path("www"))
    try:
        img = await generate_image(
            width=width,
            height=height,
            elements=payload,
            background=job.background,
            accent_color=color_scheme_of(display).accent_color,
            session=async_get_clientsession(hass),
            data_provider=_HistoryProvider(hass),
            font_dirs=await hass.async_add_executor_job(font_search_dirs, hass),
            allow_source=source_guard(hass, is_admin=job.is_admin),
        )
    except SourceNotAllowedError as err:
        if not job.is_admin:
            raise RenderError(f"{err.source} {NON_ADMIN_REFUSAL}") from err
        where = (
            "allowlist_external_urls"
            if err.kind == "url"
            else "allowlist_external_dirs"
        )
        raise RenderError(
            f"{err.source} is not allowed; add it to {where} in configuration.yaml"
        ) from err
    except Exception as err:
        # The text can carry filesystem detail; the user gets a generic answer.
        _LOGGER.debug("designer render failed: %r", err)
        raise RenderError(
            f"render failed: invalid payload ({type(err).__name__})"
        ) from err
    return await hass.async_add_executor_job(_prepare, job, img)

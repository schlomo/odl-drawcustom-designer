"""The companion's own preview render: a drawcustom payload in, PNG bytes out.

"Designer play never impacts a live display": this renders with
py-opendisplay + odl-renderer directly and never calls into the stock
integration -- no `drawcustom` dry run (which overwrites the display's
image entity), no dispatch, no BLE. For a real display it reproduces what
`opendisplay.drawcustom` computes before upload: the canvas is generated at
the surface the payload is authored for, then `prepare_image` dithers it with
the send path's defaults (const.py, pinned by ha/tests/test_send_parity.py) onto
the device's own pixel grid, and stock's own `preview_image` turns that frame
back onto the logical surface the designer draws on --
ha/tests/test_rotation_parity.py compares both with stock's prepared frame,
pixel for pixel.

Sources are held to Home Assistant's allowlists (the semantics of the stock
integration's open PR #149): an http(s) image must be in
`allowlist_external_urls`, a file in an allowed directory
(`hass.config.is_allowed_path`: www, media, `allowlist_external_dirs`).
"""

from __future__ import annotations

import base64
from collections.abc import Callable
from dataclasses import dataclass
from enum import Enum
import functools
from importlib import resources
import io
import logging
import os
from pathlib import Path, PurePath
from typing import Any

from homeassistant.auth.models import User
from homeassistant.auth.permissions.const import POLICY_READ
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
    preview_image,
)
from opendisplay.models.enums import PowerMode
from PIL import Image as PILImage
import voluptuous as vol

from .access import (
    NON_ADMIN_REFUSAL,
    find_font,
    font_dirs,
    may_fetch_url,
    may_read_file,
    may_read_font,
)
from .capabilities import base_rotation_of, color_scheme_of
from .const import (
    SEND_DEFAULT_BACKGROUND,
    SEND_DEFAULT_DITHER,
    SEND_DEFAULT_MEASURED_PALETTE,
    SEND_DEFAULT_REFINE_DITHERING,
    SEND_DEFAULT_TONE,
)
from .local_paths import expand_payload_images

_LOGGER = logging.getLogger(__name__)

# A preview runs on every debounced edit; nothing legitimate is this large.
MAX_ELEMENTS = 1000
# A plot asks the recorder for this window; HA keeps 10 days by default.
MAX_PLOT_DURATION_SECONDS = 31 * 24 * 60 * 60
# Decoded pixels per source image (dlimg): far above any real panel, low
# enough that a data: URI or a huge www file cannot allocate hundreds of MB.
MAX_SOURCE_PIXELS = 25_000_000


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
    # composed onto its base rotation) and then turned back onto the logical
    # surface; the Virtual display has no device and is prepared on it.
    device_facing: bool
    # Whose request this is: decides which sources (access.py) and which
    # entities' history it may read.
    user: User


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


FONT_KEYS = frozenset({"font", "font_name"})


# odl-renderer's own fonts, the last place its name search looks
# (`fonts.FontManager._load_font`: `ppb` and `ppb.ttf` both mean ppb.ttf).
_BUILT_IN_FONT_DIR = resources.files("odl_renderer") / "assets"
BUILT_IN_FONTS = ("ppb", "rbm")


def is_built_in_font(name: str) -> bool:
    """Return whether odl-renderer would load `name` from its bundled fonts."""
    file_name = name if name.endswith((".ttf", ".otf")) else f"{name}.ttf"
    return "/" not in file_name and (_BUILT_IN_FONT_DIR / file_name).is_file()


def vet_fonts(
    hass: HomeAssistant, payload: Any, *, is_admin: bool
) -> tuple[Any, frozenset[str]]:
    """Replace font references with vetted absolute paths (blocking).

    odl-renderer loads a name found in its `font_dirs` without asking
    `allow_source`, so the renderer gets no `font_dirs` at all: a name found
    in stock's font directories becomes its resolved path, a name found
    nowhere is left for the renderer's bundled fonts, and a font this user
    may not read is refused. Returns the payload and the vetted paths, which
    the source guard then admits (some font directories are not allowlisted).
    """
    search_dirs = font_dirs(hass)
    vetted_paths: set[str] = set()

    def vet_font(value: str) -> str:
        if os.path.isabs(value):
            path: Path | None = Path(value)
        elif ".." in PurePath(value).parts:
            raise SourceNotAllowedError("file", value)
        else:
            path = find_font(search_dirs, value)
        if path is None:
            if is_built_in_font(value):
                return value
            # Stock's send fails here too (odl-renderer raises); its message
            # would show server paths, so say it without them.
            raise RenderError(
                f"font {value} not found in www/fonts, media/fonts or /media/fonts,"
                f" and it is not a built-in font ({', '.join(BUILT_IN_FONTS)})"
            )
        if not may_read_font(hass, str(path), is_admin=is_admin):
            raise SourceNotAllowedError("file", value)
        if not path.is_file():
            raise RenderError(f"font {value} not found")
        vetted_paths.add(str(path))
        return str(path)

    def vet(node: Any) -> Any:
        if isinstance(node, list):
            return [vet(item) for item in node]
        if not isinstance(node, dict):
            return node
        return {
            key: vet_font(value)
            if key in FONT_KEYS and isinstance(value, str)
            else vet(value)
            for key, value in node.items()
        }

    return vet(payload), frozenset(vetted_paths)


# odl-renderer's data-URI parsing (media_loader._load_from_data_uri): only
# base64, split at the first `;base64,`. Measuring any other way lets a
# crafted URI reach the decoder unmeasured.
_DATA_PREFIX = "data:"
_BASE64_MARKER = ";base64,"


def _shown(url: str) -> str:
    return url if len(url) <= 80 else f"{url[:60]}…"


def _measured_bytes(url: str) -> bytes | None:
    """Return the bytes odl-renderer would decode for a data URI, else None."""
    if not url.startswith(_DATA_PREFIX) or _BASE64_MARKER not in url:
        return None  # not a data URI, or one the renderer refuses undecoded
    return base64.b64decode(url.split(_BASE64_MARKER, 1)[1])


def _source_size(
    hass: HomeAssistant, url: str, *, is_admin: bool
) -> tuple[int, int] | None:
    """Read the size of a source the renderer would decode (blocking).

    None for a source the renderer does not decode here: a URL (fetched with
    its own download cap), a file this user may not read (the renderer
    refuses it), anything that is no image source at all (the renderer
    refuses it). Raises when a decodable source's size cannot be read.
    """
    if url.startswith(_DATA_PREFIX):
        if (raw := _measured_bytes(url)) is None:
            return None
        opened = io.BytesIO(raw)
    elif url.startswith("/") and may_read_file(hass, url, is_admin=is_admin):
        opened = url
    else:
        return None
    with PILImage.open(opened) as img:
        return img.size


def check_source_sizes(hass: HomeAssistant, payload: Any, *, is_admin: bool) -> None:
    """Refuse a dlimg source above MAX_SOURCE_PIXELS before anything decodes it (blocking).

    Fails closed: a data URI or readable file whose size cannot be read from
    its header is refused, never handed to the decoder. Remote URLs
    (administrators only) are fetched by the renderer, which caps the
    download at 32 MB; their decode is bounded by Pillow's own
    decompression-bomb limit only.
    """
    for element in payload:
        if not isinstance(element, dict) or element.get("type") != "dlimg":
            continue
        url = element.get("url")
        if not isinstance(url, str):
            continue
        try:
            size = _source_size(hass, url, is_admin=is_admin)
        except Exception as err:  # any failure refuses the source
            raise RenderError(
                f"image {_shown(url)}: its size cannot be read, so the preview"
                f" does not decode it ({type(err).__name__})"
            ) from err
        if size is not None and size[0] * size[1] > MAX_SOURCE_PIXELS:
            raise RenderError(
                f"image {_shown(url)} is {size[0]}x{size[1]} pixels; previews take at"
                f" most {MAX_SOURCE_PIXELS:,} pixels per image -- scale it down"
            )


def source_guard(
    hass: HomeAssistant, *, is_admin: bool, fonts: frozenset[str] = frozenset()
) -> Callable[[str, str], bool]:
    """Return the renderer's source policy for one user (access.py)."""

    def allow_source(kind: str, source: str) -> bool:
        if kind == "url":
            return may_fetch_url(hass, source, is_admin=is_admin)
        if source in fonts:
            return True
        # Resolves symlinks (disk access); odl-renderer calls file checks
        # from its drawing thread, never the event loop.
        return may_read_file(hass, source, is_admin=is_admin)

    return allow_source


class HistoryRefused(Exception):
    """A plot asked for history this request may not have; safe to show."""


class _HistoryProvider:
    """Recorder history for `plot` elements (odl-renderer's DataProvider shape).

    Filters like Home Assistant's own history API: the requesting user's
    `POLICY_READ` on every entity, before the recorder is asked.
    """

    def __init__(self, hass: HomeAssistant, user: User) -> None:
        self._hass = hass
        self._user = user

    async def get_history(
        self, entity_ids: list[str], start: Any, end: Any
    ) -> dict[str, list[dict]]:
        """Return significant states per entity, first one as a plain dict."""
        if (end - start).total_seconds() > MAX_PLOT_DURATION_SECONDS:
            raise HistoryRefused(
                f"plot: duration is limited to {MAX_PLOT_DURATION_SECONDS} seconds"
            )
        for entity_id in entity_ids:
            if not self._user.permissions.check_entity(entity_id, POLICY_READ):
                raise HistoryRefused(
                    f"plot: you may not read the history of {entity_id}"
                )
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
        _, _, frame = prepare_image(
            img, config=job.config, rotate=Rotation(job.rotate), **common
        )
        # The designer shows the logical drawing surface (its preview
        # contract), as stock's own preview does: turn the device-facing
        # frame back by the mounting rotation plus `rotate`.
        dithered = preview_image(frame, config=job.config, rotate=Rotation(job.rotate))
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
        payload, fonts = await hass.async_add_executor_job(
            functools.partial(vet_fonts, hass, payload, is_admin=job.user.is_admin)
        )
        await hass.async_add_executor_job(
            functools.partial(
                check_source_sizes, hass, payload, is_admin=job.user.is_admin
            )
        )
        img = await generate_image(
            width=width,
            height=height,
            elements=payload,
            background=job.background,
            accent_color=color_scheme_of(display).accent_color,
            session=async_get_clientsession(hass),
            data_provider=_HistoryProvider(hass, job.user),
            font_dirs=[],
            allow_source=source_guard(hass, is_admin=job.user.is_admin, fonts=fonts),
        )
    except RenderError:
        raise
    except SourceNotAllowedError as err:
        if not job.user.is_admin:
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
        # odl-renderer wraps a data provider's error in its own ValueError.
        if isinstance(err.__cause__, HistoryRefused):
            raise RenderError(str(err.__cause__)) from err
        # The text can carry filesystem detail; the user gets a generic answer.
        _LOGGER.debug("designer render failed: %r", err)
        raise RenderError(
            f"render failed: invalid payload ({type(err).__name__})"
        ) from err
    return await hass.async_add_executor_job(_prepare, job, img)

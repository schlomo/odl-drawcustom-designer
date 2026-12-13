"""Translate a py-opendisplay display config into the designer's display spec."""

from __future__ import annotations

from typing import Any

from homeassistant.core import HomeAssistant
from opendisplay import ColorScheme, DisplayConfig, Rotation
from opendisplay.display_palettes import get_palette_for_display


def color_scheme_of(display: DisplayConfig) -> ColorScheme:
    """Return the display's colour scheme as the enum."""
    scheme = display.color_scheme_enum
    return (
        scheme
        if isinstance(scheme, ColorScheme)
        else ColorScheme.from_value(int(scheme))
    )


def base_rotation_of(display: DisplayConfig) -> int:
    """Return the display's mounting rotation in degrees."""
    rotation = display.rotation_enum
    return int(rotation.value if isinstance(rotation, Rotation) else rotation) % 360


def _display_spec(display: DisplayConfig) -> dict[str, Any]:
    """Build the designer's `HostDisplaySpec` (camelCase is the designer's contract).

    Reads the palette, which loads a package file on first use: call it in an
    executor.
    """
    scheme = color_scheme_of(display)
    # How each ink looks on the glass (measured panels) or the scheme's ideal
    # inks -- what the canvas should show.
    palette = get_palette_for_display(display.panel_ic_type, scheme)
    color_map = {
        ink.name: f"#{r:02x}{g:02x}{b:02x}"
        for ink, (r, g, b) in zip(palette.entries, palette.preview_rgb(), strict=True)
        if ink.name
    }
    rotation = base_rotation_of(display)
    width, height = int(display.pixel_width), int(display.pixel_height)
    render_width, render_height = (
        (height, width) if rotation in (90, 270) else (width, height)
    )
    return {
        "pixelWidth": width,
        "pixelHeight": height,
        "rotationDegrees": rotation,
        "renderWidth": render_width,
        "renderHeight": render_height,
        "colorScheme": int(scheme.value),
        "accentColor": scheme.accent_color,
        "availableColors": list(color_map),
        "colorMap": color_map,
        "paletteMeasured": bool(palette.measured),
    }


async def async_display_spec(
    hass: HomeAssistant, display: DisplayConfig
) -> dict[str, Any]:
    """Return the designer display spec for `display`, built off the event loop."""
    return await hass.async_add_executor_job(_display_spec, display)

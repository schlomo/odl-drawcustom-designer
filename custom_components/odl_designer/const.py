"""Constants for the Visual Designer for OpenDisplay companion integration."""

from pathlib import Path
from typing import Final

DOMAIN: Final = "odl_designer"
NAME: Final = "Visual Designer for OpenDisplay"
PANEL_TITLE: Final = "Visual Designer"

PANEL_URL_PATH: Final = "odl-designer"
PANEL_ELEMENT: Final = "odl-designer-panel"
PANEL_ICON: Final = "mdi:draw"

FRONTEND_DIR: Final = Path(__file__).parent / "frontend"
PANEL_MODULE: Final = "odl-designer-panel.js"
FRONTEND_BUILD_FILE: Final = "build.json"

STATIC_URL: Final = "/odl_designer_static"
RENDER_URL: Final = "/api/odl_designer/render"
ASSET_URL: Final = "/api/odl_designer/asset"

# The prepare_image arguments `opendisplay.drawcustom` derives for a call
# that carries none of background/dither/tone_compression/measured_palette/
# refine_dithering. Restated here because the companion must not import the
# stock integration's private service module at runtime;
# ha/tests/test_send_parity.py pins them against the pinned stock release's
# real SCHEMA_DRAWCUSTOM so they cannot drift silently.
SEND_DEFAULT_BACKGROUND: Final = "white"
SEND_DEFAULT_DITHER: Final = "burkes"
SEND_DEFAULT_TONE: Final = 0.0
SEND_DEFAULT_MEASURED_PALETTE: Final = True
SEND_DEFAULT_REFINE_DITHERING: Final = False

FONT_SUBDIRS: Final = ("www/fonts", "media/fonts")
SYSTEM_FONT_DIR: Final = "/media/fonts"

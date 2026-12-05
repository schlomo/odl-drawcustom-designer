"""Authenticated HTTP endpoints behind the panel: preview render and asset resolution.

Both answer 404 while no ODL Designer config entry is loaded -- Home
Assistant cannot unregister an HTTP view, so an unloaded companion must
switch them off itself.
"""

from __future__ import annotations

from collections.abc import Callable
import functools
from pathlib import Path
from typing import Any

from aiohttp import web
from homeassistant.components.http import HomeAssistantView
from homeassistant.core import HomeAssistant
from PIL import Image as PILImage
import voluptuous as vol

from . import stock
from .access import may_read_file
from .const import ASSET_URL, DOMAIN, RENDER_URL
from .local_paths import expand_local_reference
from .render import (
    RENDER_REQUEST_SCHEMA,
    RenderError,
    RenderJob,
    async_render_png,
    font_search_dirs,
    virtual_config,
)

ASSET_KINDS = ("font", "image")
FONT_CONTENT_TYPES = {".ttf": "font/ttf", ".otf": "font/otf"}
# A panel image is hundreds of pixels; this bounds what one request reads.
MAX_IMAGE_BYTES = 32 * 1024 * 1024
_NO_CACHE = {"Cache-Control": "no-cache, must-revalidate"}


def _active(hass: HomeAssistant) -> bool:
    return bool(hass.config_entries.async_loaded_entries(DOMAIN))


def _not_found() -> web.Response:
    """Every path refusal looks like a missing file: no existence oracle."""
    return web.Response(status=404, text="Not found")


def _message(status: int, message: str) -> web.Response:
    return web.json_response({"message": message}, status=status)


class RenderView(HomeAssistantView):
    """POST a drawcustom-shaped payload for a display or a Virtual display; get a PNG."""

    url = RENDER_URL
    name = "api:odl_designer:render"
    requires_auth = True

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the view."""
        self.hass = hass

    async def post(self, request: web.Request) -> web.Response:
        """Render one preview."""
        hass = self.hass
        if not _active(hass):
            return _message(404, "ODL Designer is not set up")
        try:
            body: Any = await request.json()
        except ValueError:
            return _message(400, "invalid JSON body")
        try:
            data = RENDER_REQUEST_SCHEMA(body)
        except vol.Invalid as err:
            return _message(400, f"invalid render request: {err}")

        if device_id := data.get("device_id"):
            try:
                config = stock.display_config(stock.entry_for_device(hass, device_id))
            except stock.DisplayNotAvailable as err:
                return _message(404, str(err))
            except stock.StockLayoutError as err:
                return _message(500, str(err))
            rotate, device_facing = data["rotate"], True
        else:
            spec = data["display"]
            config = virtual_config(spec["width"], spec["height"], spec["color_scheme"])
            # The Virtual display's geometry is already the final orientation.
            rotate, device_facing = 0, False

        job = RenderJob(
            config=config,
            payload=data["payload"],
            background=data["background"],
            dither=data["dither"],
            rotate=rotate,
            device_facing=device_facing,
            is_admin=request["hass_user"].is_admin,
        )
        try:
            png = await async_render_png(hass, job)
        except RenderError as err:
            return _message(400, str(err))
        return web.Response(body=png, content_type="image/png")


def _resolve_font(
    search_dirs: list[str], name: str, may_read: Callable[[str], bool]
) -> Path | None:
    """Resolve a font the way odl-renderer does: absolute path, else bare name in the font dirs."""
    if name.startswith("/"):
        path = Path(name)
        return path if may_read(name) and path.is_file() else None
    file_name = name if name.endswith((".ttf", ".otf")) else f"{name}.ttf"
    for directory in search_dirs:
        root = Path(directory).resolve()
        candidate = (root / file_name).resolve()
        if candidate.is_relative_to(root) and candidate.is_file():
            return candidate
    return None


def _read_font(
    hass: HomeAssistant, name: str, is_admin: bool
) -> tuple[bytes, str] | None:
    path = _resolve_font(
        font_search_dirs(hass),
        name,
        functools.partial(may_read_file, hass, is_admin=is_admin),
    )
    if path is None or path.suffix not in FONT_CONTENT_TYPES:
        return None
    return path.read_bytes(), FONT_CONTENT_TYPES[path.suffix]


def _read_image(
    hass: HomeAssistant, name: str, is_admin: bool
) -> tuple[bytes, str] | None:
    """Return an image file this user may read and PIL can identify, else None (blocking)."""
    reference = expand_local_reference(name, hass.config.path("www"))
    if not reference.startswith("/") or not may_read_file(
        hass, reference, is_admin=is_admin
    ):
        return None
    path = Path(reference)
    try:
        if not path.is_file() or path.stat().st_size > MAX_IMAGE_BYTES:
            return None
        with PILImage.open(path) as img:
            image_format = img.format
        PILImage.init()
        content_type = PILImage.MIME.get(image_format or "")
        if content_type is None:
            return None
        return path.read_bytes(), content_type
    except OSError, SyntaxError, ValueError:
        return None


class AssetView(HomeAssistantView):
    """Serve one font or image for the designer's `resolveAsset` seam.

    Stricter than the renderer on purpose -- it hands bytes to a browser:
    images by absolute (or `/local/`) path this user may read (access.py)
    and only if PIL identifies them; fonts by bare name in the stock font
    directories or by a readable absolute path; never a remote URL.
    """

    url = ASSET_URL
    name = "api:odl_designer:asset"
    requires_auth = True

    def __init__(self, hass: HomeAssistant) -> None:
        """Initialize the view."""
        self.hass = hass

    async def get(self, request: web.Request) -> web.Response:
        """Serve one asset by kind and name."""
        hass = self.hass
        if not _active(hass):
            return _not_found()
        kind = request.query.get("kind", "")
        name = request.query.get("name", "")
        if kind not in ASSET_KINDS:
            return _message(
                400, f"unsupported kind {kind!r} (resolvable: {', '.join(ASSET_KINDS)})"
            )
        if not name or name.startswith(("http://", "https://")):
            return _not_found()
        reader = _read_image if kind == "image" else _read_font
        resolved = await hass.async_add_executor_job(
            reader, hass, name, request["hass_user"].is_admin
        )
        if resolved is None:
            return _not_found()
        data, content_type = resolved
        return web.Response(body=data, content_type=content_type, headers=_NO_CACHE)

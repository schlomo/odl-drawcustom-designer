"""Who may read which file or URL through the companion (blocking: resolves paths).

Home Assistant's allowlists (`allowlist_external_dirs`,
`allowlist_external_urls`) are the outer limit for everyone. Inside them,
non-administrators may read only what Home Assistant already shows every
user: `<config>/www` (served publicly as `/local/`), the media directories,
and the stock font directories. Anything else -- another allowlisted
directory, any remote URL -- is for administrators only, whether the
companion would hand out raw bytes (asset view) or dithered pixels (render).
"""

from __future__ import annotations

from pathlib import Path, PurePath

from homeassistant.core import HomeAssistant

from .const import FONT_SUBDIRS, SYSTEM_FONT_DIR

NON_ADMIN_REFUSAL = (
    "is not available to non-administrator users: they may use files in "
    "/local/ (config/www), media and font folders only"
)


def public_roots(hass: HomeAssistant) -> list[Path]:
    """Return the resolved directories every logged-in user may read from."""
    roots = [
        hass.config.path("www"),
        *hass.config.media_dirs.values(),
        *(hass.config.path(sub) for sub in FONT_SUBDIRS),
        SYSTEM_FONT_DIR,
    ]
    return [Path(root).resolve() for root in roots]


def may_read_file(hass: HomeAssistant, path: str, *, is_admin: bool) -> bool:
    """Return whether this user may have the companion read `path`."""
    if not hass.config.is_allowed_path(path):
        return False
    if is_admin:
        return True
    resolved = Path(path).resolve()
    return any(resolved.is_relative_to(root) for root in public_roots(hass))


def may_fetch_url(hass: HomeAssistant, url: str, *, is_admin: bool) -> bool:
    """Return whether this user may have the companion fetch `url`."""
    return is_admin and hass.config.is_allowed_external_url(url)


def find_font(search_dirs: list[str], name: str) -> Path | None:
    """Return the resolved file a bare font name means, searched as odl-renderer does.

    Callers vet the result with `may_read_file`: a font directory or a font
    file may be a symlink to anywhere.
    """
    file_name = name if name.endswith((".ttf", ".otf")) else f"{name}.ttf"
    if PurePath(file_name).is_absolute() or ".." in PurePath(file_name).parts:
        return None
    for directory in search_dirs:
        candidate = Path(directory, file_name)
        if candidate.is_file():
            return candidate.resolve()
    return None

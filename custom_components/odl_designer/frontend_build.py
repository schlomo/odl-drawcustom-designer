"""The assembled panel frontend's build record (written by tools/assembleHaIntegration.ts)."""

from __future__ import annotations

from dataclasses import dataclass
import json

from homeassistant.exceptions import HomeAssistantError

from .const import FRONTEND_BUILD_FILE, FRONTEND_DIR, PANEL_MODULE, STATIC_URL


class FrontendNotAssembled(HomeAssistantError):
    """The integration directory lacks its assembled panel frontend."""


@dataclass(frozen=True)
class FrontendBuild:
    """Identity of the panel bundle that ships in this integration directory."""

    token: str
    version: str

    @property
    def panel_module_url(self) -> str:
        """Return the cache-busted URL of the panel module."""
        return f"{STATIC_URL}/{PANEL_MODULE}?v={self.token}"


def load_frontend_build() -> FrontendBuild:
    """Read the build record; blocking I/O, call in an executor."""
    build_file = FRONTEND_DIR / FRONTEND_BUILD_FILE
    if not (FRONTEND_DIR / PANEL_MODULE).is_file() or not build_file.is_file():
        raise FrontendNotAssembled(
            f"{FRONTEND_DIR} has no assembled panel; install Visual Designer for OpenDisplay from a "
            "release, or build it with `npm run build:ha` (docs/ha-companion.md)"
        )
    record = json.loads(build_file.read_text(encoding="utf-8"))
    return FrontendBuild(token=str(record["token"]), version=str(record["version"]))

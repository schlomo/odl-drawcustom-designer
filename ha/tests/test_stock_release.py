"""The test environment is the stack a real install has: the pinned stock release and its requirements."""

from __future__ import annotations

from importlib.metadata import version
import json

from packaging.requirements import Requirement

from .conftest import STOCK, STOCK_VERSION


def test_stock_release_is_the_pinned_one() -> None:
    """The extracted stock integration is the version tools/haStock.ts pins."""
    manifest = json.loads((STOCK / "manifest.json").read_text())
    assert manifest["domain"] == "opendisplay"
    assert manifest["version"] == STOCK_VERSION


def test_locked_libraries_satisfy_stock_requirements() -> None:
    """ha/uv.lock installs what stock's manifest asks Home Assistant to install."""
    manifest = json.loads((STOCK / "manifest.json").read_text())
    for line in manifest["requirements"]:
        requirement = Requirement(line)
        assert requirement.specifier.contains(version(requirement.name)), line


def test_companion_declares_no_requirements() -> None:
    """The companion rides on stock's libraries; it must not fight over site-packages."""
    from .conftest import ASSEMBLED

    manifest = json.loads((ASSEMBLED / "manifest.json").read_text())
    assert "requirements" not in manifest
    assert "opendisplay" not in manifest.get("dependencies", [])

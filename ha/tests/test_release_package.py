"""The release package installs the way Home Assistant's Marketplace installs it.

`hacs.json` makes the Marketplace download the release asset `odl_designer.zip`
and extract it into `custom_components/odl_designer/`. These tests run the
Marketplace's own checks on the zip `npm run build:ha` writes (the same tool
the release job runs) and on `hacs.json`, on both Home Assistant test legs.
"""

from __future__ import annotations

import json
from pathlib import Path
import tomllib
from typing import Any
import zipfile

from awesomeversion import AwesomeVersion
from homeassistant.components.marketplace.repositories.base import (
    _check_archive_size,
)
from homeassistant.components.marketplace.repositories.integration import (
    _check_loadable_manifest,
)
from homeassistant.components.marketplace.utils.path import resolve_in_directory
from homeassistant.components.marketplace.utils.validate import (
    REPOSITORY_MANIFEST_VALUES,
)
from homeassistant.const import __version__ as HA_VERSION
from packaging.requirements import Requirement
import pytest

from .conftest import ASSEMBLED, ASSEMBLED_ROOT, REPO_ROOT

HACS_JSON = REPO_ROOT / "hacs.json"
RELEASE_ZIP = ASSEMBLED_ROOT / "odl_designer.zip"


def _hacs_json() -> dict[str, Any]:
    return json.loads(HACS_JSON.read_text())


def _files(root: Path) -> dict[str, bytes]:
    # Importing the assembled integration during the test run writes
    # __pycache__ into it; the zip tool refuses those, so they are not shipped.
    return {
        path.relative_to(root).as_posix(): path.read_bytes()
        for path in root.rglob("*")
        if path.is_file() and "__pycache__" not in path.parts
    }


def _install_like_the_marketplace(target: Path) -> None:
    """Install the zip as the Marketplace does: size check, path check, extractall."""
    if not RELEASE_ZIP.is_file():
        pytest.fail(f"{RELEASE_ZIP} missing: run `npm run build:ha`")
    with zipfile.ZipFile(RELEASE_ZIP) as archive:
        _check_archive_size(archive)
        for member in archive.namelist():
            resolve_in_directory(target, member)
        archive.extractall(target)


def test_hacs_json_is_what_the_marketplace_reads() -> None:
    """Every key is one the Marketplace knows, and it keeps every value."""
    hacs = _hacs_json()
    assert set(hacs) <= set(REPOSITORY_MANIFEST_VALUES)
    for key, value in hacs.items():
        assert REPOSITORY_MANIFEST_VALUES[key](value) == value, key
    assert hacs["zip_release"] is True
    assert hacs["filename"] == RELEASE_ZIP.name
    assert hacs["hide_default_branch"] is True


def test_minimum_home_assistant_is_the_oldest_tested_one() -> None:
    """`homeassistant` in hacs.json is the min-ha test leg's Home Assistant."""
    pyproject = tomllib.loads((REPO_ROOT / "ha" / "pyproject.toml").read_text())
    pins = [
        Requirement(line)
        for line in pyproject["dependency-groups"]["min-ha"]
        if Requirement(line).name == "pytest-homeassistant"
    ]
    assert len(pins) == 1
    (pinned,) = pins[0].specifier
    assert pinned.operator == "=="
    assert _hacs_json()["homeassistant"] == pinned.version


def test_this_leg_is_new_enough_for_hacs_json() -> None:
    """Both legs are at or above the floor hacs.json declares."""
    assert AwesomeVersion(HA_VERSION) >= AwesomeVersion(_hacs_json()["homeassistant"])


def test_release_zip_installs_the_assembled_integration(tmp_path: Path) -> None:
    """Extracted like the Marketplace does, the zip IS the tested integration."""
    target = tmp_path / "custom_components" / "odl_designer"
    _install_like_the_marketplace(target)
    _check_loadable_manifest(target, "odl_designer")
    assert _files(target) == _files(ASSEMBLED)


def test_marketplace_lists_the_integration_under_its_display_name() -> None:
    """The Marketplace entry carries the same name Home Assistant shows."""
    assert _hacs_json()["name"] == "Visual Designer for OpenDisplay"

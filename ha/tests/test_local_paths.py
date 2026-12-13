"""`/local/` expansion, held to the table the panel's TypeScript twin is held to."""

from __future__ import annotations

import json

import pytest

from custom_components.odl_designer.local_paths import (
    expand_local_reference,
    expand_payload_images,
)

from .conftest import REPO_ROOT

TABLE = json.loads((REPO_ROOT / "tests/fixtures/ha/local-references.json").read_text())


@pytest.mark.parametrize("case", TABLE["cases"], ids=lambda case: case["reference"])
def test_expansion_matches_the_shared_table(case: dict[str, str]) -> None:
    """Same answer as src/ha-panel/localPaths.ts for every row."""
    assert (
        expand_local_reference(case["reference"], TABLE["www_dir"]) == case["expected"]
    )


def test_only_dlimg_urls_are_expanded() -> None:
    """Text that happens to start with /local/ is not an image reference."""
    payload = [
        {"type": "dlimg", "url": "/local/a.png"},
        {"type": "text", "value": "/local/a.png"},
        "not-an-element",
    ]
    assert expand_payload_images(payload, "/w") == [
        {"type": "dlimg", "url": "/w/a.png"},
        {"type": "text", "value": "/local/a.png"},
        "not-an-element",
    ]

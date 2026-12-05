"""Home Assistant's `/local/` URL alias, expanded to a file path.

`/local/<name>` is HA's HTTP alias for `<config>/www/<name>`. The stock
renderer only opens absolute file paths, so the companion expands the alias
for its own render and hands the panel `www_dir` so the payload it sends to
`opendisplay.drawcustom` carries the same absolute path. The panel's
TypeScript twin (src/ha-panel/localPaths.ts) is held to the same fixture
table, tests/fixtures/ha/local-references.json.
"""

from __future__ import annotations

from typing import Any
from urllib.parse import unquote, urlsplit

LOCAL_PREFIX = "/local/"


def expand_local_reference(reference: str, www_dir: str) -> str:
    """Return `reference` with a `/local/` prefix mapped into `www_dir`.

    Read the way HA's own `/local/` handler reads a URL: query and fragment
    dropped, path percent-decoded. A reference that is not `/local/`, is
    empty after the prefix, or climbs with `..` stays as written -- the
    allowlist check then refuses it as the literal path it names.
    """
    if not reference.startswith(LOCAL_PREFIX):
        return reference
    name = unquote(urlsplit(reference).path.removeprefix(LOCAL_PREFIX))
    if not name or "\x00" in name or ".." in name.split("/"):
        return reference
    return f"{www_dir.rstrip('/')}/{name}"


def expand_payload_images(elements: list[Any], www_dir: str) -> list[Any]:
    """Return `elements` with every `dlimg` `url` expanded (the only image-loading element)."""
    return [
        {**element, "url": expand_local_reference(element["url"], www_dir)}
        if isinstance(element, dict)
        and element.get("type") == "dlimg"
        and isinstance(element.get("url"), str)
        else element
        for element in elements
    ]

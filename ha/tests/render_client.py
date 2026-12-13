"""Helpers for calling the companion's render endpoint."""

from __future__ import annotations

import io
from typing import Any

from PIL import Image, ImageChops

RENDER_URL = "/api/odl_designer/render"

TEXT = {"type": "text", "value": "Hi", "x": 10, "y": 10, "size": 20, "color": "black"}
# Asymmetric: a filled block in the top-left corner shows orientation.
CORNER = {
    "type": "rectangle",
    "x_start": 0,
    "y_start": 0,
    "x_end": 40,
    "y_end": 20,
    "fill": "black",
}


async def render(client: Any, body: dict[str, Any]) -> tuple[int, Image.Image | dict]:
    """POST a render request; return (status, image or JSON error)."""
    response = await client.post(RENDER_URL, json=body)
    if response.status == 200:
        assert response.content_type == "image/png"
        return 200, Image.open(io.BytesIO(await response.read()))
    return response.status, await response.json()


def assert_same_image(actual: Image.Image, expected: Image.Image) -> None:
    """Assert two images have the same size and the same pixels."""
    assert actual.size == expected.size
    assert (
        ImageChops.difference(actual.convert("RGB"), expected.convert("RGB")).getbbox()
        is None
    )

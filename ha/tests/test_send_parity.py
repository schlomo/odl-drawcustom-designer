"""The companion's restated send defaults and dither vocabulary, pinned to the real stock schema."""

from __future__ import annotations

from typing import Any

from opendisplay import DitherMode
import pytest
import voluptuous as vol

from custom_components.odl_designer import const
from custom_components.odl_designer.render import RENDER_REQUEST_SCHEMA


@pytest.fixture
def stock_schema() -> vol.Schema:
    """Return the pinned stock release's own `drawcustom` schema."""
    from custom_components.opendisplay.services import (
        SCHEMA_DRAWCUSTOM,
    )

    return SCHEMA_DRAWCUSTOM


def test_preview_uses_the_send_paths_defaults(stock_schema: vol.Schema) -> None:
    """A call without options renders with what const.py restates."""
    defaults = stock_schema({"payload": []})
    assert defaults["background"] == const.SEND_DEFAULT_BACKGROUND
    assert defaults["dither"] is DitherMode[const.SEND_DEFAULT_DITHER.upper()]
    assert defaults["measured_palette"] is const.SEND_DEFAULT_MEASURED_PALETTE
    assert defaults["refine_dithering"] is const.SEND_DEFAULT_REFINE_DITHERING
    # Stock 4.0: an absent tone_compression means tone mapping off (0.0).
    assert "tone_compression" not in defaults
    assert const.SEND_DEFAULT_TONE == 0.0

    preview = RENDER_REQUEST_SCHEMA(
        {"display": {"width": 1, "height": 1}, "payload": []}
    )
    assert preview["background"] == defaults["background"]
    assert preview["dither"] is defaults["dither"]
    assert preview["rotate"] == defaults["rotate"]


def _accepts(schema: vol.Schema, data: dict[str, Any]) -> Any:
    try:
        return schema(data)["dither"]
    except vol.Invalid:
        return "rejected"


@pytest.mark.parametrize(
    "dither",
    [
        "none",
        "ordered",
        "burkes",
        "floyd_steinberg",
        "Burkes",
        "BURKES",
        "2",
        2,
        0,
        "",
        None,
    ],
)
def test_dither_vocabulary_matches_stock(stock_schema: vol.Schema, dither: Any) -> None:
    """Names only, lower-case, exactly what stock accepts and rejects."""
    stock = _accepts(stock_schema, {"payload": [], "dither": dither})
    preview = _accepts(
        RENDER_REQUEST_SCHEMA,
        {"display": {"width": 1, "height": 1}, "payload": [], "dither": dither},
    )
    assert preview == stock

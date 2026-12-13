"""The brand images are derived from the product logo, and the committed ones are current."""

from __future__ import annotations

from pathlib import Path
import sys

from PIL import Image, ImageChops
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))

import brand_images


def test_icons_are_square_transparent_and_undistorted() -> None:
    """Icons are the required squares; the logo is padded, not stretched."""
    images = brand_images.brand_images()
    for name, size in brand_images.ICONS.items():
        icon = images[name]
        assert icon.size == (size, size)
        assert icon.mode == "RGBA"
        # The 792x603 source sits centred: transparent bands above and below.
        assert icon.getpixel((size // 2, 0))[3] == 0
        assert icon.getpixel((size // 2, size - 1))[3] == 0
        # Resampling rings faintly into the padding; measure the solid logo.
        box = icon.getchannel("A").point(lambda a: 255 if a > 128 else 0).getbbox()
        assert box is not None
        width, height = box[2] - box[0], box[3] - box[1]
        assert width / height == pytest.approx(792 / 603, rel=0.02)


def test_logos_keep_the_aspect_ratio_at_the_required_shortest_side() -> None:
    """Logos: shortest side 256 and 512, the source's aspect ratio."""
    images = brand_images.brand_images()
    for name, shortest in brand_images.LOGOS.items():
        logo = images[name]
        assert min(logo.size) == shortest
        assert logo.width / logo.height == pytest.approx(792 / 603, rel=0.01)


def test_refuses_to_upscale(tmp_path: Path) -> None:
    """A source too small for 512 fails instead of shipping a blurry icon."""
    small = tmp_path / "small.png"
    Image.new("RGBA", (300, 200), (255, 0, 0, 255)).save(small)
    with pytest.raises(ValueError, match="upscale"):
        brand_images.brand_images(small)


def test_committed_images_are_current() -> None:
    """Regenerate with `npm run brand:ha` after the logo changes."""
    for name, expected in brand_images.brand_images().items():
        path = brand_images.BRAND_DIR / name
        assert path.is_file(), f"{path} missing: run `npm run brand:ha`"
        with Image.open(path) as committed:
            assert committed.size == expected.size, name
            diff = ImageChops.difference(committed.convert("RGBA"), expected)
            assert diff.getbbox() is None, f"{name} is stale: run `npm run brand:ha`"

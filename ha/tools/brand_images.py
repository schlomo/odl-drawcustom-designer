"""Derive the companion's brand images from the product logo.

Home Assistant (2026.3+) and the Marketplace read a custom integration's
brand images from `custom_components/<domain>/brand/`
(https://contributors.home-assistant.io/core/integrations/brands/):
`icon.png` 256x256 and `icon@2x.png` 512x512 (square), `logo.png` /
`logo@2x.png` keeping the brand's aspect ratio with the shortest side 256 /
512, PNG, transparent, trimmed.

The source is `src/assets/logo.webp` (792x603, the maintainer's own
artwork). Icons pad it onto a transparent square -- never distort -- and
nothing is upscaled: every target is smaller than the source.

    uv run --directory ha --locked --group dev python tools/brand_images.py
"""

from __future__ import annotations

from pathlib import Path
import sys

from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[2]
SOURCE = REPO_ROOT / "src" / "assets" / "logo.webp"
BRAND_DIR = REPO_ROOT / "custom_components" / "odl_designer" / "brand"

ICONS = {"icon.png": 256, "icon@2x.png": 512}
LOGOS = {"logo.png": 256, "logo@2x.png": 512}


def trimmed(image: Image.Image) -> Image.Image:
    """Crop to the visible pixels."""
    rgba = image.convert("RGBA")
    box = rgba.getchannel("A").getbbox()
    if box is None:
        raise ValueError("the source logo is fully transparent")
    return rgba.crop(box)


def icon(image: Image.Image, size: int) -> Image.Image:
    """Centre the trimmed logo on a transparent square of `size`."""
    logo = trimmed(image)
    side = max(logo.size)
    if size > side:
        raise ValueError(f"source is {logo.size}; refusing to upscale to {size}")
    square = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    square.paste(logo, ((side - logo.width) // 2, (side - logo.height) // 2))
    return square.resize((size, size), Image.Resampling.LANCZOS)


def logo(image: Image.Image, shortest_side: int) -> Image.Image:
    """Scale the trimmed logo, aspect kept, to the given shortest side."""
    trimmed_logo = trimmed(image)
    shortest = min(trimmed_logo.size)
    if shortest_side > shortest:
        raise ValueError(
            f"source is {trimmed_logo.size}; refusing to upscale to {shortest_side}"
        )
    scale = shortest_side / shortest
    size = (round(trimmed_logo.width * scale), round(trimmed_logo.height * scale))
    return trimmed_logo.resize(size, Image.Resampling.LANCZOS)


def brand_images(source: Path = SOURCE) -> dict[str, Image.Image]:
    """Return every brand image by file name."""
    with Image.open(source) as image:
        image.load()
        images = {name: icon(image, size) for name, size in ICONS.items()}
        images |= {name: logo(image, size) for name, size in LOGOS.items()}
    return images


def write(brand_dir: Path = BRAND_DIR, source: Path = SOURCE) -> list[Path]:
    """(Re)write the brand images; return their paths."""
    brand_dir.mkdir(parents=True, exist_ok=True)
    written = []
    for name, image in brand_images(source).items():
        path = brand_dir / name
        image.save(path, format="PNG", optimize=True)
        written.append(path)
    return written


if __name__ == "__main__":
    for path in write():
        sys.stdout.write(f"{path.relative_to(REPO_ROOT)}\n")

#!/usr/bin/env python3
"""Regenerate platform raster assets from the committed claimspan masters."""

from pathlib import Path
from shutil import copyfile

from PIL import Image


ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / "build"
BRANDING = BUILD / "branding"
PNG_SIZES = (16, 32, 48, 64, 128, 256, 512)
ICO_SIZES = (16, 24, 32, 48, 64, 128, 256)


def square_variants(source: Path, destination: Path) -> None:
    image = Image.open(source).convert("RGBA")
    destination.mkdir(parents=True, exist_ok=True)
    for size in PNG_SIZES:
        output = image.resize((size, size), Image.Resampling.LANCZOS)
        output.save(destination / f"{size}x{size}.png", optimize=True)


def windows_icon(source: Path, destination: Path) -> None:
    image = Image.open(source).convert("RGBA")
    image.save(destination, format="ICO", sizes=[(size, size) for size in ICO_SIZES])


def main() -> None:
    app = BRANDING / "claimspan-app-icon-1024.png"
    project = BRANDING / "claimspan-project-file-icon-1024.png"
    installer = BRANDING / "claimspan-windows-installer.png"

    square_variants(app, BUILD / "icons")
    square_variants(project, BUILD / "project-icons")
    copyfile(app, BUILD / "icon.png")
    copyfile(BRANDING / "claimspan-app-icon.svg", BUILD / "icon.svg")
    windows_icon(app, BUILD / "icon.ico")
    windows_icon(project, BUILD / "claimspan-project.ico")
    Image.open(installer).convert("RGB").save(BUILD / "claimspan-windows-installer.bmp", format="BMP")


if __name__ == "__main__":
    main()

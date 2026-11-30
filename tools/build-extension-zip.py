"""Packs /extension into downloads/sticker-sonoro-extension.zip with manifest.json at the ZIP root.

A flat ZIP extracts (Windows "Extract All", macOS) into one folder that already
contains manifest.json, so "Load unpacked" works on the first try."""
import pathlib
import zipfile

root = pathlib.Path(__file__).resolve().parent.parent
src = root / "extension"
out = root / "downloads" / "sticker-sonoro-extension.zip"
out.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for f in sorted(src.iterdir()):
        if f.is_file():
            z.write(f, f.name)
print(out.name, out.stat().st_size, "bytes")

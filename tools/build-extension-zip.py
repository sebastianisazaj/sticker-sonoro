"""Empaqueta /extension en descargas/sticker-sonoro-extension.zip (rutas con /)."""
import pathlib
import zipfile

root = pathlib.Path(__file__).resolve().parent.parent
src = root / "extension"
out = root / "descargas" / "sticker-sonoro-extension.zip"
out.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for f in sorted(src.iterdir()):
        if f.is_file():
            z.write(f, f"sticker-sonoro-extension/{f.name}")
print(out.name, out.stat().st_size, "bytes")

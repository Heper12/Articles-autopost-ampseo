"""Normalize a provider image for publishing, including Instagram's JPEG requirement."""
import io
import sys

from PIL import Image


with Image.open(io.BytesIO(sys.stdin.buffer.read()), formats=("JPEG", "PNG", "WEBP")) as image:
    if not (0 < image.width <= 2048 and 0 < image.height <= 2048):
        raise ValueError("Unexpected image dimensions")
    if image.mode in ("RGBA", "LA") or "transparency" in image.info:
        rgba = image.convert("RGBA")
        output = Image.new("RGB", rgba.size, "white")
        output.paste(rgba, mask=rgba.getchannel("A"))
    else:
        output = image.convert("RGB")
    output.thumbnail((1280, 1280))
    output.save(sys.stdout.buffer, format="JPEG", quality=90)

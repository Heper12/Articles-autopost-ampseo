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
    side = int(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1].isdigit() else 1280
    side = max(640, min(side, 2048))
    if max(output.size) > side:
        output.thumbnail((side, side), Image.LANCZOS)
    # 4:4:4 без цветовой субдискретизации и качество 92 — без «мыла» и ореолов на краях.
    output.save(sys.stdout.buffer, format="JPEG", quality=92, subsampling=0, optimize=True, progressive=True)

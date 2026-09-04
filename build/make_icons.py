"""Generate simple Google-Docs-style 'document' icons for the extension."""

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
BLUE = (66, 133, 244, 255)
WHITE = (255, 255, 255, 255)


def make_icon(size: int) -> Image.Image:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    r = max(2, size // 8)
    # Blue rounded background
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=r, fill=BLUE)
    # White page
    m = max(2, size // 5)
    page = [m, int(size * 0.14), size - m, size - int(size * 0.14)]
    d.rectangle(page, fill=WHITE)
    # Blue text lines on the page
    line_h = max(1, size // 16)
    inset = max(1, size // 12)
    x0, x1 = page[0] + inset, page[2] - inset
    n = 4
    span = page[3] - page[1] - 2 * inset
    for i in range(n):
        y = page[1] + inset + int(i * span / n)
        w = x1 if i < n - 1 else x0 + int((x1 - x0) * 0.6)
        d.rectangle([x0, y, w, y + line_h], fill=BLUE)
    return img


for target in ("chrome", "firefox"):
    out = ROOT / target / "icons"
    out.mkdir(parents=True, exist_ok=True)
    for s in (16, 48, 128):
        make_icon(s).save(out / f"icon{s}.png")
        print(f"wrote {out / f'icon{s}.png'}")

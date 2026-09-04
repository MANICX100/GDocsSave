"""Build distributable packages into dist/.

- dist/gdocssave-chrome.zip   (zipped unpacked Chrome extension)
- dist/gdocssave-chrome.crx   (packed via Chrome --pack-extension)
- dist/gdocssave-firefox.xpi  (zipped Firefox extension; unsigned)
"""

import shutil
import subprocess
import time
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
DIST.mkdir(exist_ok=True)

CHROME_EXE_CANDIDATES = [
    Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
    Path(r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"),
]


def zip_dir(src: Path, dest: Path) -> None:
    if dest.exists():
        dest.unlink()
    with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED) as zf:
        for f in sorted(src.rglob("*")):
            if f.is_file():
                zf.write(f, f.relative_to(src))
    print(f"wrote {dest}")


def pack_crx(src: Path, dest: Path, key: Path) -> None:
    chrome = next((c for c in CHROME_EXE_CANDIDATES if c.exists()), None)
    if chrome is None:
        print("Chrome not found; skipping CRX packing")
        return
    crx_out = src.with_suffix(".crx")
    pem_out = src.with_suffix(".pem")
    crx_out.unlink(missing_ok=True)
    args = [str(chrome), f"--pack-extension={src}", "--no-message-box"]
    if key.exists():
        args.append(f"--pack-extension-key={key}")
    subprocess.run(args, check=False)
    # Chrome may return before the file hits disk
    for _ in range(50):
        if crx_out.exists():
            break
        time.sleep(0.2)
    if not crx_out.exists():
        raise RuntimeError("Chrome did not produce a .crx file")
    if dest.exists():
        dest.unlink()
    shutil.move(crx_out, dest)
    if pem_out.exists() and not key.exists():
        shutil.move(pem_out, key)
    print(f"wrote {dest}")


zip_dir(ROOT / "chrome", DIST / "gdocssave-chrome.zip")
zip_dir(ROOT / "firefox", DIST / "gdocssave-firefox.xpi")
pack_crx(ROOT / "chrome", DIST / "gdocssave-chrome.crx", ROOT / "build" / "crx-key.pem")

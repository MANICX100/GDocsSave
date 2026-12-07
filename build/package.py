"""Build distributable packages into dist/.

- dist/gdocssave-chrome.zip   (zipped unpacked Chrome extension)
- dist/gdocssave-chrome.crx   (CRX3 packed Chrome extension; self-signed)
- dist/gdocssave-firefox.xpi  (zipped Firefox extension; unsigned)
"""

import hashlib
import shutil
import struct
import subprocess
import time
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
DIST.mkdir(exist_ok=True)

IGNORED_NAMES = {".DS_Store", "Thumbs.db"}
IGNORED_SUFFIXES = {".pem", ".pyc"}

CHROME_EXE_NAMES = [
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
]
CHROME_EXE_CANDIDATES = [
    Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
    Path(r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"),
    Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
]


def _should_pack(path: Path) -> bool:
    if not path.is_file():
        return False
    if path.name in IGNORED_NAMES or path.suffix in IGNORED_SUFFIXES:
        return False
    return "__pycache__" not in path.parts


def zip_dir(src: Path, dest: Path) -> None:
    if dest.exists():
        dest.unlink()
    with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for f in sorted(src.rglob("*")):
            if _should_pack(f):
                zf.write(f, f.relative_to(src))
    print(f"wrote {dest}")


def _pb_varint(value: int) -> bytes:
    out = bytearray()
    while True:
        byte = value & 0x7F
        value >>= 7
        if value:
            out.append(byte | 0x80)
        else:
            out.append(byte)
            return bytes(out)


def _pb_bytes(field_number: int, payload: bytes) -> bytes:
    tag = (field_number << 3) | 2  # wire type 2 = length-delimited
    return _pb_varint(tag) + _pb_varint(len(payload)) + payload


def pack_crx_python(zip_path: Path, dest: Path, key_path: Path) -> bool:
    """Pack a standard CRX3 archive directly using Python's cryptography library."""
    try:
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import padding, rsa
    except ImportError:
        return False

    if key_path.exists():
        private_key = serialization.load_pem_private_key(
            key_path.read_bytes(), password=None
        )
    else:
        private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        key_path.parent.mkdir(parents=True, exist_ok=True)
        key_path.write_bytes(
            private_key.private_bytes(
                encoding=serialization.Encoding.PEM,
                format=serialization.PrivateFormat.PKCS8,
                encryption_algorithm=serialization.NoEncryption(),
            )
        )
        try:
            key_path.chmod(0o600)
        except OSError:
            pass

    pub_der = private_key.public_key().public_bytes(
        encoding=serialization.Encoding.DER,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    crx_id = hashlib.sha256(pub_der).digest()[:16]
    signed_header_data = _pb_bytes(1, crx_id)  # SignedData.crx_id

    zip_bytes = zip_path.read_bytes()
    signing_input = (
        b"CRX3 SignedData\x00"
        + struct.pack("<I", len(signed_header_data))
        + signed_header_data
        + zip_bytes
    )
    signature = private_key.sign(signing_input, padding.PKCS1v15(), hashes.SHA256())

    # Verify our own signature before writing out the CRX3 file.
    private_key.public_key().verify(
        signature, signing_input, padding.PKCS1v15(), hashes.SHA256()
    )

    proof = _pb_bytes(1, pub_der) + _pb_bytes(2, signature)
    header = _pb_bytes(2, proof) + _pb_bytes(10000, signed_header_data)

    crx_bytes = b"Cr24" + struct.pack("<II", 3, len(header)) + header + zip_bytes
    dest.write_bytes(crx_bytes)
    print(f"wrote {dest}")
    return True


def _find_chrome() -> Path | None:
    for name in CHROME_EXE_NAMES:
        found = shutil.which(name)
        if found:
            return Path(found)
    return next((c for c in CHROME_EXE_CANDIDATES if c.exists()), None)


def pack_crx(src: Path, zip_path: Path, dest: Path, key: Path) -> None:
    if pack_crx_python(zip_path, dest, key):
        return

    chrome = _find_chrome()
    if chrome is None:
        raise RuntimeError(
            "Neither Python 'cryptography' nor a Chrome/Chromium binary was found "
            "to pack dist/gdocssave-chrome.crx"
        )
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


if __name__ == "__main__":
    chrome_zip = DIST / "gdocssave-chrome.zip"
    zip_dir(ROOT / "chrome", chrome_zip)
    zip_dir(ROOT / "firefox", DIST / "gdocssave-firefox.xpi")
    pack_crx(
        ROOT / "chrome",
        chrome_zip,
        DIST / "gdocssave-chrome.crx",
        ROOT / "build" / "crx-key.pem",
    )

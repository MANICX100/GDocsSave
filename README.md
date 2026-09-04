# GDocsSave — Save to Google Docs

A tiny Chrome + Firefox extension that adds a **"Save to Google Docs"**
right-click context menu for highlighted text. Clicking it opens a new
Google Doc in a new tab with the highlighted text as **both the title and
the contents** of the document.

## How it works

Google Docs supports pre-filling a new document's *title* via URL
(`https://docs.google.com/document/create?title=...`), but has no URL
parameter for the body. So the extension:

1. Opens a new tab at `docs.google.com/document/create?title=<selection>`
   (the same thing `docs.new` points at).
2. Once the editor loads, injects the highlighted text into the document by
   dispatching a synthetic paste event into the Docs editor.

You must be signed in to a Google account for the doc to be created.

## Install — unpacked (development)

### Chrome / Edge / Brave

1. Go to `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** and select the `chrome/` folder

### Firefox

1. Go to `about:debugging#/runtime/this-firefox`
2. Click **Load Temporary Add-on…**
3. Select `firefox/manifest.json`

## Install — packaged

Grab the packages from the [Releases](https://github.com/MANICX100/GDocsSave/releases) page:

- `gdocssave-chrome.zip` — unpacked Chrome extension, zipped (load via *Load unpacked* after extracting, or upload to the Chrome Web Store)
- `gdocssave-chrome.crx` — packed Chrome extension (self-signed; Chrome blocks off-store CRX installs by default, so prefer the unpacked route or the Web Store)
- `gdocssave-firefox.xpi` — Firefox add-on package (unsigned; install on Firefox Developer/Nightly with `xpinstall.signatures.required=false`, or load temporarily via `about:debugging`)

## Build packages yourself

```sh
python build/package.py
```

Outputs go to `dist/`.

## Repo layout

- `chrome/` — Manifest V3 extension (service worker)
- `firefox/` — Manifest V2 extension (background script, gecko ID)
- `build/` — icon + packaging scripts
- `dist/` — built packages (zip / crx / xpi)

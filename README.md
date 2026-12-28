# GDocsSave — Save to Google Docs

[![Latest Release](https://img.shields.io/github/v/release/MANICX100/GDocsSave?style=flat-square&logo=github&label=Release)](https://github.com/MANICX100/GDocsSave/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/MANICX100/GDocsSave/total?style=flat-square&logo=github&label=Downloads)](https://github.com/MANICX100/GDocsSave/releases)
[![Last Commit](https://img.shields.io/github/last-commit/MANICX100/GDocsSave?style=flat-square&logo=git)](https://github.com/MANICX100/GDocsSave/commits/main)
[![GitHub Stars](https://img.shields.io/github/stars/MANICX100/GDocsSave?style=flat-square&logo=github)](https://github.com/MANICX100/GDocsSave/stargazers)
[![GitHub Issues](https://img.shields.io/github/issues/MANICX100/GDocsSave?style=flat-square)](https://github.com/MANICX100/GDocsSave/issues)
[![Repo Size](https://img.shields.io/github/repo-size/MANICX100/GDocsSave?style=flat-square)](https://github.com/MANICX100/GDocsSave)
[![Top Language](https://img.shields.io/github/languages/top/MANICX100/GDocsSave?style=flat-square&logo=javascript&logoColor=white)](https://github.com/MANICX100/GDocsSave)

[![Chrome MV3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?style=flat-square&logo=googlechrome&logoColor=white)](#chrome--edge--brave)
[![Edge & Brave](https://img.shields.io/badge/Edge%20%7C%20Brave-Compatible-FB542B?style=flat-square&logo=brave&logoColor=white)](#chrome--edge--brave)
[![Firefox MV2](https://img.shields.io/badge/Firefox-78%2B%20(MV2)-FF7139?style=flat-square&logo=firefoxbrowser&logoColor=white)](#firefox)
[![Google Docs](https://img.shields.io/badge/Google%20Docs-Integration-4285F4?style=flat-square&logo=googledocs&logoColor=white)](#how-it-works)
[![Zero Dependencies](https://img.shields.io/badge/Runtime%20Dependencies-Zero-brightgreen?style=flat-square)](#repo-layout)
[![Tests](https://img.shields.io/badge/Tests-Bun-f9f1e1?style=flat-square&logo=bun&logoColor=14151a)](#run-tests)
[![Packaging](https://img.shields.io/badge/Packaging-Python%203-3776AB?style=flat-square&logo=python&logoColor=white)](#build-packages-yourself)

Highlight text and press **Alt+Shift+G** or click the **Save to Google Docs**
toolbar button. The extension opens a new Google Doc with the selection as
its title and contents. You can also use the right-click menu.

**Vivaldi and BazQux Reader** — In the Chromium extension, allow access
to `https://bazqux.com` to protect the reader when opening the right-click
menu on a selection that contains an emoji, flag or other character outside
the Basic Multilingual Plane. Without access, use the toolbar or shortcut
for these selections.

Chromium can freeze the page at 100% CPU while preparing “Copy link to
highlight” before you choose a command. On affected selections the extension
briefly marks the clicked element as editable while the browser builds its
native menu, then restores it. You may see editing commands in place of link
options. The full selection, including the emoji, stays intact. The menu
handler runs locally and sends no text to Google until you choose Save.

## How it works

Google Docs supports pre-filling a new document's *title* via URL
(`https://docs.google.com/document/create?title=...`), but has no URL
parameter for the body. So the extension:

1. The shortcut and toolbar read the current selection in the main frame.
   The context menu also works in embedded frames. It uses the browser’s
   selection text on BazQux, where line breaks may become spaces. Elsewhere
   it reads the clicked frame and falls back to menu text after 400 ms.
   The toolbar and shortcut wait up to 10 seconds for a busy page.
2. Opens a new tab at `docs.google.com/document/create?title=<selection>`
   (the same thing `docs.new` points at).
3. Waits for the editor's input area to become editable and sends a paste
   event with the full selection. If the editor ignores the event during
   startup, the extension retries for up to 30 seconds. It stops when a
   handler reads the clipboard data or cancels the event, or when you
   leave the page. If the tab navigates before the script can run, the
   extension tries again on the next editor load. Your system clipboard stays unchanged.

You must be signed in to a Google account for the doc to be created.
The extension cannot confirm that Google saved the text. If the body
is still blank after 30 seconds, copy the original selection and paste it
into the existing document.

## Install — unpacked (development)

### Chrome / Edge / Brave

1. Go to `chrome://extensions` (or `vivaldi://extensions` in Vivaldi)
2. Enable **Developer mode**
3. Click **Load unpacked** and select the `chrome/` folder

### Firefox

1. Go to `about:debugging#/runtime/this-firefox`
2. Click **Load Temporary Add-on…**
3. Select `firefox/manifest.json`

## Install — packaged

Grab the packages from the [Releases](https://github.com/MANICX100/GDocsSave/releases) page:

- `gdocssave-chrome.zip` — unpacked Chrome extension, zipped (load via *Load unpacked* after extracting, or upload to the Chrome Web Store)
- `gdocssave-chrome.crx` — packed Chrome extension (CRX3, self-signed; Chrome blocks off-store CRX installs by default, so prefer the unpacked route or the Web Store)
- `gdocssave-firefox.xpi` — Firefox add-on package (unsigned; install on Firefox Developer/Nightly with `xpinstall.signatures.required=false`, or load temporarily via `about:debugging`)

## Build packages yourself

```sh
python3 build/package.py
```

Outputs go to `dist/`.

## Run tests

```sh
bun test
```

## Repo layout

- `chrome/` — Manifest V3 extension (service worker)
- `firefox/` — Manifest V2 extension (background script, gecko ID)
- `build/` — icon + cross-platform packaging scripts (zip / CRX3 / xpi)
- `dist/` — built packages (`gdocssave-chrome.zip`, `gdocssave-chrome.crx`, `gdocssave-firefox.xpi`)
- `tests/` — automated unit, resource-leak, and performance regression tests

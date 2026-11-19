#!/usr/bin/env python3
"""One-shot Aero Clips -> Wicked Clips rebrand (working copy only).

Run from the workspace root:  python tools/rebrand.py
Idempotent: running twice produces the same files.
"""
from __future__ import annotations

import os
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent

# Longest / most specific first; case-sensitive on purpose.
TEXT_REPLACEMENTS = [
    ("Aero Clips", "Wicked Clips"),
    ("AERO CLIPS", "WICKED CLIPS"),
    ("aero-clips", "wicked-clips"),
    ("Aero Development", "Wicked Development"),
    ("AERO DEVELOPMENT", "WICKED DEVELOPMENT"),
    ("AeroAudio", "WickedAudio"),
    ("AERO CAPTURE", "WICKED CAPTURE"),
    ("Aero Capture", "Wicked Capture"),
    ("Aero_", "Wicked_"),
    ("Aero ", "Wicked "),
    ("Aero", "Wicked"),
    ("AERO", "WICKED"),
    ("aero", "wicked"),
]

VERSION_REPLACEMENTS = [
    ("VERSION 0.8", "VERSION 1.0"),
    ("V0.8", "V1.0"),
    ('"version": "0.8.3"', '"version": "1.0.0"'),
    ("version: 0.8", "version: 1.0"),
]

CODE_FILES = [
    "app/main.js",
    "app/preload.js",
    "app/capture.js",
    "app/renderer.js",
    "app/overlay.js",
    "app/index.html",
    "app/capture.html",
    "app/overlay.html",
    "app/styles.css",
    "app/overlay.css",
    "app/package.json",
    "app/lib/clip-utils.js",
    "app/lib/segments.js",
    "app/lib/updater.js",
    "package.json",
    "electron-builder.yml",
    "README.md",
    "tools/pack-asar.js",
    "tools/verify.js",
    "tools/patch-installed.ps1",
    "tools/restore-installed.ps1",
    "_original/app-update.yml",
]

WORD_REPLACEMENTS = [
    # Logo glyphs: A -> W
    ('<div class="logo-emblem">A<span class="emblem-swoosh"></span></div>',
     '<div class="logo-emblem">W<span class="emblem-swoosh"></span></div>'),
    ('<div class="side-logo">A<span></span></div>',
     '<div class="side-logo">W<span></span></div>'),
    ('<div class="rail-crown">AC</div>', '<div class="rail-crown">WC</div>'),
    # W is wider than A at the same size; keep it inside the 50px emblem box.
    ("font-size:37px;font-weight:1000;font-style:italic;letter-spacing:-7px",
     "font-size:33px;font-weight:1000;font-style:italic;letter-spacing:-3px"),
    (".side-logo{width:43px;height:43px;background:linear-gradient(135deg,#3e0d1b,#140e14);border:1px solid #a92f48;border-radius:12px;display:grid;place-items:center;color:#fff;font-size:28px",
     ".side-logo{width:43px;height:43px;background:linear-gradient(135deg,#3e0d1b,#140e14);border:1px solid #a92f48;border-radius:12px;display:grid;place-items:center;color:#fff;font-size:24px"),
]

# Point the fork at its own (to be created) release channel instead of the
# original publisher's repository.
FEED_REPLACEMENTS = [
    ("https://github.com/cameronjamari68-cell/wicked-clips/releases/latest/download",
     "https://github.com/wicked-development/wicked-clips/releases/latest/download"),
]


def apply(text: str, pairs) -> str:
    for old, new in pairs:
        text = text.replace(old, new)
    return text


def main() -> int:
    changed = []
    for rel in CODE_FILES:
        p = ROOT / rel
        if not p.exists():
            print(f"SKIP (missing) {rel}")
            continue
        original = p.read_text(encoding="utf-8")
        text = apply(original, TEXT_REPLACEMENTS)
        text = apply(text, VERSION_REPLACEMENTS)
        text = apply(text, WORD_REPLACEMENTS)
        text = apply(text, FEED_REPLACEMENTS)
        if text != original:
            p.write_text(text, encoding="utf-8", newline="")
            changed.append(rel)

    # Native helper rename (binary content is unchanged; only the filename and
    # the code references to it change).
    old_bin = ROOT / "bin" / "AeroAudio.exe"
    new_bin = ROOT / "bin" / "WickedAudio.exe"
    if old_bin.exists():
        old_bin.rename(new_bin)
        changed.append("bin/AeroAudio.exe -> bin/WickedAudio.exe")

    print("Rebranded files:")
    for rel in changed:
        print("  " + rel)
    return 0


if __name__ == "__main__":
    sys.exit(main())

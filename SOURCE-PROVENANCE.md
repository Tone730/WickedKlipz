# Source provenance — Wicked Clips 1.0.0

This file records where the recovered source came from, what was reused, and why
the project was not rebased onto the newer 0.8.15 source drop. It is documentation
only; no build or runtime behavior depends on it.

## Lineage

| Artifact | Location | SHA-256 |
|---|---|---|
| Pristine shipped 0.8.3 ASAR | `_original/app.asar` | `45ba959c2838f0c3942abad18a3f0c1bff3553c4e6a8aa2f722c11b44734ab0d` |
| 0.8.15 reference source archive | `C:\Users\Wick\Downloads\AeroClips-0.8.15-original-source.zip` | `c513ccfe44a128b23aedd857c0eaa8c2c2e4e3d2e8e3bce547cdd8a6ee2549e8` |

The working application source in `app/` is a rebranded, repaired and extended
version of the recovered 0.8.3 ASAR. It is **not** a fork of 0.8.15.

## Native audio helper

The recovered build's audio helper had no editable source available, so as of
v1.3.1 it is replaced by a clean-room implementation written from scratch
against the public Windows Core Audio APIs: `native/WickedAudio/WickedAudio.cpp`,
compiled in CI by `tools/build-audio.js` into `bin/WickedAudio.exe`. It speaks
the same command protocol (`devices`, `capture <endpoint-id|default>` writing
float32 48 kHz stereo PCM) through the existing spawn path in `app/main.js`.
No recovered binary is shipped or uploaded by hand.

## Why 0.8.15 was not used as a rebase target

The 0.8.15 archive was inspected as a reference only. It carries hazards that
would regress the current stable build:

- Hardcoded developer log path `C:\Users\jaybb\aero-main.log`.
- Publish/update URL pointing at `cameronjamari68-cell/aero-clips`.
- Aero branding and `Aero_` clip prefix throughout.
- `electron-builder ^25.1.8` instead of the current pinned 26.18.0.
- Dead input-overlay files that would add `uiohook-napi`, a global input hook
  and canvas compositing — explicitly out of scope and unapproved.
- Release notes stop at v0.8.3, so the archive is not a trustworthy changelog.

Only one genuine gap was identified in 0.8.15: an opt-in in-video keyboard/mouse
overlay. It was deliberately **not** ported because it changes saved clips and
adds a global input hook.

## What was rewritten or added after recovery

- Full Wicked Clips 1.0.0 rebrand, App ID `com.wickeddevelopment.clips`, W logo,
  Discords links and installer identity.
- GPU export auto-detect (`h264_amf` → `h264_nvenc` → `h264_qsv` → `libx264`),
  encoder calibration and frame-accurate trim.
- Clean-capture pass: all save/notice toasts are suppressed while recording so
  OS/app overlays are never baked into clips.
- Capture watchdog, health telemetry, quality presets, diagnostics, bookmarks,
  batch/GIF/vertical export, retention and honest updater (disabled).
- Library usability: search/sort, visible-set batch select, favorite hygiene,
  retention visibility.
- Medal-inspired additions: Recently Deleted + Restore, storage breakdown,
  clipboard image/link, save chime, mic test and relative timestamps.

See `REBRAND.md` for the complete build history, QA results and artifact hashes.

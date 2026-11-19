# Wicked Clips 1.0.0

A fully rebranded, enhanced build of the recovered Aero Clips 0.8.3 desktop
recorder. Same capture engine and feature set, new identity, better reliability.

> **This is the working copy.** Do not modify the two safepoints:
> `C:\Users\Wick\AeroClips-RE` (SAFEPOINT A) and
> `C:\Users\Wick\WickedClips-SAFEPOINT` (SAFEPOINT B). See `REBRAND.md`.

## Provenance

| Item | Value |
|---|---|
| Original installer | `C:\Users\Wick\Downloads\AeroClips-Setup-0.8.3.exe` |
| Original `app.asar` SHA-256 | `45ba959c2838f0c3942abad18a3f0c1bff3553c4e6a8aa2f722c11b44734ab0d` |
| Runtime | Electron 45.2.3 / Chromium 156.0.8078.80 |
| Toolchain | Node/npm, `@electron/asar` 4.3.2, `electron-builder` 26.18.0 |
| App ID | `com.wickeddevelopment.clips` |
| Version | 1.0.0 |

The original JavaScript was plain, unminified source inside the shipped ASAR —
no decompilation was required. The `AeroAudio.exe` helper is native PE32+ x64
with no CLI metadata, so only its filename was rebranded; its binary is reused.

## Layout

```
WickedClips/
├─ app/                  working application source (edit this)
│  ├─ main.js            Electron main: lifecycle, FFmpeg pipeline, IPC, tray, updates
│  ├─ preload.js         contextBridge API window.wicked
│  ├─ capture.js         hidden MediaRecorder worker
│  ├─ renderer.js        dashboard UI
│  ├─ overlay.js         side panel UI
│  ├─ lib/               settings, segment selection, updater
│  ├─ assets/icon.ico    W logo (16–256 px)
│  └─ node_modules/      runtime deps
├─ bin/                  ffmpeg.exe, WickedAudio.exe
├─ tools/                pack / patch / restore / verify / rebrand scripts
├─ _original/            pristine 0.8.3 ASAR + saved REA evidence bundle
├─ _installer_payload/   fully extracted original NSIS payload
├─ electron-builder.yml  installer build config
└─ REBRAND.md            change log, test checklist, safepoint promotion rules
```

## Commands

```powershell
npm install      # install pinned toolchain
npm run dev      # launch from source
npm run pack     # rebuild dist-packed/app.asar (+ unpacked FFmpeg)
npm run patch    # hot-swap into C:\Program Files\Wicked Clips (admin required)
npm run restore  # restore the installed app to the original 0.8.3 ASAR
npm run dist     # build dist/WickedClips-Setup-1.0.0.exe
npm run verify   # integrity and branding checks
```

## Where to change things

| Goal | File |
|---|---|
| Branding text, titles, tooltips | `app/*.js`, `app/*.html`, `app/*.css` |
| W logo / app icon | `app/assets/icon.ico`, `.logo-emblem`, `.side-logo`, `.rail-crown` |
| Defaults, replay durations, bitrate | `app/lib/clip-utils.js` |
| Capture / audio / export pipeline | `app/main.js`, `app/capture.js` |
| Library UI, rename, storage readout | `app/renderer.js`, `app/index.html` |
| Segment retention | `app/lib/segments.js` |
| Update feed | `app/lib/updater.js`, `electron-builder.yml`, `_original/app-update.yml` |

## Notes

- Settings and clips live in `%APPDATA%\wicked-clips` — separate from the
  original app, so no existing user data is touched.
- `WickedAudio.exe` is the original native WASAPI helper under a new filename.
  Per-device audio changes require rebuilding that helper separately.
- The update feed points at a placeholder Wicked Clips release channel. Publish
  your own release before relying on auto-update.

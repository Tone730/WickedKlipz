# Wicked Clips

Wicked Clips is a Windows desktop replay recorder and screenshot tool (Electron). It keeps a rolling replay buffer, saves clips on demand, exports Discord-ready media, and includes a frozen-frame screenshot workflow.

> Public source/build workspace for `https://github.com/Tone730/WickedKlipz`.
> The working copy is `C:\Users\Wick\WickedClips`. `C:\Users\Wick\AeroClips-RE` and `C:\Users\Wick\WickedClips-SAFEPOINT` are local fallback safepoints and are not part of normal development.

## What it does

- **Instant replay buffer**: record desktop/game audio+video in the background and save the last N seconds.
- **Game Mode**: pauses capture, silences alerts, and releases hotkeys except resume.
- **Clip library**: preview, rename, favorite, trash/restore, batch export, and storage breakdown.
- **Exports**: Discord MP4, GIF, and 9:16 vertical exports with optional frame-accurate trim.
- **Screenshots**: side-panel Shots tab (full screen one-tap, region, window, recent shots) plus a frozen-frame selector with pen/arrow/box/highlighter/blur/numbered steps/text annotation, undo/redo, PNG/JPG save, optional cursor and capture delay, and local OCR. Screenshots work while replay is in standby and never start it; stills share through the Discord-ready (under 20 MB) and cloud-link flows.
- **Diagnostics**: live capture health, encoder/backend info, export test, and copyable report.
- **Updates**: automatic check with in-app banner, one-click download and restart-to-install (Settings → Updates).
- **Low-resource mode** (Settings, off by default): lower capture bitrate, larger chunks, slower background checks and lighter exports for gaming on modest PCs.
- **Library extras**: clips tagged with their game/window source (searchable), optional storage size cap, clip name prefix, cancel-export, mic cleanup toggle and bookmark-also-saves-clip toggle (all off by default). See `docs/FEATURE-RESEARCH.md` for the related-apps research behind these.

## Safety / product constraints

- **In-app updates**: the installed app checks GitHub Releases on launch (Settings → Updates, on by default), shows a banner when a newer version exists, and downloads/installs only when the user clicks **Update now** → **Restart & install**. No repo or link hunting. See `docs/RELEASING.md`.
- No code signing is configured until an EV certificate is purchased, so SmartScreen may warn on install; update integrity is the SHA-512 in `latest.yml` (see `docs/RELEASING.md`).
- Packaged builds use ASAR. Installed builds must be updated with the full NSIS installer (no hot-swap patching of installed app.asar).
- Full-desktop captures must stay clean: no app UI/overlay/error toast should be baked into saved clips.

## Requirements

- Windows (primary target)
- Node.js/npm
- The app bundles/uses FFmpeg from `bin/` and packaged resources. Neither binary is committed: CI stages `bin/ffmpeg.exe` from `ffmpeg-static` and builds `bin/WickedAudio.exe` from the clean-room source in `native/WickedAudio/` (`npm run build:audio` on Windows). Nobody uploads a binary by hand. Both ship inside the installed app (`resources/bin/`) and are started/stopped by Wicked Clips itself — there is nothing extra to install or run separately. If the selected audio device is unplugged mid-recording, the app switches game sound to the Windows default output and keeps recording. Before a local `npm run dist`, stage FFmpeg the same way, run `npm run build:audio`, then `WC_REQUIRE_BIN=1 npm run verify` to hard-check both.

## Commands

```powershell
npm install
npm run deps:app
npm run dev
npm run verify
npm run pack
npm run dist
npm run smoke
```

Useful notes:
- `npm run verify` runs static integrity/branding/guard checks.
- `npm run smoke` launches a packaged build from `dist/win-unpacked` by default.
- For installed smoke testing, set `WC_SMOKE_EXE` and `WC_SMOKE_FFMPEG`.
- Do not run overlapping smoke sessions; each uses a temporary profile but real capture/export is still expensive.

## Project layout

```text
WickedClips/
  app/                  Electron app source (main/preload/renderers/libs/assets)
  tools/                pack/verify/smoke/hash scripts
  build/                build resources
  bin/                  local helper binaries (not committed)
  dist/                 installer/build output (not committed)
  dist-packed/          packed app.asar output (not committed)
  electron-builder.yml  packaging config
  README.md
  REBRAND.md            detailed change/QA/promotion log
```

## Development map

| Area | Files |
|---|---|
| Main process / capture / exports / tray / hotkeys | `app/main.js` |
| Preload bridge | `app/preload.js` |
| Dashboard UI | `app/renderer.js`, `app/index.html`, `app/styles.css` |
| Capture worker | `app/capture.js`, `app/capture.html` |
| Side panel | `app/overlay.js`, `app/overlay.html` |
| Screenshot selector | `app/screenshot.js`, `app/screenshot.html`, `app/screenshot.css` |
| Shared settings/clip/segment/updater logic | `app/lib/` |
| QA guards / smoke / packing | `tools/` |

## Support

- Discord: https://discord.gg/YwNQdu5pyh
- Issues: https://github.com/Tone730/WickedKlipz/issues

## License

Copyright (c) Wicked Development. All rights reserved.
See [LICENSE](LICENSE).

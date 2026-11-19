# Wicked Clips 0.8.3 — recovered development workspace

This folder contains the **complete readable application source** recovered from the shipped
Windows installer, plus tooling to run, repack, patch and rebuild it. The publisher's
`tarball` is only an update-channel README ("Source code is kept private"), so the installed
ASAR is the only source artifact available.

## Provenance / integrity

| Item | Value |
|---|---|
| Installer | `C:\Users\Wick\Downloads\WickedClips-Setup-0.8.3.exe` (181,881,879 bytes) |
| Installed app | `C:\Program Files\Wicked Clips` |
| `app.asar` SHA-256 | `45BA959C2838F0C3942ABAD18A3F0C1BFF3553C4E6A8AA2F722C11B44734AB0D` |
| Same hash in installer payload | yes — `app-64.7z` → `resources/app.asar` |
| `bin/ffmpeg.exe` SHA-256 | `04E1307997530F9CF2FE35CBA2CA7E8875CA91DA02F89D6C7243DF819C94AD00` |
| Runtime | Electron **45.2.3** / Chromium **156.0.8078.80** (extracted from `Wicked Clips.exe`) |
| App version | 0.8.3 — `com.wickeddevelopment.clips` |
| Update feed | generic provider → GitHub releases latest/download |

**The JavaScript is plain, unminified source — no bundler, no source maps, no decompilation needed.**

## Folder layout

```
WickedClips-RE/
├─ app/                  ← WORKING SOURCE (edit this)
│  ├─ main.js             Electron main process: lifecycle, FFmpeg pipeline, IPC, tray, updates
│  ├─ preload.js          contextBridge API `window.wicked` exposed to all renderers
│  ├─ capture.js          hidden capture worker: MediaRecorder, sources, audio mix
│  ├─ renderer.js         dashboard UI logic (tabs, library, trim, export, settings)
│  ├─ overlay.js          side-panel UI logic
│  ├─ index.html / styles.css          dashboard UI
│  ├─ capture.html / overlay.html/css  worker + side-panel UI
│  ├─ lib/clip-utils.js   settings defaults, validation, formatting, bitrate math
│  ├─ lib/segments.js     rolling segment selection / concat manifest
│  ├─ lib/updater.js      electron-updater wrapper
│  ├─ assets/             icon.ico, concept-scene.jpg
│  └─ node_modules/       runtime deps (electron-updater, ffmpeg-static, …)
├─ bin/                  native binaries copied from the installer payload
│  ├─ ffmpeg.exe          82,797,568 bytes
│  └─ WickedAudio.exe       68,026,812 bytes  (WASAPI helper — binary only, no source shipped)
├─ tools/                 repack / patch / restore / verify scripts
├─ _original/             pristine app.asar + app-update.yml + unpacked sibling (do not edit)
├─ _installer_payload/    fully extracted NSIS payload (app-64.7z → app/) for reference
├─ package.json           dev scripts + pinned toolchain
└─ electron-builder.yml   installer build config
```

## Architecture at a glance

- **Main process** (`main.js`) owns settings (`%APPDATA%\wicked-clips\settings.json`), the clip
  catalog (`clips.json`), global hotkeys, the tray, all IPC handlers, and spawns FFmpeg.
- **Capture worker** (`capture.js`) is a hidden BrowserWindow using `MediaRecorder`. It writes
  2-second MKV segments to `%APPDATA%\wicked-clips\buffer\session_*`; main pipes chunks to FFmpeg
  with `-f segment`, then `saveReplay()` concat-copies the last N seconds.
- **Dashboard** (`renderer.js` + `index.html`) is destroyable on minimize — capture survives in
  the worker/tray. Favorites live in `localStorage`.
- **Side panel** (`overlay.js`) and a small HTML toast window provide always-on-top feedback.
- **Audio**: default path uses Electron display loopback; per-device WASAPI capture uses the
  shipped `WickedAudio.exe` helper (`native/WickedAudio/publish/WickedAudio.exe` in dev,
  `resources/bin/WickedAudio.exe` when packaged).
- **Updates**: `electron-updater` with a generic feed from the publisher's GitHub releases.

## Workflows

### 1. Run from source (fastest for UI/logic changes)

```powershell
npm install
npm run dev
```

Electron 45.2.3 is pinned. In dev, `WickedAudio.exe` is treated as unavailable (loopback fallback),
and update checks report `dev` — that is expected.

### 2. Repack and hot-patch the installed app

```powershell
npm run pack      # → dist-packed/app.asar + app.asar.unpacked
npm run patch     # backups current files to _backups\, then replaces them (needs Administrator)
```

Restart Wicked Clips (including the tray process) afterwards. `npm run restore` puts the pristine
0.8.3 ASAR back. `npm run verify` checks the tree and hashes.

### 3. Rebuild the full installer

```powershell
npm run dist      # → dist/WickedClips-Setup-0.8.3.exe
```

`electron-builder.yml` mirrors the original: `appId`, NSIS target, unpacked `ffmpeg-static`,
`bin/` as extra resources, and the same generic update feed. Use a different version number in
`app/package.json` before publishing a modified build so auto-update does not confuse it with
the official release.

## Where to make common changes

| Goal | File |
|---|---|
| Default settings / replay durations / validation | `app/lib/clip-utils.js` |
| Layout, colors, branding | `app/index.html`, `app/styles.css`, `app/overlay.html`, `app/overlay.css` |
| Dashboard behavior, settings UI, export UI | `app/renderer.js` |
| Capture behavior, codec choice, audio mixing | `app/capture.js` |
| Recording pipeline, FFmpeg args, hotkeys, IPC, tray | `app/main.js` |
| Segment retention rules | `app/lib/segments.js` |
| Update feed / prompts | `app/lib/updater.js`, `electron-builder.yml` |

## Known limits

- The original private repository and build scripts (`BUILD_WINDOWS_INSTALLER.bat`,
  `PUSH_UPDATE.bat`, referenced in comments/UI) were **not** shipped. `electron-builder.yml`
  here is a reconstruction from the installed layout and update metadata.
- `WickedAudio.exe` is a compiled native helper. Only the binary is available — REA confirmed a
  PE32+ x64 image with no CLI metadata (SHA-256 `e97b3c7422aa270a8c9531717556622230101587b99534aed1d1542bc209da5c`),
  so there is no managed source to decompile. Per-device audio changes require rebuilding it.
- REA static analysis of the eight first-party source files completed with no parse failures
  (19,562 AST nodes, 127 findings). It does not observe runtime behavior; node_modules were
  inventoried but not analyzed in detail.

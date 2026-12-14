# Wicked Clips 1.0.0 — rebrand & enhancement record

Status: **COMPLETE — fully tested and promoted to both safepoints.**

## Safepoint discipline

| Path | Role | State |
|---|---|---|
| `C:\Users\Wick\AeroClips-RE` | SAFEPOINT A — pristine recovered 0.8.3 | untouched |
| `C:\Users\Wick\WickedClips-SAFEPOINT` | SAFEPOINT B — byte-for-byte mirror of A | untouched |
| `C:\Users\Wick\WickedClips` | WORKING COPY — every change lives here | active |

Nothing is copied back to either safepoint until the full checklist below passes.
If the working build fails, delete `C:\Users\Wick\WickedClips` and restore it from
SAFEPOINT B — the original, known-good application is always available.

## What changed

### Branding (complete)
- Product name: **Aero Clips → Wicked Clips**, version **0.8.3 → 1.0.0**.
- App identity: `com.aerodevelopment.clips` → `com.wickeddevelopment.clips`.
- All UI copy, window titles, tray tooltips, notifications, toasts, error messages,
  onboarding/guide text and section eyebrows rebranded (150+ occurrences across
  `main.js`, `renderer.js`, `capture.js`, `overlay.js`, all HTML/CSS).
- Side panel title: **Wicked Clips — Side Command Center**; in-app logo words
  **WICKED / CLIPS**; rail monogram **AC → WC**.
- Context bridge: `window.aero` → `window.wicked` (all renderers and preload).
- User-data / settings folder follows the new app name: `%APPDATA%\wicked-clips`.
  Favorite clips key: `wicked-clip-favorites`. Saved clip prefix: `Wicked_...`.
- Native audio helper filename: `AeroAudio.exe` → `WickedAudio.exe`
  (binary content unchanged; only the shipped name and code paths changed).
- Update feed: points at `wicked-development/wicked-clips` releases instead of the
  original publisher. No release exists yet, so the UI correctly reports
  "no releases yet"; set up your own release channel before publishing.
- Build artifact: `WickedClips-Setup-1.0.0.exe`.
- Icon: regenerated `assets/icon.ico` in the original visual language (rounded
  dark tile, red-to-pink gradient rim, top-left accent arc) with the letter **A
  replaced by W**. Multi-resolution: 16/32/48/64/128/256 px.

Functional behaviour was intentionally preserved — same capture engine, IPC
channels, hotkeys, replay segments, export pipeline and settings model.

### Enhancements added
1. **Rename clips** — new Rename button in Library → Preview & Export. Renames
   the file on disk and in the catalog, strips illegal path characters, and adds
   a `_2` suffix on collisions so nothing is ever overwritten.
2. **Low-disk protection** — saving is refused when the clip drive has under
   512 MB free, with a clear message. The rolling buffer keeps recording.
3. **Live storage readout** — dashboard footer shows free drive space and total
   library size; turns red below 2 GB. Tray tooltip shows clip count and replay length.
4. **Non-blocking buffer cleanup** — segment pruning moved from synchronous
   `statSync`/`unlinkSync` on the main thread to an async, overlap-guarded pass.
5. **Background-throttling switches** — the hidden capture renderer and side
   panel are no longer deprioritised when covered by a game.
6. **Cached process metrics** — `app.getAppMetrics()` is now sampled at most
   every 2 seconds instead of on every state broadcast.

### Performance / quality pass (second build)
7. **GPU-accelerated Discord export** — auto-detects a working hardware H.264
   encoder (AMF → NVENC → QSV) once with a tiny probe encode and reuses it for
   every export. AMF is calibrated for its ~20% rate-control overshoot so it
   lands at the intended size in one pass; libx264 remains as an automatic
   fallback if no GPU encoder works. Measured on this PC: ~2.1 s vs ~3.0 s for
   the same 12 s 1280p60 export, with near-identical output size, and the CPU
   is freed while the encode runs.
8. **Sharper downscale** — Discord exports now use bicubic scaling instead of
   `fast_bilinear`, giving crisper text and detail in the reduced-resolution MP4.
9. **Smarter bitrate targeting** — when an export exceeds the attachment limit,
   the next pass now scales the bitrate proportionally to the measured overshoot
   instead of always dropping 26%. This keeps more of the size budget (better
   quality) and adapts to any encoder's rate-control behaviour.
10. **Version string fix** — side panel footer now reads `v1.0` (was a leftover
    `v0.8` from the original build).

### Enhancement features pass (third build)
11. **Live capture health HUD** — dashboard and side panel show real-time FPS,
    bitrate, encoder, and lag/dropped-chunk counts from the running MediaRecorder,
    updated once a second. Shows "standby" when capture is idle.
12. **One-click quality presets** — Low CPU (720p30), Balanced (1080p60) and Max
    Quality (1440p60) buttons in Settings and the side panel apply all related
    capture knobs through the same coordinated restart path as manual changes.
13. **Capture watchdog** — if the capture worker renderer dies or FFmpeg exits
    unexpectedly, Wicked Clips now automatically rebuilds the worker and resumes
    recording (rate-limited to 3 restarts per 5 minutes to avoid crash loops),
    instead of just showing an error and stopping.
14. **Diagnostics panel** — new tab showing FFmpeg version, detected encoder,
    audio backend, OS/runtime versions, live capture state, restart history,
    paths and disk/memory info. Includes a "Copy Report" button and a one-click
    export test that runs the exact GPU/FFmpeg pipeline on a tiny generated clip.
15. **Manual bookmarks** — a global hotkey (default Ctrl+Shift+B) and a side-panel
    button drop timestamp markers while the replay buffer runs. Pressing Save
    converts them into clip-relative markers on the new clip; bookmarks can also
    be added at the playhead of any existing clip. Markers show as ⚑ buttons next
    to the existing ♪ audio-peak highlights.
16. **Batch export** — multi-select clips in the library and export a queue of
    Discord MP4s, GIFs or 9:16 videos in one pass, with progress and a result summary.
17. **Social export formats** — GIF (up to 12 s, two-pass palette/generate with
    automatic downscale if over 30 MB) and 9:16 vertical MP4 (crisp foreground
    over a blurred fill) alongside the original Discord MP4 export.
18. **Frame-accurate trim** — an opt-in checkbox decodes from the start for exact
    in/out points instead of the fast keyframe-aligned input seek. Reuses the GPU
    re-encode path, so both MP4 and vertical exports stay fast.

## Verification checklist (before promoting safepoints)

- [x] `npm install` in the working copy (pinned Electron 45.2.3 / asar 4.3.2)
- [x] `npm run verify` — source tree integrity, no old-name references, W logo present
- [x] `npm run pack` — `dist-packed/app.asar` + unpacked FFmpeg
- [x] `npx electron -e "..."` — `ffmpeg-static` resolves inside the packed ASAR
- [x] `npm run dev` — dashboard opens, W branding visible, no console errors/exceptions
- [x] Start replay buffer, save a clip, confirm `Wicked_...` filename
- [x] Rename that clip, confirm both filename and library update
- [x] Tray tooltip and footer storage readout update correctly
- [x] `npm run dist` — installer builds as `WickedClips-Setup-1.0.0.exe` with W icon and correct version info
- [x] Run the built app from `win-unpacked/resources/app.asar` — full save + rename cycle passes, no exceptions
- [x] **Install the built installer and repeat the smoke test** — silent install (exit 0) + full smoke test of installed app passed, zero exceptions
- [x] **Discord button** repointed from the original Aero invite to `https://discord.gg/YwNQdu5pyh` in both dashboard and side panel; verified in the installed app
- [x] **Installed to a permanent location** `C:\Program Files\Wicked Clips` with a working `Wicked Clips.lnk` on the Public Desktop pointing to the real exe (no temp path)

Performance/quality pass:
- [x] Encoder probe run against the bundled FFmpeg — `h264_amf` works, NVENC/QSV unavailable, libx264 fallback verified
- [x] Benchmarked hardware vs software encode with identical parameters (AMF ~1.5–7× faster, same quality at target size)
- [x] `verify.js` now guards GPU export path, bicubic filter and v1.0 version string
- [x] Real-app CDP end-to-end export (dev build) produced a valid Discord MP4, zero exceptions
- [x] Real-app CDP end-to-end export (**installed build**) produced a valid MP4 in ~0.9 s; state reports `Export AMF GPU`
- [x] Dashboard + side-panel Discord buttons still point to `https://discord.gg/YwNQdu5pyh`
- [x] Reinstalled rebuilt installer (exit 0); installed ASAR hash matches freshly built ASAR; shortcut target correct

Enhancement features pass:
- [x] `node --check` on all changed JS files; `npm run verify` guards all new features (watchdog, health, presets, diagnostics, bookmarks, GIF/vertical, batch, frame-accurate, clip bookmarks)
- [x] CDP dev test: live health telemetry updates, presets apply and paint correctly, diagnostics export test passes (AMF), bookmarks work
- [x] CDP dev test: GIF export, 9:16 vertical export, frame-accurate trimmed MP4, batch export of 2 clips, clip bookmark marker — all produced valid files, zero exceptions
- [x] `npm run pack` + `npm run dist`; built ASAR confirmed to contain every new feature guard
- [x] Packaged build (`win-unpacked`) CDP test: isPackaged FFmpeg loads, GPU export test passes, all new UI present, GIF + batch exports pass, Discord link opens
- [x] **Installed build** CDP test: isPackaged FFmpeg loads, AMF export test passes, all new UI present, GIF + batch exports pass, zero exceptions
- [x] Reinstalled rebuilt installer (exit 0); installed ASAR hash matches freshly built ASAR; desktop shortcut target still correct

Only when **all** boxes are ticked: copy the verified `app/`, `bin/`, config and
tools into both safepoints and record the new hashes here.

## Build hashes (verified working build)

| Artifact | SHA-256 |
|---|---|
| `dist/WickedClips-Setup-1.0.0.exe` | `fa557ffbb3594e557633e6dfa51c52c1b21fe7c6a1ab483496e8dd511e00bb91` |
| `dist/win-unpacked/resources/app.asar` | `af9b239304a9eae9d7a5a8d90022bca998b83f89eb5b203e188df755ecbbbc5e` |
| `dist-packed/app.asar` (hot-swap ASAR) | `7c8f159248f28170710ec6eeccff6b00f377398399cd71ade4c666a5cd916bc5` |
| `app/assets/icon.ico` | `fc0901495c2daa48fac27f915f6700a9e542f04379817b0f5d0b1c3bd4bc412c` |

## Promotion record

All checks passed. On 2026-11-19 this verified build was mirrored (`robocopy /MIR`)
from the working copy into both safepoints:

- `C:\Users\Wick\AeroClips-RE` — SAFEPOINT A (now holds Wicked Clips 1.0.0)
- `C:\Users\Wick\WickedClips-SAFEPOINT` — SAFEPOINT B (now holds Wicked Clips 1.0.0)

Both carry a `SAFEPOINT.md` marker with the hashes. The original pristine Aero
Clips 0.8.3 remains recoverable from `_original/app.asar` and the original
installer in `C:\Users\Wick\Downloads\AeroClips-Setup-0.8.3.exe`.

---

## Performance/quality build — hashes and promotion (2026-11-19)

| Artifact | SHA-256 |
|---|---|
| `dist/WickedClips-Setup-1.0.0.exe` | `026361f66639dbee143b83da6e31f5473891cbaa6fd8999f3607d5ab8a416aab` |
| `dist/win-unpacked/resources/app.asar` | `a1bf52c9e2f7a29b34191de5b670202e34b195f4ac6ca8f17d579993ff3bf108` |
| `dist-packed/app.asar` (hot-swap ASAR) | `f02c3908fa431c0e33e6bbbeb0fa4973770a79a92d7a35a13ccfe2a5875e15f2` |
| `app/assets/icon.ico` | `fc0901495c2daa48fac27f915f6700a9e542f04379817b0f5d0b1c3bd4bc412c` |

All performance/quality checks passed. This build was reinstalled to
`C:\Program Files\Wicked Clips` and verified via CDP end-to-end export before
being mirrored to both safepoints.

---

## Enhancement features build — hashes and promotion (2026-11-19)

| Artifact | SHA-256 |
|---|---|
| `dist/WickedClips-Setup-1.0.0.exe` | `6773ef75a9a0b040c742fb6ed56161a9f7fe0752d6908f56fcd349c092f55346` |
| `dist/win-unpacked/resources/app.asar` | `f60b9346fd67dffb9cac2d5934f66f14a5db071c815beaf2bc9b4bb7d4f472a2` |
| `dist-packed/app.asar` (hot-swap ASAR) | `646f46646ea91df82a9ef969476e0c350ae7f1f6a39cba9be0be92e49030741d` |
| `app/assets/icon.ico` | `fc0901495c2daa48fac27f915f6700a9e542f04379817b0f5d0b1c3bd4bc412c` |

All enhancement checks passed. This build was reinstalled to
`C:\Program Files\Wicked Clips` (installed ASAR matches the built ASAR) and
verified via CDP end-to-end in both the packaged and installed builds before
being mirrored to both safepoints.

---

## Clean-capture fix build — hashes and promotion (2026-11-19)

### What changed

- **Fixed the "random stuff" baked into saved full-desktop clips.** The artifact
  was the *dashboard's own in-app toast*, not codec corruption: `notice()`
  broadcast every notice to the renderer, and `renderer.js` painted it as a DOM
  toast inside the dashboard window, which `desktopCapturer` records. Notices
  emitted while recording are now flagged `quiet`; the dashboard and side panel
  still receive them (so library/clip counters keep working) but paint nothing.
  OS notifications and the separate toast window remain suppressed while
  recording as well.
- `tools/verify.js` now guards the whole `quiet` chain in main, renderer and
  overlay, so this regression cannot return.
- Updater noise: raw electron-updater stack traces are no longer written to
  stderr, and additional `net::ERR_*` connection errors are treated as
  harmless. Friendly update status still reaches the dashboard.
- Matroska H.264 capture, GPU export acceleration, all Batch A/B features,
  branding, Discord link and storage keys are unchanged.

### Verification

- `node --check` on all changed JS files; `npm run verify` — all guards OK,
  including `Clean capture UI : OK`.
- Reproduced the user's real settings exactly: `1080p`, `60 fps`, `balanced`,
  `system` audio, `Entire screen` source, notifications and toasts enabled.
- Packaged build (`dist/win-unpacked`) CDP test passed twice: active rolling
  buffer, non-zero saved `.mkv`, decode OK, **0 error lines**, and no
  "Instant replay is live" text in frame 0 or frame 1 of the saved clip.
- Reinstalled the new installer (exit 0); installed ASAR matches the built ASAR.
- Installed build (`C:\Program Files\Wicked Clips`) CDP test passed with the
  same real settings: active buffer, non-zero saved `.mkv`, decode OK,
  **0 error lines**, clean frame 0 and frame 1.

| Artifact | SHA-256 |
|---|---|
| `dist/WickedClips-Setup-1.0.0.exe` | `3b335d52e4fc92adde736d5fe95868ee737f76822152df9f3970b240de060c2b` |
| `dist/win-unpacked/resources/app.asar` | `8218ac508cfed0e939b4a117d0d77bcaa615036e0481d96fd28d793fa5de4756` |
| `dist-packed/app.asar` (hot-swap ASAR) | `46cbe4b80e1f71372143a57081b5888f7e9184e9d1534629f279a190e201114c` |
| `app/assets/icon.ico` | `fc0901495c2daa48fac27f915f6700a9e542f04379817b0f5d0b1c3bd4bc412c` |

All clean-capture checks passed. This build was reinstalled to
`C:\Program Files\Wicked Clips` and verified end-to-end in both the packaged and
installed builds, then mirrored to both safepoints at git HEAD `9365853`:

- `C:\Users\Wick\AeroClips-RE` — SAFEPOINT A
- `C:\Users\Wick\WickedClips-SAFEPOINT` — SAFEPOINT B

Both safepoints carry an updated `SAFEPOINT.md` marker with the hashes above.

## Frame-rate fix + full QA build — hashes and promotion (2026-11-20)

### What changed

- **Fixed real desktop capture running at ~30 fps while telemetry claimed 60.**
  Chromium treats `maxFrameRate` as a ceiling only: with a maximum and no
  minimum, `getUserMedia` silently delivered 30 fps from the `screen:0:0`
  desktop source even though `track.getSettings().frameRate` reported the
  requested 60. A direct `getUserMedia` probe confirmed it — max-only delivered
  **38 fps**, while adding a matching `minFrameRate` delivered **~55 fps**.
  `capture.js` now requests `{ minFrameRate, maxFrameRate }` together, with an
  automatic max-only fallback for any source that rejects the minimum. The
  health HUD now reflects what the source actually delivers.
- The `30.30 fps` figure FFmpeg shows in a raw saved `.mkv` is a MediaRecorder
  Matroska *header* quirk, not the real frame rate: the frames carry their own
  timestamps, and the app's re-encoded MP4 export reports a correct **60 fps**.
  No re-encode was added to the rolling-buffer path (that would raise CPU cost),
  so capture stays stream-copy/low-overhead.
- No other behavior changed: Matroska H.264 capture, GPU export acceleration,
  clean-capture toast suppression, branding, Discord link and storage keys are
  all unchanged.

### Verification (full QA on the installed build, user's real settings)

- Reproduced real settings exactly: `1080p`, `60 fps`, `balanced`, `system`
  audio, `Entire screen`, notifications and toasts enabled.
- `node --check app/capture.js`; `npm run verify` — all guards OK including
  `Clean capture UI : OK`.
- **45-second soak** with 3 background saves: recorder stayed active the whole
  time, **0 restarts, 0 crashes**, `lastCrashReason` empty, audio active,
  **0 dropped frames**, peak backlog 0.17 MB. All 3 saves succeeded with
  growing sizes (5.4 / 18.5 / 29.3 MB).
- All 3 saved clips decode cleanly (`decode: OK`), contain an Opus stereo audio
  stream, and show **0 black periods**. A frame extracted from a saved clip was
  visually confirmed to be a normal desktop with **no toast, overlay, error
  dialog or app window** painted into it.
- **Presets**: efficient 1280x720/30, high and balanced 1920x1080/60 all applied
  and captured with 0 restarts (1440p is capped at the 1080p physical screen).
- **Exports**: GPU test export via `h264_amf` OK within size limit; Discord MP4,
  vertical 1080x1920 MP4, animated GIF, frame-accurate 2s trim, and a 2-clip
  batch export (2/2) all produced correct, decodable files. Re-encoded MP4
  reports **60 fps**, confirming the real capture rate.
- **Errors**: 0 app/stderr error lines, 0 renderer exceptions; app alive at end
  (`ALIVE: YES`).
- Reinstalled the rebuilt installer (exit 0); installed ASAR matches the built
  ASAR and shortcut target is unchanged.

| Artifact | SHA-256 |
|---|---|
| `dist/WickedClips-Setup-1.0.0.exe` | `63683029244f3fb19ae56d1cf7a7e5f98579bf1426a3c4964ad807bd3e072f49` |
| `dist/win-unpacked/resources/app.asar` | `5d37220edb1c98e7a6fecb0e9bcbad50b6eb359bad26b59415c8585a41694cdf` |
| `dist-packed/app.asar` (hot-swap ASAR) | `93c6bb9185eb1fff4f8736a5f9adfa899bc1aa602418fce37015c1e515f0de7b` |

All QA checks passed. This build was reinstalled to
`C:\Program Files\Wicked Clips` and verified end-to-end, then mirrored to both
safepoints at the commit below:

- `C:\Users\Wick\AeroClips-RE` — SAFEPOINT A
- `C:\Users\Wick\WickedClips-SAFEPOINT` — SAFEPOINT B

---

## Retention + honest-updater + native-preset build — hashes and promotion (2026-11-20)

### What changed

- **Saved-clip retention (keep newest N).** New `maxClips` setting (default 50,
  `0` = unlimited, clamped 0–1000) with a "KEEP NEWEST CLIPS" selector in
  Settings. `clipsToPrune()` sorts by creation time; `enforceRetention()` runs
  at startup, after every save, after exports and on a 5-minute timer. Clips
  feeding an export are protected via `activeClipPaths`, and pruning is deferred
  for the whole duration of a batch so queued clips stay available. Pruned clips
  are removed from the in-memory catalog and the renderer is refreshed *before*
  their files are unlinked, closing a stale-`clip-url` race (a speculative
  preview request for a just-pruned clip now resolves to `null` instead of
  throwing an unhandled IPC error).
- **Auto-update honestly off until a real release exists.** The configured feed
  is a placeholder with no published release, so leaving checks live made
  `CHECK UPDATES` a dead button that always reported "no releases".
  `AUTO_UPDATE_ENABLED=false` now disables feed checks in every build and
  reports `dev`/`unconfigured`; the `CHECK UPDATES` button is disabled with an
  explanatory tooltip. No release was published.
- **No more unsupported 1440p promise.** The physical display is 1920x1080, so a
  1440p preset could never exceed the source. The "Max Quality" preset now uses
  `native` resolution and its label reads "Native · 60 FPS" in both the dashboard
  and the side panel. The HUD/replay-live notice reports the real captured size
  from live telemetry. Manual resolution options are unchanged.
- **Committed runtime smoke test** (`npm run smoke`, `tools/smoke.js`): starts
  the packaged/installed app in an isolated profile, seeds an over-limit library
  to verify retention at startup and after a save, asserts the updater is off and
  the `CHECK UPDATES` button is disabled, checks the new UI controls and preset
  label, starts real capture, saves a clip, decodes it with the bundled FFmpeg,
  checks for restarts/crashes and any app/renderer error, and cleans up. This
  caught the retention preview race described above.
- No change to capture, GPU export acceleration, clean-capture toast suppression,
  branding, Discord link or storage keys.

### Verification

- `node --check` on all edited files; `npm run verify` — all guards OK including
  `Updater off (dev)`, `Clip retention`, `Native preset label`,
  `Runtime smoke test`, `Join Discord link` and `Clean capture UI`.
- `npm run pack` and `npm run dist` succeeded (Electron 45.2.3 / Chromium 156,
  electron-builder 26.18.0).
- Packaged build: 4 consecutive `npm run smoke` runs — all `SMOKE PASS`, 0 app /
  renderer / console errors, 0 dropped frames, 0 restarts, 1920x1080 H.264 clip
  decoded OK each time.
- Reinstalled the rebuilt installer with elevation (exit 0); installed ASAR
  matches the built ASAR. Installed build `npm run smoke`: `SMOKE PASS` —
  retention kept the 3 newest of 4 seeded clips and evicted the next-oldest
  after save, updater state `dev` with the button disabled, UI showed
  `retention=[0,25,50,100,250]` and preset `"Native · 60 FPS"`, capture
  1920x1080 with 0 dropped frames, clip decoded OK, 0 errors.

| Artifact | SHA-256 |
|---|---|
| `dist/WickedClips-Setup-1.0.0.exe` | `4cc9da857e8bdd16d1c36ad5f39187b5408b4452e4bdd6125986258a0b728ad8` |
| `dist/win-unpacked/resources/app.asar` | `0fb1b7950e627ee09c806ebab857cc2e3b2770a2b0ee81d581a09544c789a5b4` |
| `dist-packed/app.asar` (hot-swap ASAR) | `b737ede7eb153b8c1963b173ca67256dcf538452503a40af325f19dddf023f94` |

All QA checks passed. This build was reinstalled to
`C:\Program Files\Wicked Clips` and verified end-to-end in both the packaged and
installed builds, then mirrored to both safepoints at the commit below:

- `C:\Users\Wick\AeroClips-RE` — SAFEPOINT A
- `C:\Users\Wick\WickedClips-SAFEPOINT` — SAFEPOINT B

---

## Audit / hotfix build — hashes and promotion (2026-11-20)

### What changed

A full code audit plus runtime probing (CDP against the packaged app) found and
fixed these issues without changing capture, exports, retention, branding or the
Discord link:

- **Bookmark shortcut did not rebind.** `bookmarkHotkey` was omitted from the
  `rebind` list in `main.js`, so changes were saved but not applied until a full
  app restart. Added it to the rebind list in both direct settings and the
  side-panel hotkey flow.
- **Bookmark shortcut field was blank.** The dashboard's `audioVisualState()`
  and the side panel's `syncConfig()` both omitted `bookmarkHotkey` from their
  hotkey-label loops, so the field showed a placeholder instead of the active
  binding. Both now display it.
- **Side-panel preview race.** The dashboard guards a null `clip-url` response
  (a clip pruned by retention between render and preview), but the side panel
  still assigned it to `video.src`. It now skips null URLs just like the
  dashboard.
- **Favorite thumbnails never loaded.** `renderFavorites()` built `<video>`
  elements but never requested their preview URL; it now calls
  `decorateThumbnail()`.
- **No-op rename created a duplicate.** Renaming a clip to its current name
  passed through `unique()` and produced a `_2` copy. It now detects the
  unchanged path and leaves the file alone.
- **Source refresh could throw while recording.** With no game window available,
  `refreshSources()` tried to switch back to Full Desktop via `settings()`,
  which is rejected during capture. It now shows a clear message and leaves the
  source alone until capture is stopped.
- **Smoke harness cleanup was flaky on Windows.** Transient `EPERM` while
  removing the isolated test profile could fail an otherwise passing run.
  Cleanup now retries and treats non-fatal warnings as warnings.

### Verification

- `node --check` on all 11 source files; `npm run verify` — all guards OK,
  including the new `Bookmark hotkey rebind`, `Side preview null guard`,
  `Favorite thumbnails` and `No-op rename safety` checks.
- `npm run pack` and `npm run dist` succeeded (Electron 45.2.3, electron-builder
  26.18.0).
- Packaged build: multiple `npm run smoke` runs — all `SMOKE PASS` with the new
  runtime hotkey assertions, 0 errors / restarts / dropped frames, 1920x1080
  H.264 clip decoded OK.
- Runtime probes confirmed both hotkey fields now display `CTRL + SHIFT + B`,
  changing the bookmark shortcut updates the field and registers immediately,
  and the side panel shows the new binding.
- Deep integration pass on the packaged build: real capture and save, MP4
  export (60 fps via `h264_amf`), GIF export, vertical 9:16 export, diagnostics
  export test (`PASS`, AMF, within limit), sanitized rename, favorite thumbnail,
  two-clip batch export — all succeeded with 0 app / renderer / console errors
  and 0 restarts.
- Reinstalled with elevation (exit 0); installed ASAR matches the built ASAR.
  Installed build `npm run smoke`: `SMOKE PASS` with 0 errors.

| Artifact | SHA-256 |
|---|---|
| `dist/WickedClips-Setup-1.0.0.exe` | `81e72297fc8d289013fb172403d1d81e32fa28797e47cf56e5687e235295fde1` |
| `dist/win-unpacked/resources/app.asar` | `a99244acbab3770096fa557fe7a88045da8f06e9e320e51c2e48cd49d2aeee35` |
| `dist-packed/app.asar` (hot-swap ASAR) | `0390c38c9cc35ee5978cf77ebadf98e57ca494da9c3cee07d04f72ab8e75dbae` |

All QA checks passed. This build was reinstalled to
`C:\Program Files\Wicked Clips` and verified end-to-end in both the packaged and
installed builds, then mirrored to both safepoints at the commit below:

- `C:\Users\Wick\AeroClips-RE` — SAFEPOINT A
- `C:\Users\Wick\WickedClips-SAFEPOINT` — SAFEPOINT B

## Library usability pass (commit f6af586 + smoke-harness hardening)

Every prior feature and fix is retained. This pass adds:

- **Clip search + sort** in the Clip Library: free-text name filter and five sort
  modes (newest, oldest, largest, longest, name A-Z). A shown/total counter
  appears whenever a filter is active.
- **Select-all / batch scoped to the visible set**, so filtering no longer hides
  which clips a batch action will touch.
- **Favorite hygiene**: stale favorites (deleted or pruned clips) are removed
  from local storage automatically, and each favorite card now has a direct
  unfavorite control.
- **Retention visibility**: the capture status HUD and Diagnostics panel now
  show the active "keep newest N" cap (or Unlimited).
- **Smoke harness hardening**: the runtime smoke test now waits for the
  dashboard DOM before asserting on it, removing a startup race that could
  produce a false `CHECK UPDATES button is not disabled` failure.

### Verification

- `node --check` on all 11 app sources plus `tools/smoke.js`; `npm run verify`
  all guards OK, including four new guards (Library search/sort, Favorite
  hygiene, Batch select visible, Retention visibility).
- `npm run pack` and `npm run dist` succeeded (Electron 45.2.3, electron-builder
  26.18.0, ASAR integrity resource updated).
- Packaged build: 3/3 `SMOKE PASS`, including a full 1920x1080 capture and
  H.264 MKV decode with 0 dropped frames / restarts / errors.
- Elevated NSIS reinstall (exit 0); installed ASAR matches the built ASAR.
  Installed build: 8/8 `SMOKE PASS` after the harness fix, plus one final
  uncontended `SMOKE PASS`.

| Artifact | SHA-256 |
|---|---|
| `dist/WickedClips-Setup-1.0.0.exe` | `5e3801edc494988955f6acdbae73c38626c6e0cee7c920ece022d0fccf612eec` |
| `dist/win-unpacked/resources/app.asar` | `bc58e5b0ad584f5eb61b95070031f4b98019d88bf370fa5301e56c23ce717d4c` |
| `dist-packed/app.asar` (hot-swap ASAR) | `cc5388dd38dccb3166378c6b7ecd38fe5843a0614ea7233666345f1adba971d5` |

All QA checks passed. This build was reinstalled to
`C:\Program Files\Wicked Clips` and verified end-to-end, then mirrored to both
safepoints (`C:\Users\Wick\AeroClips-RE` and
`C:\Users\Wick\WickedClips-SAFEPOINT`).

## Medal-inspired usability additions (commit a187ef6)

Every prior feature and fix is retained. This pass adds only the six low-risk
items explicitly approved after the Medal 44.9.3 audit:

- **Recently Deleted + Restore** — a new Trash tab. Deleting from the library
  moves the clip file into a hidden `.wicked-trash` folder with a small catalog,
  so **Restore** and **Delete forever** are explicit actions. Empty Trash is a
  one-click purge. The old permanent-delete action remains available as
  **Delete Forever** in the library. Startup self-heals stale catalog entries.
- **Storage breakdown** — a read-only, on-demand snapshot of the clip folder
  grouped into Saved clips, Discord exports, Recently Deleted and Segments &
  other, with total/files/free-space. No watcher, poll or background scan.
- **Clipboard copy for still image and link** — Copy Image extracts a single
  1280px-wide PNG frame with the bundled FFmpeg and writes it to the system
  clipboard; Copy Link copies the local `file://` URL (with a clipboard-API
  fallback to the file path). Both run only on click.
- **Sound alert on save** — a short two-tone chime played by the already-running
  capture worker when a clip save completes, including saves triggered by a
  global hotkey while the dashboard is closed. Toggle: Settings → Save sound.
- **Microphone test** — Settings → Test Microphone measures input level for
  2.2 seconds in the permissioned capture worker and reports a peak percentage;
  the stream and AudioContext are always torn down afterwards.
- **Relative timestamps** — library rows, hero text and clip details now show
  "just now / 5m ago / 3h ago / 2d ago", falling back to a calendar date after
  a week. No ticking timer is added; labels refresh when the library repaints.

Technical notes:

- Electron 45 removed `clipboard.writeImage`; the still-image copy uses the
  current `clipboard.write([new ClipboardItem({ 'image/png': Blob })])` API.
  The hidden capture worker also gets `autoplay-policy=no-user-gesture-required`
  so the save chime can sound without a click in that window.
- No new runtime dependencies, no global input hook, no in-video overlay, no
  autostart/services/tasks and no new idle timers. `tools/verify.js` includes
  explicit static guards for all six additions and for the absence of a storage
  polling interval.

### Verification

- `node --check` on all changed app sources: OK.
- `npm run verify`: all guards OK, including six new addition guards.
- `npm run pack` and `npm run dist`: OK (Electron 45.2.3, electron-builder
  26.18.0, ASAR integrity resource updated, no code signing as no EV cert).
- Packaged build `npm run smoke`: `SMOKE PASS`, including a full 1920x1080
  H.264 MKV capture/decode, trash→restore round trip, storage stats, clipboard
  image/path, relative timestamps, settings toggle, mic test, 0 dropped frames,
  0 restarts and 0 app/renderer/console errors.
- Elevated NSIS reinstall (exit 0); installed ASAR byte-identical to built ASAR.
  Installed build `npm run smoke`: `SMOKE PASS` with the same coverage and 0
  errors.
- Desktop shortcut `C:\Users\Public\Desktop\Wicked Clips.lnk` launched
  "Wicked Clips - Capture Studio"; all Wicked/ffmpeg processes were cleaned up.

| Artifact | SHA-256 |
|---|---|
| `dist/WickedClips-Setup-1.0.0.exe` | `6945179ae48b8f832b9d75a7a998a47c6cc4dbfe1cf84722ab1cacebb4641a22` |
| `dist/win-unpacked/resources/app.asar` | `e2e82d32c914d993905610f4395bf92103756078c52c39fb07e0ec6d890981df` |
| `dist-packed/app.asar` (hot-swap ASAR) | `9bf0358ab63cf69714424837f7cfde7221c8eddc6aa87b5d5449767315e219af` |

This build was mirrored to both safepoints
(`C:\Users\Wick\AeroClips-RE` and `C:\Users\Wick\WickedClips-SAFEPOINT`) with
byte-identical installer, ASAR and hot-swap ASAR after the commit hash was
recorded. Both `SAFEPOINT.md` markers were rewritten with the new hashes.

## Bug-fix pass (correctness + reliability)

A read-only audit of the shipped working copy found eight concrete defects.
All are fixed in this build; no features were removed and no new dependency,
overlay, global input hook, autostart entry or idle timer was added.

### Fixed

1. **Rolling-buffer disk leak (High).** Every quality/source change, auto-restart
   or encoder crash created a new `buffer\session_*` folder and never removed the
   old one — hundreds of MB per reconfigure, invisible to Storage breakdown.
   FFmpeg's `close` event now removes the session folder, but only after any
   in-flight save releases its hold on those segments, so a queued save cannot
   be truncated.
2. **Trash → Restore destroyed clip metadata (High).** Duration, kind, created
   date and all bookmark markers were dropped on restore, showing `0s`, disabling
   trim and widening exports. The trash catalog now stores the full clip record
   and restores it with the original id (so favorites stay coherent).
3. **Mic test used an output device ID as an input constraint (Medium).** The
   Settings dropdown lists playback endpoints; Windows input IDs are a different
   namespace, so a specific selection silently tested the default mic. The test
   now always checks the default input that capture actually uses, and is labelled
   "Test Default Mic".
4. **Early capture commands were lost (Medium).** Preset clicks, tray toggles or
   mic tests in the first second after launch (or just after an auto-restart)
   reached a worker with no command listener and hung until timeout. The worker
   now announces `capture-ready`; main queues fire-and-forget commands and
   request/response commands and replays them in order on that signal.
5. **Crashed capture window was orphaned (Medium).** `render-process-gone`
   rebuilt the worker without destroying the dead `BrowserWindow`, leaking one
   per crash; after the restart limit, toggle/save wrote into a corpse. The old
   window is now destroyed on every restart path, including the restart-limit
   path, which also clears the ready flag and pending queue.
6. **Failed recorder start left a 1s health interval running (Medium).** If
   `record-ready` threw, `start()` cleared tracks but not `healthTimer`. It is now
   cleared in the catch and the HUD is reset.
7. **Dead favorites cleanup removed (Low).** `trash-clip` tried to edit a
   `favorites.json` that the app never writes; favorites live in renderer
   localStorage and are pruned there.
8. **Stale storage panel after trash (Low).** The `trash` event now refreshes the
   Storage breakdown as well as the bin list, so totals update immediately.

Also hardened: `tools/smoke.js` now waits for two real rolling-buffer segments
instead of assuming a static headless/RDP desktop has produced them in 8s, and
asserts trash/restore metadata plus the absence of leaked session directories.

### Verification

- `node --check` on all app and tool sources: OK.
- `npm run verify`: all guards OK, including six new bug-fix guards.
- `npm run pack` / `npm run dist`: OK.
- Packaged build `npm run smoke`: **SMOKE PASS** — full 1920×1080 H.264 MKV
  capture/decode, bookmark → trash → restore metadata round trip, storage stats,
  clipboard image/path, mic test, three reconfigures while recording leaving one
  buffer session, 0 dropped frames, 0 restarts and 0 app/renderer/console errors.

| Artifact | SHA-256 |
|---|---|
| `dist/WickedClips-Setup-1.0.0.exe` | `b50c9a4aa82fbeaddb62314ba2e6c4f2ef6ff8518bcfea9e3cdef8a3b093752b` |
| `dist/win-unpacked/resources/app.asar` | `2f495f379ca12e01aa7686531e8d654f78658cc378bfa12c338efcd98a848141` |
| `dist-packed/app.asar` (hot-swap ASAR) | `00b1dd8428d6152997a37e69ddce43b3e6934eb6fe2d5ea569c9cfa4aa7d0ce3` |

## Built-in screenshot tool (frozen-frame region + full screen)

Adds a screenshot tool that is easier and safer than the Windows Snipping Tool
for this app: one frozen display frame is captured with `desktopCapturer`
**before** the selector exists, then a frameless, content-protected selector
window shows that still frame as its backdrop. There is no live desktop stream
in the selector, no global hotkey, no raw mouse/keyboard hook and no capture of
the selector's own UI.

- Dashboard **Screenshot** button, tray **Take Screenshot** item and a dedicated
  `screenshot.html` / `screenshot.js` / `screenshot.css` selector window.
- Drag any region on the frozen frame or choose **Full Screen**; Esc / Cancel
  closes without saving. Selector is shown only after the frame is ready.
- Commit path crops the original `nativeImage` in main for pixel-exact region
  coordinates, writes a unique PNG to the clip output folder, copies PNG bytes
  to the clipboard with Electron 45's `ClipboardItem` API and inserts a
  `kind:'still'` library record. Retention, storage totals and Recent library
  understand screenshots.
- Image-aware previews in the dashboard hero/library/mini panes, recent/favorite
  thumbnails and the side panel; video-only
  export/trim/bookmark controls are disabled for stills instead of producing
  broken previews or FFmpeg errors.
- Shared `writeClipboardPng()` keeps copied video stills and screenshots on the
  same code path. Capture overlays and app errors remain excluded from saved
  full-desktop clips.
- Smoke harness now uses CDP `/json/list` with a hard timeout (the installed
  first launch could stall `/json`) and a longer dashboard readiness poll with
  diagnostics on timeout.

Commit: `f382830`

### Verification

- `node --check` clean on all app and tool sources.
- `npm run verify`: all guards OK, including seven new screenshot guards.
- `npm run pack` / `npm run dist`: OK.
- Packaged build `npm run smoke`: **SMOKE PASS** — full H.264 capture/decode,
  clipboard, retention, trash/restore metadata, mic test, one buffer session
  after reconfigures, 0 errors, plus full-screen and region PNG captures with
  clipboard result, PNG header/dimensions and `kind:'still'` library entries.
- Elevated NSIS reinstall (exit 0); installed ASAR byte-identical to built ASAR.
- Installed build `npm run smoke`: **SMOKE PASS** with the same screenshot and
  stability coverage, 0 app/renderer/console errors.
- Desktop shortcut `C:\Users\Public\Desktop\Wicked Clips.lnk` launched
  "Wicked Clips - Capture Studio"; no Wicked/ffmpeg processes remained.

| Artifact | SHA-256 |
|---|---|
| `dist/WickedClips-Setup-1.0.0.exe` | `91290a120597585964a36bf98c657096ad1d82b243992c036a5b7813a1191bf6` |
| `dist/win-unpacked/resources/app.asar` | `9970c82bf43fda27c90c6f5a51247b9c3999ca4d8ce047ee8431236c9ca92008` |
| `dist-packed/app.asar` (hot-swap ASAR) | `822b1f0c94260d7c95351a8b7abdb5c29dee8b0c30c0cadd7816e2f74b65db65` |

## Minimize keeps the app alive

Fixed a regression where pressing the custom minimize button appeared to close
the app. The old handler intercepted the Electron `minimize` event, prevented a
normal minimize and destroyed the dashboard window; because the last window was
gone and `window-all-closed` had no `preventDefault`, Electron quit the tray
host as well.

- `app/main.js`: removed the custom `minimize` handler so `—` is a real Windows
  minimize and preserves the dashboard renderer. `window-all-closed` now calls
  `e.preventDefault()` unless the tray **Quit** item set `shouldQuit`, so hiding
  to tray or closing a window never exits the app unintentionally.
- `app/index.html`: the `—` button tooltip is now **Minimize**; `×` remains
  **Hide to tray**.
- `tools/verify.js`: static guard rejects any restored `win.on('minimize')`
  handler and requires the guarded `window-all-closed` path.
- `tools/smoke.js`: runtime regression check calls minimize, asserts the
  dashboard target and app process are still alive, then restores the window.

Commit: `e273fda`

### Verification

- `node --check` clean on all app and tool sources.
- `npm run verify`: all guards OK, including the new minimize guard.
- `npm run pack` / `npm run dist`: OK.
- Packaged build `npm run smoke`: **SMOKE PASS**, including the new minimize
  check plus full H.264 capture/decode, clipboard, retention, trash/restore
  metadata, mic test, one buffer session after reconfigures, full-screen and
  region PNG screenshots, and 0 app/renderer/console errors.
- Elevated silent NSIS reinstall (exit 0); installed ASAR byte-identical to
  built ASAR.
- Installed build `npm run smoke`: **SMOKE PASS** with the same minimize,
  capture, screenshot and stability coverage.
- Desktop shortcut still targets `C:\Program Files\Wicked Clips\Wicked Clips.exe`;
  no Wicked/ffmpeg processes remained after the final checks.

| Artifact | SHA-256 |
|---|---|
| `dist/WickedClips-Setup-1.0.0.exe` | `AF520E93E54C8F742B12C8423D724D97363DA953DC083BB391BE35B3C6DE51FD` |
| `dist/win-unpacked/resources/app.asar` | `9E3C74C6EB65FB2A7B6D6FF474FCEFB95BADC8F10B94A5D293E54972C741707A` |
| `dist-packed/app.asar` (hot-swap ASAR) | `F096AB89AD6FD51005A11CB6F5BA351B5E6B2E423FC12CDBA107A2E7378386F9` |

## Full bug/redundancy audit + error sweep (2026-11-21)

A final read-only audit across main, capture, UI, packaging and tooling found
and fixed additional correctness defects. No features were removed; no new
background timers, global hooks, autostart entries or dependencies were added.

### Fixed

1. **Capture worker commands could interleave.** `capture.js` now serializes all
   `capture-command` messages through `commandQueue`, so reconfigure/toggle/restart
   cannot race inside `stop()`/`start()` and silently drop one another.
2. **Old encoders could corrupt live capture state.** FFmpeg `error`/`close` now
   clear `recording`/`engine` only when the exiting process is the current engine.
3. **Restart budget could strand pending requests.** Pending captures are rejected
   before the restart-limit bailout, timed-out requests remove their exact queued
   command object, and overload restarts converge instead of leaving stale state.
4. **Queued saves could lose their segment folder.** The session directory is held
   before a save is queued. Session cleanup now uses an `AbortController`: if a hold
   appears while removal is in flight, the removal aborts and re-arms cleanup after
   release instead of deleting segments or leaking the directory.
5. **Queued saves used the wrong replay window.** Save time is frozen at request
   time for segment selection, bookmark markers and clip creation; a delayed job no
   longer pulls in later footage or misattributes bookmarks.
6. **Bad audio devices created orphan session folders.** The selected output is
   validated before `session_N` is created.
7. **Side-panel FPS selector collided with the health HUD.** The health readout keeps
   `id="sideFps"`; the configuration select is now `id="sideFpsSelect"` with all refs
   updated.
8. **Export Recent ignored the selected clip and misapplied trim.** The side panel
   tracks the actual latest export target and only applies trim controls to the
   selected clip.
9. **Screenshot selector races.** Esc/Cancel is blocked while a commit is in flight,
   `pointercancel` drops the pending one-shot `pointerup` listener, and a main-process
   `screenshotCommitting` guard prevents blur from destroying the selector before the
   commit reply arrives.
10. **Unhandled renderer promises.** Side-panel, folder-open and folder-picker calls
    now report failures instead of leaking rejected promises.
11. **Dead code removed.** Unused bitrate/constraint helpers, stale event allowlist
    entries, a dead listener and unused CSS were removed; `sha256` hashing is shared.
12. **Packaging slimmed.** Dev-only `ffmpeg-static` is excluded from the ASAR; the
    packaged app still uses `resources/bin/ffmpeg.exe`.
13. **Smoke harness hardened.** Real minimize state, real dashboard Screenshot button,
    pointer-drag region capture, display-derived capture size, child-process cleanup,
    per-PID temp/debug ports, shared CDP helpers, and CDP deadlines prevent silent
    hangs and false failures.

### Verification

- `node --check` clean on all app/tool sources; `git diff --check` clean.
- `npm run verify`: all guards OK, including 18 new audit guards.
- `npm run pack` / `npm run dist`: OK (Electron 45.2.3, electron-builder 26.18.0).
- Packaged build: three consecutive `npm run smoke` runs passed after the final
  fixes (two back-to-back after the harness deadline change), each with 0 app,
  renderer and console errors, 0 dropped frames, 0 restarts, H.264 decode OK,
  one buffer session after reconfigures, no surviving child processes, and both
  full-screen and pointer-drag PNG screenshots.
- Elevated silent NSIS reinstall (exit 0); installed ASAR byte-identical to the
  freshly built ASAR. Installed ASAR contains no `ffmpeg-static` files.
- Installed build `npm run smoke`: **SMOKE PASS** with the same minimize, capture,
  screenshot and stability coverage; 0 app/renderer/console errors.
- Desktop shortcut still targets `C:\Program Files\Wicked Clips\Wicked Clips.exe`;
  no Wicked Clips, FFmpeg or WickedAudio processes remained after final checks.

Commit: `2acd71a`

| Artifact | SHA-256 |
|---|---|
| `dist/WickedClips-Setup-1.0.0.exe` | `D30174D93EFA1B14FD81123F937F83302EAC3064C273CDEC9D3AAE22E30A3D5A` |
| `dist/win-unpacked/resources/app.asar` | `A0B1C8E1B06EFDDD2A3EB29E28CB15AFE20C38098747536BF4C6056C281BF373` |
| `dist-packed/app.asar` (hot-swap ASAR) | `B73BC07829A45341B91D6619ADE11F496ACA0A9876402951F0165E2292E98760` |

## Screenshot v2, favicon, gaming/performance and guaranteed exit (2026-11-21)

Code commit: `d3bffd0`

### Added / improved

1. **Snipping Tool-like screenshot controls.** Region, full-screen and window
   capture; delayed recapture; magnifier and coordinate readout; resize handles;
   pen/highlighter/eraser annotation with undo; and a review bar with Copy,
   Save and Copy & Save. The selector still draws over a frozen desktop frame,
   so the overlay is never baked into a saved PNG.
2. **Bundled OCR.** `tesseract.js@7.0.0` plus `app/tessdata/eng.traineddata.gz`,
   with the full worker dependency tree unpacked by `pack-asar.js`. The OCR
   worker is session-scoped and torn down when the selector closes.
3. **Working global screenshot hotkeys.** `Super+Shift+S` remains the primary
   request; Windows 11 reserves it, so the approved reliable fallback
   `Control+Shift+Alt+S` is registered and reported as **Active**.
4. **Favicon.** Both `index.html` and `screenshot.html` now reference the
   branded `assets/icon.ico`.
5. **Guaranteed screenshot exit.** An always-visible toolbar **✕ Exit** button
   calls `cancelScreenshot()` directly, a single Escape always exits screenshot
   mode even mid-commit, the hotkey/button is a true toggle, and a main-process
   `before-input-event` backstop works even if selector JavaScript is wedged.
   A ready watchdog, bounded capture/window-list/commit/OCR calls and an
   unconditional cancel handler prevent a stuck hidden selector.
6. **Game Mode.** A settings toggle, tray item and `Control+Shift+Alt+G`
   hotkey pause the replay buffer, silence notifications/toasts/sounds, hide
   the side panel, release every global hotkey except the resume key, and then
   restore the exact pre-pause buffer state. It also stops the capture worker
   from auto-starting while active.
7. **Lower idle and gaming cost.** The side panel now uses `showInactive()` and
   ordinary topmost instead of stealing focus or `screen-saver` topmost;
   capture chunks moved from 500 ms to 1 s, health polling from 1 s to 2 s,
   side-panel polling from 8 s to 15 s, and defaults to 720p/30/efficient.
   The hidden capture renderer keeps the throttling overrides it needs to stay
   punctual; Game Mode is the switch that actually stops work during a game.
   Smoke cleanup now kills the whole Electron process tree on every path.
8. **QA guards.** `verify.js` locks in the new screenshot, OCR, unpack, favicon,
   exit, watchdog, Game Mode and performance contracts. `smoke.js` verifies the
   Exit button, OCR, repeat capture, annotations, window picker, Game Mode
   pause/resume and clean child-process teardown.

### Verification

- `node --check` clean on all app/tool sources; `git diff --check` clean.
- `npm run verify`: all guards OK.
- `npm run pack` and `npm run dist`: OK with Electron 45.2.3, electron-builder
  26.18.0, `@electron/asar` 4.3.2, FFmpeg 6.1.1 and Node v26.13.1.
- Three consecutive non-overlapping packaged `npm run smoke` runs: **SMOKE PASS**
  each, including screenshot Exit/OCR/timer/window/annotation coverage and Game
  Mode pause/resume; 0 app, renderer and console errors; no surviving processes.
- Elevated silent NSIS reinstall: exit `0`; installed ASAR byte-identical to
  the built ASAR; desktop shortcut still targets
  `C:\Program Files\Wicked Clips\Wicked Clips.exe`.
- Installed build `npm run smoke`: **SMOKE PASS** with the same coverage;
  0 app/renderer/console errors and no Wicked, FFmpeg or WickedAudio survivors.
- Hotkey status in the packaged/installed smoke run: `Super+Shift+S` is
  `Reserved by Windows or another app`; `Control+Shift+Alt+S` is `Active`.

| Artifact | SHA-256 |
|---|---|
| `dist/WickedClips-Setup-1.0.0.exe` | `E4E1A6351F79A0CAF7388696A63CAA376CE49C62E4FF412849089D3B90B41F16` |
| `dist/win-unpacked/resources/app.asar` | `D1E50D610AD49DDD4B5B9621CF82BFB37207FC21F6FA623B7E59BE757E2F8DC0` |
| `dist-packed/app.asar` (hot-swap ASAR) | `02b9a10d4f718e3863b3b2647a74a577dacbe9e38341925d02f2d37095eb59e4` |

## Final audit fixes and re-promotion (2026-11-23)

Code commit: `dd3da06736a2364a8690308d40aba2d3a3b24d88`

### Fixed / hardened

1. **Game Mode state is now intent-based.** `captureDesired` tracks what the
   user asked for instead of `recording` telemetry, so a start that is still in
   flight cannot escape the pause. Toggle sends explicit `start`/`stop`, and
   the serialized capture-worker queue lets a queued stop win after an early
   start. `recordReady()` adopts auto-start intent but cannot overwrite a Game
   Mode pause. A replaced capture renderer can no longer burn the restart
   budget of its healthy replacement.
2. **Settings Game Mode toggle actually works.** The capture-source button
   keeps `#gameMode`; the settings checkbox is now `#gameModeToggle`. A guard
   rejects any duplicate DOM ids in `index.html`.
3. **CSP stays strict.** The Discord glyph's inline `style` moved to CSS, so
   `style-src 'self'` is not violated. The dead "PUSH_UPDATE" text is gone and
   the button is visibly `UPDATES OFF` and disabled.
4. **Screenshot lifecycle is tighter.** Sender validation on cancel, an open
   generation guard against a late desktop frame, unified teardown on `closed`,
   a window-picker request token, a Timer Snap re-entry guard, and one geometry
   calculation per size readout. The stale `media-src` directive and the
   contradictory `Re-select — Esc` tooltip were removed.
5. **QA can no longer false-pass.** Renderer `console.error` output is fatal,
   CDP handshakes have a deadline, Exit/restore/annotation/retention polls are
   bounded, and annotation gestures target the live canvas. Three intermittent
   harness timing races were fixed in `smoke.js`; no app behavior was relaxed.
6. **Packaging cleanup.** The unused GitHub publish feed is removed,
   `npm run patch` / `npm run restore` are gone, both procedural scripts now
   refuse to hot-swap an integrity-protected installed build unless explicitly
   overridden, `npm run deps:app` was added, and the unused ignored
   `_installer_payload\` staging tree (~756 MB) was deleted.

### Verification

- `node --check` clean on all first-party app/tool sources; `git diff --check`
  clean.
- `npm run verify`: all guards OK, including new unique-DOM-id, CSP, Game Mode
  intent, screenshot generation, capture-worker identity and smoke-failure
  guards.
- `npm run pack` and `npm run dist`: OK with Electron 45.2.3, electron-builder
  26.18.0, `@electron/asar` 4.3.2, FFmpeg 6.1.1 and Node v26.13.1.
- Three consecutive non-overlapping packaged `npm run smoke` runs: **SMOKE PASS**,
  with 0 app/renderer/console errors and no surviving processes.
- Elevated silent NSIS reinstall: exit `0`; installed ASAR byte-identical to
  `dist/win-unpacked/resources/app.asar`.
- Installed build `npm run smoke`: **SMOKE PASS** with the same coverage; 0
  app/renderer/console errors and no lingering Wicked Clips, FFmpeg or
  WickedAudio processes.
- Desktop and Start Menu shortcuts target
  `C:\Program Files\Wicked Clips\Wicked Clips.exe`.
- ASAR integrity remains enabled: installed builds are updated with the full
  NSIS installer, never an ASAR hot-swap.

| Artifact | SHA-256 |
|---|---|
| `dist/WickedClips-Setup-1.0.0.exe` | `75ACC24B762E5BE9970DECF8A08F887171F05AC5CCCAA702B82F4857A5FE7C12` |
| `dist/win-unpacked/resources/app.asar` | `3A66BAA50991B8CEDE67BDA8EA4E005228C3BD46C17596B561267AC4F5C6A623` |
| `dist-packed/app.asar` (hot-swap ASAR) | `E4C7072821CC212FFC4BF06E2788A6199430BDE86F144528CE2516FB659A3F69` |

## Crash and save hardening with re-promotion (2026-12-14)

Code commit: `ae0276a7e47f63d826250e97c83ff71f08c2d1be`

### Fixed / enhanced

1. **Unexpected errors no longer take the app down.** The main process now
   contains `uncaughtException` and `unhandledRejection`, records the reason,
   rate-limits the notification, and keeps replay capture alive. Both the
   dashboard and hidden capture worker report their own script errors and
   rejected promises instead of failing silently; dashboard error toasts stay
   hidden while recording so saved clips remain clean.
2. **A dead dashboard is rebuilt.** A genuine dashboard renderer exit is now
   rate-limited and followed by a bounded reload from the tray, matching the
   capture worker's existing recovery behavior.
3. **Short replay buffers save reliably.** Segment selection excludes the
   segment FFmpeg is still writing only when a completed segment exists; if
   the buffer is very short, it falls back to the latest segment instead of
   reporting a false "warming up" failure. The queued job re-applies the same
   choice at execution time, preserving the frozen request time for bookmarks
   and clip metadata.
4. **Save failures are visible and diagnosable.** The latest save error is
   captured, cleared on success, surfaced in state and Diagnostics, and
   verified by static guards alongside the crash/recovery paths.

### Verification

- `node --check` clean on all first-party app/tool sources; `git diff --check`
  clean.
- `npm run verify`: all guards OK, including new Crash guards, Save failure
  visibility and the updated frozen replay-window check.
- `npm run pack` and `npm run dist`: OK with Electron 45.2.3, electron-builder
  26.18.0, `@electron/asar` 4.3.2, FFmpeg 6.1.1 and Node v26.13.1.
- Three consecutive non-overlapping packaged `npm run smoke` runs: **SMOKE
  PASS** each, including real save/FFmpeg decode, screenshot Exit/OCR/timer/
  window/annotation coverage, and Game Mode pause/resume; 0 app, renderer and
  console errors; no surviving processes.
- Elevated silent NSIS reinstall: exit `0`; installed ASAR byte-identical to
  `dist/win-unpacked/resources/app.asar`.
- Installed build `npm run smoke`: **SMOKE PASS** with the same coverage; 0
  app/renderer/console errors and no lingering Wicked Clips, FFmpeg or
  WickedAudio processes.
- Desktop and Start Menu shortcuts target
  `C:\Program Files\Wicked Clips\Wicked Clips.exe`.
- Auto-update stays off; `CHECK UPDATES` stays disabled; no release was
  published and no signing certificate was used.

| Artifact | SHA-256 |
|---|---|
| `dist/WickedClips-Setup-1.0.0.exe` | `F4A522C35713F4F05CB218FE2C0F4388D1A6AB981708CA860F796969D19E70C1` |
| `dist/win-unpacked/resources/app.asar` (same as installed) | `AA0AC97E4243BB4B59C0646C46BD2ECA45B88AAABC344CB4FEA71501B1254170` |
| `dist-packed/app.asar` (hot-swap ASAR) | `15DD520C00A2A4C9219A7CCE10A641D5C98152230C82E838CCF640FAED95145A` |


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

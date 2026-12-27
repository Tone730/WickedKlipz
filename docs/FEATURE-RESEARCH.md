# Feature research — related apps (ideas only)

Researched 2026-12-26 for the v1.2.0 feature pass. **Ideas only**: no code, assets
or branding were copied from any app below. OBS Studio, ShareX and Flameshot are
GPL-licensed and the rest are proprietary, so their code cannot enter this
proprietary app; every shipped feature is our own implementation.

| App | License | Standout ideas | Adopted / skipped |
|---|---|---|---|
| NVIDIA App / ShadowPlay | Proprietary | Instant Replay hotkey, gallery sorted by game, separate mic track, overlay stats | Adopted: source (game/window) tagging + search. Already had: replay hotkey, presets. Skipped: AV1/240fps (hardware-gated), Highlights auto-clip (per-game integration). |
| AMD Record & Stream (ReLive) | Proprietary | Instant Replay up to 20 min, GIF creation, scene editor | Already had: GIF export, trim. Skipped: streaming. |
| Xbox Game Bar | Proprietary | Background recording, "record what happened", widgets | Already had: rolling buffer. Skipped: widget platform. |
| Medal | Proprietary | Game auto-detection, auto-clipping events, bookmarks in long recordings, local storage limit with oldest-first delete, library sorted by game | Adopted: storage size cap (off by default), source tagging, bookmark-saves-clip toggle. Skipped: cloud links/accounts, auto-clip event detection (per-game hooks, heavy), webcam overlay. |
| Outplayed / SteelSeries Moments | Proprietary | Auto highlights per game, timeline bookmarks | Already had: audio-peak highlights (local, cheap), bookmarks. Skipped: per-game event engines. |
| OBS Studio | GPLv2+ | Replay buffer, filename formatting, separate audio tracks, hotkey conflict warnings | Adopted: clip name prefix, hotkey conflict statuses (already present, hardened). Skipped: scenes/sources, streaming, separate tracks (needs capture-pipeline rework; roadmap). |
| ShareX | GPLv3 | Region/window capture, annotation, OCR, after-capture actions, naming patterns | Already had: region/full/window, annotation, OCR, copy/save. Adopted: naming prefix. Skipped: uploaders (cloud), scrolling capture (fragile stitching; roadmap). |
| Greenshot / Flameshot | GPL | Annotation tools, delay capture | Already had: pen/highlighter/eraser, delay timer. Roadmap: text/arrow tools. |
| ScreenToGif | MS-PL | GIF recording/editing, frame editing | Already had: GIF export with size ladder. Skipped: frame editor (scope). |
| Electron capture tools (various) | MIT/GPL mix | MediaRecorder + desktopCapturer patterns | Already our architecture; no code taken. |

## Shipped in v1.2.0 (own implementation, toggles off by default)
- Storage size cap (GB) with oldest-first pruning — off by default.
- Clip source tagging (game/window name) + library search by source.
- Cancel Export button (kills the encode, original untouched).
- Mic cleanup toggle (noise suppression + echo cancellation) — off by default.
- Bookmark-also-saves-clip toggle — off by default.
- Clip name prefix setting (sanitized).

## Roadmap (not shipped, why)
- Separate mic/game audio tracks + volume sliders: capture pipeline rework, needs Windows proof.
- Per-game quality profiles / auto-detect: needs a game database or window watcher (background load).
- Auto-clipping on kills/events: per-game integration, anti-cheat risk, heavy.
- Scrolling screenshot: stitching is fragile across apps.
- Cloud share links: accounts/hosting/cost — out of scope for a local tool.
- Push-to-talk: global key-up detection needs a low-level hook.

## Sources
- Medal recording overview: https://support.medal.tv/support/solutions/articles/48001157618
- Medal settings / storage limit: https://support.medal.tv/support/solutions/articles/48001271487-getting-to-know-medal-s-settings
- Medal screen recorder: https://medal.tv/learn/screen-recorder-pc
- OBS replay buffer guide (GPLv2+ noted): https://iamtuber.com/gear/obs-studio-replay-buffer/
- NVIDIA Instant Replay guide: https://vgsources.com/unlocking-the-power-of-nvidia-instant-replay-a-step-by-step-guide/
- NVIDIA ShadowPlay guide: https://gamerhardware.org/nvidia-shadowplay-recording-guide/

# Medal vs Wicked Clips — feature comparison

Researched 2026-12-27 from Medal's public pages (medal.tv/compare/*, updated
Dec 2026) and public reviews. Ideas only — no Medal code, assets, or branding
used. Medal is a social clipping platform (accounts, feed, cloud, mobile app);
Wicked Clips is a local-first Windows app with no account. That difference is
deliberate: everything below is judged by "does it help John clip and share,
without accounts, cost, or anti-cheat risk?"

| Feature | Medal | Wicked Clips |
|---|---|---|
| Instant replay hotkey | Yes, 15s–10min buffer, any GPU | Yes, 15s–5min, any GPU, Game Mode |
| Auto-clipping game events (kills/aces) | Yes, supported games | **Missing — skipped on purpose** (per-game hooks = anti-cheat risk) |
| Full session recording | Yes | Partial (replay buffer + save; no long-form record mode) |
| Editor: trim | Yes | Yes (trim before export, frame-accurate option) |
| Editor: captions/text overlay | Yes | **Added Phase 8** (caption on Discord-ready export) |
| Editor: slow-mo/effects/montage/memes | Yes | Missing |
| Bookmarks/markers | Partial | Yes (bookmark hotkey, audio-peak highlights, click-to-jump markers) |
| Labels/tags/search by game | Yes (game/hashtag/person) | **Added Phase 8** (label + tags + source, searchable) |
| Share link | Instant, auto-uploaded, embeds on Discord | Yes, click-to-upload Catbox link (toggle off by default; no auto-upload) |
| Discord-ready file under free limit | Via link/embed | Yes — compressed file under 20 MB + full-quality ZIP parts |
| Cloud storage/sync | Yes, account-based, Premium tiers | Partial (Catbox links; no account, no sync) |
| Separate audio tracks (game/mic/Discord) | Yes, multi-track | Partial (system/mic/both mixed; per-device output; no separate tracks) |
| Vertical 9:16 export | Yes | Yes |
| GIF export | Partial | Yes |
| Screenshot + annotation + OCR | No | Yes (Wicked Clips only) |
| Social feed/friends/profile | Yes, core product | **Missing — skipped** (accounts/moderation/cost) |
| Mobile app | Yes | Missing |
| Watermark | Free downloads watermarked | Never |
| Price | Free + Premium | Free, no account |

## Ranked useful adds for Wicked Clips

1. **Clip labels/tags + search** — done Phase 8. High value, low risk.
2. **Caption/text overlay on export** — done Phase 8 (single caption line).
3. **Separate mic/game audio tracks with volume sliders** — Medal's best
   practical feature. Medium effort: capture pipeline rework, needs PC proof.
   Recommended next big item.
4. **Slow-mo export (0.5x/0.25x)** — small FFmpeg addition, fun for highlights.
   Low effort, low risk.
5. **Montage/combine selected clips** — batch select exists; concat export is
   a contained FFmpeg job. Medium effort.
6. **Per-game capture profiles** — remember quality/hotkeys per game window.
   Medium effort, watcher load must stay toggle-gated.
7. **Longer replay buffer (10 min)** — mostly storage/bitrate tradeoffs;
   needs performance proof on John's PC first.
8. **Auto-clipping events** — skip: per-game detection hooks risk anti-cheat
   flags and constant maintenance per game patch.
9. **Social feed/accounts/cloud sync/mobile** — skip: server cost, accounts,
   moderation; contradicts local-first/no-account design.

John picks next from 3–7; nothing here turns on by itself.

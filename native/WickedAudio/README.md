# WickedAudio (clean-room WASAPI helper)

Per-device playback loopback for Wicked Clips: lets the user pick specific
headphones/speakers instead of only the Windows default output. Default-output
audio does not need this helper (Electron loopback covers it); if the helper
is ever missing from a build, the app falls back to the default output and
says so instead of failing or recording silence.

Source: `WickedAudio.cpp`, written from scratch against the public Windows
Core Audio APIs. No recovered binary is used, shipped, or uploaded by hand.

Build (Windows, MSVC C++ tools):

```powershell
npm run build:audio
```

That produces `bin/WickedAudio.exe` (packaging) and
`app/native/WickedAudio/publish/WickedAudio.exe` (dev path `app/main.js`
expects). The release workflow runs the same script on the Windows runner
before packaging, and `npm run verify` compiles it on Windows CI so a broken
helper fails the PR, not the release.

Protocol consumed by `app/main.js`:

- `WickedAudio.exe devices` — prints
  `{"devices":[{"id":"...","name":"...","default":true|false}]}`.
- `WickedAudio.exe capture <endpoint-id|default>` — writes raw interleaved
  float32 PCM, 48000 Hz, 2 channels, to stdout until killed. Silence is
  paced on a steady clock while the endpoint is idle so FFmpeg timestamps
  never stall.

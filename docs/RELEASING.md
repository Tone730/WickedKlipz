# Releasing Wicked Clips (and how in-app updates work)

## What users see

The installed app checks GitHub Releases for a newer version on launch
(Settings → Updates → "Check for updates automatically", on by default) and
every 6 hours. When one exists, an in-app banner appears: **Update now**
downloads it inside the app with progress, then **Restart & install**
finishes. Nothing downloads or installs without a click, and there is also a
manual **Check for updates** button in Settings and the footer. Users never
need the repo or a download link.

Under the hood this is `electron-updater` reading the
`Tone730/WickedKlipz` GitHub Release feed configured in
`electron-builder.yml` (`publish:`). The release must contain:

- `WickedClips-Setup-<version>.exe` (NSIS installer)
- `latest.yml` (version + SHA-512 the updater verifies before installing)
- `WickedClips-Setup-<version>.exe.blockmap` (differential downloads)

`electron-builder --publish always` uploads all three automatically.

## Unsigned builds — read this

Builds are not Authenticode-signed yet. `electron-builder.yml` therefore sets
`win.verifyUpdateCodeSignature: false`; without it, electron-updater would
reject every unsigned update. Integrity still comes from the SHA-512 in
`latest.yml`, fetched from the same GitHub Release over HTTPS — that proves
the installer matches the release, **not** a verified publisher. Windows
SmartScreen may warn on install until a code-signing certificate exists.
When signing is added, remove that line and configure `publisherName`.

## One-time setup (repo owner)

1. **Activate the release workflow.** Create `.github/workflows/release.yml`
   with the whole contents of `docs/release-workflow.yml`:
   https://github.com/Tone730/WickedKlipz/new/master?filename=.github/workflows/release.yml

That is all. **Nobody uploads any binary.** The workflow stages FFmpeg from
the `ffmpeg-static` package (`tools/stage-ffmpeg.js` — runs the package's
`install.js` explicitly if its postinstall download didn't happen in CI,
then proves `bin/ffmpeg.exe -version` runs) and compiles `bin/WickedAudio.exe` from the
clean-room source in `native/WickedAudio/` (`tools/build-audio.js`, MSVC on
the Windows runner), then refuses to publish if either binary is missing.

## Cutting a release

1. Bump the version in `package.json` **and** `app/package.json` (and both
   lockfiles) in a merged PR, e.g. `1.3.1`.
2. On GitHub: **Releases → Draft a new release**, tag `v1.3.1` (must match
   the package version or the workflow stops), write notes, publish.
3. The `release` workflow builds on Windows, verifies with binaries
   required, and uploads the installer + `latest.yml` + blockmap to that
   release. Wait for it to go green and check the three assets are attached.
4. Installed apps on older versions will offer the update in-app.

To test the pipeline without publishing: **Actions → release → Run
workflow** with "publish" unchecked. It builds the installer and uploads it
as a workflow artifact instead.

## Proving an update end to end

The first published release (v1.3.0) is the baseline people install. The
update path is only proven when a **later** release exists: install v1.3.0,
publish v1.3.1, launch the installed app, and click through banner →
Update now → Restart & install, confirming the footer version changes and
clips/settings survive.

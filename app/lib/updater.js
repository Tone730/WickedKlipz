'use strict';
// In-app auto-update via electron-updater + GitHub Releases.
//
// How it works for users: the installed app checks the Tone730/WickedKlipz
// GitHub Release feed on launch (toggleable in Settings), shows an in-app
// banner when a newer version exists, and downloads + installs ONLY when the
// user clicks Update now / Restart & install. Nothing installs silently and
// users never hunt through repos or links.
//
// Always-latest rule (v1.4.3): electron-updater targets the newest release
// at check time, but a version found/downloaded earlier goes stale when a
// newer release ships before the user clicks. So download() and install()
// re-check the feed first: if something newer than the pending/downloaded
// version exists, the intermediate is discarded and only the latest is
// fetched — missing updates never means installing them one by one. The
// one exception is install() when the re-check itself fails (offline):
// the already-downloaded update installs, labelled honestly, rather than
// trapping the user.
//
// Unsigned reality: builds are not Authenticode-signed yet, so
// electron-builder.yml sets win.verifyUpdateCodeSignature=false. Without
// that, electron-updater would reject every unsigned installer. Integrity
// still comes from electron-updater verifying the downloaded installer's
// SHA-512 against latest.yml from the same GitHub Release over HTTPS — that
// proves the file matches the release, not a verified publisher. SmartScreen
// may still warn on install until signing exists. See docs/RELEASING.md.
const fs = require('fs');
const path = require('path');

const CHECK_INTERVAL = 6 * 60 * 60 * 1000;
const FIRST_CHECK_DELAY = 12 * 1000;
const UPDATE_FEED = Object.freeze({ provider: 'github', owner: 'Tone730', repo: 'WickedKlipz' });

// Pure version compare (semver-ish: numeric dotted parts, prerelease suffix
// sorts before the release). Exported for unit tests; electron-updater does
// the real feed comparison, this guards our own available/current labelling.
function parseVersion(v) {
  const m = String(v || '').trim().replace(/^v/i, '').match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?/);
  if (!m) return null;
  return { parts: [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)], pre: m[4] || '' };
}
function compareVersions(a, b) {
  const pa = parseVersion(a), pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) if (pa.parts[i] !== pb.parts[i]) return pa.parts[i] < pb.parts[i] ? -1 : 1;
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre < pb.pre ? -1 : 1;
}
const isNewerVersion = (candidate, current) => compareVersions(candidate, current) > 0;

function notesText(notes) {
  if (!notes) return '';
  if (Array.isArray(notes)) return notes.filter(Boolean).map(n => `${n.version ? `v${n.version}: ` : ''}${String(n.note || '')}`).join('\n').trim();
  return String(notes).replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|li|div|h\d)>/gi, '\n').replace(/<[^>]+>/g, '').replace(/\n{3,}/g, '\n\n').trim();
}

function friendlyUpdateError(error) {
  const text = String((error && error.message) || error || 'Update check failed.');
  if (/cannot find channel/i.test(text) || /\b404\b/.test(text)) return { state: 'empty', error: 'No update has been published yet. You are on the latest available build.' };
  if (/sha512|checksum|integrity/i.test(text)) return { state: 'error', error: 'The downloaded update did not match its checksum, so it was not installed. Try again later.' };
  if (/signature/i.test(text)) return { state: 'error', error: 'Windows could not verify the update installer, so it was not installed. ' + text };
  if (/\b(ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ERR_NETWORK_CHANGED|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_RESET)\b/i.test(text)) return { state: 'error', error: 'Could not reach the update server. Check your connection and try again.' };
  return { state: 'error', error: text };
}

function electronApp() {
  try { return require('electron').app || null; } catch { return null; }
}

// Dependencies are injectable so tools/verify.js can run the whole state
// machine against a mock electron-updater in plain Node (no Electron, no
// live release). In the real app everything defaults to Electron values.
function createUpdater({ onStatus, onReady, onError, onAvailable,
  autoUpdaterImpl = null, isPackaged = null, currentVersion = null,
  feedExists = null, autoCheck = true } = {}) {
  const app = electronApp();
  const packaged = isPackaged !== null ? !!isPackaged : !!(app && app.isPackaged);
  const version = currentVersion || (app && app.getVersion ? app.getVersion() : '0.0.0');
  let autoUpdater = autoUpdaterImpl;
  let state = 'idle';
  if (!packaged) state = 'dev';
  else if (!autoUpdater) {
    const feed = path.join(process.resourcesPath || '', 'app-update.yml');
    const hasFeed = feedExists !== null ? !!feedExists : fs.existsSync(feed);
    if (hasFeed) {
      try { autoUpdater = require('electron-updater').autoUpdater; }
      catch { state = 'unconfigured'; }
    } else state = 'unconfigured';
  }
  const status = { state, version: null, currentVersion: version, notes: '', percent: 0, error: null, message: null, autoCheck: !!autoCheck };
  const push = patch => { Object.assign(status, patch); try { onStatus && onStatus({ ...status }); } catch {} };
  let checking = false, downloading = false, installing = false, timer = null, firstTimer = null;
  // Version of the installer already on disk (state 'ready'), tracked apart
  // from status.version so a re-check can compare against it even while
  // status is being repainted.
  let downloadedVersion = null;
  // While an internal re-check runs, feed events are captured here instead
  // of repainting status, so a downloaded/available update is never
  // clobbered by 'checking'/'current' before we know if it was superseded.
  let recheckCapture = null;

  if (autoUpdater) {
    autoUpdater.logger = null;
    // Notify automatically, but download and install ONLY on user click.
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.allowPrerelease = false;
    autoUpdater.allowDowngrade = false;
    autoUpdater.on('checking-for-update', () => { if (!recheckCapture) push({ state: 'checking', error: null, message: null }); });
    autoUpdater.on('update-available', info => {
      if (recheckCapture) { recheckCapture.info = info || null; return; }
      const v = info && info.version;
      if (v && !isNewerVersion(v, version)) { push({ state: 'current', version, percent: 0, error: null, message: null }); return; }
      push({ state: 'available', version: v || null, notes: notesText(info && info.releaseNotes), percent: 0, error: null, message: null });
      try { onAvailable && onAvailable({ ...status }); } catch {}
    });
    autoUpdater.on('update-not-available', info => {
      if (recheckCapture) { recheckCapture.info = null; recheckCapture.notAvailable = true; return; }
      if (status.state === 'ready') return; // a downloaded update stays ready
      push({ state: 'current', version, percent: 0, error: null, message: null });
    });
    autoUpdater.on('download-progress', p => push({ state: 'downloading', percent: Math.max(0, Math.min(100, Math.round((p && p.percent) || 0))) }));
    autoUpdater.on('update-downloaded', info => {
      downloading = false;
      downloadedVersion = (info && info.version) || status.version;
      push({ state: 'ready', version: downloadedVersion, notes: notesText(info && info.releaseNotes) || status.notes, percent: 100, error: null, message: null });
      try { onReady && onReady({ ...status }); } catch (e) { console.warn('Update ready handler failed:', e); }
    });
    autoUpdater.on('error', e => {
      if (recheckCapture) { recheckCapture.error = e; return; }
      downloading = false;
      push({ ...friendlyUpdateError(e), message: null });
      try { onError && onError(e); } catch {}
    });
  }

  // Re-check the feed against a pending (available or downloaded) version.
  // Returns { ok, superseded, latestVersion, info, error }. On supersede the
  // caller decides what happens next; status is left untouched here except
  // for a plain "checking for the newest" message. On failure the previous
  // status is restored exactly, so nothing the user already had is lost.
  async function recheckLatest(pendingVersion) {
    const before = { ...status };
    recheckCapture = { info: undefined, notAvailable: false, error: null };
    checking = true;
    push({ message: 'Checking for the newest update…', error: null });
    let result = null, thrown = null;
    try { result = await autoUpdater.checkForUpdates(); }
    catch (e) { thrown = e; }
    const capture = recheckCapture;
    recheckCapture = null;
    checking = false;
    const error = thrown || capture.error;
    if (error) {
      push({ state: before.state, version: before.version, notes: before.notes, percent: before.percent, error: before.error, message: before.message });
      return { ok: false, superseded: false, latestVersion: null, info: null, error };
    }
    let info = capture.info;
    if (info === undefined && result && result.updateInfo) info = result.isUpdateAvailable === false ? null : result.updateInfo;
    const latestVersion = info && info.version ? String(info.version) : null;
    const superseded = !!(latestVersion && pendingVersion && isNewerVersion(latestVersion, pendingVersion));
    if (!superseded) {
      push({ state: before.state, version: before.version, notes: before.notes, percent: before.percent, error: before.error, message: before.message });
    }
    return { ok: true, superseded, latestVersion, info: info || null, error: null };
  }

  function markSuperseded(latestVersion, info) {
    downloadedVersion = null; // intermediate installer is discarded, never installed
    push({
      state: 'available', version: latestVersion,
      notes: notesText(info && info.releaseNotes) || '',
      percent: 0, error: null,
      message: `Newer update v${latestVersion} found — getting the latest instead.`,
    });
    try { onAvailable && onAvailable({ ...status }); } catch {}
  }

  async function startDownload() {
    downloading = true;
    push({ state: 'downloading', percent: 0, error: null });
    try { await autoUpdater.downloadUpdate(); }
    catch (e) { downloading = false; push({ ...friendlyUpdateError(e), message: null }); }
    return { ...status };
  }

  async function check() {
    if (!autoUpdater) return { ...status };
    if (checking || downloading || installing) return { ...status };
    if (status.state === 'ready') {
      // Checking from ready must not lose the downloaded update: only a
      // strictly newer release supersedes it, and then it is offered as
      // available (still click-only — checking never downloads).
      const pending = downloadedVersion || status.version;
      const r = await recheckLatest(pending);
      if (r.ok && r.superseded) markSuperseded(r.latestVersion, r.info);
      else if (!r.ok) push({ message: `Could not check for a newer update. v${pending} is still downloaded and ready to install.` });
      return { ...status };
    }
    checking = true;
    try { await autoUpdater.checkForUpdates(); }
    catch (e) { push({ ...friendlyUpdateError(e), message: null }); }
    finally { checking = false; }
    return { ...status };
  }

  async function download() {
    if (!autoUpdater || status.state !== 'available' || downloading || checking || installing) return { ...status };
    const pending = status.version;
    const r = await recheckLatest(pending);
    if (!r.ok) {
      // Cannot prove this is still the latest, so do not fetch a possibly
      // stale intermediate. Stay available and say why; user can retry.
      const text = 'Could not check for the newest update, so nothing was downloaded yet. Check your connection and click Update now again.';
      push({ error: text, message: text });
      return { ...status };
    }
    if (r.superseded) markSuperseded(r.latestVersion, r.info);
    else push({ message: null });
    return startDownload();
  }

  async function install() {
    if (!autoUpdater || status.state !== 'ready' || installing || downloading || checking) return false;
    installing = true;
    try {
      const pending = downloadedVersion || status.version;
      const r = await recheckLatest(pending);
      if (r.ok && r.superseded) {
        // Newer release exists: never install the intermediate. The user
        // already clicked to update, so fetch the latest now; the ready
        // prompt fires again when it lands.
        markSuperseded(r.latestVersion, r.info);
        installing = false;
        await startDownload();
        return false;
      }
      if (!r.ok) {
        push({ message: `Could not check for a newer update (you may be offline) — installing the downloaded v${pending}.` });
      }
      setImmediate(() => autoUpdater.quitAndInstall(false, true));
      return true;
    } finally { installing = false; }
  }

  function stopTimers() {
    if (firstTimer) { clearTimeout(firstTimer); firstTimer = null; }
    if (timer) { clearInterval(timer); timer = null; }
  }
  function start() {
    if (!autoUpdater || !status.autoCheck || timer) return false;
    firstTimer = setTimeout(() => check(), FIRST_CHECK_DELAY);
    if (firstTimer.unref) firstTimer.unref();
    timer = setInterval(() => check(), CHECK_INTERVAL);
    if (timer.unref) timer.unref();
    return true;
  }
  function setAutoCheck(enabled) {
    status.autoCheck = !!enabled;
    if (status.autoCheck) start(); else stopTimers();
    push({});
    return status.autoCheck;
  }

  return { check, download, install, start, setAutoCheck, status: () => ({ ...status }) };
}

module.exports = { createUpdater, friendlyUpdateError, notesText, compareVersions, isNewerVersion, UPDATE_FEED, CHECK_INTERVAL, FIRST_CHECK_DELAY };

'use strict';
// In-app auto-update via electron-updater + GitHub Releases.
//
// How it works for users: the installed app checks the Tone730/WickedKlipz
// GitHub Release feed on launch (toggleable in Settings), shows an in-app
// banner when a newer version exists, and downloads + installs ONLY when the
// user clicks Update now / Restart & install. Nothing installs silently and
// users never hunt through repos or links.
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
  const status = { state, version: null, currentVersion: version, notes: '', percent: 0, error: null, autoCheck: !!autoCheck };
  const push = patch => { Object.assign(status, patch); try { onStatus && onStatus({ ...status }); } catch {} };
  let checking = false, downloading = false, timer = null, firstTimer = null;

  if (autoUpdater) {
    autoUpdater.logger = null;
    // Notify automatically, but download and install ONLY on user click.
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.allowPrerelease = false;
    autoUpdater.allowDowngrade = false;
    autoUpdater.on('checking-for-update', () => push({ state: 'checking', error: null }));
    autoUpdater.on('update-available', info => {
      const v = info && info.version;
      if (v && !isNewerVersion(v, version)) { push({ state: 'current', version, percent: 0, error: null }); return; }
      push({ state: 'available', version: v || null, notes: notesText(info && info.releaseNotes), percent: 0, error: null });
      try { onAvailable && onAvailable({ ...status }); } catch {}
    });
    autoUpdater.on('update-not-available', () => push({ state: 'current', version, percent: 0, error: null }));
    autoUpdater.on('download-progress', p => push({ state: 'downloading', percent: Math.max(0, Math.min(100, Math.round((p && p.percent) || 0))) }));
    autoUpdater.on('update-downloaded', info => {
      downloading = false;
      push({ state: 'ready', version: (info && info.version) || status.version, notes: notesText(info && info.releaseNotes) || status.notes, percent: 100, error: null });
      try { onReady && onReady({ ...status }); } catch (e) { console.warn('Update ready handler failed:', e); }
    });
    autoUpdater.on('error', e => {
      downloading = false;
      push(friendlyUpdateError(e));
      try { onError && onError(e); } catch {}
    });
  }

  async function check() {
    if (!autoUpdater) return { ...status };
    if (checking || downloading || status.state === 'ready') return { ...status };
    checking = true;
    try { await autoUpdater.checkForUpdates(); }
    catch (e) { push(friendlyUpdateError(e)); }
    finally { checking = false; }
    return { ...status };
  }

  async function download() {
    if (!autoUpdater || status.state !== 'available' || downloading) return { ...status };
    downloading = true;
    push({ state: 'downloading', percent: 0, error: null });
    try { await autoUpdater.downloadUpdate(); }
    catch (e) { downloading = false; push(friendlyUpdateError(e)); }
    return { ...status };
  }

  function install() {
    if (!autoUpdater || status.state !== 'ready') return false;
    setImmediate(() => autoUpdater.quitAndInstall(false, true));
    return true;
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

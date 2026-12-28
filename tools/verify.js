'use strict';
// Sanity-check the recovered source tree against the pristine shipped ASAR.
const fs = require('node:fs');
const path = require('node:path');
const sha = require('./sha256');

const root = path.resolve(__dirname, '..');
const pristine = path.join(root, '_original', 'app.asar');
const working = path.join(root, 'app');

// The pristine ASAR and @electron/asar only exist on the maintainer's machine /
// after a root install. CI installs app deps only, so both are optional here:
// a fresh clone must still run every guard below instead of dying at require().
let originalHash = null, files = [];
try {
  const asar = require('@electron/asar');
  if (fs.existsSync(pristine)) {
    originalHash = sha(pristine);
    files = asar.listPackage(pristine).map(p => p.replace(/^[/\\]+/, '').replace(/\\/g, '/')).filter(p => p && !p.endsWith('/'));
  }
} catch { /* optional pristine comparison unavailable */ }

const required = ['main.js', 'preload.js', 'capture.js', 'renderer.js', 'overlay.js', 'package.json',
  'index.html', 'capture.html', 'overlay.html', 'screenshot.html', 'screenshot.js', 'screenshot.css',
  'lib/clip-utils.js', 'lib/segments.js', 'lib/updater.js', 'lib/reliability.js', 'lib/audio-helper.js', 'lib/cloud.js', 'lib/share.js', 'lib/zip.js', 'lib/pipe-guard.js', 'lib/screenshot.js', 'lib/downloads.js', 'lib/audio-tracks.js'];

console.log('Pristine app.asar :', originalHash ? `${originalHash} (${fs.statSync(pristine).size} bytes)` : 'SKIP (not in repo / root deps not installed)');
console.log('Files in ASAR     :', files.length || 'SKIP');
for (const f of required) {
  const ok = fs.existsSync(path.join(working, f));
  console.log(`  ${ok ? 'OK ' : 'MISSING'}  app/${f}`);
  if (!ok) process.exitCode = 1;
}
const packed = path.join(root, 'dist-packed', 'app.asar');
if (fs.existsSync(packed)) {
  console.log('Packed build      :', sha(packed), `(${fs.statSync(packed).size} bytes)`);
  console.log('  identical to shipped:', originalHash ? sha(packed) === originalHash : 'SKIP');
}

// Branding checks — no first-party source should still mention the old name.
const scanDirs = [path.join(working), path.join(root, 'tools')];
const scanFiles = [path.join(root, 'package.json'), path.join(root, 'electron-builder.yml')];
const walk = d => fs.readdirSync(d, { withFileTypes: true }).forEach(e => {
  const p = path.join(d, e.name);
  if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'assets') walk(p); }
  else if (/\.(js|html|css|json|yml|ps1|md)$/i.test(e.name)) scanFiles.push(p);
});
scanDirs.forEach(walk);
// Read each candidate once; both the branding and stale-version scanners use the same lines.
const scanText = new Map(scanFiles.map(file => [file, fs.readFileSync(file, 'utf8').split(/\r?\n/)]));
const leftovers = [];
const oldName = new RegExp('a' + 'ero', 'i'); // built at runtime so this file passes its own scan
for (const file of scanFiles) {
  scanText.get(file).forEach((line, i) => { if (oldName.test(line)) leftovers.push(`${path.relative(root, file)}:${i + 1}`); });
}
console.log('Branding          :', leftovers.length ? `FAIL — ${leftovers.length} old-name reference(s)` : 'OK (no old-name references)');
if (leftovers.length) { console.log('  ' + leftovers.slice(0, 10).join('\n  ')); process.exitCode = 1; }

// Version and performance-path guards.
const staleVersion = [];
const oldVersion = new RegExp('v0' + '\\.8', 'i'); // built at runtime so this file passes its own scan
for (const file of scanFiles) {
  scanText.get(file).forEach((line, i) => { if (oldVersion.test(line)) staleVersion.push(`${path.relative(root, file)}:${i + 1}`); });
}
console.log('Version string      :', staleVersion.length ? `FAIL — ${staleVersion.length} stale version reference(s)` : 'OK (v1.0)');
if (staleVersion.length) { console.log('  ' + staleVersion.slice(0, 10).join('\n  ')); process.exitCode = 1; }
const mainSrc = fs.readFileSync(path.join(working, 'main.js'), 'utf8');
const fastExport = /h264_amf/.test(mainSrc) && /preferredEncoder/.test(mainSrc) && /flags=bicubic/.test(mainSrc);
console.log('GPU export path     :', fastExport ? 'OK (auto-detect + software fallback)' : 'FAIL');
if (!fastExport) process.exitCode = 1;

// Health / reliability / diagnostics guards.
const captureSrc = fs.readFileSync(path.join(working, 'capture.js'), 'utf8');
const utilsSrc = fs.readFileSync(path.join(working, 'lib/clip-utils.js'), 'utf8');
const overlaySrc = fs.readFileSync(path.join(working, 'overlay.js'), 'utf8');
const rendererSrc = fs.readFileSync(path.join(working, 'renderer.js'), 'utf8');
const reliability = /restartCaptureWorker/.test(mainSrc) && /render-process-gone/.test(mainSrc) && /action==='restart'/.test(captureSrc);
const health = /capture-health/.test(mainSrc) && /setInterval\(collectHealth/.test(captureSrc) && /on\('health'/.test(rendererSrc) && /on\('health'/.test(overlaySrc);
const presets = /QUALITY_PRESETS/.test(utilsSrc) && /qualityPresets/.test(fs.readFileSync(path.join(working, 'index.html'), 'utf8')) && /sidePresets/.test(fs.readFileSync(path.join(working, 'overlay.html'), 'utf8'));
const diagnostics = /ipcMain.handle\('diagnostics'/.test(mainSrc) && /ipcMain.handle\('test-export'/.test(mainSrc) && /runDiagTest/.test(rendererSrc);
const bookmarks = /bookmarkHotkey/.test(utilsSrc) && /ipcMain.handle\('bookmark'/.test(mainSrc) && /addBookmark/.test(mainSrc);
const social = /async function runGif/.test(mainSrc) && /async function runVertical/.test(mainSrc) && /function encodeToTarget/.test(mainSrc) && /exportGifBtn/.test(rendererSrc) && /exportVerticalBtn/.test(rendererSrc);
const batchExport = /async function runBatch/.test(mainSrc) && /ipcMain.handle\('batch-export'/.test(mainSrc) && /batchExport:/.test(fs.readFileSync(path.join(working, 'preload.js'), 'utf8')) && /batchExportBtn/.test(rendererSrc);
const accurate = /function exportInput/.test(mainSrc) && /accurateTrim/.test(rendererSrc) && /opts.accurate/.test(mainSrc);
const clipBookmark = /ipcMain.handle\('bookmark-clip'/.test(mainSrc) && /bookmarkClipBtn/.test(rendererSrc);
// Every visible surface is captured during desktop recording: shell toasts, our toast window,
// and the dashboard's DOM toast. Notice events marked quiet must still flow to the library, but
// no renderer may paint them, otherwise they get baked into saved clips as random overlays.
const cleanCapture = /function notice\(/.test(mainSrc) && /quiet=!!recording\|\|gameModeActive\(\)/.test(mainSrc) && /send\('notice',\{title,body,quiet\}\)/.test(mainSrc) && /if\(quiet\)return;/.test(mainSrc) && /if\(!x\.quiet\)showToast/.test(rendererSrc) && /if\(!x\.quiet\)inform/.test(overlaySrc);
const audioHelperFromSource = (() => {
  const cppPath = path.join(root, 'native', 'WickedAudio', 'WickedAudio.cpp');
  const buildPath = path.join(root, 'tools', 'build-audio.js');
  const template = fs.readFileSync(path.join(root, 'docs', 'release-workflow.yml'), 'utf8');
  const releasing = fs.readFileSync(path.join(root, 'docs', 'RELEASING.md'), 'utf8');
  if (!fs.existsSync(cppPath) || !fs.existsSync(buildPath)) return false;
  const cpp = fs.readFileSync(cppPath, 'utf8');
  const build = fs.readFileSync(buildPath, 'utf8');
  return /AUDCLNT_STREAMFLAGS_LOOPBACK/.test(cpp)
    && /EnumAudioEndpoints\(eRender/.test(cpp)
    && /"capture"/.test(cpp) && /"devices"/.test(cpp)
    && /48000/.test(cpp)
    && /vswhere/.test(build) && /vcvars64/.test(build)
    && /Build WickedAudio helper from source/.test(template)
    && /node tools\/stage-ffmpeg\.js/.test(template)
    && !/Copy-Item app\/node_modules\/ffmpeg-static/.test(template)
    && fs.existsSync(path.join(root, 'tools', 'stage-ffmpeg.js'))
    && !/Require WickedAudio helper/.test(template)
    && !/upload\/master\/bin/.test(releasing)
    && /Nobody uploads any binary/.test(releasing);
})();
// Packaging contract: the helper is part of the main app, never a separate
// install/run. electron-builder ships bin/WickedAudio.exe + bin/ffmpeg.exe
// into resources/bin; main.js resolves exactly that path when packaged,
// spawns it hidden + registered, and kills it on stop/quit.
const audioBundledInApp = (() => {
  const yml = fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8');
  const extra = yml.split('extraResources:')[1] || '';
  const cpp = fs.readFileSync(path.join(root, 'native', 'WickedAudio', 'WickedAudio.cpp'), 'utf8');
  return /from: bin/.test(extra) && /to: bin/.test(extra)
    && /"ffmpeg\.exe"/.test(extra) && /"WickedAudio\.exe"/.test(extra)
    && /app\.isPackaged\?path\.join\(process\.resourcesPath,'bin','WickedAudio\.exe'\)/.test(mainSrc)
    && /registerChild\(spawn\(audioPath\(\),\['capture',deviceId\],\{stdio:\['ignore','pipe','pipe'\],windowsHide:true\}\)\)/.test(mainSrc)
    && /registerChild\(spawn\(audioPath\(\),\['devices'\],\{windowsHide:true/.test(mainSrc)
    && /for\(const cmd of activeChildren\)\{try\{cmd\.kill\(\)\}/.test(mainSrc)
    && /stopChild\(ctx\.audioChild/.test(mainSrc)
    && /planAudioRecovery/.test(mainSrc) && /startAudioSilence/.test(mainSrc)
    && /captureAudioArgs\(\{useNative,audioMode:settings\.audioMode/.test(mainSrc)
    && /audioHelper:\{bundled:true/.test(mainSrc)
    && /AUDCLNT_E_DEVICE_INVALIDATED/.test(cpp) && /return 3/.test(cpp)
    && /Nothing to install or run separately/.test(overlaySrc)
    && !/installer script/.test(mainSrc + overlaySrc + rendererSrc);
})();
for (const [label, ok] of [['Capture watchdog', reliability], ['Health telemetry', health], ['Quality presets', presets], ['Diagnostics panel', diagnostics], ['Bookmarks', bookmarks], ['GIF / vertical export', social], ['Batch export', batchExport], ['Frame-accurate trim', accurate], ['Clip bookmarks', clipBookmark], ['Clean capture UI', cleanCapture]]) {
  console.log(label.padEnd(20) + ':', ok ? 'OK' : 'FAIL');
  if (!ok) process.exitCode = 1;
}

// Phase 4 guards: honest updater, bounded clip library, real resolution labels,
// and a committed runtime smoke test so these fixes cannot silently regress.
const updaterSrc = fs.readFileSync(path.join(working, 'lib/updater.js'), 'utf8');
const indexSrc = fs.readFileSync(path.join(working, 'index.html'), 'utf8');
const overlayHtml = fs.readFileSync(path.join(working, 'overlay.html'), 'utf8');
const pkgScripts = require('../package.json').scripts || {};
const builderYml = fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8');
const updaterOn = !/AUTO_UPDATE_ENABLED/.test(updaterSrc)
  && /autoDownload = false/.test(updaterSrc) && /autoInstallOnAppQuit = false/.test(updaterSrc)
  && /provider: github/.test(builderYml) && /owner: Tone730/.test(builderYml) && /repo: WickedKlipz/.test(builderYml)
  && /verifyUpdateCodeSignature: false/.test(builderYml)
  && /id="updateBanner"/.test(indexSrc) && /id="checkUpdatesBtn"/.test(indexSrc) && /id="autoUpdateCheck"/.test(indexSrc)
  && /downloadUpdate:/.test(fs.readFileSync(path.join(working, 'preload.js'), 'utf8'))
  && /ipcMain\.handle\('update-download'/.test(mainSrc)
  && fs.existsSync(path.join(root, 'docs', 'RELEASING.md'))
  && fs.existsSync(path.join(root, 'docs', 'release-workflow.yml'));
const retention = /maxClips:\s*50/.test(utilsSrc) && /function clipsToPrune/.test(utilsSrc) && /async function enforceRetention/.test(mainSrc) && /activeClipPaths/.test(mainSrc) && /batching/.test(mainSrc) && /id="settingsMaxClips"/.test(indexSrc) && /maxClips:Number\(\$\('settingsMaxClips'\)\.value\)/.test(rendererSrc);
const nativePreset = /resolution:'native'/.test(utilsSrc) && /<small>Native · 60 FPS<\/small>/.test(indexSrc) && /<small>Native·60<\/small>/.test(overlayHtml) && !/1440p · 60 FPS/.test(indexSrc);
const smokeTest = fs.existsSync(path.join(root, 'tools', 'smoke.js')) && /smoke/.test(pkgScripts.smoke || '');
const discordOk = /YwNQdu5pyh/.test(rendererSrc) && /YwNQdu5pyh/.test(overlaySrc) && /id="joinDiscord"/.test(indexSrc) && /id="joinDiscordSide"/.test(overlayHtml);
for (const [label, ok] of [['In-app updater (click-only)', updaterOn], ['Clip retention', retention], ['Native preset label', nativePreset], ['Runtime smoke test', smokeTest], ['Join Discord link', discordOk]]) {
  console.log(label.padEnd(20) + ':', ok ? 'OK' : 'FAIL');
  if (!ok) process.exitCode = 1;
}

// Regression guards for the audit fixes: bookmark hotkey must actually rebind and
// display in both surfaces, stale side-panel previews must be skipped, favorites
// must get thumbnails, and a no-op rename must not create a "_2" duplicate.
const bookmarkRebind = /'overlayHotkey','bookmarkHotkey'/.test(mainSrc) && /'overlayHotkey','bookmarkHotkey'/.test(rendererSrc);
const sideBookmarkInput = /\['sideBookmarkHotkey','bookmarkHotkey'\]/.test(overlaySrc);
const sideNullPreview = /if\(!uri\|\|clipId!==id\)return;/.test(overlaySrc);
const favoriteThumbs = /function renderFavorites[\s\S]{0,1800}decorateThumbnail\(media,c\.id\)/.test(rendererSrc) && /isStill\(c\)\?document\.createElement\('img'\):document\.createElement\('video'\)/.test(rendererSrc);
const safeRename = /path\.resolve\(target\)!==path\.resolve\(c\.path\)/.test(mainSrc);
for (const [label, ok] of [['Bookmark hotkey rebind', bookmarkRebind && sideBookmarkInput], ['Side preview null guard', sideNullPreview], ['Favorite thumbnails', favoriteThumbs], ['No-op rename safety', safeRename]]) {
  console.log(label.padEnd(20) + ':', ok ? 'OK' : 'FAIL');
  if (!ok) process.exitCode = 1;
}

// Library usability pass: search/sort, stale-favorite hygiene with per-card unfavorite,
// select-all scoped to the visible set, and retention cap shown in status/diagnostics.
const librarySearch = /id="clipSearch"/.test(indexSrc) && /id="clipSort"/.test(indexSrc) && /function visibleClips/.test(rendererSrc) && /\$\('clipSearch'\)\.addEventListener\('input'/.test(rendererSrc);
const stylesSrc = fs.readFileSync(path.join(working, 'styles.css'), 'utf8');
const favoriteHygiene = /favorite-slot/.test(rendererSrc) && /fav-remove/.test(rendererSrc) && /\.fav-remove/.test(stylesSrc) && /function persistFavorites/.test(rendererSrc);
const batchVisible = /for\(const c of visibleClips\(\)\)/.test(rendererSrc) && /Select (all|shown)/.test(indexSrc);
const retentionVisible = /maxClips:Number\(settings\.maxClips\)/.test(mainSrc) && /KEEPS NEWEST \$\{cap\} CLIPS/.test(rendererSrc) && /\['Retention',d\.maxClips/.test(rendererSrc);
for (const [label, ok] of [['Library search/sort', librarySearch], ['Favorite hygiene', favoriteHygiene], ['Batch select visible', batchVisible], ['Retention visibility', retentionVisible]]) {
  console.log(label.padEnd(20) + ':', ok ? 'OK' : 'FAIL');
  if (!ok) process.exitCode = 1;
}

// Medal-inspired usability pass: recoverable delete, on-demand storage breakdown,
// clipboard stills/links, save chime, mic test and relative timestamps. All of these
// must stay event-driven — no new watcher, interval or background scan.
const preloadSrc = fs.readFileSync(path.join(working, 'preload.js'), 'utf8');
const trash = /ipcMain\.handle\('trash-clip'/.test(mainSrc) && /ipcMain\.handle\('trash-restore'/.test(mainSrc) && /ipcMain\.handle\('trash-empty'/.test(mainSrc) && /call\('trash-clip'/.test(preloadSrc) && /id="trashList"/.test(indexSrc) && /function refreshTrash/.test(rendererSrc) && /data-tab="trash"/.test(indexSrc);
const storage = /ipcMain\.handle\('storage-stats'/.test(mainSrc) && /function storageStats/.test(mainSrc) && /id="storageList"/.test(indexSrc) && /function refreshStorage/.test(rendererSrc) && !/setInterval\([^)]*storage/i.test(mainSrc + rendererSrc);
const clipboard = /ipcMain\.handle\('copy-clip-image'/.test(mainSrc) && /call\('copy-clip-image'/.test(preloadSrc) && /id="copyImage"/.test(indexSrc) && /function copyClipImage/.test(rendererSrc) && /id="copyLink"/.test(indexSrc) && /function copyClipLink/.test(rendererSrc);
const saveSound = /soundAlerts:true/.test(utilsSrc) && /'soundAlerts'/.test(utilsSrc) && /settings\.soundAlerts/.test(mainSrc) && /action==='chime'/.test(captureSrc) && /id="soundAlerts"/.test(indexSrc) && /soundAlerts:\$\('soundAlerts'\)/.test(rendererSrc);
const micTest = /ipcMain\.handle\('mic-test'/.test(mainSrc) && /action==='mic-test'/.test(captureSrc) && /call\('mic-test'/.test(preloadSrc) && /id="micTestBtn"/.test(indexSrc) && /function testMic/.test(rendererSrc);
const relativeTime = /function relative\(/.test(rendererSrc) && /relative\(clip\.created\)/.test(rendererSrc) && /relative\(c\.created\)/.test(rendererSrc);
const batchTrash = /async function batchTrash/.test(rendererSrc) && /batchTrashBtn/.test(indexSrc) && /clearBatchSelection/.test(rendererSrc);
const openUserData = /ipcMain\.handle\('open-user-data'/.test(mainSrc) && /openUserData:/.test(preloadSrc) && /diagOpenUserData/.test(indexSrc);
for (const [label, ok] of [['Recently Deleted', trash], ['Storage breakdown', storage], ['Clipboard image/link', clipboard], ['Save sound', saveSound], ['Microphone test', micTest], ['Relative timestamps', relativeTime], ['Batch trash/clear', batchTrash], ['Open app data', openUserData]]) {
  console.log(label.padEnd(20) + ':', ok ? 'OK' : 'FAIL');
  if (!ok) process.exitCode = 1;
}

// Bug-fix pass: rolling-buffer session folders must be removed after an FFmpeg close
// (but only once in-flight saves release them), trash/restore must keep clip metadata,
// the worker must announce readiness and be destroyed on crash, a failed start must
// clear its health interval, and the mic test must not treat an output ID as an input.
const bufferCleanup = /function cleanupSessionDir/.test(mainSrc) && /fs\.promises\.rm\(dir,\{recursive:true,force:true,signal:controller\.signal\}\)/.test(mainSrc) && /const removing=removingDirs\.get\(dir\);\s*if\(removing\)removing\.abort\(\);/.test(mainSrc) && /if\(controller\.signal\.aborted\)\{[\s\S]{0,220}pendingDirCleanup\.add\(dir\);\s*else cleanupSessionDir\(dir\);/.test(mainSrc) && /cleanupSessionDir\(ctx\.dir\)/.test(mainSrc) && /holdSaveDir\(ctx\.dir\)/.test(mainSrc) && /releaseSaveDir\(ctx\.dir\)/.test(mainSrc);
const trashMetadata = /duration:\+c\.duration\|\|0,kind:c\.kind/.test(mainSrc) && /markers:Array\.isArray\(c\.markers\)/.test(mainSrc) && /id:String\(entry\.id\|\|Date\.now\(\)\)/.test(mainSrc) && /markers:Array\.isArray\(entry\.markers\)/.test(mainSrc) && !/favorites\.json/.test(mainSrc);
const workerReady = /ipcMain\.on\('capture-ready'/.test(mainSrc) && /captureReady:.*ipcRenderer\.send\('capture-ready'\)/.test(preloadSrc) && /window\.wicked\.captureReady\(\)/.test(captureSrc) && /if\(!captureReady\)\{pendingCaptureCommands\.push\(data\);return\}/.test(mainSrc);
const workerTeardown = /const old=captureWin;captureWin=null;captureReady=false/.test(mainSrc) && /old\.destroy\(\)/.test(mainSrc) && /clearInterval\(healthTimer\);healthTimer=null;try\{collectHealth\(\)\}/.test(captureSrc);
const micInput = !/deviceId=\{exact:deviceId\}/.test(captureSrc) && /micTest:\(\)=>call\('mic-test'\)/.test(preloadSrc) && /Test Default Mic/.test(indexSrc);
const storageFresh = /on\('trash',x=>\{trashItems=Array\.isArray\(x\)\?x:\[\];renderTrash\(\);refreshStorage\(\)\}\)/.test(rendererSrc);
for (const [label, ok] of [['Buffer session cleanup', bufferCleanup], ['Trash keeps metadata', trashMetadata], ['Capture worker ready gate', workerReady], ['Worker crash teardown', workerTeardown], ['Mic input test', micInput], ['Storage UI refresh', storageFresh]]) {
  console.log(label.padEnd(20) + ':', ok ? 'OK' : 'FAIL');
  if (!ok) process.exitCode = 1;
}

// Screenshot v2: one frozen desktop frame + frameless selector, now with region/full/window
// modes, a countdown timer, a review-first copy/save bar, annotation, OCR and the approved
// global Win+Shift+S hotkey. The selector still never opens a live stream or raw input hook.
const shotHtml = fs.readFileSync(path.join(working, 'screenshot.html'), 'utf8');
const shotJs = fs.readFileSync(path.join(working, 'screenshot.js'), 'utf8');
const shotCss = fs.readFileSync(path.join(working, 'screenshot.css'), 'utf8');
const frozenFrame = /async function captureScreenshotFrame/.test(mainSrc) && /desktopCapturer\.getSources\(\{types:\['screen'\],thumbnailSize:size\}\)/.test(mainSrc) && /function openScreenshot/.test(mainSrc);
const selectorSafety = /setContentProtection\(true\)/.test(mainSrc) && /setAlwaysOnTop\(true,'screen-saver'\)/.test(mainSrc) && /function closeScreenshot/.test(mainSrc) && /current\.on\('blur'/.test(mainSrc) && /screenshotSuspended/.test(mainSrc);
const shotCommit = /async function finishScreenshotPng/.test(mainSrc) && /async function commitScreenshot/.test(mainSrc) && /kind:'still'/.test(mainSrc) && /writeClipboardPng\(png\)/.test(mainSrc) && /ipcMain\.handle\('screenshot-commit'/.test(mainSrc) && /ipcMain\.handle\('screenshot-frame'/.test(mainSrc);
const shotBridge = /screenshot:\(\)=>call\('screenshot'\)/.test(preloadSrc) && /screenshotFrame:\(\)=>call\('screenshot-frame'\)/.test(preloadSrc) && /screenshotReady:/.test(preloadSrc) && /cancelScreenshot:/.test(preloadSrc) && /commitScreenshot:/.test(preloadSrc) && /screenshotRecapture:/.test(preloadSrc) && /screenshotWindows:/.test(preloadSrc) && /commitScreenshotWindow:/.test(preloadSrc) && /screenshotOcr:/.test(preloadSrc);
const shotUi = /id="screenshotBtn"/.test(indexSrc) && /\$\('screenshotBtn'\)\.onclick/.test(rendererSrc) && /label:'Take Screenshot'/.test(mainSrc) && /id="homeStill"/.test(indexSrc) && /isStill\(c\)/.test(overlaySrc);
const shotWindow = /default-src 'self'; img-src 'self' data:/.test(shotHtml) && /script src="screenshot\.js"/.test(shotHtml) && /window\.wicked\.screenshotReady\(\)/.test(shotJs) && /pointerdown/.test(shotJs) && /commitScreenshot/.test(shotJs) && /\.selection\{/.test(shotCss);
const shotControls = /id="modeRegion"/.test(shotHtml) && /id="fullBtn"/.test(shotHtml) && /id="modeWindow"/.test(shotHtml) && /id="delaySel"/.test(shotHtml) && /id="timerBtn"/.test(shotHtml) && /id="reviewDone"/.test(shotHtml) && /id="reviewCopy"/.test(shotHtml) && /id="reviewSave"/.test(shotHtml) && /id="reviewText"/.test(shotHtml) && /id="annotCanvas"/.test(shotHtml) && /function buildPngDataUrl/.test(shotJs) && /function snapTimer/.test(shotJs) && /function openWindowPicker/.test(shotJs);
const shotHotkey = /screenshotHotkey:'Super\+Shift\+S'/.test(utilsSrc) && /screenshotFallbackHotkey:'Control\+Shift\+Alt\+S'/.test(utilsSrc) && /\['screenshotHotkey','Screenshot'/.test(mainSrc) && /\['screenshotFallbackHotkey','Screenshot \(Alt\)'/.test(mainSrc) && /'bookmarkHotkey','screenshotHotkey','screenshotFallbackHotkey','gameModeHotkey'\]\.some/.test(mainSrc) && /id="screenshotHotkey"/.test(indexSrc) && /id="screenshotFallbackHotkey"/.test(indexSrc) && /'bookmarkHotkey','screenshotHotkey','screenshotFallbackHotkey','gameModeHotkey'\]/.test(rendererSrc);
const shotOcr = /async function ocrImage/.test(mainSrc) && /createWorker\('eng'/.test(mainSrc) && /ipcMain\.handle\('screenshot-ocr'/.test(mainSrc) && /id="reviewText"/.test(shotHtml) && /function runOcr/.test(shotJs) && /tesseract\.js/.test(fs.readFileSync(path.join(working, 'package.json'), 'utf8'));
const shotExit = /id="exitBtn"/.test(shotHtml) && /\$\('exitBtn'\)\.onclick=\(\)=>window\.wicked\.cancelScreenshot\(\)/.test(shotJs) && /id="reviewCancel"/.test(shotHtml) && /key==='Escape'/.test(shotJs) && /function cancel\(\)\{window\.wicked\.cancelScreenshot\(\)\}/.test(shotJs);
const appFavicon = /rel="icon"[^>]*assets\/icon\.ico/.test(indexSrc) && /rel="icon"[^>]*assets\/icon\.ico/.test(shotHtml) && fs.existsSync(path.join(working, 'assets', 'icon.ico'));
for (const [label, ok] of [['Screenshot frozen frame', frozenFrame], ['Screenshot selector safety', selectorSafety], ['Screenshot PNG commit', shotCommit], ['Screenshot IPC bridge', shotBridge], ['Screenshot UI + tray', shotUi], ['Screenshot selector window', shotWindow], ['Screenshot v2 controls', shotControls], ['Screenshot hotkey', shotHotkey], ['Screenshot OCR', shotOcr], ['Screenshot exit controls', shotExit], ['App favicon', appFavicon]]) {
  console.log(label.padEnd(20) + ':', ok ? 'OK' : 'FAIL');
  if (!ok) process.exitCode = 1;
}

// A stuck selector must be impossible: a ready watchdog, bounded native/IPC work, an
// Escape backstop in main and a hotkey/button/keyboard exit in every state.
const shotWatchdog = /function withTimeout\(promise,ms,message\)/.test(mainSrc)
  && /screenshotReadyTimer/.test(mainSrc)
  && /withTimeout\(captureScreenshotFrame\(\),15000/.test(mainSrc)
  && /before-input-event/.test(mainSrc)
  && /input\.key==='Escape'/.test(mainSrc)
  && /guardedShot\(ev,fn,ms=30000\)/.test(mainSrc)
  && /closeScreenshot\(\);reject/.test(mainSrc)
  && /withTimeout\(screenshotWindowSources\(\),15000/.test(mainSrc)
  && /ipcMain\.on\('screenshot-cancel',ev=>\{if\(!screenshotSource\(ev\)\)return;screenshotCommitting=false;closeScreenshot\(\)\}\)/.test(mainSrc)
  && /screenshotGeneration\+\+/.test(mainSrc)
  && /if\(generation!==screenshotGeneration\)return;/.test(mainSrc)
  && /current\.on\('closed',\(\)=>\{if\(screenshotWin===current\)closeScreenshot\(\)\}\)/.test(mainSrc);

// Game Mode is the "don't interrupt my game" contract: pause capture, silence every
// surface, release global keys except the resume key, and add an explicit stop command.
const gameMode = /gameMode:false/.test(utilsSrc)
  && /gameModeHotkey:'Control\+Shift\+Alt\+G'/.test(utilsSrc)
  && /'gameMode','shotCopy'/.test(utilsSrc)
  && /gameModeActive=\(\)=>!!settings\.gameMode/.test(mainSrc)
  && /function toggleGameMode\(\)/.test(mainSrc)
  && /function applyGameMode\(\)/.test(mainSrc)
  && /gameModeResumeCapture=captureDesired/.test(mainSrc)
  && /if\(captureDesired\)requestCaptureStop\(\)/.test(mainSrc)
  && /function requestCaptureToggle\(\)\{const want=!captureDesired/.test(mainSrc)
  && !/function recordReady[\s\S]{0,400}captureDesired=true/.test(mainSrc)
  && /quiet=!!recording\|\|gameModeActive\(\)/.test(mainSrc)
  && /Paused in Game Mode/.test(mainSrc)
  && /action==='stop'/.test(captureSrc)
  && /!state\.settings\.gameMode/.test(captureSrc)
  && /captureWin!==w\)return/.test(mainSrc)
  && /id="gameMode"/.test(indexSrc)
  && /id="gameModeToggle"/.test(indexSrc)
  && /id="gameModeHotkey"/.test(indexSrc)
  && /gameMode:\$\('gameModeToggle'\)\.checked/.test(rendererSrc);

// Idle/performance contract: the hidden capture worker must stay punctual, but everything
// else is lighter — 1s chunks, 2s health, no focus-stealing panel, slower panel poll,
// cheaper defaults, and Game Mode as the one switch that actually stops the work.
const perfIdle = /disable-backgrounding-occluded-windows/.test(mainSrc)
  && /disable-renderer-backgrounding/.test(mainSrc)
  && /CalculateNativeWinOcclusion/.test(mainSrc)
  && /r\.start\(s\.lowResource\?2000:1000\)/.test(captureSrc)
  && /setInterval\(collectHealth,s\.lowResource\?5000:2000\)/.test(captureSrc)
  && /anyVisible/.test(mainSrc) && /send\('health',captureHealth\)/.test(mainSrc)
  && /side\.showInactive\(\);side\.setAlwaysOnTop\(true\)/.test(mainSrc)
  && /,15000\);/.test(overlaySrc)
  && /fps:30,quality:'efficient',resolution:'720p'/.test(utilsSrc);
for (const [label, ok] of [['Screenshot watchdog', shotWatchdog], ['Game Mode pause/resume', gameMode], ['Idle performance', perfIdle]]) {
  console.log(label.padEnd(20) + ':', ok ? 'OK' : 'FAIL');
  if (!ok) process.exitCode = 1;
}

// Minimize must stay a real window minimize. The old handler destroyed the
// dashboard on minimize and window-all-closed lacked preventDefault, so the
// tray-hosted app quit with it. Hide-to-tray still destroys intentionally.
const minimizeBehavior = !/win\.(on|once)\(\s*['"]minimize['"]/.test(mainSrc)
  && /app\.on\('window-all-closed',e=>\{if\(!shouldQuit\)e\.preventDefault\(\)\}\)/.test(mainSrc)
  && /id="minimize"[^>]*title="Minimize"/.test(indexSrc)
  && /action==='minimize'\)win\.minimize\(\)/.test(mainSrc)
  && /if\(!win\|\|win\.isDestroyed\(\)\)return true;/.test(mainSrc);
console.log('Minimize keeps app    :', minimizeBehavior ? 'OK' : 'FAIL');
if (!minimizeBehavior) process.exitCode = 1;

// Full bug/redundancy audit: state must converge after old encoders close, queued saves
// must hold their segment directory, worker commands must never interleave, and UI
// controls must not keep stale/dead aliases. These guards fail the build if regressed.
const currentEngineOnly = (mainSrc.match(/if\(engine===ctx\)\{recording=false;audioActive=false;engine=null\}/g) || []).length >= 2;
const queuedSaveHeld = /holdSaveDir\(ctx\.dir\);\s*const job=async/.test(mainSrc) && /releaseSaveDir\(ctx\.dir\)/.test(mainSrc);
const serializedCommands = /let commandQueue=Promise\.resolve\(\)/.test(captureSrc) && /commandQueue=commandQueue\.then\(\(\)=>runCommand\(msg\)\)/.test(captureSrc);
const timeoutRemovesQueued = /pendingCaptureCommands\.indexOf\(command\)/.test(mainSrc) && /dispatchCapture\(command\)/.test(mainSrc);
const restartBudgetFailsFast = /if\(!allowRestart\(\)\)\{[\s\S]{0,500}rejectPendingCaptures/.test(mainSrc);
const windowStateProbe = /action==='isMinimized'/.test(mainSrc) && /action==='isVisible'/.test(mainSrc);
const overloadConverges = /ctx\.stopping=true;[\s\S]{0,240}dispatchCapture\(\{action:'restart'\}/.test(mainSrc);
const noSessionOnBadAudio = /const useNative=[\s\S]{0,400}Using Windows default output[\s\S]{0,300}const dir=path\.join\(recordDir\(\)/.test(mainSrc) && !/Selected output needs WickedAudio/.test(mainSrc);
const sideFpsFixed = /for="sideFpsSelect"/.test(overlayHtml) && /id="sideFpsSelect"/.test(overlayHtml) && /sideFpsSelect/.test(overlaySrc) && !/\['sideFps',/.test(overlaySrc);
const exportRecentFixed = /latestExportClip=latest\|\|null/.test(overlaySrc) && /\$\('exportRecent'\)\.onclick=\(\)=>\{const c=latestExportClip/.test(overlaySrc) && /if\(id===clipId\)\{try\{trim=readTrim\(\)\}/.test(overlaySrc);
const shotCancelFixed = /function cancel\(\)\{window\.wicked\.cancelScreenshot\(\)\}/.test(shotJs) && /pointercancel/.test(shotJs);
const shotDragCleanup = /document\.addEventListener\('pointercancel'/.test(shotJs) && /drag=null;freeformDrag=null;resizing=null;moving=null;drawPointer=null/.test(shotJs) && /if\(box\.width<8\|\|box\.height<8\)/.test(shotJs);
const saveWindowFrozen = /const requestedAt=Date\.now\(\);[\s\S]{0,500}selectSegments\(listSegments\(ctx\.dir\),settings\.duration,requestedAt,recording\)/.test(mainSrc) && /clipStart=requestedAt-seconds\*1000/.test(mainSrc) && /created:requestedAt/.test(mainSrc) && /if\(!segments\.length\)segments=selectSegments\(listSegments\(ctx\.dir\),settings\.duration,requestedAt,false\)/.test(mainSrc);
const screenshotBlurGuard = /current\.on\('blur',\(\)=>\{if\(screenshotWin===current&&!screenshotCommitting&&!screenshotSuspended\)closeScreenshot\(\)\}\)/.test(mainSrc) && /async function guardedShot/.test(mainSrc) && /screenshotCommitting=true;[\s\S]{0,500}screenshotCommitting=false/.test(mainSrc);
// Unexpected work must never take down the app or silently lose a clip: main-process
// errors are contained, both renderers report their own failures, a dead dashboard is
// rebuilt with a bound, and save failures are visible in Diagnostics.
const crashGuards = /process\.on\('uncaughtException'/ .test(mainSrc) && /process\.on\('unhandledRejection'/.test(mainSrc)
  && /window\.addEventListener\('error'/.test(captureSrc) && /window\.addEventListener\('unhandledrejection'/.test(captureSrc)
  && /window\.addEventListener\('error'/.test(rendererSrc) && /window\.addEventListener\('unhandledrejection'/.test(rendererSrc)
  && /function errorToast/.test(rendererSrc) && /!state\?\.recording&&!state\?\.settings\?\.gameMode/.test(rendererSrc)
  && /dashboardRestarts/.test(mainSrc) && /Dashboard renderer gone/.test(mainSrc);
const saveFailureVis = /lastSaveError/.test(mainSrc) && /lastSaveError/.test(rendererSrc) && /lastSaveError=error\(e\)/.test(mainSrc);
const rendererIpcCatch = /window\.wicked\.side\(\)\.catch/.test(rendererSrc) && /window\.wicked\.openFolder\(\)\.catch/.test(rendererSrc);
const smokeSrc = fs.readFileSync(path.join(root, 'tools', 'smoke.js'), 'utf8');
const smokeRuntimeGuards = /async function waitForNoChildren/.test(smokeSrc) && /const liveChildren = await waitForNoChildren\(app\.pid\)/.test(smokeSrc) && /1920 \/ sourceW, 1080 \/ sourceH/.test(smokeSrc) && /const call = \(method, params = \{\}, timeoutMs = 60000\)/.test(smokeSrc) && /CDP open timeout/.test(smokeSrc) && /if \(consoleErrors\.length\) fail\(/.test(smokeSrc);
const deadCodeGone = !/\bqualityBitrate\b/.test(rendererSrc) && !/\bcaptureConstraints\b/.test(rendererSrc) && !/ui-suspended/.test(preloadSrc + rendererSrc) && !/mediaBitrate/.test(utilsSrc) && !/\.clip-glyph\.still\.off/.test(stylesSrc);
// Duplicate DOM ids silently break getElementById: the Settings Game Mode checkbox shared
// an id with the capture-source button, so its toggle could never be saved.
const uniqueDomIds = (() => {
  const ids = [...indexSrc.matchAll(/id="([^"]+)"/g)].map(m => m[1]);
  return ids.length > 0 && new Set(ids).size === ids.length;
})();
// CSP is style-src 'self': the Discord glyph must be styled in CSS. An inline style
// attribute is blocked by Chromium and shows up as a renderer console error.
const cspInlineStyleGone = !/<symbol id="i-discord"[^>]*style=/.test(indexSrc)
  && /#i-discord path\{fill:currentColor;stroke:none\}/.test(stylesSrc);
const ffmpegStaticExcluded = (() => {
  const yml = fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8');
  return /!\*\*\/node_modules\/ffmpeg-static\/\*\*\/\*/.test(yml)
    && !/ffmpeg-static/.test(yml.split('asarUnpack:')[1]?.split(/\n\S/)[0] || '')
    && /asarUnpack:/.test(yml)
    && /tesseract\.js/.test(yml)
    && /tessdata/.test(yml);
})();
const ocrUnpackComplete = (() => {
  const yml = fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8');
  const pack = fs.readFileSync(path.join(root, 'tools', 'pack-asar.js'), 'utf8');
  const deps = ['tesseract.js', 'tesseract.js-core', 'bmp-js', 'idb-keyval', 'is-url', 'node-fetch', 'opencollective-postinstall', 'regenerator-runtime', 'tr46', 'wasm-feature-detect', 'webidl-conversions', 'whatwg-url', 'zlibjs'];
  return deps.every(d => yml.includes(d) && pack.includes(d)) && /tessdata/.test(yml) && /tessdata/.test(pack);
})();
for (const [label, ok] of [
  ['Old engine isolation', currentEngineOnly], ['Queued save hold', queuedSaveHeld],
  ['Serialized capture commands', serializedCommands], ['Timeout queue cleanup', timeoutRemovesQueued],
  ['Restart budget fail-fast', restartBudgetFailsFast], ['Window state probes', windowStateProbe],
  ['Overload convergence', overloadConverges], ['No orphan session dir', noSessionOnBadAudio],
  ['Side FPS selector', sideFpsFixed], ['Side export target', exportRecentFixed],
  ['Screenshot cancel safety', shotCancelFixed], ['Selector drag cleanup', shotDragCleanup],
  ['Queued save time frozen', saveWindowFrozen], ['Screenshot blur guard', screenshotBlurGuard],
  ['Crash guards', crashGuards], ['Save failure visibility', saveFailureVis],
  ['Renderer IPC catches', rendererIpcCatch], ['Smoke runtime guards', smokeRuntimeGuards],
  ['Unique DOM ids', uniqueDomIds], ['CSP inline styles', cspInlineStyleGone],
  ['Dead code removed', deadCodeGone],
  ['Dev FFmpeg excluded', ffmpegStaticExcluded], ['OCR unpack tree', ocrUnpackComplete],
  ['Audio helper from source', audioHelperFromSource], ['Audio bundled in main app', audioBundledInApp]
]) {
  console.log(label.padEnd(26) + ':', ok ? 'OK' : 'FAIL');
  if (!ok) process.exitCode = 1;
}

const hasWLogo = /logo-emblem">W</.test(indexSrc) && /rail-crown">WC</.test(indexSrc);
console.log('W logo            :', hasWLogo ? 'OK' : 'FAIL');
if (!hasWLogo) process.exitCode = 1;
if (process.platform === 'win32') {
  const { spawnSync } = require('node:child_process');
  const built = spawnSync(process.execPath, [path.join(root, 'tools', 'build-audio.js')],
    { stdio: 'inherit', windowsHide: true });
  const ok = built.status === 0 && fs.existsSync(path.join(root, 'bin', 'WickedAudio.exe'));
  console.log('WickedAudio build   :', ok ? 'OK (compiled from native/WickedAudio/WickedAudio.cpp)' : 'FAIL');
  if (!ok) process.exitCode = 1;
}
const requireBin = process.env.WC_REQUIRE_BIN === '1';
for (const binName of ['WickedAudio.exe', 'ffmpeg.exe']) {
  const present = fs.existsSync(path.join(root, 'bin', binName));
  console.log(('bin/' + binName).padEnd(20) + ':', present ? 'OK' : (requireBin ? 'FAIL (required for packaging)' : 'SKIP (built by CI / npm run build:audio; needed before npm run dist)'));
  if (!present && requireBin) process.exitCode = 1;
}

// ---- Executed unit tests (pure logic) + syntax compile + version consistency ----
// Regex guards above encode regression history; these actually run the code, so a
// behavior break fails CI even when every string is still present.
;(async () => {
  const vm = require('node:vm');
  let passed = 0, failed = 0;
  const check = (name, cond) => { if (cond) passed++; else { failed++; console.log('  UNIT FAIL:', name); } };
  const eq = (name, a, b) => check(name + ` (${JSON.stringify(a)} === ${JSON.stringify(b)})`, JSON.stringify(a) === JSON.stringify(b));

  for (const rel of ['app/main.js','app/preload.js','app/renderer.js','app/capture.js','app/overlay.js','app/screenshot.js',
    'app/lib/clip-utils.js','app/lib/segments.js','app/lib/updater.js','app/lib/reliability.js','app/lib/audio-helper.js','app/lib/cloud.js','app/lib/share.js','app/lib/zip.js','app/lib/pipe-guard.js','app/lib/screenshot.js','app/lib/downloads.js','app/lib/audio-tracks.js','tools/verify.js','tools/smoke.js','tools/pack-asar.js','tools/sha256.js','tools/build-audio.js','tools/stage-ffmpeg.js']) {
    try { new vm.Script(fs.readFileSync(path.join(root, rel), 'utf8'), { filename: rel }); check('syntax ' + rel, true); }
    catch (e) { check('syntax ' + rel + ' ' + e.message, false); }
  }

  const u = require('../app/lib/clip-utils');
  const seg = require('../app/lib/segments');
  check('lowResource defaults OFF', u.DEFAULT_SETTINGS.lowResource === false);
  check('start-on-open default OFF (standby)', u.DEFAULT_SETTINGS.startCaptureOnOpen === false && !('autoStart' in u.DEFAULT_SETTINGS));
  eq('normalize corrupt current', u.normalizeSettings(null, 'junk').duration, 60);
  eq('normalize drops unknown keys', 'evil' in u.normalizeSettings({ evil: 1 }, {}), false);
  eq('maxClips null keeps cap (not unlimited)', u.normalizeSettings(u.DEFAULT_SETTINGS, { maxClips: null }).maxClips, 50);
  eq('maxClips 0 = unlimited when explicit', u.normalizeSettings(u.DEFAULT_SETTINGS, { maxClips: 0 }).maxClips, 0);
  eq('boolean string rejected', u.normalizeSettings(u.DEFAULT_SETTINGS, { lowResource: 'false' }).lowResource, false);
  eq('boolean true accepted', u.normalizeSettings(u.DEFAULT_SETTINGS, { lowResource: true }).lowResource, true);
  eq('fps string accepted', u.normalizeSettings(u.DEFAULT_SETTINGS, { fps: '60' }).fps, 60);
  eq('fps 999 rejected', u.normalizeSettings(u.DEFAULT_SETTINGS, { fps: 999 }).fps, 30);
  check('bare hotkey rejected', u.validateHotkey('S') === false);
  check('F-key hotkey allowed', u.validateHotkey('F9') === true);
  check('duplicate modifier rejected', u.validateHotkey('Ctrl+Ctrl+S') === false);
  check('default clip hotkey valid', u.validateHotkey(u.DEFAULT_SETTINGS.clipHotkey) === true);
  check('default screenshot hotkey valid', u.validateHotkey(u.DEFAULT_SETTINGS.screenshotHotkey) === true);
  eq('fmt Infinity', u.fmt(Infinity), '0s');
  eq('human NaN', u.human(NaN), '0.0 MB');
  check('estimate feasible normal', u.estimateOutput(60, 24).feasible === true);
  check('estimate infeasible flagged', u.estimateOutput(3600, 8).feasible === false);
  eq('trim basic', u.normalizeTrim(60, 10, 25), { start: 10, end: 25, duration: 15 });
  eq('trim too short', u.normalizeTrim(60, 10, 10.2), null);
  eq('prune keeps newest', u.clipsToPrune([{ created: 1 }, { created: 3 }, { created: 2 }], 2).map(c => c.created), [1]);
  eq('prune unlimited', u.clipsToPrune([{ created: 1 }], 0), []);

  eq('concat apostrophe path', seg.concatListContent(["C:\\Users\\O'Brien\\seg_000000001.mkv"]),
    "file 'C:/Users/O'\\''Brien/seg_000000001.mkv'\n");
  eq('select excludes latest + future', seg.selectSegments(
    [{ path: 'a', mtime: 1000, size: 2000 }, { path: 'b', mtime: 9999999999999, size: 2000 }], 60, 2000, false).map(x => x.path), ['a']);
  eq('select invalid now', seg.selectSegments([{ path: 'a', mtime: 1, size: 2000 }], 60, NaN, false), []);
  eq('stale protects newest', seg.staleSegments(
    [{ path: 'a', mtime: 0, size: 1 }, { path: 'b', mtime: 0, size: 1 }], 1000000, 330000).map(x => x.path), ['a']);
  eq('listSegments missing dir', seg.listSegments(path.join(root, 'no-such-dir-xyz')), []);

  const rootPkg = require('../package.json'), appPkg = require('../app/package.json');
  const rootLock = require('../package-lock.json'), appLock = require('../app/package-lock.json');
  check('root/app version match', rootPkg.version === appPkg.version);
  check('root lock version match', rootLock.version === rootPkg.version && rootLock.packages[''].version === rootPkg.version);
  check('app lock version match', appLock.version === appPkg.version && appLock.packages[''].version === appPkg.version);
  check('auto-update check defaults ON (notify only)', u.DEFAULT_SETTINGS.autoUpdateCheck === true);
  check('auto-update toggle string rejected', u.normalizeSettings(u.DEFAULT_SETTINGS, { autoUpdateCheck: 'false' }).autoUpdateCheck === true);
  check('auto-update toggle off accepted', u.normalizeSettings(u.DEFAULT_SETTINGS, { autoUpdateCheck: false }).autoUpdateCheck === false);
  check('VP8 preferred over VP9 software', captureSrc.indexOf('vp8,opus') < captureSrc.indexOf('vp9,opus'));
  check('ffmpeg timeout guard present', /activeFfmpeg/.test(mainSrc) && /FFmpeg timed out/.test(mainSrc));
  check('low-resource toggle in UI', /id="lowResource"/.test(indexSrc) && /lowResource:\$\('lowResource'\)\.checked/.test(rendererSrc));
  check('version visible in UI', /id="appVersion"/.test(indexSrc) && /version:app\.getVersion\(\)/.test(mainSrc));
  check('no innerHTML error injection', !/innerHTML='[^']*'\+msg\(e\)/.test(rendererSrc));
  check('video preview gets a source', /vid\.preload='metadata';vid\.src=url/.test(rendererSrc));
  check('storage cap defaults OFF', u.DEFAULT_SETTINGS.storageCapGB === 0);
  check('mic cleanup defaults OFF', u.DEFAULT_SETTINGS.micNoiseSuppression === false);
  check('bookmark-saves defaults OFF', u.DEFAULT_SETTINGS.bookmarkSavesClip === false);
  eq('prune by bytes oldest first', u.clipsToPruneBytes([{created:1,size:600},{created:2,size:600},{created:3,size:600}],1000).map(c=>c.created), [1,2]);
  eq('prune by bytes off', u.clipsToPruneBytes([{created:1,size:999999}],0), []);
  eq('prefix sanitized', u.sanitizeClipPrefix('My: Clips/'), 'My Clips');
  check('cancel export wired', /ipcMain\.handle\('cancel-export'/.test(mainSrc) && /cancelExport:/.test(preloadSrc) && /id="cancelExportBtn"/.test(indexSrc));
  check('source tagging wired', /source:\(liveSource/.test(mainSrc) && /c\.source/.test(rendererSrc));
  check('feature research doc present', fs.existsSync(path.join(root,'docs','FEATURE-RESEARCH.md')));
  // Phase 7: clip visibility, top-bar update pill, cloud sharing (mocked rules).
  const cloud = require('../app/lib/cloud');
  check('cloud defaults OFF', u.DEFAULT_SETTINGS.cloudUpload === false);
  check('cloud toggle string rejected', u.normalizeSettings(u.DEFAULT_SETTINGS, { cloudUpload: 'true' }).cloudUpload === false);
  check('cloud toggle on accepted', u.normalizeSettings(u.DEFAULT_SETTINGS, { cloudUpload: true }).cloudUpload === true);
  check('cloud blocked when toggle off', /Cloud sharing is off/.test(cloud.validateCloudUpload({enabled:false,size:1000,name:'a.mkv'})));
  check('cloud 52MB clip fits', cloud.validateCloudUpload({enabled:true,size:52*1048576,name:'a.mkv'}) === '');
  check('cloud over 200MB refused plainly', /Discord-compressed/.test(cloud.validateCloudUpload({enabled:true,size:250*1048576,name:'a.mkv'})));
  check('cloud GIF 20MB cap', /20 MB/.test(cloud.validateCloudUpload({enabled:true,size:25*1048576,name:'a.gif'})));
  eq('cloud parse good link', cloud.parseCatboxResponse(200,'https://files.catbox.moe/abc123.mkv').url,'https://files.catbox.moe/abc123.mkv');
  check('cloud parse refusal exact', /HTTP 412/.test(cloud.parseCatboxResponse(412,'Invalid uploader').error));
  check('cloud parse junk refused', !!cloud.parseCatboxResponse(200,'not a url').error);
  const parts = cloud.multipartParts('BND','my "clip".mkv');
  check('cloud multipart shape', parts.head.includes('name="reqtype"') && parts.head.includes('fileupload') && parts.head.includes('filename="my _clip_.mkv"') && parts.tail.includes('--BND--'));
  check('cloud wired end to end', /ipcMain\.handle\('cloud-upload'/.test(mainSrc) && /cloudUpload:/.test(preloadSrc) && /id="cloudUploadBtn"/.test(indexSrc) && /id="cloudUpload"/.test(indexSrc) && /cloud-cancel/.test(mainSrc));
  check('cloud privacy labeled', /Anyone with the link can view/.test(indexSrc) && /cannot be deleted/.test(indexSrc));

  // Phase 8: Discord share/compress (free limit 20 MB since Aug 2026, target 19).
  const share = require('../app/lib/share');
  check('discord free limit is 20MB target 19', share.DISCORD_FREE_LIMIT_MB === 20 && share.DISCORD_TARGET_MB === 19 && share.DISCORD_TARGET_BYTES < 20000000);
  check('discord default size is free-safe', u.DEFAULT_SETTINGS.discordMB === 19);
  for (const dur of [15,30,60,120,300]) { const plan = share.planDiscordShare(dur); check('discord plan '+dur+'s fits math', plan.targetBytes === share.DISCORD_TARGET_BYTES && plan.videoKbps >= 40 && plan.audioKbps >= 32 && plan.feasible === true); }
  check('discord 60s keeps watchable bitrate', share.planDiscordShare(60).videoKbps > 2000 && share.planDiscordShare(60).width >= 1280);
  check('discord 5m steps down resolution/fps', share.planDiscordShare(300).width <= 854 && share.planDiscordShare(300).fps === 30);
  check('fitsDiscordFree bounds', share.fitsDiscordFree(19*1048576) && !share.fitsDiscordFree(20*1048576) && !share.fitsDiscordFree(0));
  check('retry lowers proportionally bounded', share.nextRetryKbps(3000, 30*1048576) < 3000 && share.nextRetryKbps(3000, 30*1048576) >= 1500 && share.nextRetryKbps(80, 100*1048576) === 75 && share.nextRetryKbps(3000, 10*1048576) === 3000);
  check('discord ready label plain', /fits Discord free, no Nitro/.test(share.discordReadyLabel(18*1048576)) && share.discordReadyLabel(30*1048576) === '');
  check('share labels plain', /Compressing/.test(share.shareStateLabel('compressing')) && /Share link ready/.test(share.shareStateLabel('link')));
  check('share wired end to end', /ipcMain\.handle\('share-discord'/.test(mainSrc) && /shareDiscord:/.test(preloadSrc) && /id="shareDiscordBtn"/.test(indexSrc) && /id="shareCopyBtn"/.test(indexSrc) && /copy-clip-file/.test(mainSrc));
  check('share never over-limit claim', /fitsDiscordFree\(out\.size\)/.test(mainSrc) && /DISCORD_TARGET_MB/.test(mainSrc));
  check('share link respects cloud toggle', /Cloud sharing is off/.test(rendererSrc) && /Get Share Link/.test(indexSrc));

  const zipLib = require('../app/lib/zip'); const crypto = require('node:crypto');
  const fixture = crypto.randomBytes(5000); const zipped = zipLib.zipStored('clip.mkv', fixture);
  const unzipped = zipLib.unzipStored(zipped);
  check('zip restores exact original', unzipped.name === 'clip.mkv' && unzipped.data.equals(fixture) && unzipped.crc === zipLib.crc32(fixture));
  check('zip barely shrinks video (honest)', zipped.length > fixture.length);
  const zipParts = zipLib.splitParts(zipped, 1024); const rejoined = Buffer.concat(zipParts);
  check('split parts all under limit', zipParts.length > 1 && zipParts.every(x => x.length <= 1024));
  check('split rejoin byte-identical', rejoined.equals(zipped) && zipLib.unzipStored(rejoined).data.equals(fixture));
  check('part names ordered', zipLib.partName('a.zip',0,3) === 'a.zip.001' && zipLib.partName('a.zip',2,3) === 'a.zip.003' && zipLib.partName('a.zip',0,1) === 'a.zip');
  check('rejoin note plain', /7-Zip/.test(zipLib.rejoinNote('a.zip',3)) && /byte-for-byte/.test(zipLib.rejoinNote('a.zip',3)));
  check('label sanitized', u.sanitizeClipLabel('  Insane\n clutch  ') === 'Insane clutch' && u.sanitizeClipLabel('x'.repeat(100)).length === 80);
  check('tags sanitized deduped capped', JSON.stringify(u.sanitizeClipTags('Clutch, clutch, #Ace, , clutch')) === JSON.stringify(['Clutch','Ace']));
  check('label wired end to end', /set-clip-label/.test(mainSrc) && /setClipLabel:/.test(preloadSrc) && /id="clipLabel"/.test(indexSrc) && /id="saveLabelBtn"/.test(indexSrc));
  check('label survives trash restore', /label:c\.label/.test(mainSrc) && /label:entry\.label/.test(mainSrc));
  check('zip wired + honest labels', /share-zip/.test(mainSrc) && /id="shareZipBtn"/.test(indexSrc) && /barely shrinks/.test(indexSrc) && /not lossless/.test(indexSrc));
  check('caption overlay wired', /drawtext/.test(mainSrc) && /id="shareCaption"/.test(indexSrc));
  check('recent thumbnails for every clip', /appendChild\(btn\);decorateThumbnail\(media,c\.id\)/.test(rendererSrc) && !/if\(c\.id===selectedId\)decorateThumbnail/.test(rendererSrc));
  check('new clip auto-selected + announced', /const fresh=\(x\|\|\[\]\)\.find/.test(rendererSrc) && /is in Recent Clips/.test(rendererSrc));
  check('stop labeled no-save + Save & Stop present', /Stop \(no save\)/.test(rendererSrc) && /id="saveStopBtn"/.test(indexSrc) && /Save &amp; Stop/.test(indexSrc));
  check('keep limit plain words', /KEEPS NEWEST/.test(rendererSrc) && /50 by default/.test(indexSrc));
  check('top-bar update pill next to status pill', /id="updatePill"[\s\S]{0,200}id="headerStatus"/.test(indexSrc) && /\$\('updatePill'\)\.onclick=updateAction/.test(rendererSrc));
  check('update pill state labels', /UP TO DATE/.test(rendererSrc) && /RESTART TO INSTALL/.test(rendererSrc) && /CLICK TO GET IT/.test(rendererSrc));




  // Phase 9: side-panel screenshots + screenshot tool upgrade. Pure math is
  // executed; wiring guards pin the panel/selector/share surfaces. Screenshots
  // must work in capture standby and never start the replay buffer.
  const shot = require('../app/lib/screenshot');
  check('shot defaults png/no-cursor/delay-off', u.DEFAULT_SETTINGS.shotFormat === 'png' && u.DEFAULT_SETTINGS.shotCursor === false && u.DEFAULT_SETTINGS.shotDelay === 0 && u.DEFAULT_SETTINGS.shotJpgQuality === 90 && u.DEFAULT_SETTINGS.shotLabel === '');
  eq('shot format validated', u.normalizeSettings(u.DEFAULT_SETTINGS, { shotFormat: 'gif' }).shotFormat, 'png');
  eq('shot format jpg accepted', u.normalizeSettings(u.DEFAULT_SETTINGS, { shotFormat: 'jpg' }).shotFormat, 'jpg');
  eq('shot quality clamped high', u.normalizeSettings(u.DEFAULT_SETTINGS, { shotJpgQuality: 999 }).shotJpgQuality, 100);
  eq('shot quality clamped low', u.normalizeSettings(u.DEFAULT_SETTINGS, { shotJpgQuality: 1 }).shotJpgQuality, 40);
  eq('shot cursor string rejected', u.normalizeSettings(u.DEFAULT_SETTINGS, { shotCursor: 'yes' }).shotCursor, false);
  eq('shot cursor on accepted', u.normalizeSettings(u.DEFAULT_SETTINGS, { shotCursor: true }).shotCursor, true);
  eq('shot corrupt carried values reset', (() => { const n = u.normalizeSettings({ shotFormat: 'bmp', shotCursor: 'x', shotMode: 'nope', shotDelay: 7 }, {}); return [n.shotFormat, n.shotCursor, n.shotMode, n.shotDelay]; })(), ['png', false, 'region', 0]);
  eq('shot label sanitized in settings', u.normalizeSettings(u.DEFAULT_SETTINGS, { shotLabel: ' my: clutch/shot ' }).shotLabel, 'my clutchshot');
  eq('clampRect inside', shot.clampRect({ x: 10, y: 20, width: 100, height: 50 }, 1920, 1080), { x: 10, y: 20, width: 100, height: 50 });
  eq('clampRect off right edge shrinks', shot.clampRect({ x: 1900, y: 0, width: 200, height: 50 }, 1920, 1080), { x: 1900, y: 0, width: 20, height: 50 });
  eq('clampRect negative origin', shot.clampRect({ x: -50, y: -20, width: 100, height: 60 }, 1920, 1080), { x: 0, y: 0, width: 50, height: 40 });
  eq('clampRect junk is 1x1', shot.clampRect(null, 800, 600), { x: 0, y: 0, width: 1, height: 1 });
  eq('display size 150% DPI', shot.displayCaptureSize({ width: 1920, height: 1080 }, 1.5), { width: 2880, height: 1620 });
  eq('display size bad scale falls back', shot.displayCaptureSize({ width: 1280, height: 720 }, 0), { width: 1280, height: 720 });
  // 4K frame shown in a 1920 CSS viewport: a quarter-screen drag is 960 source px.
  eq('css box to source at 2x DPI', shot.cssBoxToSourceRect(
    { left: 480, top: 270, width: 480, height: 270 },
    { left: 0, top: 0, width: 1920, height: 1080 },
    { width: 3840, height: 2160 }), { x: 960, y: 540, width: 960, height: 540 });
  eq('css box clamped to frame', shot.cssBoxToSourceRect(
    { left: 1900, top: 1000, width: 200, height: 200 },
    { left: 0, top: 0, width: 1920, height: 1080 },
    { width: 1920, height: 1080 }), { x: 1900, y: 1000, width: 20, height: 80 });
  eq('cursor to source second monitor', shot.cursorToSource(
    { x: 2560 + 100, y: 50 }, { x: 2560, y: 0, width: 1920, height: 1080 },
    { width: 3840, height: 2160 }), { x: 200, y: 100, inside: true });
  check('cursor outside flagged', shot.cursorToSource({ x: -5, y: 0 }, { x: 0, y: 0, width: 1920, height: 1080 }, { width: 1920, height: 1080 }).inside === false);
  eq('shot format/quality/delay/mode helpers', [shot.shotFormat('jpg'), shot.shotFormat('gif'), shot.shotQuality(200), shot.shotQuality('x'), shot.shotDelay(5), shot.shotDelay(7), shot.shotMode('window'), shot.shotMode('nope')],
    ['jpg', 'png', 100, 90, 5, 0, 'window', 'region']);
  eq('shot label filename-safe', shot.sanitizeShotLabel('Insane clutch!'), 'Insane_clutch');
  eq('shot label strips path chars', shot.sanitizeShotLabel('../evil:name'), 'evilname');
  check('shot filename default shape', /^Wicked_Shot_\d{4}-\d{2}-\d{2}T.*_1920x1080\.png$/.test(shot.shotFileName({ width: 1920, height: 1080, date: new Date('2026-12-27T10:00:00Z') })));
  check('shot filename with label jpg', /_clutch_.*_800x600\.jpg$/.test(shot.shotFileName({ label: 'clutch', width: 800, height: 600, format: 'jpg', date: new Date('2026-12-27T10:00:00Z') })));
  check('share plan fits untouched', shot.planShotShare({ width: 1920, height: 1080, bytes: 2 * 1048576, targetBytes: share.DISCORD_TARGET_BYTES }).fits === true);
  const sharePlan = shot.planShotShare({ width: 3840, height: 2160, bytes: 40 * 1048576, targetBytes: share.DISCORD_TARGET_BYTES });
  check('share plan quality before scale', sharePlan.fits === false && sharePlan.steps[0].scale === 1 && sharePlan.steps[0].quality === 88
    && sharePlan.steps.some(x => x.scale === 0.5 && x.width === 1920 && x.height === 1080));
  check('share plan steps descend', sharePlan.steps.every((x, i) => i === 0 || x.width <= sharePlan.steps[i - 1].width));
  eq('next step number', shot.nextStepNumber([{ tool: 'pen' }, { tool: 'step' }, { tool: 'step' }]), 3);
  check('own windows filtered, user screenshot window kept',
    shot.isOwnWindowTitle('Wicked Clips — Side Command Center') === true
    && shot.isOwnWindowTitle('Wicked Clips — Screenshot') === true
    && shot.isOwnWindowTitle('My Screenshot Notes') === false);
  // Phase 11: snip upgrade — explicit Snip Region / Freeform / Full Screen /
  // Window everywhere, freeform cut-out geometry, last-region repeat, loupe
  // toggle OFF by default.
  eq('freeform mode valid everywhere', [shot.shotMode('freeform'),
    u.normalizeSettings(u.DEFAULT_SETTINGS, { shotMode: 'freeform' }).shotMode], ['freeform', 'freeform']);
  check('loupe off by default, toggle accepted', u.DEFAULT_SETTINGS.shotMagnifier === false
    && u.normalizeSettings(u.DEFAULT_SETTINGS, { shotMagnifier: true }).shotMagnifier === true
    && u.normalizeSettings({ shotMagnifier: 'yes' }, {}).shotMagnifier === false);
  eq('freeform normalize bbox + normalized polygon',
    shot.normalizeFreeform([{ x: 100, y: 50 }, { x: 300, y: 50 }, { x: 300, y: 150 }, { x: 100, y: 150 }]),
    { box: { left: 100, top: 50, width: 200, height: 100 },
      polygon: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }] });
  check('freeform rejects click/tiny/junk', shot.normalizeFreeform([{ x: 5, y: 5 }]) === null
    && shot.normalizeFreeform([{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }]) === null
    && shot.normalizeFreeform(null) === null && shot.normalizeFreeform([{ x: 'a' }, {}, null]) === null);
  check('freeform dedupes shaky points', (() => {
    const pts = []; for (let i = 0; i <= 100; i++) pts.push({ x: i, y: (i % 2) });
    pts.push({ x: 100, y: 80 }, { x: 0, y: 80 });
    const shape = shot.normalizeFreeform(pts, 10);
    return shape && shape.polygon.length < 30 && shape.box.width === 100;
  })());
  eq('freeform polygon scales with moved/resized box',
    shot.polygonInBox([{ x: 0, y: 0 }, { x: 1, y: 0.5 }], { left: 10, top: 20, width: 200, height: 100 }),
    [{ x: 10, y: 20 }, { x: 210, y: 70 }]);
  check('point in freeform polygon', shot.pointInPolygon({ x: 50, y: 50 },
      [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]) === true
    && shot.pointInPolygon({ x: 150, y: 50 },
      [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]) === false);
  eq('last region repeats same frame', shot.lastRegionRect(
    { x: 100, y: 50, width: 400, height: 200, frameWidth: 1920, frameHeight: 1080 },
    { width: 1920, height: 1080 }), { x: 100, y: 50, width: 400, height: 200 });
  eq('last region scales to new resolution', shot.lastRegionRect(
    { x: 100, y: 50, width: 400, height: 200, frameWidth: 1920, frameHeight: 1080 },
    { width: 3840, height: 2160 }), { x: 200, y: 100, width: 800, height: 400 });
  check('last region junk rejected', shot.sanitizeLastRegion({ x: -1, y: 0, width: 50, height: 50, frameWidth: 10, frameHeight: 10 }) === null
    && shot.lastRegionRect(null, { width: 10, height: 10 }) === null
    && u.normalizeSettings(u.DEFAULT_SETTINGS, { shotLastRegion: { x: 'a' } }).shotLastRegion === null);
  eq('last region stored via settings', u.normalizeSettings(u.DEFAULT_SETTINGS,
    { shotLastRegion: { x: 1, y: 2, width: 30, height: 40, frameWidth: 1920, frameHeight: 1080 } }).shotLastRegion,
    { x: 1, y: 2, width: 30, height: 40, frameWidth: 1920, frameHeight: 1080 });
  eq('source rect to css box at 2x DPI', shot.sourceRectToCssBox(
    { x: 960, y: 540, width: 960, height: 540 },
    { left: 0, top: 0, width: 1920, height: 1080 },
    { width: 3840, height: 2160 }), { left: 480, top: 270, width: 480, height: 270 });
  check('explicit snip options on every surface',
    /SNIP REGION/.test(overlayHtml) && /FREEFORM SNIP/.test(overlayHtml) && /id="shotFreeform"/.test(overlayHtml)
    && /id="shotLastRegion"/.test(overlayHtml) && /data-shot="freeform"/.test(indexSrc)
    && /data-shot="region"/.test(indexSrc) && /Snip Region/.test(shotHtml) && /Freeform/.test(shotHtml)
    && /value="freeform"/.test(indexSrc) && /id="shotMagnifier"/.test(indexSrc));
  check('freeform selector flow wired', /function normalizeFreeform/.test(shotJs)
    && /drawFreeformOverlay/.test(shotJs) && /pending\.source==='freeform'/.test(shotJs)
    && /repeatLastRegion/.test(shotJs) && /dblclick/.test(shotJs) && /magnifierOn/.test(shotJs));
  check('panel shots tab wired', /data-panel="shots"/.test(overlayHtml) && /id="pane-shots"/.test(overlayHtml)
    && /id="shotFull"/.test(overlayHtml) && /id="shotRegion"/.test(overlayHtml) && /id="shotWindow"/.test(overlayHtml)
    && /id="shotRecent"/.test(overlayHtml) && /screenshotQuick/.test(overlaySrc) && /renderShots/.test(overlaySrc));
  check('panel hides before capture and restores', /function hideSideForShot\(\)/.test(mainSrc)
    && /function restoreSideAfterShot\(\)/.test(mainSrc) && /side\.setContentProtection\(true\)/.test(mainSrc)
    && /hideSideForShot\(\);\r?\n\s*const delay/.test(mainSrc));
  // Standby contract: the screenshot entry points must not start, stop or
  // otherwise depend on the replay buffer (no capture dispatch/intent).
  const shotPath = mainSrc.slice(mainSrc.indexOf('async function quickScreenshot'), mainSrc.indexOf('// Phase 8 share flow for stills'))
    + mainSrc.slice(mainSrc.indexOf('async function openScreenshot'), mainSrc.indexOf('function screenshotSource'));
  check('screenshots never start capture (standby-safe)',
    !/dispatchCapture|captureDesired|requestCapture|recordStart/.test(shotPath)
    && /WORKS WITHOUT REPLAY RUNNING/.test(overlayHtml));
  check('selector tools complete', ['toolArrow', 'toolBox', 'toolBlur', 'toolStep', 'toolText', 'widthSel', 'redoBtn', 'shotLabel']
    .every(id => shotHtml.includes(`id="${id}"`)) && /function undo\(\)/.test(shotJs) && /function redo\(\)/.test(shotJs)
    && /drawBlur/.test(shotJs) && /cursorInCrop/.test(shotJs));
  check('timer hides selector during countdown', /screenshotSetVisible\(false\)/.test(shotJs)
    && /ipcMain\.handle\('screenshot-set-visible'/.test(mainSrc));
  check('ocr full-res window + reliable copy', /screenshotWindowImage/.test(shotJs)
    && /ipcMain\.handle\('screenshot-window-image'/.test(mainSrc) && /Copied ✓/.test(shotJs)
    && /\$\('ocrCopy'\)\.disabled/.test(shotJs));
  check('format/label/cursor settings UI', /id="settingsShotFormat"/.test(indexSrc) && /id="settingsShotQuality"/.test(indexSrc)
    && /id="settingsShotLabel"/.test(indexSrc) && /id="shotCursor"/.test(indexSrc)
    && /shotFormat:\$\('settingsShotFormat'\)\.value/.test(rendererSrc) && /shotCursor:\$\('shotCursor'\)\.checked/.test(rendererSrc));
  check('still share via discord flow', /async function shareDiscordStill/.test(mainSrc)
    && /clip\.kind==='still'\)return shareDiscordStill\(clip\)/.test(mainSrc)
    && /planShotShare/.test(mainSrc) && /fitsDiscordFree\(jpg\.length\)/.test(mainSrc));
  check('jpg still clipboard re-encodes png', /nativeImage\.createFromBuffer\(raw\)\.toPNG\(\)/.test(mainSrc));
  check('quick full + mode ipc wired', /ipcMain\.handle\('screenshot-quick'/.test(mainSrc)
    && /ipcMain\.handle\('screenshot-mode'/.test(mainSrc) && /screenshotQuick:/.test(preloadSrc));


  // Phase 3: executed reliability tests (child shutdown, orphan sweep planning,
  // async moves, restart intent, settings dirty tracking) + wiring guards.
  const rel = require('../app/lib/reliability');
  const { EventEmitter } = require('node:events');
  const mockChild = (onEnd) => { const c = new EventEmitter(); c.exitCode = null; c.signalCode = null; c.killed = [];
    c.stdin = { end: () => onEnd && onEnd(c) }; c.stdio = [c.stdin, null, null, { end() {} }];
    c.kill = (sig) => { c.killed.push(sig || 'SIGTERM'); c.exitCode = null; c.signalCode = sig || 'SIGTERM'; c.emit('close', null, c.signalCode); };
    return c; };
  const graceful = await rel.stopChild(mockChild(c => { c.exitCode = 0; c.emit('close', 0, null); }), { graceMs: 1000 });
  check('stopChild graceful exit', graceful.code === 0 && graceful.forced === false);
  const hung = mockChild(null);
  const forced = await rel.stopChild(hung, { graceMs: 30, killMs: 30 });
  check('stopChild kills hung child', forced.forced === true && hung.killed.length >= 1);
  const already = mockChild(null); already.exitCode = 3;
  check('stopChild already exited', (await rel.stopChild(already)).code === 3);
  check('recordStop waits for encoder', /await Promise\.all\(\[stopChild\(ctx\.child/.test(mainSrc) && /registerChild\(spawn\(ffmpegPath/.test(mainSrc) && /activeChildren/.test(mainSrc));
  check('quit kills registered children', /for\(const cmd of activeChildren\)\{try\{cmd\.kill\(\)/.test(mainSrc));

  const now = 1800000000000, old = now - 3600000;
  const sweep = rel.planOrphanSweep([
    { name: 'session_' + old, path: '/buf/session_' + old, mtimeMs: old, isDirectory: true, isSymlink: false },
    { name: 'session_' + now, path: '/buf/session_' + now, mtimeMs: now, isDirectory: true, isSymlink: false },
    { name: 'session_' + (old - 1000), path: '/buf/active', mtimeMs: old, isDirectory: true, isSymlink: false },
    { name: 'my-clips', path: '/buf/my-clips', mtimeMs: old, isDirectory: true, isSymlink: false },
    { name: 'session_' + (old - 2000), path: '/buf/link', mtimeMs: old, isDirectory: true, isSymlink: true },
    { name: 'session_' + (old - 3000), path: '/buf/fresh-mtime', mtimeMs: now, isDirectory: true, isSymlink: false },
  ], { now, activePaths: ['/buf/active'] });
  eq('orphan sweep removes only stale orphan', sweep.remove.map(e => e.name), ['session_' + old]);
  check('orphan sweep wired at startup', /sweepOrphanBufferDirs\(\)\.catch/.test(mainSrc) && /orphanSweepRemoved/.test(mainSrc));

  const tmpDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'wc-move-'));
  try {
    const srcA = path.join(tmpDir, 'a.bin'), dstA = path.join(tmpDir, 'sub', 'a.bin');
    fs.writeFileSync(srcA, Buffer.alloc(100000, 7));
    const renamed = await rel.moveFile(srcA, dstA);
    check('moveFile rename path', renamed.copied === false && fs.statSync(dstA).size === 100000 && !fs.existsSync(srcA));
    const srcB = path.join(tmpDir, 'b.bin'), dstB = path.join(tmpDir, 'sub2', 'b.bin');
    fs.writeFileSync(srcB, Buffer.alloc(200000, 9));
    let progress = [];
    const copied = await rel.moveFile(srcB, dstB, { forceCopy: true, onProgress: (d, t) => progress.push([d, t]) });
    check('moveFile streamed copy + progress', copied.copied === true && fs.statSync(dstB).size === 200000 && !fs.existsSync(srcB)
      && progress.length > 0 && progress[progress.length - 1][0] === 200000);
    check('moveFile leaves no .part', !fs.readdirSync(path.join(tmpDir, 'sub2')).some(n => n.endsWith('.part')));
    const srcC = path.join(tmpDir, 'c.bin'); fs.writeFileSync(srcC, 'keep me');
    let moveFailed = false;
    try { await rel.moveFile(srcC, path.join(tmpDir, 'sub', 'a.bin', 'nested.bin'), { forceCopy: true }); } catch { moveFailed = true; }
    check('moveFile failure preserves source', moveFailed && fs.existsSync(srcC));
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
  check('trash/restore async, no sync copy', !/fs\.copyFileSync/.test(mainSrc) && /async function trashClip/.test(mainSrc)
    && /async function restoreClip/.test(mainSrc) && /moveProgress\('Moving clip/.test(mainSrc)
    && /activeClipPaths\.has\(c\.path\)/.test(mainSrc) && /movingClipIds/.test(mainSrc));

  check('auto-restart intent matrix',
    rel.shouldAutoRestart({ captureDesired: true, wasRecording: true }) === true
    && rel.shouldAutoRestart({ captureDesired: true, wasRecording: true, gameMode: true }) === false
    && rel.shouldAutoRestart({ captureDesired: false, wasRecording: true }) === false
    && rel.shouldAutoRestart({ captureDesired: true, wasRecording: false }) === false
    && rel.shouldAutoRestart({ captureDesired: true, wasRecording: true, shouldQuit: true }) === false);
  check('restart timers recheck intent', (mainSrc.match(/shouldAutoRestart\(\{shouldQuit,gameMode:gameModeActive\(\),captureDesired/g) || []).length >= 2);

  check('settings dirty logic',
    rel.shouldApplySetting(new Set(['settingsFps']), 'settingsFps') === false
    && rel.shouldApplySetting(new Set(['settingsFps']), 'settingsQuality') === true
    && rel.shouldApplySetting(new Set(), 'settingsFps', 'settingsFps') === false);
  check('settings dirty wired in renderer', /const dirtySettings=new Set\(\)/.test(rendererSrc)
    && /settingsFieldDirty\(id\)/.test(rendererSrc) && /dirtySettings\.clear\(\)/.test(rendererSrc)
    && /Unsaved changes/.test(rendererSrc) && /your edits are still here/.test(rendererSrc));


  // Phase 4: in-app updater state machine against a mock electron-updater.
  // No live release needed: feed events are simulated, click-only download /
  // install and plain dev/error states are executed, not string-matched.
  const upd = require('../app/lib/updater');
  check('version compare newer', upd.isNewerVersion('1.3.0', '1.2.1') === true && upd.isNewerVersion('v1.3.0', '1.3.0') === false);
  check('version compare older/prerelease', upd.isNewerVersion('1.2.9', '1.3.0') === false && upd.isNewerVersion('1.3.0-beta.1', '1.3.0') === false && upd.isNewerVersion('1.3.0', '1.3.0-beta.1') === true);
  check('update feed is Tone730/WickedKlipz github', upd.UPDATE_FEED.provider === 'github' && upd.UPDATE_FEED.owner === 'Tone730' && upd.UPDATE_FEED.repo === 'WickedKlipz');
  eq('updater 404 = no release yet', upd.friendlyUpdateError(new Error('404 Not Found')).state, 'empty');
  check('updater offline error plain', /Could not reach/.test(upd.friendlyUpdateError(new Error('getaddrinfo ENOTFOUND github.com')).error));
  check('updater checksum error plain', /checksum/.test(upd.friendlyUpdateError(new Error('sha512 checksum mismatch')).error));

  const mockUpdater = () => { const m = new EventEmitter(); m.calls = [];
    m.checkForUpdates = async () => { m.calls.push('check'); m.emit('checking-for-update'); m.emit('update-available', { version: '9.9.9', releaseNotes: 'Shiny' }); };
    m.downloadUpdate = async () => { m.calls.push('download'); m.emit('download-progress', { percent: 42 }); m.emit('update-downloaded', { version: '9.9.9' }); };
    m.quitAndInstall = () => m.calls.push('install');
    return m; };
  const mock = mockUpdater(); const seen = [];
  const up = upd.createUpdater({ autoUpdaterImpl: mock, isPackaged: true, currentVersion: '1.3.0', onStatus: s2 => seen.push(s2.state) });
  check('updater click-only flags', mock.autoDownload === false && mock.autoInstallOnAppQuit === false && mock.allowDowngrade === false);
  check('updater download blocked before check', (await up.download()).state === 'idle' && !mock.calls.includes('download'));
  check('updater install blocked before ready', (await up.install()) === false);
  const found = await up.check();
  check('updater available state', found.state === 'available' && found.version === '9.9.9' && found.currentVersion === '1.3.0');
  check('updater check does not download', !mock.calls.includes('download'));
  const ready = await up.download();
  check('updater download progress + ready', ready.state === 'ready' && ready.percent === 100 && seen.includes('downloading'));
  check('updater install only when ready', (await up.install()) === true);
  await new Promise(r => setImmediate(r));
  check('updater quitAndInstall called', mock.calls.includes('install'));

  const mockCurrent = mockUpdater();
  mockCurrent.checkForUpdates = async () => { mockCurrent.emit('update-not-available', { version: '1.3.0' }); };
  const upCurrent = upd.createUpdater({ autoUpdaterImpl: mockCurrent, isPackaged: true, currentVersion: '1.3.0' });
  check('updater up-to-date state', (await upCurrent.check()).state === 'current');

  const mockErr = mockUpdater();
  mockErr.checkForUpdates = async () => { throw new Error('getaddrinfo ENOTFOUND github.com'); };
  const upErr = upd.createUpdater({ autoUpdaterImpl: mockErr, isPackaged: true, currentVersion: '1.3.0' });
  const errStatus = await upErr.check();
  check('updater offline check surfaces error', errStatus.state === 'error' && /Could not reach/.test(errStatus.error));

  const upDev = upd.createUpdater({ isPackaged: false, currentVersion: '1.3.0' });
  check('updater dev build honest state', upDev.status().state === 'dev' && (await upDev.check()).state === 'dev' && (await upDev.install()) === false);
  const upNoFeed = upd.createUpdater({ isPackaged: true, feedExists: false, currentVersion: '1.3.0' });
  check('updater unconfigured honest state', upNoFeed.status().state === 'unconfigured');
  check('updater auto-check toggle', up.setAutoCheck(false) === false && up.status().autoCheck === false && up.setAutoCheck(true) === true);
  up.setAutoCheck(false);
  // Phase 10: always-latest. A version found/downloaded earlier goes stale
  // when a newer release ships before the click; download/install re-check
  // and skip intermediates so missing updates never chain one by one.
  const feedUpdater = () => { const m = new EventEmitter(); m.calls = []; m.feedVersion = null; m.feedError = null; m.downloadedVersions = [];
    m.checkForUpdates = async () => { m.calls.push('check'); m.emit('checking-for-update');
      if (m.feedError) { m.emit('error', m.feedError); throw m.feedError; }
      if (m.feedVersion) { m.emit('update-available', { version: m.feedVersion, releaseNotes: 'Notes ' + m.feedVersion }); return { isUpdateAvailable: true, updateInfo: { version: m.feedVersion } }; }
      m.emit('update-not-available', {}); return { isUpdateAvailable: false, updateInfo: null }; };
    m.downloadUpdate = async () => { m.calls.push('download'); m.downloadedVersions.push(m.feedVersion);
      m.emit('download-progress', { percent: 50 }); m.emit('update-downloaded', { version: m.feedVersion }); };
    m.quitAndInstall = () => m.calls.push('install');
    return m; };
  const messagesOf = list => list.filter(Boolean).join(' | ');

  { // stale available -> download skips straight to latest
    const m = feedUpdater(); m.feedVersion = '1.4.1'; const msgs = [];
    const u = upd.createUpdater({ autoUpdaterImpl: m, isPackaged: true, currentVersion: '1.4.0', onStatus: s2 => msgs.push(s2.message) });
    check('phase10 stale: 1.4.1 offered first', (await u.check()).version === '1.4.1');
    m.feedVersion = '1.4.3'; // newer release ships before the click
    const done = await u.download();
    check('phase10 stale download lands latest only', done.state === 'ready' && done.version === '1.4.3'
      && m.downloadedVersions.join() === '1.4.3' && /Newer update v1\.4\.3 found — getting the latest instead/.test(messagesOf(msgs)));
  }
  { // ready intermediate -> install redirects to latest download, never installs stale
    const m = feedUpdater(); m.feedVersion = '1.4.1'; const msgs = [];
    const u = upd.createUpdater({ autoUpdaterImpl: m, isPackaged: true, currentVersion: '1.4.0', onStatus: s2 => msgs.push(s2.message) });
    await u.check(); await u.download();
    check('phase10 ready intermediate staged', u.status().state === 'ready' && u.status().version === '1.4.1');
    m.feedVersion = '1.4.3';
    const installed = await u.install();
    check('phase10 install skips intermediate to latest', installed === false && !m.calls.includes('install')
      && u.status().state === 'ready' && u.status().version === '1.4.3'
      && m.downloadedVersions.join() === '1.4.1,1.4.3' && /getting the latest instead/.test(messagesOf(msgs)));
    const latestInstalled = await u.install();
    await new Promise(r => setImmediate(r));
    check('phase10 latest then installs', latestInstalled === true && m.calls.includes('install'));
  }
  { // offline re-check -> downloaded update still installs, honestly labelled
    const m = feedUpdater(); m.feedVersion = '1.4.1'; const msgs = [];
    const u = upd.createUpdater({ autoUpdaterImpl: m, isPackaged: true, currentVersion: '1.4.0', onStatus: s2 => msgs.push(s2.message) });
    await u.check(); await u.download();
    m.feedError = new Error('getaddrinfo ENOTFOUND github.com');
    const installed = await u.install();
    await new Promise(r => setImmediate(r));
    check('phase10 offline install uses downloaded', installed === true && m.calls.includes('install')
      && /Could not check for a newer update \(you may be offline\) — installing the downloaded v1\.4\.1/.test(messagesOf(msgs)));
  }
  { // equal version -> plain install, no extra download
    const m = feedUpdater(); m.feedVersion = '1.4.3';
    const u = upd.createUpdater({ autoUpdaterImpl: m, isPackaged: true, currentVersion: '1.4.0' });
    await u.check(); await u.download();
    const downloadsBefore = m.downloadedVersions.length;
    const installed = await u.install();
    await new Promise(r => setImmediate(r));
    check('phase10 equal version installs without re-download', installed === true && m.calls.includes('install')
      && m.downloadedVersions.length === downloadsBefore && u.status().version === '1.4.3');
  }
  { // check from ready: newer supersedes as available (no auto-download), equal keeps ready
    const m = feedUpdater(); m.feedVersion = '1.4.1';
    const u = upd.createUpdater({ autoUpdaterImpl: m, isPackaged: true, currentVersion: '1.4.0' });
    await u.check(); await u.download();
    check('phase10 check from ready equal keeps ready', (await u.check()).state === 'ready' && u.status().version === '1.4.1');
    m.feedVersion = '1.4.3';
    const after = await u.check();
    check('phase10 check from ready supersedes without downloading', after.state === 'available' && after.version === '1.4.3'
      && m.downloadedVersions.join() === '1.4.1' && /getting the latest instead/.test(after.message || ''));
  }
  { // download re-check offline -> nothing fetched, stays available with plain reason
    const m = feedUpdater(); m.feedVersion = '1.4.1';
    const u = upd.createUpdater({ autoUpdaterImpl: m, isPackaged: true, currentVersion: '1.4.0' });
    await u.check();
    m.feedError = new Error('getaddrinfo ENOTFOUND github.com');
    const after = await u.download();
    check('phase10 offline download fetches nothing stale', after.state === 'available' && after.version === '1.4.1'
      && m.downloadedVersions.length === 0 && /nothing was downloaded yet/.test(after.message || ''));
  }
  // Phase 12: install/download counter — public GitHub counts only, mocked
  // API. No telemetry: aggregation, cache, rate-limit and offline states.
  const dl = require('../app/lib/downloads');
  const fakeReleases = [
    { tag_name: 'v1.4.2', prerelease: false, published_at: '2026-12-27T21:00:00Z', assets: [
      { name: 'latest.yml', download_count: 99 },
      { name: 'WickedClips-Setup-1.4.2.exe', download_count: 7 },
      { name: 'WickedClips-Setup-1.4.2.exe.blockmap', download_count: 50 }] },
    { tag_name: 'v1.4.1', prerelease: false, assets: [
      { name: 'WickedClips-Setup-1.4.1.exe', download_count: 3 }] },
    { tag_name: 'v9.9.9-beta', prerelease: true, assets: [
      { name: 'WickedClips-Setup-9.9.9.exe', download_count: 100 }] },
    { tag_name: 'v0.0.1', draft: true, assets: [
      { name: 'WickedClips-Setup-0.0.1.exe', download_count: 1000 }] },
    { tag_name: 'v0.0.2', assets: [{ name: 'notes.txt', download_count: 5 }] },
  ];
  eq('downloads aggregate installer only', (() => { const a = dl.aggregateDownloads(fakeReleases);
    return [a.total, a.latest.version, a.latest.downloads, a.versions.length]; })(), [110, '1.4.2', 7, 3]);
  check('downloads asset filter', dl.isInstallerAsset('WickedClips-Setup-1.4.2.exe') === true
    && dl.isInstallerAsset('WickedClips-Setup-1.4.2.exe.blockmap') === false
    && dl.isInstallerAsset('latest.yml') === false);
  eq('downloads junk input safe', dl.aggregateDownloads(null), { total: 0, latest: null, versions: [] });
  check('downloads error labels plain', /rate limit/.test(dl.friendlyDownloadError(null, 403, '0'))
    && /offline/.test(dl.friendlyDownloadError(new Error('getaddrinfo ENOTFOUND api.github.com')))
    && /No releases/.test(dl.friendlyDownloadError(null, 404)));
  {
    let calls = 0, clock = 1000000;
    const counter = dl.createDownloadCounter({ now: () => clock, fetchImpl: async () => {
      calls++; return { ok: true, status: 200, headers: { get: () => null }, json: async () => fakeReleases }; } });
    const first = await counter.get();
    const second = await counter.get();
    check('downloads fetch + cache', first.ok && first.total === 110 && second.cached === true && calls === 1);
    clock += dl.MIN_REFRESH_MS + 1;
    const forced = await counter.get({ force: true });
    check('downloads manual refresh after throttle', forced.cached === false && calls === 2);
    clock += 1000;
    const throttled = await counter.get({ force: true });
    check('downloads refresh throttled', throttled.cached === true && calls === 2);
  }
  {
    const offline = dl.createDownloadCounter({ fetchImpl: async () => { throw new Error('fetch failed ENOTFOUND'); } });
    const r = await offline.get();
    check('downloads offline plain state', r.ok === false && /offline/.test(r.error));
    const limited = dl.createDownloadCounter({ fetchImpl: async () => (
      { ok: false, status: 403, headers: { get: h => h === 'x-ratelimit-remaining' ? '0' : null } }) });
    const r2 = await limited.get();
    check('downloads rate-limit plain state', r2.ok === false && /rate limit/.test(r2.error));
  }
  check('downloads UI + no-telemetry label wired', /id="downloadStats"/.test(indexSrc)
    && /Downloads ≈ installs/.test(indexSrc) && /No tracking/.test(indexSrc)
    && /downloadStats/.test(rendererSrc) && /download-stats/.test(mainSrc));
  // Phase 13: separate mic + game tracks with export sliders.
  const at = require('../app/lib/audio-tracks');
  check('separate tracks default OFF + mix defaults', u.DEFAULT_SETTINGS.separateAudioTracks === false
    && u.DEFAULT_SETTINGS.gameVolume === 100 && u.DEFAULT_SETTINGS.micVolume === 100
    && u.normalizeSettings(u.DEFAULT_SETTINGS, {}).separateAudioTracks === false
    && u.normalizeSettings(u.DEFAULT_SETTINGS, { separateAudioTracks: true }).separateAudioTracks === true
    && u.normalizeSettings(u.DEFAULT_SETTINGS, { separateAudioTracks: false }).separateAudioTracks === false
    && u.normalizeSettings({ separateAudioTracks: 'x', gameVolume: 999 }, {}).separateAudioTracks === false
    && u.normalizeSettings({ gameVolume: 999 }, {}).gameVolume === 150);
  eq('mix sanitize clamps + mutes', at.sanitizeMix({ gameVolume: 200, micVolume: -5, micMuted: true }),
    { gameVolume: 150, micVolume: 0, gameMuted: false, micMuted: true });
  check('capture separate args mix/game/mic titled', (() => {
    const a = at.captureAudioArgs({ useNative: true, audioMode: 'both', separate: true, lowResource: false }).join(' ');
    return /title=Mix/.test(a) && /title=Game/.test(a) && /title=Microphone/.test(a)
      && /asplit=2/.test(a) && /aresample=async=1/.test(a) && /-b:a:2 96k/.test(a);
  })());
  check('capture single-track fallback args', (() => {
    const off = at.captureAudioArgs({ useNative: true, audioMode: 'both', separate: false }).join(' ');
    const browser = at.captureAudioArgs({ useNative: false, audioMode: 'both', separate: true }).join(' ');
    const systemOnly = at.captureAudioArgs({ useNative: true, audioMode: 'system', separate: true }).join(' ');
    return !/title=Microphone/.test(off) && /amix/.test(off)
      && browser.includes('-map 0:a?') && /title=Game/.test(systemOnly) && !/amix/.test(systemOnly);
  })());
  eq('parse audio streams with titles', at.parseAudioStreams([
    '  Stream #0:0: Video: h264, 1920x1080',
    '  Stream #0:1: Audio: opus, 48000 Hz, stereo (default)',
    '      title           : Mix',
    '  Stream #0:2: Audio: opus, 48000 Hz, stereo',
    '      title           : Game',
    '  Stream #0:3: Audio: opus, 48000 Hz, stereo',
    '      title           : Microphone'].join('\n')),
    [{ index: 1, codec: 'opus', title: 'Mix' }, { index: 2, codec: 'opus', title: 'Game' },
     { index: 3, codec: 'opus', title: 'Microphone' }]);
  check('identify tracks title + position + old single', (() => {
    const three = at.identifyTracks([{ index: 1, title: '' }, { index: 2, title: '' }, { index: 3, title: '' }]);
    const one = at.identifyTracks([{ index: 1, title: '' }]);
    return three.separate && three.game.index === 2 && three.mic.index === 3
      && !one.separate && one.mix.index === 1;
  })());
  check('export plan default uses mix, sliders remix', (() => {
    const streams = [{ index: 1, title: 'Mix' }, { index: 2, title: 'Game' }, { index: 3, title: 'Microphone' }];
    const plan = at.exportAudioPlan(streams, { gameVolume: 50, micMuted: true });
    return at.exportAudioPlan(streams, {}) === null
      && /\[0:2\].*volume=0\.50/.test(plan.filter) && /\[0:3\].*volume=0\.00/.test(plan.filter)
      && at.exportAudioPlan([{ index: 1, title: '' }], { micMuted: true }) === null;
  })());
  check('mix sliders + toggle wired', /id="gameVolume"/.test(indexSrc) && /id="micVolume"/.test(indexSrc)
    && /id="separateAudioTracks"/.test(indexSrc) && /currentMix/.test(rendererSrc)
    && /captureAudioArgs/.test(mainSrc) && /exportMixPlan/.test(mainSrc));
  // Phase 14: slow-mo export + montage combine.
  const ed = require('../app/lib/edit');
  check('slow-mo speeds + duration math', ed.normalizeSpeed(0.25) === 0.25 && ed.normalizeSpeed(0.5) === 0.5
    && ed.normalizeSpeed(0.75) === 0.75 && ed.normalizeSpeed(1) === null && ed.normalizeSpeed('x') === null
    && ed.slowDuration(60, 0.5) === 120 && ed.slowDuration(60, 0.25) === 240);
  check('slow-mo pitch-corrected atempo chain', ed.audioTempoFilter(0.25, true) === 'atempo=0.5,atempo=0.5'
    && ed.audioTempoFilter(0.5, true) === 'atempo=0.5'
    && /asetrate=48000\*0\.5/.test(ed.audioTempoFilter(0.5, false)));
  check('slow-mo plan setpts + mix label + silent', (() => {
    const plan = ed.slowMoPlan({ speed: 0.5, pitchCorrect: true, audioSource: '[aout]', mixFilter: '[0:2]volume=0.50[aout]' });
    const silent = ed.slowMoPlan({ speed: 0.75, audioSource: null });
    return /setpts=2\.0000\*PTS/.test(plan.filter) && /\[aout\]atempo=0\.5/.test(plan.filter)
      && plan.audioLabel === '[a]' && silent.audioLabel === null;
  })());
  check('montage cut plan concat + silent fill + trims', (() => {
    const plan = ed.montagePlan([
      { duration: 60, hasAudio: true, trim: { start: 10, end: 40 } },
      { duration: 30, hasAudio: false },
    ], { transition: 'cut' });
    return plan.totalDuration === 60 && /concat=n=2:v=1:a=1/.test(plan.filter)
      && /anullsrc/.test(plan.filter) && /trim=start=10\.00:end=40\.00/.test(plan.filter);
  })());
  check('montage fade plan xfade offsets', (() => {
    const plan = ed.montagePlan([
      { duration: 10, hasAudio: true }, { duration: 10, hasAudio: true }, { duration: 10, hasAudio: true },
    ], { transition: 'fade' });
    return plan.totalDuration === 29 && /xfade=transition=fade:duration=0\.5:offset=9\.50/.test(plan.filter)
      && /offset=19\.00/.test(plan.filter) && /acrossfade=d=0\.5/.test(plan.filter);
  })());
  check('montage rejects single clip', (() => { try { ed.montagePlan([{ duration: 5, hasAudio: true }]); return false; } catch { return true; } })());
  check('slow-mo + montage UI wired', /id="exportSlowBtn"/.test(indexSrc) && /id="slowSpeed"/.test(indexSrc)
    && /id="montageBtn"/.test(indexSrc) && /createMontage/.test(rendererSrc)
    && /runSlowMo/.test(mainSrc) && /runMontage/.test(mainSrc) && /montage:/.test(preloadSrc));
  check('updater banner + settings wired', /id="updateBannerAction"/.test(indexSrc) && /updateBannerLater/.test(rendererSrc)
    && /wicked-update-dismissed/.test(rendererSrc) && /downloadUpdate\(\)/.test(rendererSrc)
    && /autoUpdateCheck:\$\('autoUpdateCheck'\)\.checked/.test(rendererSrc));

  check('audio fallback never throws on missing helper', !/Selected audio output requires/.test(mainSrc)
    && /return nativeAudioAvailable\(\)\?'native':'browser'/.test(mainSrc));
  check('audio helper protocol in source', (() => {
    const cpp = fs.readFileSync(path.join(root, 'native', 'WickedAudio', 'WickedAudio.cpp'), 'utf8');
    return /WriteSilence/.test(cpp) && /AUDCLNT_BUFFERFLAGS_SILENT/.test(cpp)
      && /AUTOCONVERTPCM/.test(cpp) && /JsonEscape/.test(cpp);
  })());
  check('release template builds helper, no upload step', (() => {
    const template = fs.readFileSync(path.join(root, 'docs', 'release-workflow.yml'), 'utf8');
    return /node tools\/build-audio\.js/.test(template) && !/Upload it once/.test(template);
  })());

  const ah = require('../app/lib/audio-helper');
  eq('audio devices dedupe + disambiguate', ah.sanitizeAudioDevices([
    { id: 'a', name: 'Speakers', default: true }, { id: 'b', name: 'Speakers' },
    { id: 'a', name: 'Dupe id' }, { id: '', name: 'No id' }, { id: 'c' }, 'junk', null
  ]).map(d => d.name), ['Speakers', 'Speakers (2)', 'Playback device']);
  eq('audio devices non-array', ah.sanitizeAudioDevices('junk'), []);
  check('audio device control-char id rejected', ah.sanitizeAudioDevices([{ id: 'x\u0001y', name: 'Bad' }]).length === 0);
  eq('audio recovery respawns bounded', [0, 1, 2, 3, 9].map(n => ah.planAudioRecovery(n).action),
    ['respawn-default', 'respawn-default', 'respawn-default', 'silence', 'silence']);
  check('audio recovery delay grows', ah.planAudioRecovery(2).delayMs > ah.planAudioRecovery(0).delayMs);
  eq('native bitrate low-resource', ah.nativeAudioBitrate(true), '96k');
  eq('native bitrate normal', ah.nativeAudioBitrate(false), '128k');

  // Phase 9: EPIPE crash fix + standby-by-default + anti-spam. Executed
  // against real Node streams: the bug was an ASYNC stream error with no
  // listener, so these prove the error is swallowed and routed, not thrown.
  const pg = require('../app/lib/pipe-guard');
  const { PassThrough, Writable } = require('node:stream');
  const epipe = () => { const e = new Error('write EPIPE'); e.code = 'EPIPE'; return e; };
  check('pipe error classification', pg.isRecoverablePipeError(epipe())
    && pg.isRecoverablePipeError(Object.assign(new Error('x'), { code: 'ERR_STREAM_DESTROYED' }))
    && pg.isRecoverablePipeError(new Error('write after end'))
    && !pg.isRecoverablePipeError(new Error('disk full'))
    && pg.classifyFatal(epipe()) === 'recoverable-pipe' && pg.classifyFatal(new Error('boom')) === 'fatal');
  {
    const live = new PassThrough(); const got = []; live.on('data', d => got.push(d.toString()));
    check('safeWrite live stream', pg.safeWrite(live, 'hello') === true);
    await new Promise(r => setImmediate(r));
    check('safeWrite delivered bytes', got.join('') === 'hello');
    check('safeEnd live stream', pg.safeEnd(live) === true);
    check('safeWrite after end refused', pg.safeWrite(live, 'late') === false);
  }
  {
    const dead = new PassThrough(); dead.destroy();
    let calls = 0; const onError = () => calls++;
    check('safeWrite destroyed stream false', pg.safeWrite(dead, 'x', { onError }) === false && calls === 1);
    check('dead pipe notifies once only', pg.safeWrite(dead, 'y', { onError }) === false && calls === 1);
    check('safeEnd destroyed stream false', pg.safeEnd(dead) === false);
    let fresh = 0;
    for (let i = 0; i < 5; i++) pg.safeWrite(dead, 'z', { onError: () => fresh++ });
    check('fresh callbacks per write do not re-notify', fresh === 0 && calls === 1);
  }
  {
    // The exact crash: 'error' emitted on a pipe with (previously) no listener.
    const pipe = new PassThrough(); let seen = null;
    pg.guardStream(pipe, e => { seen = e; });
    pg.guardStream(pipe, e => { seen = e; });
    check('one error listener per stream', pipe.listenerCount('error') === 1);
    pipe.emit('error', epipe()); // throws here if unguarded
    check('async EPIPE swallowed + routed', seen && seen.code === 'EPIPE');
    check('write after EPIPE refused', pg.safeWrite(pipe, 'x') === false);
  }
  {
    const failing = new Writable({ write(_c, _e, cb) { cb(epipe()); } });
    let seen = null;
    pg.safeWrite(failing, 'chunk', { onError: e => { seen = e; } });
    await new Promise(r => setTimeout(r, 20));
    check('async write-callback EPIPE routed', seen && seen.code === 'EPIPE');
  }
  {
    const slow = new Writable({ highWaterMark: 1, write(_c, _e, cb) { setTimeout(cb, 30); } });
    let err = null;
    const flowing = pg.safeWrite(slow, Buffer.alloc(64), { onError: e => { err = e; } });
    check('backpressure returns false without error', flowing === false && err === null);
    await new Promise(r => setTimeout(r, 60));
  }
  {
    const mk = () => new PassThrough();
    const child = { stdin: mk(), stdout: mk(), stderr: mk(), stdio: [null, null, null, mk()] };
    child.stdio[0] = child.stdin; child.stdio[1] = child.stdout; child.stdio[2] = child.stderr;
    let calls = 0; pg.guardChild(child, () => calls++);
    for (const st of [child.stdin, child.stdout, child.stderr, child.stdio[3]]) st.emit('error', epipe());
    check('guardChild covers stdin/stdout/stderr/fd3', calls === 4);
    check('guardStream null-safe', pg.guardStream(null) === null && pg.safeWrite(null, 'x') === false && pg.safeEnd(undefined) === false);
  }
  check('all pipe writes guarded in main', /safeWrite\(input,chunk,\{onError:ctx\.audioPipeError\}\)/.test(mainSrc)
    && /safeWrite\(input,silence,\{onError:ctx\.audioPipeError\}\)/.test(mainSrc)
    && /safeWrite\(ctx\.child\.stdin,buf/.test(mainSrc)
    && /safeWrite\(req,head/.test(mainSrc) && /safeWrite\(req,chunk/.test(mainSrc) && /safeEnd\(req,tail/.test(mainSrc)
    && /guardChild\(child/.test(mainSrc) && /guardStream\(child\.stdio\[3\],ctx\.audioPipeError\)/.test(mainSrc)
    && /guardStream\(helper\.stdout/.test(mainSrc) && /res\.on\('error'/.test(mainSrc)
    && !/input\.write\(|stdin\.write\(|req\.write\(/.test(mainSrc));
  check('fatal handler first + pipe classification', mainSrc.indexOf("process.on('uncaughtException'") < mainSrc.indexOf("require('electron')")
    && /classifyFatal\(e\)==='recoverable-pipe'/.test(mainSrc) && /guardStream\(process\.stdout\)/.test(mainSrc));
  check('audio pipe death recovery bounded', /function onAudioPipeDead/.test(mainSrc) && /ctx\.audioPipeDead=true/.test(mainSrc)
    && /stopAudioSilence\(ctx\)/.test(mainSrc) && /lastAudioError='Audio pipe closed/.test(mainSrc));

  // Shared restart budget: cap + backoff + window expiry, denied is free.
  {
    const budget = rel.createRestartBudget({ max: 3, windowMs: 300000 });
    const t0 = 1000000;
    const a = budget.tryAcquire(t0), b = budget.tryAcquire(t0 + 1000), c = budget.tryAcquire(t0 + 2000);
    check('restart budget allows cap with backoff', a.allowed && b.allowed && c.allowed && a.delayMs < b.delayMs && b.delayMs < c.delayMs);
    check('restart budget cap denies', budget.tryAcquire(t0 + 3000).allowed === false && budget.used(t0 + 3000) === 3);
    check('restart budget window expiry', budget.tryAcquire(t0 + 300001).allowed === true);
  }
  check('all restart paths share budget + standby cap', (mainSrc.match(/allowRestart\(\)/g) || []).length >= 5
    && /function stopToStandby/.test(mainSrc) && /captureDesired=false;gameModeResumeCapture=false/.test(mainSrc)
    && /suppressedNotices:noticeThrottle\.suppressed/.test(mainSrc));

  // Notice throttle: one toast per incident per minute, repeats counted.
  {
    const throttle = rel.createNoticeThrottle({ windowMs: 60000 });
    const t0 = 5000000;
    check('notice throttle first shows', throttle.shouldShow('Capture restarting', 'Encoder exited with code 1', t0) === true);
    check('notice throttle identical suppressed', throttle.shouldShow('Capture restarting', 'Encoder exited with code 1', t0 + 5000) === false);
    check('notice throttle digit-normalized signature', throttle.shouldShow('Capture restarting', 'Encoder exited with code 2', t0 + 6000) === false && throttle.suppressed === 2);
    check('notice throttle different incident shows', throttle.shouldShow('Clip saved!', 'Wicked_1.mkv', t0 + 7000) === true);
    check('notice throttle window expiry shows again', throttle.shouldShow('Capture restarting', 'Encoder exited with code 1', t0 + 61000) === true);
  }
  check('notice() throttled in main', /if\(!noticeThrottle\.shouldShow\(title,body\)\)return;/.test(mainSrc));

  // Standby by default: migration + launch decision + manual-stop intent.
  check('legacy stored autoStart ignored', (() => { const n = u.normalizeSettings({ autoStart: true }, {}); return n.startCaptureOnOpen === false && !('autoStart' in n); })());
  check('stored startCaptureOnOpen honored', u.normalizeSettings({ startCaptureOnOpen: true }, {}).startCaptureOnOpen === true);
  check('legacy autoStart ignored on launch-load path', u.normalizeSettings(u.DEFAULT_SETTINGS, { autoStart: true }).startCaptureOnOpen === false);
  check('explicit new-key toggle honored', u.normalizeSettings({}, { startCaptureOnOpen: true }).startCaptureOnOpen === true
    && u.normalizeSettings({ startCaptureOnOpen: true }, { startCaptureOnOpen: false }).startCaptureOnOpen === false);
  check('junk startCaptureOnOpen coerced off', u.normalizeSettings({ startCaptureOnOpen: 'yes' }, {}).startCaptureOnOpen === false);
  check('launch decision matrix', rel.shouldStartCaptureOnOpen({}) === false
    && rel.shouldStartCaptureOnOpen({ startCaptureOnOpen: false }) === false
    && rel.shouldStartCaptureOnOpen({ startCaptureOnOpen: true }) === true
    && rel.shouldStartCaptureOnOpen({ startCaptureOnOpen: true, gameMode: true }) === false
    && rel.shouldStartCaptureOnOpen(null) === false);
  check('manual stop suppresses auto-restart', rel.shouldAutoRestart({ captureDesired: false, wasRecording: true }) === false
    && /function requestCaptureStop\(\)\{captureDesired=false/.test(mainSrc));
  check('launch standby wiring', /captureDesired=shouldStartCaptureOnOpen\(settings\)/.test(mainSrc)
    && /if\(state\.captureDesired&&!state\.settings\.gameMode\)await start\(\)/.test(captureSrc)
    && !/settings\.autoStart/.test(captureSrc)
    && /Standby — not recording/.test(mainSrc) && /STANDBY — NOT RECORDING/.test(rendererSrc)
    && /Start capture when Wicked Clips opens/.test(indexSrc) && /Off by default/.test(indexSrc));
  // Installer identity frozen: same appId/productName, no guid override, so
  // upgrades (incl. from the pre-rename folder) and the update feed keep working.
  check('installer identity preserved', /appId: com\.wickeddevelopment\.clips/.test(builderYml)
    && /productName: Wicked Clips/.test(builderYml) && !/^\s+guid:/m.test(builderYml)
    && /perMachine: true/.test(builderYml) && /repo: WickedKlipz/.test(builderYml));
  console.log('Unit tests        :', failed ? `FAIL ${failed}/${passed + failed}` : `OK ${passed}/${passed}`);
  if (failed) process.exitCode = 1;
})().catch(e => { console.log('Unit tests        : FAIL', e && e.message || e); process.exitCode = 1; });

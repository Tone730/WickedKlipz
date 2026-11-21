'use strict';
// Sanity-check the recovered source tree against the pristine shipped ASAR.
const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');
const sha = require('./sha256');

const root = path.resolve(__dirname, '..');
const pristine = path.join(root, '_original', 'app.asar');
const working = path.join(root, 'app');

const originalHash = sha(pristine);
const listed = asar.listPackage(pristine).map(p => p.replace(/^[/\\]+/, '').replace(/\\/g, '/')).filter(Boolean);
const files = listed.filter(p => !p.endsWith('/'));

const required = ['main.js', 'preload.js', 'capture.js', 'renderer.js', 'overlay.js', 'package.json',
  'index.html', 'capture.html', 'overlay.html', 'screenshot.html', 'screenshot.js', 'screenshot.css',
  'lib/clip-utils.js', 'lib/segments.js', 'lib/updater.js'];

console.log('Pristine app.asar :', originalHash, `(${fs.statSync(pristine).size} bytes)`);
console.log('Files in ASAR     :', files.length);
for (const f of required) {
  const ok = fs.existsSync(path.join(working, f));
  console.log(`  ${ok ? 'OK ' : 'MISSING'}  app/${f}`);
  if (!ok) process.exitCode = 1;
}
const packed = path.join(root, 'dist-packed', 'app.asar');
if (fs.existsSync(packed)) {
  console.log('Packed build      :', sha(packed), `(${fs.statSync(packed).size} bytes)`);
  console.log('  identical to shipped:', sha(packed) === originalHash);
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
const cleanCapture = /function notice\(/.test(mainSrc) && /quiet=!!recording/.test(mainSrc) && /send\('notice',\{title,body,quiet\}\)/.test(mainSrc) && /if\(quiet\)return;/.test(mainSrc) && /if\(!x\.quiet\)showToast/.test(rendererSrc) && /if\(!x\.quiet\)inform/.test(overlaySrc);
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
const updaterOff = /AUTO_UPDATE_ENABLED\s*=\s*false/.test(updaterSrc) && /btn\.disabled=off/.test(rendererSrc) && /\$\('updateBtn'\)\.disabled/.test(rendererSrc);
const retention = /maxClips:\s*50/.test(utilsSrc) && /function clipsToPrune/.test(utilsSrc) && /async function enforceRetention/.test(mainSrc) && /activeClipPaths/.test(mainSrc) && /batching/.test(mainSrc) && /id="settingsMaxClips"/.test(indexSrc) && /maxClips:Number\(\$\('settingsMaxClips'\)\.value\)/.test(rendererSrc);
const nativePreset = /resolution:'native'/.test(utilsSrc) && /<small>Native · 60 FPS<\/small>/.test(indexSrc) && /<small>Native·60<\/small>/.test(overlayHtml) && !/1440p · 60 FPS/.test(indexSrc);
const smokeTest = fs.existsSync(path.join(root, 'tools', 'smoke.js')) && /smoke/.test(pkgScripts.smoke || '');
const discordOk = /YwNQdu5pyh/.test(rendererSrc) && /YwNQdu5pyh/.test(overlaySrc) && /id="joinDiscord"/.test(indexSrc) && /id="joinDiscordSide"/.test(overlayHtml);
for (const [label, ok] of [['Updater off (dev)', updaterOff], ['Clip retention', retention], ['Native preset label', nativePreset], ['Runtime smoke test', smokeTest], ['Join Discord link', discordOk]]) {
  console.log(label.padEnd(20) + ':', ok ? 'OK' : 'FAIL');
  if (!ok) process.exitCode = 1;
}

// Regression guards for the audit fixes: bookmark hotkey must actually rebind and
// display in both surfaces, stale side-panel previews must be skipped, favorites
// must get thumbnails, and a no-op rename must not create a "_2" duplicate.
const bookmarkRebind = /'overlayHotkey','bookmarkHotkey'/.test(mainSrc) && /'overlayHotkey','bookmarkHotkey'/.test(rendererSrc);
const sideBookmarkInput = /\['sideBookmarkHotkey','bookmarkHotkey'\]/.test(overlaySrc);
const sideNullPreview = /if\(!uri\|\|clipId!==id\)return;/.test(overlaySrc);
const favoriteThumbs = /function renderFavorites[\s\S]*decorateThumbnail\(media,c\.id\)/.test(rendererSrc) && /isStill\(c\)\?document\.createElement\('img'\):document\.createElement\('video'\)/.test(rendererSrc);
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
const batchVisible = /for\(const c of visibleClips\(\)\)/.test(rendererSrc);
const retentionVisible = /maxClips:Number\(settings\.maxClips\)/.test(mainSrc) && /KEEP \$\{cap\}/.test(rendererSrc) && /\['Retention',d\.maxClips/.test(rendererSrc);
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
for (const [label, ok] of [['Recently Deleted', trash], ['Storage breakdown', storage], ['Clipboard image/link', clipboard], ['Save sound', saveSound], ['Microphone test', micTest], ['Relative timestamps', relativeTime]]) {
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

// Screenshot v1: one frozen desktop frame, a frameless selector, PNG save + clipboard,
// and a 'still' library entry. No global hotkey or raw input hook may be introduced.
const shotHtml = fs.readFileSync(path.join(working, 'screenshot.html'), 'utf8');
const shotJs = fs.readFileSync(path.join(working, 'screenshot.js'), 'utf8');
const shotCss = fs.readFileSync(path.join(working, 'screenshot.css'), 'utf8');
const frozenFrame = /async function captureScreenshotFrame/.test(mainSrc) && /desktopCapturer\.getSources\(\{types:\['screen'\],thumbnailSize:size\}\)/.test(mainSrc) && /function openScreenshot/.test(mainSrc);
const selectorSafety = /setContentProtection\(true\)/.test(mainSrc) && /setAlwaysOnTop\(true,'screen-saver'\)/.test(mainSrc) && /function closeScreenshot/.test(mainSrc) && /current\.on\('blur'/.test(mainSrc);
const shotCommit = /async function commitScreenshot/.test(mainSrc) && /kind:'still'/.test(mainSrc) && /writeClipboardPng\(png\)/.test(mainSrc) && /ipcMain\.handle\('screenshot-commit'/.test(mainSrc) && /ipcMain\.handle\('screenshot-frame'/.test(mainSrc);
const shotBridge = /screenshot:\(\)=>call\('screenshot'\)/.test(preloadSrc) && /screenshotFrame:\(\)=>call\('screenshot-frame'\)/.test(preloadSrc) && /screenshotReady:/.test(preloadSrc) && /cancelScreenshot:/.test(preloadSrc) && /commitScreenshot:/.test(preloadSrc);
const shotUi = /id="screenshotBtn"/.test(indexSrc) && /\$\('screenshotBtn'\)\.onclick/.test(rendererSrc) && /label:'Take Screenshot'/.test(mainSrc) && /id="homeStill"/.test(indexSrc) && /isStill\(c\)/.test(overlaySrc);
const shotWindow = /default-src 'self'; img-src 'self' data:/.test(shotHtml) && /script src="screenshot\.js"/.test(shotHtml) && /window\.wicked\.screenshotReady\(\)/.test(shotJs) && /pointerdown/.test(shotJs) && /commitScreenshot/.test(shotJs) && /\.selection\{/.test(shotCss);
const shotNoHotkey = !/screenshotHotkey/.test(mainSrc + utilsSrc + rendererSrc + overlaySrc) && !/globalShortcut\.register\([^)]*[Ss]creenshot/.test(mainSrc);
for (const [label, ok] of [['Screenshot frozen frame', frozenFrame], ['Screenshot selector safety', selectorSafety], ['Screenshot PNG commit', shotCommit], ['Screenshot IPC bridge', shotBridge], ['Screenshot UI + tray', shotUi], ['Screenshot selector window', shotWindow], ['Screenshot no hotkey', shotNoHotkey]]) {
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
const noSessionOnBadAudio = /const useNative=[\s\S]{0,400}Selected output needs WickedAudio[\s\S]{0,180}const dir=path\.join\(recordDir\(\)/.test(mainSrc);
const sideFpsFixed = /for="sideFpsSelect"/.test(overlayHtml) && /id="sideFpsSelect"/.test(overlayHtml) && /sideFpsSelect/.test(overlaySrc) && !/\['sideFps',/.test(overlaySrc);
const exportRecentFixed = /latestExportClip=latest\|\|null/.test(overlaySrc) && /\$\('exportRecent'\)\.onclick=\(\)=>\{const c=latestExportClip/.test(overlaySrc) && /if\(id===clipId\)\{try\{trim=readTrim\(\)\}/.test(overlaySrc);
const shotCancelFixed = /if\(committing\)return;\s*window\.wicked\.cancelScreenshot\(\)/.test(shotJs) && /pointercancel/.test(shotJs);
const shotDragCleanup = /async function finishDrag/.test(shotJs) && /document\.removeEventListener\('pointerup',finishDrag\)/.test(shotJs) && /if\(!drag\)return;/.test(shotJs);
const saveWindowFrozen = /const requestedAt=Date\.now\(\);\s*const segments=selectSegments\(listSegments\(ctx\.dir\),settings\.duration,requestedAt,true\)/.test(mainSrc) && /clipStart=requestedAt-seconds\*1000/.test(mainSrc) && /created:requestedAt/.test(mainSrc);
const screenshotBlurGuard = /current\.on\('blur',\(\)=>\{if\(screenshotWin===current&&!screenshotCommitting\)closeScreenshot\(\)\}\)/.test(mainSrc) && /screenshotCommitting=true;\s*try\{return await commitScreenshot\(rect\)\}finally\{screenshotCommitting=false\}/.test(mainSrc);
const rendererIpcCatch = /window\.wicked\.side\(\)\.catch/.test(rendererSrc) && /window\.wicked\.openFolder\(\)\.catch/.test(rendererSrc);
const smokeSrc = fs.readFileSync(path.join(root, 'tools', 'smoke.js'), 'utf8');
const smokeRuntimeGuards = /async function waitForNoChildren/.test(smokeSrc) && /const liveChildren = await waitForNoChildren\(app\.pid\)/.test(smokeSrc) && /1920 \/ sourceW, 1080 \/ sourceH/.test(smokeSrc) && /const call = \(method, params = \{\}, timeoutMs = 60000\)/.test(smokeSrc);
const deadCodeGone = !/\bqualityBitrate\b/.test(rendererSrc) && !/\bcaptureConstraints\b/.test(rendererSrc) && !/ui-suspended/.test(preloadSrc + rendererSrc) && !/mediaBitrate/.test(utilsSrc) && !/\.clip-glyph\.still\.off/.test(fs.readFileSync(path.join(working, 'styles.css'), 'utf8'));
const ffmpegStaticExcluded = (() => { const yml = fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8'); return !/asarUnpack:/.test(yml) && /!\*\*\/node_modules\/ffmpeg-static\/\*\*\/\*/.test(yml); })();
for (const [label, ok] of [
  ['Old engine isolation', currentEngineOnly], ['Queued save hold', queuedSaveHeld],
  ['Serialized capture commands', serializedCommands], ['Timeout queue cleanup', timeoutRemovesQueued],
  ['Restart budget fail-fast', restartBudgetFailsFast], ['Window state probes', windowStateProbe],
  ['Overload convergence', overloadConverges], ['No orphan session dir', noSessionOnBadAudio],
  ['Side FPS selector', sideFpsFixed], ['Side export target', exportRecentFixed],
  ['Screenshot cancel safety', shotCancelFixed], ['Selector drag cleanup', shotDragCleanup],
  ['Queued save time frozen', saveWindowFrozen], ['Screenshot blur guard', screenshotBlurGuard],
  ['Renderer IPC catches', rendererIpcCatch], ['Smoke runtime guards', smokeRuntimeGuards],
  ['Dead code removed', deadCodeGone],
  ['Dev FFmpeg excluded', ffmpegStaticExcluded]
]) {
  console.log(label.padEnd(26) + ':', ok ? 'OK' : 'FAIL');
  if (!ok) process.exitCode = 1;
}

const hasWLogo = /logo-emblem">W</.test(indexSrc) && /rail-crown">WC</.test(indexSrc);
console.log('W logo            :', hasWLogo ? 'OK' : 'FAIL');
if (!hasWLogo) process.exitCode = 1;
console.log('Native helper     :', fs.existsSync(path.join(root, 'bin', 'WickedAudio.exe')) ? 'OK WickedAudio.exe' : 'FAIL');
if (!fs.existsSync(path.join(root, 'bin', 'WickedAudio.exe'))) process.exitCode = 1;

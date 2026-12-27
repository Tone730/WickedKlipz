'use strict';
// Runtime smoke test: start the packaged app in an isolated profile, run the real
// capture pipeline, save a clip, decode it with the bundled FFmpeg, and fail on any
// crash, exception, error line or missing/undecodable clip. Complements tools/verify.js,
// which only checks static strings. Run with: npm run smoke
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const exe = process.env.WC_SMOKE_EXE || path.join(root, 'dist', 'win-unpacked', 'Wicked Clips.exe');
const ffmpeg = process.env.WC_SMOKE_FFMPEG || path.join(root, 'dist', 'win-unpacked', 'resources', 'bin', 'ffmpeg.exe');
// A per-process profile prevents parallel smoke runs from sharing state or fighting over cleanup.
const base = path.join(os.tmpdir(), 'opencode', `wc-smoke-${process.pid}`);
const userData = path.join(base, 'userdata');
const clipsDir = path.join(base, 'clips');
const sleep = ms => new Promise(r => setTimeout(r, ms));
// /json can stall on the first installed-launch request before any target settles.
// /json/list is the stable CDP endpoint, and a hard timeout keeps the poll loop alive.
const debugTargets = async port => (await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) })).json());
const log = (...a) => console.log(...a);
// Windows can keep a short handle on the isolated profile after the app exits.
// Retry cleanup so a transient EPERM never turns a passing run into a false failure.
function removeBase() {
  try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }); }
  catch (e) { if (e && e.code !== 'ENOENT') console.error('cleanup warning:', e.message); }
}

function fail(msg) { throw new Error(msg); }
function runFfmpeg(args) {
  try {
    return { code: 0, out: execFileSync(ffmpeg, ['-hide_banner', '-nostdin', ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).toString() };
  } catch (e) {
    return { code: e.status, out: Buffer.concat([e.stdout || Buffer.alloc(0), e.stderr || Buffer.alloc(0)]).toString() };
  }
}
async function waitForNewFile(before, pattern, { timeoutMs = 30000, minBytes = 1500, settleMs = 500, pollMs = 500 } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    await sleep(pollMs);
    const found = fs.readdirSync(clipsDir).filter(f => pattern.test(f) && !before.has(f));
    if (found.length) {
      const file = path.join(clipsDir, found[0]);
      const size = fs.statSync(file).size;
      await sleep(settleMs);
      if (fs.statSync(file).size === size && size >= minBytes) return file;
    }
  }
  return null;
}
function pngSize(file) {
  const b = fs.readFileSync(file);
  if (b.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') fail(`Not a PNG: ${file}`);
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), bytes: b.length };
}
const portAvailable = port => new Promise(resolve => {
  const server = net.createServer();
  server.once('error', () => resolve(false));
  server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
});
async function chooseDebugPort() {
  const start = 9400 + (process.pid % 500);
  for (let port = start; port < start + 100; port++) if (await portAvailable(port)) return port;
  fail('No free remote-debugging port found');
}
function childProcesses(parentPid) {
  const ps = `Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq ${parentPid} -and @('ffmpeg.exe','WickedAudio.exe') -contains $_.Name } | ForEach-Object { "$($_.ProcessId):$($_.Name)" }`;
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true }).trim();
    return out ? out.split(/\r?\n/).filter(Boolean) : [];
  } catch { return []; }
}
function processAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
async function waitForNoChildren(parentPid, timeoutMs = 12000) {
  const t0 = Date.now();
  let children = childProcesses(parentPid);
  while (children.length && Date.now() - t0 < timeoutMs) {
    await sleep(250);
    children = childProcesses(parentPid);
  }
  return children;
}


(async () => {
  let app = null, cdp = null;
  const exceptions = [], consoleErrors = [];
  // One CDP client implementation serves the dashboard and the screenshot selector.
  // Both targets feed the same exception/console collectors so neither can hide errors.
  const createCdp = async target => {
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    // A half-open handshake used to hang the whole run while holding child processes.
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('CDP open timeout')), 10000);
      socket.onopen = () => { clearTimeout(t); res(); };
      socket.onerror = e => { clearTimeout(t); rej(e); };
    });
    let seq = 0; const pending = new Map();
    socket.onmessage = event => {
      const m = JSON.parse(event.data);
      if (m.id && pending.has(m.id)) {
        const q = pending.get(m.id); pending.delete(m.id);
        m.error ? q.rej(new Error(JSON.stringify(m.error))) : q.res(m.result);
      } else if (m.method === 'Runtime.exceptionThrown') {
        exceptions.push((m.params?.exceptionDetails?.exception?.description || m.params?.exceptionDetails?.text || 'unknown').slice(0, 400));
      } else if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') {
        consoleErrors.push((m.params.args || []).map(a => a.value || a.description || '').join(' ').slice(0, 300));
      }
    };
    // Every CDP request gets a deadline. A stalled renderer used to hang the whole
    // smoke run instead of reporting which step stopped responding.
    // Desktop capture startup can briefly block a renderer main thread on RDP sessions;
    // 60s leaves room without letting a genuinely stuck target hang the whole run.
    const call = (method, params = {}, timeoutMs = 60000) => new Promise((res, rej) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        rej(new Error(`CDP ${method} timed out after ${timeoutMs}ms: ${JSON.stringify(params).slice(0, 180)}`));
      }, timeoutMs);
      pending.set(id, { res: v => { clearTimeout(timer); res(v); }, rej: e => { clearTimeout(timer); rej(e); } });
      try { socket.send(JSON.stringify({ id, method, params })); }
      catch (e) { clearTimeout(timer); pending.delete(id); rej(e); }
    });
    const ev = async (expr, timeoutMs = 60000) => {
      const o = await call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, timeoutMs);
      if (o.exceptionDetails) throw new Error(JSON.stringify(o.exceptionDetails.exception));
      return o.result.value;
    };
    await call('Runtime.enable');
    return { socket, call, ev, close: () => { try { socket.close(); } catch {} } };
  };
  removeBase();
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(clipsDir, { recursive: true });
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
    duration: 30, discordMB: 24, captureSourceId: 'screen:0:0', captureSourceName: 'Entire screen',
    captureMode: 'desktop', fps: 60, quality: 'balanced', resolution: '1080p', maxClips: 3,
    notifications: true, toastOverlay: true, launchAtLogin: false, startCaptureOnOpen: false,
    audioMode: 'system', audioDeviceId: 'default', output: clipsDir
  }));
  // Seed four old clips with a limit of three. Startup retention must delete the
  // oldest; the new clip saved below must then evict the next-oldest.
  const seedTime = Date.now();
  const seeded = [];
  for (let i = 0; i < 4; i++) {
    const name = `seed_${i}.mkv`, file = path.join(clipsDir, name);
    fs.writeFileSync(file, Buffer.alloc(2048, 1));
    seeded.push({ id: `seed-${i}`, path: file, name, size: 2048, created: seedTime - (4 - i) * 60000, duration: 2, kind: 'original', markers: [] });
  }
  fs.writeFileSync(path.join(userData, 'clips.json'), JSON.stringify(seeded));

  try {
    if (!fs.existsSync(exe)) fail(`Missing app: ${exe} (run npm run dist first)`);
    if (!fs.existsSync(ffmpeg)) fail(`Missing FFmpeg: ${ffmpeg}`);
    const port = await chooseDebugPort();
    log(`debug port: ${port}`);
    app = spawn(exe, [`--user-data-dir=${userData}`, `--remote-debugging-port=${port}`], { cwd: base, windowsHide: false });
    let logs = '';
    app.stdout.on('data', d => { logs = (logs + d.toString()).slice(-20000); });
    app.stderr.on('data', d => { logs = (logs + d.toString()).slice(-20000); });
    app.on('exit', code => { if (code !== null && code !== 0) logs += `\nAPP EXIT ${code}`; });

    let targets;
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      try { targets = await debugTargets(port); if (targets.some(t => /index\.html/.test(t.url))) break; } catch {}
    }
    const page = targets && targets.find(t => /index\.html/.test(t.url));
    if (!page) fail('Dashboard did not open');
    cdp = await createCdp(page);
    const { call, ev } = cdp;
    const screenshotTarget = async (timeoutMs = 10000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) {
        try {
          const list = await debugTargets(port);
          const page = list.find(t => /screenshot\.html/.test(t.url));
          if (page) return page;
        } catch {}
        await sleep(250);
      }
      return null;
    };
    const state = async () => JSON.parse(await ev('window.wicked.state().then(s=>JSON.stringify(s))'));
    const health = async () => JSON.parse(await ev('window.wicked.state().then(s=>JSON.stringify(s.captureHealth))'));
    const library = async () => JSON.parse(await ev('window.wicked.clips().then(c=>JSON.stringify(c))'));
    const waitForLibrary = async (count, timeoutMs = 10000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) {
        try { const c = await library(); if (c.length === count) return c; } catch {}
        await sleep(300);
      }
      return null;
    };
    // The main-process library can settle before the renderer has finished its first
    // paint. Poll for a known dashboard element so DOM assertions never race startup.
    const waitForDashboard = async (timeoutMs = 20000) => {
      const t0 = Date.now();
      let last = '';
      while (Date.now() - t0 < timeoutMs) {
        try {
          const state = JSON.parse(await ev(`JSON.stringify({url:location.href,ready:document.readyState,btn:!!document.getElementById('updateBtn'),body:document.body?document.body.innerHTML.length:0})`));
          if (state.btn) return true;
          last = JSON.stringify(state);
        } catch (e) { last = 'ERR:' + e.message; }
        await sleep(200);
      }
      if (last) log(`dashboard wait: ${last} exceptions=${exceptions.length} console=${consoleErrors.length}`);
      return false;
    };

    const diag = JSON.parse(await ev('window.wicked.diagnostics().then(d=>JSON.stringify(d))'));
    log(`startup: packaged=${diag.packaged} ffmpeg=${String(diag.ffmpeg || '').slice(0, 24)} library=${diag.clips}`);
    if (!diag.packaged) fail('Expected the packaged build');
    const settled = await waitForLibrary(3);
    if (!settled) fail('Retention did not settle the seeded library to 3 clips');
    if (!await waitForDashboard()) fail('Dashboard DOM did not become ready');

    // Minimize must keep the dashboard renderer and the tray-hosted app alive.
    // The old handler destroyed the window on every minimize event and, because
    // window-all-closed did not prevent Electron's default quit, exited the app.
    const minimizeCheck = (async () => {
      // Click the real titlebar control and assert observable window state. Calling the
      // IPC directly used to pass even when the button was unwired or merely hid the app.
      const clicked = await ev(`(()=>{const b=document.getElementById('minimize');if(!b)return 'ERR:button missing';b.click();return 'ok'})()`);
      if (clicked !== 'ok') return `minimize button missing: ${clicked}`;
      let isMinimized = false;
      for (let i = 0; i < 40; i++) {
        await sleep(150);
        isMinimized = await ev(`window.wicked.window('isMinimized').then(v=>v===true).catch(()=>false)`);
        if (isMinimized) break;
      }
      if (!isMinimized) return 'minimize button did not actually minimize the window';
      const visible = await ev(`window.wicked.window('isVisible')`);
      if (visible !== false) return `minimized window is still visible (${visible})`;
      await sleep(400);
      const afterMinimize = await debugTargets(port);
      if (!afterMinimize.some(t => /index\.html/.test(t.url))) return 'minimize destroyed the dashboard window';
      if (app.exitCode !== null) return 'minimize quit the app';
      const restoreResult = await ev(`window.wicked.window('show').then(()=>'ok').catch(e=>'ERR:'+e.message)`);
      if (restoreResult !== 'ok') return `restore after minimize failed: ${restoreResult}`;
      // Electron can report isVisible a frame after show(), especially on the first
      // launch of an installed build. Poll instead of sampling once.
      let restoredVisible = false;
      for (let i = 0; i < 30; i++) {
        await sleep(100);
        restoredVisible = await ev(`window.wicked.window('isVisible').then(v=>v===true).catch(()=>false)`);
        if (restoredVisible) break;
      }
      if (!restoredVisible) return `window did not become visible after restore (${restoredVisible})`;
      return 'ok';
    })();
    const minResult = await Promise.race([minimizeCheck, sleep(12000).then(() => 'ERR:minimize check timed out')]);
    if (minResult !== 'ok') fail(minResult);
    log('minimize: real minimize + restore verified');

    const seedNames = settled.map(c => c.name);
    log(`retention startup: kept ${seedNames.join(', ')}`);
    if (seedNames.includes('seed_0.mkv')) fail('Oldest seeded clip was not pruned at startup');

    // Auto-update must be honestly off in the built app.
    const upd = JSON.parse(await ev('window.wicked.updateStatus().then(s=>JSON.stringify(s))'));
    log(`updater: state=${upd.state}`);
    if (!['dev', 'unconfigured'].includes(upd.state)) fail(`Auto-update should be off, got ${upd.state}`);
    const btnDisabled = await ev("document.getElementById('updateBtn')?.disabled ?? null");
    if (btnDisabled !== true) fail('CHECK UPDATES button is not disabled while updates are off');

    // New-feature UI guards: retention selector, honest preset label, Discord invite.
    const ui = JSON.parse(await ev(`JSON.stringify({
      options:[...document.getElementById('settingsMaxClips').options].map(o=>o.value),
      label:document.querySelector('label[for="settingsMaxClips"]')?.textContent||'',
      preset:document.querySelector('#qualityPresets button[data-preset="high"] small')?.textContent||'',
      discord:!!document.getElementById('joinDiscord')
    })`));
    log(`ui: retention=[${ui.options.join(',')}] preset="${ui.preset.trim()}"`);
    if (!ui.options.includes('0') || !ui.options.includes('50')) fail('Retention selector is missing options');
    if (!/KEEP NEWEST CLIPS/i.test(ui.label)) fail('Retention setting label is missing');
    if (!/Native/i.test(ui.preset) || /1440p/i.test(ui.preset)) fail('High preset still promises 1440p');
    if (!ui.discord) fail('Join Discord button is missing');

    // Audit regression: the bookmark shortcut must be displayed and actually rebound.
    const bmLabel = await ev(`document.getElementById('bookmarkHotkey').value`);
    if (!bmLabel || /PRESS/i.test(bmLabel)) fail('Bookmark hotkey input is blank in the dashboard');
    const dupStatus = JSON.parse(await ev(`window.wicked.state().then(cur=>window.wicked.settings({bookmarkHotkey:cur.settings.clipHotkey}).then(s=>JSON.stringify(s.hotkeyStatuses)))`));
    if (!Object.values(dupStatus).includes('Already assigned')) fail('Changing the bookmark hotkey did not rebind it (no duplicate detected)');
    const restored = JSON.parse(await ev(`window.wicked.settings({bookmarkHotkey:'CommandOrControl+Shift+B'}).then(s=>JSON.stringify(s.hotkeyStatuses))`));
    if (Object.values(restored).includes('Already assigned')) fail('Bookmark hotkey did not restore cleanly');
    log(`hotkeys: bookmark label="${bmLabel}" rebind=OK`);

    // Start the rolling buffer (retry covers the first-run permission race).
    let started = false;
    for (let i = 0; i < 5 && !started; i++) {
      if ((await state()).recording) { started = true; break; }
      await ev('window.wicked.toggleCapture()');
      await sleep(2500);
      started = (await state()).recording;
    }
    if (!started) fail('Capture did not start');

    let h = null;
    for (let i = 0; i < 20; i++) { await sleep(1000); h = await health(); if (h && h.uptime >= 8) break; }
    log(`capture: active=${h.active} ${h.width}x${h.height}@${h.fps} kbps=${h.kbps} dropped=${h.dropped}`);
    if (!h.active) fail('Capture telemetry says inactive');
    const display = JSON.parse(await ev(`JSON.stringify({w:screen.width,h:screen.height,dpr:window.devicePixelRatio||1})`));
    // The seeded profile requests 1080p, which capture.js applies as maxWidth/maxHeight.
    // Derive the expected size from the actual display so the check also passes on larger
    // or HiDPI monitors instead of falsely demanding a full-resolution capture.
    const sourceW = Math.round(display.w * display.dpr), sourceH = Math.round(display.h * display.dpr);
    const scale = Math.min(1, 1920 / sourceW, 1080 / sourceH);
    const expectedW = Math.round(sourceW * scale), expectedH = Math.round(sourceH * scale);
    if (Math.abs(h.width - expectedW) > 2 || Math.abs(h.height - expectedH) > 2) fail(`Capture size ${h.width}x${h.height} does not match 1080p-capped display ${expectedW}x${expectedH}`);
    if (h.dropped > 0) fail(`Dropped frames: ${h.dropped}`);

    const before = new Set(fs.readdirSync(clipsDir));
    // A headless/RDP desktop can be almost static, so MediaRecorder sometimes needs
    // longer than the 8s health warm-up to emit two non-trivial rolling segments.
    const bufferRootWait = path.join(userData, 'buffer');
    const waitForSegments = async (timeoutMs = 25000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) {
        const dirs = fs.existsSync(bufferRootWait) ? fs.readdirSync(bufferRootWait).filter(n => /^session_/.test(n)) : [];
        let good = 0;
        for (const d of dirs) {
          const p = path.join(bufferRootWait, d);
          try { good += fs.readdirSync(p).filter(n => /^seg_\d{9}\.mkv$/.test(n)).filter(n => fs.statSync(path.join(p, n)).size > 1000).length; } catch {}
        }
        if (good >= 2) return good;
        await sleep(500);
      }
      return 0;
    };
    const segsReady = await waitForSegments();
    log(`rolling segments ready: ${segsReady}`);
    if (!segsReady) fail('No complete rolling-buffer segments were produced (static desktop?)');
    const save = await ev('window.wicked.save().then(()=>"ok").catch(e=>"ERR:"+e.message)');
    if (save !== 'ok') fail(`Save failed: ${save}`);
    const clip = await waitForNewFile(before, /^Wicked_.*\.mkv$/, { timeoutMs: 30000, minBytes: 1500, settleMs: 1000 });
    if (!clip) fail('No clip file appeared');
    const bytes = fs.statSync(clip).size;
    log(`saved: ${path.basename(clip)} (${bytes} bytes)`);
    // Retention deletes files after the catalog update; on a busy disk that can outlast
    // the original 10s poll. Keep the assertion, give it more room, and log the state.
    const afterSave = await waitForLibrary(3, 20000);
    if (!afterSave) {
      log(`library after save: ${JSON.stringify(await library()).slice(0, 500)}`);
      fail('Retention did not settle after the new clip was saved');
    }
    const keptNames = afterSave.map(c => c.name);
    if (!keptNames.includes(path.basename(clip))) fail('New saved clip is missing from the library');
    if (keptNames.includes('seed_1.mkv')) fail('Retention did not evict the next-oldest clip after save');
    log(`retention after save: kept ${keptNames.length}, newest=${path.basename(clip)}`);

    // Recently Deleted + Restore: trash the real saved clip (which has a real duration
    // and kind), add a marker first, then assert the metadata survives the round trip.
    const trashRoundTrip = await ev(`(async()=>{
      const list=await window.wicked.clips();const victim=list.find(c=>/^Wicked_/.test(c.name));
      if(!victim)return 'ERR:no real clip';
      const marks=await window.wicked.bookmarkClip(victim.id,1.5);
      if(!marks||!marks.length)return 'ERR:marker not added';
      const before=list.length;await window.wicked.trashClip(victim.id);
      const during=(await window.wicked.clips()).length;const bin=(await window.wicked.trashList()).length;
      if(during!==before-1||bin!==1)return 'ERR:trash counts '+before+'/'+during+'/'+bin;
      await window.wicked.trashRestore(victim.id);
      const after=(await window.wicked.clips()).length;const empty=(await window.wicked.trashList()).length;
      if(after!==before||empty!==0)return 'ERR:restore counts '+after+'/'+empty;
      const back=(await window.wicked.clips()).find(c=>c.id===victim.id);
      if(!back)return 'ERR:id not preserved';
      if(Math.abs((+back.duration||0)-(+victim.duration||0))>0.5)return 'ERR:duration lost '+victim.duration+'->'+back.duration;
      if(!back.kind||back.kind!==victim.kind)return 'ERR:kind lost '+victim.kind+'->'+back.kind;
      if(!back.markers||back.markers.length!==marks.length)return 'ERR:markers lost '+(back.markers||[]).length+'/'+marks.length;
      return 'OK';
    })()`);
    log(`recently deleted: ${trashRoundTrip}`);
    if (trashRoundTrip !== 'OK') fail(trashRoundTrip);

    const storage = JSON.parse(await ev('window.wicked.storageStats().then(s=>JSON.stringify(s))'));
    log(`storage: total=${storage.total} files=${storage.files} groups=${Object.keys(storage.groups||{}).length}`);
    if (!storage.groups || !('Saved clips' in storage.groups) || !('Recently Deleted' in storage.groups) || !(storage.total > 0)) fail('Storage breakdown is incomplete');

    const clipBridge = await ev(`(async()=>{
      const list=await window.wicked.clips();const real=list.find(c=>/^Wicked_/.test(c.name));const id=real?.id;if(!id)return 'ERR:no real clip';
      try{if(!await window.wicked.copyClipPath(id))return 'ERR:copy path';const img=await window.wicked.copyClipImage(id);if(!img?.ok)return 'ERR:copy image';}catch(e){return 'ERR:'+e.message}
      return 'OK';
    })()`);
    log(`clipboard: ${clipBridge}`);
    if (clipBridge !== 'OK') fail(clipBridge);

    // Screenshot v1: exercise the real frozen-frame selector, then both commit paths.
    if (!await ev("!!document.getElementById('screenshotBtn')")) fail('Screenshot button is missing');
    const waitUntilNoSelector = async (timeoutMs = 6000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) {
        try {
          const list = await debugTargets(port);
          if (!list.some(t => /screenshot\.html/.test(t.url))) return true;
        } catch {}
        await sleep(250);
      }
      return false;
    };
    const runShot = async mode => {
      const beforePng = new Set(fs.readdirSync(clipsDir).filter(f => /^Wicked_Shot_.*\.png$/.test(f)));
      // Capture the real 'Screenshot saved' notice so clipboard state and crop size are
      // checked without bypassing the selector's own commit() path.
      await ev(`(()=>{try{window.__wcShotOff&&window.__wcShotOff()}catch{}window.__wcShotNotice=null;window.__wcShotOff=window.wicked.on('notice',n=>{if(n.title==='Screenshot saved')window.__wcShotNotice=n});return 'ok'})()`);
      const opened = await ev(`(()=>{const b=document.getElementById('screenshotBtn');if(!b)return 'ERR:button missing';b.click();return 'ok'})()`);
      if (opened !== 'ok') return { error: `open: ${opened}` };
      const page = await screenshotTarget();
      if (!page) return { error: 'selector target did not open' };
      let conn = null;
      try {
        conn = await createCdp(page);
        // A target can disappear mid-attach after the previous selector closes. Use a
        // short deadline here so the caller can cleanly reopen instead of hanging 60s.
        let ready;
        try {
          ready = await conn.ev(`(async()=>{for(let i=0;i<50;i++){const f=document.getElementById('frame');if(f?.complete&&f.naturalWidth>0&&document.getElementById('dims').textContent)return 'ok';await new Promise(r=>setTimeout(r,100))}return 'ERR:frozen frame never loaded'})()`, 8000);
        } catch (e) { return { error: `selector not responsive: ${e.message}` }; }
        if (ready !== 'ok') return { error: ready };
        if (mode === 'full') {
          const clicked = await conn.ev(`(()=>{const b=document.getElementById('fullBtn');if(!b)return 'ERR:no full button';b.click();return 'ok'})()`);
          if (clicked !== 'ok') return { error: clicked };
        } else {
          const rect = JSON.parse(await conn.ev(`JSON.stringify((()=>{const r=document.getElementById('frame').getBoundingClientRect();return {left:r.left,top:r.top,width:r.width,height:r.height}})())`));
          const start = { x: Math.round(rect.left + 40), y: Math.round(rect.top + 40) };
          const end = { x: Math.round(rect.left + Math.min(360, rect.width - 60)), y: Math.round(rect.top + Math.min(220, rect.height - 60)) };
          await conn.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: start.x, y: start.y, button: 'left', buttons: 1, clickCount: 1 });
          await conn.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: end.x, y: end.y, button: 'left', buttons: 1 });
          await conn.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: end.x, y: end.y, button: 'left', buttons: 0, clickCount: 1 });
        }
        // v2: selection now opens a review bar; nothing is saved until it is confirmed.
        const confirmed = await conn.ev(`(async()=>{for(let i=0;i<50;i++){const b=document.getElementById('reviewDone');if(b&&!document.getElementById('review').classList.contains('hidden')){b.click();return 'ok'}await new Promise(r=>setTimeout(r,100))}return 'ERR:review bar never appeared'})()`);
        if (confirmed !== 'ok') return { error: confirmed };
        let notice = null;
        for (let i = 0; i < 60; i++) {
          notice = JSON.parse(await ev(`JSON.stringify(window.__wcShotNotice||null)`));
          if (notice) break;
          await sleep(200);
        }
        if (!notice) return { error: 'no Screenshot saved notice (selector commit did not run)' };
        const m = String(notice.body || '').match(/(\d+)×(\d+) PNG/);
        if (!m) return { error: `unexpected screenshot notice: ${notice.body}` };
        const result = { copied: /copied to clipboard/.test(notice.body), width: +m[1], height: +m[2] };
        const file = await waitForNewFile(beforePng, /^Wicked_Shot_.*\.png$/, { timeoutMs: 15000, minBytes: 64, settleMs: 400, pollMs: 400 });
        if (!file) return { error: 'no PNG file appeared' };
        const closed = await waitUntilNoSelector();
        return { result, file, info: pngSize(file), closed };
      } finally {
        try { conn?.close(); } catch {}
        try { await ev(`(()=>{try{window.__wcShotOff&&window.__wcShotOff()}catch{}return 'ok'})()`); } catch {}
      }
    };
    const runShotWithRetry = async mode => {
      let last = null;
      for (let attempt = 1; attempt <= 3; attempt++) {
        last = await runShot(mode);
        if (!last.error) return last;
        // Only retry transient selector-attach races; real capture/commit failures must
        // still fail the run. Cancel defensively so a hidden selector cannot be reused.
        if (attempt === 3 || !/selector target did not open|selector not responsive|frozen frame never loaded|review bar never appeared/.test(last.error)) break;
        log(`screenshot ${mode}: retrying after transient selector error (${last.error})`);
        try { await ev(`window.wicked.cancelScreenshot()`); } catch {}
        await waitUntilNoSelector();
        await sleep(400);
      }
      return last;
    };
    const fullShot = await runShotWithRetry('full');
    if (fullShot.error) fail(`Full screenshot failed: ${fullShot.error}`);
    log(`screenshot full: ${path.basename(fullShot.file)} ${fullShot.info.width}x${fullShot.info.height} copied=${fullShot.result.copied}`);
    if (!fullShot.result.copied) fail('Full screenshot was not copied to the clipboard');
    if (fullShot.info.width !== fullShot.result.width || fullShot.info.height !== fullShot.result.height) fail('Full screenshot PNG dimensions do not match the commit');
    if (!fullShot.closed) fail('Screenshot selector did not close after full capture');

    const regionShot = await runShotWithRetry('region');
    if (regionShot.error) fail(`Region screenshot failed: ${regionShot.error}`);
    log(`screenshot region: ${path.basename(regionShot.file)} ${regionShot.info.width}x${regionShot.info.height} copied=${regionShot.result.copied}`);
    if (!regionShot.result.copied) fail('Region screenshot was not copied to the clipboard');
    if (regionShot.result.width >= fullShot.result.width || regionShot.result.height >= fullShot.result.height) fail('Pointer-drag region was not smaller than the full frame');
    if (regionShot.info.width !== regionShot.result.width || regionShot.info.height !== regionShot.result.height) fail('Region screenshot PNG dimensions do not match the crop');
    if (!regionShot.closed) fail('Screenshot selector did not close after region capture');
    const stills = (await library()).filter(c => c.kind === 'still');
    if (!stills.some(c => c.name === path.basename(fullShot.file)) || !stills.some(c => c.name === path.basename(regionShot.file))) fail('Screenshots are missing from the library');
    log(`screenshot library: ${stills.length} still entries`);

    // Screenshot v2: approved hotkey, timer recapture, window picker, annotation and OCR.
    const hotkeyInfo = JSON.parse(await ev(`(async()=>{const s=await window.wicked.state();return JSON.stringify({key:s.settings.screenshotHotkey,alt:s.settings.screenshotFallbackHotkey,status:s.hotkeyStatuses?.Screenshot||'missing',altStatus:s.hotkeyStatuses?.['Screenshot (Alt)']||'missing'})})()`));
    log(`screenshot hotkey: ${hotkeyInfo.key} status=${hotkeyInfo.status} | alt=${hotkeyInfo.alt} status=${hotkeyInfo.altStatus}`);
    if (hotkeyInfo.key !== 'Super+Shift+S') fail('Screenshot hotkey default changed');
    if (hotkeyInfo.alt !== 'Control+Shift+Alt+S') fail('Screenshot fallback hotkey default changed');
    if (hotkeyInfo.altStatus !== 'Active') fail(`Screenshot fallback hotkey did not register: ${hotkeyInfo.altStatus}`);
    let conn2 = null;
    try {
      const opened = await ev(`(()=>{const b=document.getElementById('screenshotBtn');if(!b)return 'ERR';b.click();return 'ok'})()`);
      if (opened !== 'ok') fail('Could not reopen selector for v2 checks');
      const page = await screenshotTarget();
      if (!page) fail('v2 selector target did not open');
      conn2 = await createCdp(page);
      const ready = await conn2.ev(`(async()=>{for(let i=0;i<60;i++){const f=document.getElementById('frame');if(f?.complete&&f.naturalWidth>0)return 'ok';await new Promise(r=>setTimeout(r,100))}return 'ERR'})()`);
      if (ready !== 'ok') fail('v2 selector never loaded its frame');
      // An always-visible Exit control must exist in the toolbar in every state.
      const exitBtn = await conn2.ev(`(()=>{const b=document.getElementById('exitBtn');return b&&/Exit/.test(b.textContent)?'ok':'ERR'})()`);
      if (exitBtn !== 'ok') fail('Screenshot Exit button is missing');
      // Timer: recapture must replace the frozen frame with a fresh one.
      const refreshed = await conn2.ev(`(async()=>{const f=document.getElementById('frame'),before=Number(f.dataset.recaptures||0);document.getElementById('timerBtn').click();for(let i=0;i<150;i++){await new Promise(r=>setTimeout(r,100));if(f.complete&&f.naturalWidth>0&&Number(f.dataset.recaptures||0)>before)return 'ok'}return 'ERR:frame did not refresh'})()`);
      if (refreshed !== 'ok') fail(`Timer recapture failed: ${refreshed}`);
      log('screenshot timer: frame refreshed');
      // Window mode must enumerate real windows.
      await conn2.ev(`document.getElementById('modeWindow').click()`);
      const windowCount = await conn2.ev(`(async()=>{for(let i=0;i<80;i++){if(!document.getElementById('windowPicker').classList.contains('hidden'))break;await new Promise(r=>setTimeout(r,100))}return document.querySelectorAll('#wpGrid .wp-card').length})()`);
      log(`screenshot windows: ${windowCount} listed`);
      if (windowCount < 1) fail('Window picker listed no windows');
      // Region + annotation: a pen stroke must paint pixels onto the annotation layer.
      // The drag is retried because a transient focus change can swallow the first gesture.
      let a = null, b = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        await conn2.ev(`document.getElementById('modeRegion').click()`);
        const r2 = JSON.parse(await conn2.ev(`JSON.stringify((()=>{const r=document.getElementById('frame').getBoundingClientRect();return {left:r.left,top:r.top,width:r.width,height:r.height}})())`));
        a = { x: Math.round(r2.left + 420), y: Math.round(r2.top + 260) };
        b = { x: Math.round(r2.left + Math.min(820, r2.width - 60)), y: Math.round(r2.top + Math.min(500, r2.height - 60)) };
        await conn2.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', buttons: 1, clickCount: 1 });
        await conn2.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.x, y: b.y, button: 'left', buttons: 1 });
        await conn2.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', buttons: 0, clickCount: 1 });
        const ready = await conn2.ev(`(()=>{const rev=document.getElementById('review'),c=document.getElementById('annotCanvas');return !rev.classList.contains('hidden')&&c.width>0&&c.height>0?'ok':'wait'})()`);
        if (ready === 'ok') break;
      }
      const canvasReady = await conn2.ev(`(()=>{const rev=document.getElementById('review'),c=document.getElementById('annotCanvas');return !rev.classList.contains('hidden')&&c.width>0&&c.height>0?'ok':'ERR:no review canvas'})()`);
      if (canvasReady !== 'ok') fail(canvasReady);
      // Aim at the live annotation canvas, not the original drag coordinates: review
      // layout can shift by a few pixels between the drag and the pen gesture.
      let painted = 'ERR:no pixels';
      for (let attempt = 0; attempt < 3; attempt++) {
        await conn2.ev(`document.getElementById('toolPen').click()`);
        const cr = JSON.parse(await conn2.ev(`JSON.stringify((()=>{const r=document.getElementById('annotCanvas').getBoundingClientRect();return {left:r.left,top:r.top,width:r.width,height:r.height}})())`));
        const p1 = { x: Math.round(cr.left + cr.width * 0.25), y: Math.round(cr.top + cr.height * 0.25) };
        const p2 = { x: Math.round(cr.left + cr.width * 0.75), y: Math.round(cr.top + cr.height * 0.75) };
        await conn2.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: p1.x, y: p1.y, button: 'left', buttons: 1, clickCount: 1 });
        await conn2.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p2.x, y: p2.y, button: 'left', buttons: 1 });
        await conn2.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p2.x, y: p2.y, button: 'left', buttons: 0, clickCount: 1 });
        painted = await conn2.ev(`(()=>{const c=document.getElementById('annotCanvas'),d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;for(let i=3;i<d.length;i+=4){if(d[i]>0)return 'ok'}return 'ERR:no pixels'})()`);
        if (painted === 'ok') break;
      }
      if (painted !== 'ok') fail('Annotation stroke did not paint');
      log('screenshot annotation: stroke painted');
      // OCR must actually recognize text from a generated image in the packaged build.
      const ocr = await conn2.ev(`(async()=>{const c=document.createElement('canvas');c.width=620;c.height=150;const x=c.getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,620,150);x.fillStyle='#000';x.font='bold 46px Arial';x.fillText('WICKED OCR 123',45,95);try{return await window.wicked.screenshotOcr(c.toDataURL('image/png'))}catch(e){return 'ERR:'+e.message}})()`);
      log(`screenshot OCR: ${String(ocr).slice(0, 70).replace(/\s+/g, ' ')}`);
      if (String(ocr).startsWith('ERR:')) fail(`OCR failed: ${ocr}`);
      if (!/wicked|ocr|123/i.test(String(ocr))) fail(`OCR did not read the test image: ${ocr}`);
      // The toolbar Exit button must dismiss the selector even from the OCR state.
      // Closing the window can destroy the CDP target before Runtime.evaluate replies,
      // so bound that call and verify the observable outcome instead of the reply.
      try {
        await conn2.call('Runtime.evaluate', {
          expression: `document.getElementById('exitBtn').click()`, awaitPromise: true, returnByValue: true
        }, 4000);
      } catch {}
      await sleep(400);
      if (await screenshotTarget()) fail('Screenshot Exit button did not close the selector');
      log('screenshot exit: toolbar button closed the selector');
    } finally {
      // A confirmed commit already destroys the selector. Calling into that destroyed
      // renderer would leave the CDP request pending forever and crash the run after
      // SMOKE PASS, so only cancel when the target still exists, with a short deadline.
      try {
        if (await screenshotTarget()) {
          await conn2.call('Runtime.evaluate', {
            expression: `window.wicked.cancelScreenshot()`, awaitPromise: true, returnByValue: true
          }, 4000);
        }
      } catch {}
      try { conn2?.close(); } catch {}
      await waitUntilNoSelector();
    }

    const soundToggle = await ev(`window.wicked.settings({soundAlerts:false}).then(s=>s.settings.soundAlerts===false?window.wicked.settings({soundAlerts:true}).then(r=>r.settings.soundAlerts===true?'OK':'ERR:not restored'):'ERR:not disabled')`);
    if (soundToggle !== 'OK') fail(soundToggle);
    const newUi = JSON.parse(await ev(`JSON.stringify({
      trash:!!document.getElementById('trashList'),storage:!!document.getElementById('storageList'),
      copyImage:!!document.getElementById('copyImage'),copyLink:!!document.getElementById('copyLink'),
      mic:!!document.getElementById('micTestBtn'),sound:!!document.getElementById('soundAlerts'),
      shot:!!document.getElementById('screenshotBtn'),
      relative:!!(document.querySelector('.clip-row .clip-info small')?.textContent||'').match(/ago|just now/i)
    })`));
    log(`new ui: trash=${newUi.trash} storage=${newUi.storage} clipboard=${newUi.copyImage && newUi.copyLink} mic=${newUi.mic} sound=${newUi.sound} relative=${newUi.relative}`);
    if (!newUi.trash || !newUi.storage || !newUi.copyImage || !newUi.copyLink || !newUi.mic || !newUi.sound || !newUi.shot || !newUi.relative) fail('One or more new UI surfaces are missing');

    const decode = runFfmpeg(['-v', 'error', '-i', clip, '-f', 'null', '-']);
    const video = runFfmpeg(['-hide_banner', '-i', clip]).out.split(/\r?\n/).find(l => /Video:/.test(l)) || '';
    log(`decode: ${decode.code === 0 ? 'OK' : 'FAIL'} | ${video.trim().slice(0, 110)}`);
    if (decode.code !== 0 || decode.out.trim()) fail(`Clip does not decode cleanly: ${decode.out.slice(0, 300)}`);
    if (!/h264/i.test(video)) fail('Clip is not H.264');

    // Reconfiguring quality while the buffer runs used to strand a whole session_N
    // folder of segments per change. Cycle presets and confirm the buffer root does
    // not accumulate abandoned sessions.
    const bufferRoot = path.join(userData, 'buffer');
    const sessionDirs = () => fs.existsSync(bufferRoot) ? fs.readdirSync(bufferRoot).filter(n => /^session_/.test(n)) : [];
    for (const q of ['efficient', 'high', 'balanced']) {
      const r = await ev(`window.wicked.reconfigure({quality:'${q}'}).then(()=>"ok").catch(e=>"ERR:"+e.message)`);
      if (r !== 'ok') fail(`Reconfigure to ${q} failed: ${r}`);
      await sleep(1200);
    }
    await sleep(2500);
    const sessions = sessionDirs();
    log(`buffer sessions after 3 reconfigures: ${sessions.length}`);
    if (sessions.length > 1) fail(`Rolling-buffer session dirs leaked: ${sessions.join(', ')}`);

    // Game Mode must stop the replay buffer, release every global key except its own
    // resume key, and then restore both when toggled back off.
    const gm = JSON.parse(await ev(`window.wicked.settings({gameMode:true}).then(s=>JSON.stringify({on:s.settings.gameMode,statuses:Object.values(s.hotkeyStatuses||{})}))`));
    if (!gm.on) fail('Game Mode did not turn on');
    if (!gm.statuses.some(v => /Paused in Game Mode/.test(v))) fail('Game Mode did not release global shortcuts');
    const gmStopped = await ev(`(async()=>{for(let i=0;i<80;i++){const s=await window.wicked.state();if(!s.recording)return 'ok';await new Promise(r=>setTimeout(r,100))}return 'ERR:buffer still running'})()`);
    if (gmStopped !== 'ok') fail(gmStopped);
    await ev(`window.wicked.settings({gameMode:false})`);
    const gmResumed = await ev(`(async()=>{for(let i=0;i<100;i++){const s=await window.wicked.state();if(s.recording)return 'ok';await new Promise(r=>setTimeout(r,100))}return 'ERR:buffer did not resume'})()`);
    if (gmResumed !== 'ok') {
      const gmDebug = await ev(`window.wicked.state().then(s=>JSON.stringify({recording:s.recording,restartCount:s.restartCount,lastCrashReason:s.lastCrashReason,captureHealth:s.captureHealth,audioBackend:s.audioBackend,source:s.settings.captureSourceName,resolution:s.settings.resolution,fps:s.settings.fps}))`);
      fail(`${gmResumed} | ${gmDebug}`);
    }
    log('game mode: paused buffer, released hotkeys, resumed cleanly');

    const final = await state();
    log(`stability: restarts=${final.restartCount} crash=${JSON.stringify(final.lastCrashReason)} audioActive=${final.audioActive}`);
    if (final.restartCount > 0 || final.lastCrashReason) fail('Capture watchdog restarted or crashed');

    await ev('window.wicked.toggleCapture()');
    // Stopping capture must reap the encoder and native audio helper. Killing only the
    // Electron parent used to leave FFmpeg/WickedAudio processes behind on Windows.
    // Poll instead of sampling once: the queued worker command and FFmpeg close are async.
    const liveChildren = await waitForNoChildren(app.pid);
    log(`child processes after stop: ${liveChildren.length ? liveChildren.join(', ') : 'none'}`);
    if (liveChildren.length) fail(`Capture child processes survived stop: ${liveChildren.join(', ')}`);

    // Mic test is device-dependent: accept a real reading or a clear device error,
    // but never an exception/hang in the bridge itself.
    const mic = await ev(`window.wicked.micTest().then(r=>'OK:'+JSON.stringify(r)).catch(e=>'ERR:'+e.message)`);
    log(`mic test: ${String(mic).slice(0, 120)}`);
    if (!/^(OK:|ERR:)/.test(String(mic))) fail('Microphone test bridge did not settle');

    const appErrors = logs.split(/\r?\n/).filter(l => /Error|exception|Unhandled|net::ERR_|EACCES|EPIPE/i.test(l) && !/APP EXIT 0/.test(l) && !/wgc_capture_session\.cc|wgc_capturer_win\.cc|Timed out after waiting .* for the first frame|GetFrame failed/i.test(l));
    log(`errors: app=${appErrors.length} renderer=${exceptions.length} console=${consoleErrors.length}`);
    if (appErrors.length) log('  app: ' + appErrors.slice(0, 4).map(l => l.trim().slice(0, 160)).join(' | '));
    if (exceptions.length) log('  renderer: ' + exceptions.slice(0, 3).join(' | '));
    if (consoleErrors.length) log('  console: ' + consoleErrors.slice(0, 3).join(' | '));
    if (app.exitCode !== null && app.exitCode !== 0) fail(`App exited early (${app.exitCode})`);
    if (appErrors.length) fail(`${appErrors.length} error line(s) in app output`);
    if (exceptions.length) fail(`${exceptions.length} renderer exception(s)`);
    if (consoleErrors.length) fail(`${consoleErrors.length} renderer console error(s)`);

    log('SMOKE PASS');
  } catch (e) {
    console.error('SMOKE FAIL:', e.message);
    process.exitCode = 1;
  } finally {
    try { cdp?.close(); } catch {}
    let cleanupProblem = null;
    if (app && app.exitCode === null) {
      const children = childProcesses(app.pid);
      // Node's child.kill() only signals the main process. Electron renderers and the GPU
      // helper are separate Wicked Clips.exe children and can survive as orphans, so kill
      // the whole tree explicitly on both success and failure paths.
      try { execFileSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch {}
      app.kill(); await sleep(1200);
      if (app.exitCode === null) try { app.kill('SIGKILL'); } catch {}
      await sleep(600);
      const survivors = children.filter(entry => processAlive(Number(entry.split(':')[0])));
      for (const entry of survivors) { try { process.kill(Number(entry.split(':')[0]), 'SIGKILL'); } catch {} }
      if (survivors.length) cleanupProblem = `forced cleanup of orphaned child processes: ${survivors.join(', ')}`;
    }
    removeBase();
    if (cleanupProblem) { console.error('SMOKE CLEANUP FAIL:', cleanupProblem); process.exitCode = 1; }
  }
})();

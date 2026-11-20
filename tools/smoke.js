'use strict';
// Runtime smoke test: start the packaged app in an isolated profile, run the real
// capture pipeline, save a clip, decode it with the bundled FFmpeg, and fail on any
// crash, exception, error line or missing/undecodable clip. Complements tools/verify.js,
// which only checks static strings. Run with: npm run smoke
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const exe = process.env.WC_SMOKE_EXE || path.join(root, 'dist', 'win-unpacked', 'Wicked Clips.exe');
const ffmpeg = process.env.WC_SMOKE_FFMPEG || path.join(root, 'dist', 'win-unpacked', 'resources', 'bin', 'ffmpeg.exe');
const base = path.join(os.tmpdir(), 'opencode', 'wc-smoke');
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
async function waitForFile(before, timeoutMs = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    await sleep(500);
    const found = fs.readdirSync(clipsDir).filter(f => /^Wicked_.*\.mkv$/.test(f) && !before.has(f));
    if (found.length) {
      const file = path.join(clipsDir, found[0]);
      const size = fs.statSync(file).size;
      await sleep(1000);
      if (fs.statSync(file).size === size && size > 1500) return file;
    }
  }
  return null;
}
function pngSize(file) {
  const b = fs.readFileSync(file);
  if (b.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') fail(`Not a PNG: ${file}`);
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), bytes: b.length };
}
async function waitForPng(before, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    await sleep(400);
    const found = fs.readdirSync(clipsDir).filter(f => /^Wicked_Shot_.*\.png$/.test(f) && !before.has(f));
    if (found.length) {
      const file = path.join(clipsDir, found[0]);
      const size = fs.statSync(file).size;
      await sleep(400);
      if (fs.statSync(file).size === size && size > 1000) return file;
    }
  }
  return null;
}

(async () => {
  let app = null, cdp = null;
  removeBase();
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(clipsDir, { recursive: true });
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
    duration: 30, discordMB: 24, captureSourceId: 'screen:0:0', captureSourceName: 'Entire screen',
    captureMode: 'desktop', fps: 60, quality: 'balanced', resolution: '1080p', maxClips: 3,
    notifications: true, toastOverlay: true, launchAtLogin: false, autoStart: false,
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
    const port = 9400 + (process.pid % 500);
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
    cdp = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => { cdp.onopen = res; cdp.onerror = rej; });

    let seq = 0;
    const pending = new Map();
    const exceptions = [], consoleErrors = [];
    cdp.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.id && pending.has(m.id)) {
        const q = pending.get(m.id); pending.delete(m.id);
        m.error ? q.rej(new Error(JSON.stringify(m.error))) : q.res(m.result);
      } else if (m.method === 'Runtime.exceptionThrown') {
        exceptions.push((m.params?.exceptionDetails?.exception?.description || m.params?.exceptionDetails?.text || 'unknown').slice(0, 400));
      } else if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') {
        consoleErrors.push((m.params.args || []).map(a => a.value || a.description || '').join(' ').slice(0, 300));
      }
    };
    const call = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); cdp.send(JSON.stringify({ id, method, params })); });
    const ev = async expr => {
      const o = await call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (o.exceptionDetails) throw new Error(JSON.stringify(o.exceptionDetails.exception));
      return o.result.value;
    };
    // The screenshot selector is a second renderer. Attach to it with the same CDP
    // helpers so its exceptions count toward the smoke result, then detach on close.
    const attach = async page => {
      const socket = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((res, rej) => { socket.onopen = res; socket.onerror = rej; });
      let n = 0; const waiting = new Map();
      socket.onmessage = event => {
        const m = JSON.parse(event.data);
        if (m.id && waiting.has(m.id)) {
          const q = waiting.get(m.id); waiting.delete(m.id);
          m.error ? q.rej(new Error(JSON.stringify(m.error))) : q.res(m.result);
        } else if (m.method === 'Runtime.exceptionThrown') {
          exceptions.push((m.params?.exceptionDetails?.exception?.description || m.params?.exceptionDetails?.text || 'unknown').slice(0, 400));
        } else if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') {
          consoleErrors.push((m.params.args || []).map(a => a.value || a.description || '').join(' ').slice(0, 300));
        }
      };
      const sc = (method, params = {}) => new Promise((res, rej) => { const id = ++n; waiting.set(id, { res, rej }); socket.send(JSON.stringify({ id, method, params })); });
      const sev = async expr => {
        const o = await sc('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
        if (o.exceptionDetails) throw new Error(JSON.stringify(o.exceptionDetails.exception));
        return o.result.value;
      };
      await sc('Runtime.enable');
      return { ev: sev, close: () => { try { socket.close(); } catch {} } };
    };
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
    await call('Runtime.enable');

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
      const minimized = await ev(`window.wicked.window('minimize').then(()=>'ok').catch(e=>'ERR:'+e.message)`);
      if (minimized !== 'ok') return `minimize request failed: ${minimized}`;
      await sleep(800);
      const afterMinimize = await debugTargets(port);
      if (!afterMinimize.some(t => /index\.html/.test(t.url))) return 'minimize destroyed the dashboard window';
      if (app.exitCode !== null) return 'minimize quit the app';
      const restoreResult = await ev(`window.wicked.window('show').then(()=>'ok').catch(e=>'ERR:'+e.message)`);
      if (restoreResult !== 'ok') return `restore after minimize failed: ${restoreResult}`;
      return 'ok';
    })();
    const minResult = await Promise.race([minimizeCheck, sleep(12000).then(() => 'ERR:minimize check timed out')]);
    if (minResult !== 'ok') fail(minResult);
    log('minimize: dashboard and app stayed alive');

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
    if (h.width !== 1920 || h.height !== 1080) fail(`Unexpected capture size ${h.width}x${h.height}`);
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
    const clip = await waitForFile(before);
    if (!clip) fail('No clip file appeared');
    const bytes = fs.statSync(clip).size;
    log(`saved: ${path.basename(clip)} (${bytes} bytes)`);
    const afterSave = await waitForLibrary(3);
    if (!afterSave) fail('Retention did not settle after the new clip was saved');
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
    const runShot = async rectExpression => {
      const beforePng = new Set(fs.readdirSync(clipsDir).filter(f => /^Wicked_Shot_.*\.png$/.test(f)));
      const opened = await ev(`window.wicked.screenshot().then(()=>"ok").catch(e=>"ERR:"+e.message)`);
      if (opened !== 'ok') return { error: `open: ${opened}` };
      const page = await screenshotTarget();
      if (!page) return { error: 'selector target did not open' };
      let conn = null;
      try {
        conn = await attach(page);
        const ready = await conn.ev(`(async()=>{for(let i=0;i<50;i++){const f=document.getElementById('frame');if(f?.complete&&f.naturalWidth>0&&document.getElementById('dims').textContent)return 'ok';await new Promise(r=>setTimeout(r,100))}return 'ERR:frozen frame never loaded'})()`);
        if (ready !== 'ok') return { error: ready };
        const raw = await conn.ev(`(async()=>{try{const f=await window.wicked.screenshotFrame();const r=await window.wicked.commitScreenshot(${rectExpression});window.wicked.cancelScreenshot();return JSON.stringify({ok:true,result:r})}catch(e){try{window.wicked.cancelScreenshot()}catch{}return JSON.stringify({ok:false,error:e.message})}})()`);
        const parsed = JSON.parse(raw);
        if (!parsed.ok) return { error: `commit: ${parsed.error}` };
        const file = await waitForPng(beforePng);
        if (!file) return { error: 'no PNG file appeared' };
        return { result: parsed.result, file, info: pngSize(file) };
      } finally {
        try { conn?.close(); } catch {}
      }
    };
    const fullShot = await runShot('{x:0,y:0,width:f.width,height:f.height}');
    if (fullShot.error) fail(`Full screenshot failed: ${fullShot.error}`);
    log(`screenshot full: ${path.basename(fullShot.file)} ${fullShot.info.width}x${fullShot.info.height} copied=${fullShot.result.copied}`);
    if (!fullShot.result.copied) fail('Full screenshot was not copied to the clipboard');
    if (fullShot.info.width !== fullShot.result.width || fullShot.info.height !== fullShot.result.height) fail('Full screenshot PNG dimensions do not match the commit');
    if (!await waitUntilNoSelector()) fail('Screenshot selector did not close after full capture');

    const regionShot = await runShot('{x:12,y:12,width:Math.min(320,f.width-24),height:Math.min(180,f.height-24)}');
    if (regionShot.error) fail(`Region screenshot failed: ${regionShot.error}`);
    log(`screenshot region: ${path.basename(regionShot.file)} ${regionShot.info.width}x${regionShot.info.height} copied=${regionShot.result.copied}`);
    if (!regionShot.result.copied) fail('Region screenshot was not copied to the clipboard');
    if (regionShot.result.width > fullShot.result.width || regionShot.result.height > fullShot.result.height) fail('Region crop was not smaller than the full frame');
    if (regionShot.info.width !== regionShot.result.width || regionShot.info.height !== regionShot.result.height) fail('Region screenshot PNG dimensions do not match the crop');
    const stills = (await library()).filter(c => c.kind === 'still');
    if (!stills.some(c => c.name === path.basename(fullShot.file)) || !stills.some(c => c.name === path.basename(regionShot.file))) fail('Screenshots are missing from the library');
    log(`screenshot library: ${stills.length} still entries`);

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

    const final = await state();
    log(`stability: restarts=${final.restartCount} crash=${JSON.stringify(final.lastCrashReason)} audioActive=${final.audioActive}`);
    if (final.restartCount > 0 || final.lastCrashReason) fail('Capture watchdog restarted or crashed');

    await ev('window.wicked.toggleCapture()');
    await sleep(800);

    // Mic test is device-dependent: accept a real reading or a clear device error,
    // but never an exception/hang in the bridge itself.
    const mic = await ev(`window.wicked.micTest().then(r=>'OK:'+JSON.stringify(r)).catch(e=>'ERR:'+e.message)`);
    log(`mic test: ${String(mic).slice(0, 120)}`);
    if (!/^(OK:|ERR:)/.test(String(mic))) fail('Microphone test bridge did not settle');

    const appErrors = logs.split(/\r?\n/).filter(l => /Error|exception|Unhandled|net::ERR_|EACCES|EPIPE/i.test(l) && !/APP EXIT 0/.test(l));
    log(`errors: app=${appErrors.length} renderer=${exceptions.length} console=${consoleErrors.length}`);
    if (appErrors.length) log('  app: ' + appErrors.slice(0, 4).map(l => l.trim().slice(0, 160)).join(' | '));
    if (exceptions.length) log('  renderer: ' + exceptions.slice(0, 3).join(' | '));
    if (consoleErrors.length) log('  console: ' + consoleErrors.slice(0, 3).join(' | '));
    if (app.exitCode !== null && app.exitCode !== 0) fail(`App exited early (${app.exitCode})`);
    if (appErrors.length) fail(`${appErrors.length} error line(s) in app output`);
    if (exceptions.length) fail(`${exceptions.length} renderer exception(s)`);

    log('SMOKE PASS');
  } catch (e) {
    console.error('SMOKE FAIL:', e.message);
    process.exitCode = 1;
  } finally {
    try { cdp?.close(); } catch {}
    if (app && app.exitCode === null) { app.kill(); await sleep(1200); if (app.exitCode === null) try { app.kill('SIGKILL'); } catch {} await sleep(600); }
    removeBase();
  }
})();

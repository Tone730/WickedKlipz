'use strict';
// Pure reliability helpers for the phase-3 audit fixes. Kept free of Electron so
// tools/verify.js can execute them directly: child-process shutdown, orphaned
// buffer-session planning, async file moves, auto-restart intent and settings
// dirty tracking. main.js / renderer.js wire these into the real surfaces.
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const { safeEnd } = require('./pipe-guard');

// End a child's inputs and WAIT for it to exit. A segment FFmpeg that ignores
// stdin EOF used to leak forever (holding its session folder and burning CPU);
// now it gets a bounded grace period, then kill, then SIGKILL. Never rejects:
// the caller surfaces `forced`/`error` with the exact reason instead.
function stopChild(child, { graceMs = 3000, killMs = 1500, endInputs = true } = {}) {
  return new Promise(resolve => {
    if (!child) return resolve({ code: null, signal: null, forced: false });
    if (child.exitCode !== null && child.exitCode !== undefined) {
      return resolve({ code: child.exitCode, signal: child.signalCode || null, forced: false });
    }
    if (child.signalCode) return resolve({ code: null, signal: child.signalCode, forced: false });
    let settled = false, forced = false, killTimer = null, forceTimer = null;
    const finish = (code, signal, error) => {
      if (settled) return; settled = true;
      clearTimeout(killTimer); clearTimeout(forceTimer);
      resolve({ code: code ?? null, signal: signal || null, forced, ...(error ? { error } : {}) });
    };
    child.once('close', (code, signal) => finish(code, signal));
    child.once('error', e => finish(null, null, e instanceof Error ? e.message : String(e)));
    if (endInputs) {
      // safeEnd: ending a pipe whose reader already died must not become an
      // async EPIPE uncaught exception during shutdown.
      safeEnd(child.stdio?.[3]);
      safeEnd(child.stdin);
    }
    killTimer = setTimeout(() => {
      forced = true;
      try { child.kill() } catch {}
      forceTimer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch {}
        // Even SIGKILL can be ignored by an uninterruptible process; report
        // instead of hanging the stop/restart path forever.
        setTimeout(() => finish(null, null, 'Process did not exit after SIGKILL.'), killMs);
      }, killMs);
    }, graceMs);
    // Timers stay ref'd: they are bounded (grace+kill) and an awaited stop
    // must not let the process exit before the child is dealt with.
  });
}

// Decide which buffer/session_* folders are safe to sweep at startup. Only
// direct, real (non-symlink) directories named session_<epoch-ms> whose name
// timestamp AND mtime are both older than minAgeMs, and which are not the
// active/held session. Anything ambiguous is kept: a leaked folder costs disk,
// a wrong delete costs the user's replay.
function planOrphanSweep(entries, { now = Date.now(), minAgeMs = 10 * 60 * 1000, activePaths = [] } = {}) {
  const active = new Set([...activePaths].map(p => path.resolve(String(p))));
  const remove = [], keep = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    const name = String(entry?.name || '');
    const match = /^session_(\d{10,})$/.exec(name);
    const stamp = match ? Number(match[1]) : NaN;
    const mtime = Number(entry?.mtimeMs);
    const resolved = entry?.path ? path.resolve(String(entry.path)) : '';
    const stale = match && entry.isDirectory && !entry.isSymlink
      && Number.isFinite(stamp) && stamp <= now && now - stamp >= minAgeMs
      && Number.isFinite(mtime) && now - mtime >= minAgeMs
      && resolved && !active.has(resolved);
    (stale ? remove : keep).push(entry);
  }
  return { remove, keep };
}

// Move a (potentially multi-GB) clip without blocking the main process.
// Same-volume rename is instant; cross-volume falls back to a streamed copy
// into a temp file in the destination folder, size-verified, renamed into
// place, and only then is the source unlinked — a failed copy can never leave
// a partial file masquerading as the clip, and the original survives errors.
async function moveFile(source, dest, { onProgress = null, forceCopy = false } = {}) {
  const total = (await fs.promises.stat(source)).size;
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  if (!forceCopy) {
    try {
      await fs.promises.rename(source, dest);
      if (onProgress) onProgress(total, total);
      return { size: total, copied: false };
    } catch (e) {
      if (e.code !== 'EXDEV') throw e;
    }
  }
  const tmp = dest + '.' + process.pid + '.part';
  let moved = 0;
  const counter = new Transform({
    transform(chunk, _enc, cb) { moved += chunk.length; if (onProgress) onProgress(moved, total); cb(null, chunk); }
  });
  try {
    await pipeline(fs.createReadStream(source), counter, fs.createWriteStream(tmp, { flags: 'wx' }));
    const written = (await fs.promises.stat(tmp)).size;
    if (written !== total) throw Error(`Copy incomplete: ${written} of ${total} bytes written.`);
    await fs.promises.rename(tmp, dest);
  } catch (e) {
    try { await fs.promises.unlink(tmp) } catch {}
    throw e;
  }
  await fs.promises.unlink(source);
  if (onProgress) onProgress(total, total);
  return { size: total, copied: true };
}

// Auto-restart timers must re-ask what the user wants at fire time. A restart
// queued before Game Mode / a manual stop must never resurrect capture the
// user deliberately paused.
function shouldAutoRestart({ shouldQuit = false, gameMode = false, captureDesired = false, wasRecording = false } = {}) {
  return !shouldQuit && !gameMode && !!captureDesired && !!wasRecording;
}

// Unsaved Settings edits survive state pushes: a field the user has touched
// (dirty) or is actively editing is never repainted from server state.
function shouldApplySetting(dirtyIds, id, activeId = null) {
  if (activeId && activeId === id) return false;
  return !(dirtyIds && typeof dirtyIds.has === 'function' && dirtyIds.has(id));
}

// Capture must never start just because the app opened. Only an explicit
// opt-in toggle (default OFF) starts the buffer on launch; Game Mode wins
// even then. The legacy autoStart key is deliberately not consulted here:
// its old default was true, so a stored true cannot prove the user chose it.
function shouldStartCaptureOnOpen(settings) {
  return !!settings && settings.startCaptureOnOpen === true && !settings.gameMode;
}

// ONE restart budget shared by every capture recovery path (worker
// render-process-gone, encoder close, audio-pipe death, overload, helper
// respawn). Separate per-path counters let a crash loop rotate through paths
// and toast forever; a shared cap with growing backoff ends the loop, after
// which the caller stops to standby and says so once.
function createRestartBudget({ max = 3, windowMs = 5 * 60 * 1000 } = {}) {
  let stamps = [];
  const prune = now => { stamps = stamps.filter(t => now - t < windowMs); };
  return {
    // Returns {allowed, delayMs, used}. delayMs grows per restart in the
    // window (0.7s, 2s, 5s) so a flapping encoder backs off instead of
    // spinning; denied attempts do not consume budget.
    tryAcquire(now = Date.now()) {
      prune(now);
      if (stamps.length >= max) return { allowed: false, delayMs: 0, used: stamps.length };
      stamps.push(now);
      const delays = [700, 2000, 5000];
      return { allowed: true, delayMs: delays[Math.min(stamps.length - 1, delays.length - 1)], used: stamps.length };
    },
    used(now = Date.now()) { prune(now); return stamps.length; },
    get max() { return max; },
    get windowMs() { return windowMs; }
  };
}

// Notice throttle: the same incident must not toast repeatedly. Identical
// signatures (digits normalized, so "exited with code 1/2" is one incident)
// show at most once per window; suppressed repeats are counted for
// Diagnostics instead of being shown.
function noticeSignature(title, body) {
  return (String(title || '') + '|' + String(body || '')).toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().slice(0, 300);
}
function createNoticeThrottle({ windowMs = 60000 } = {}) {
  const seen = new Map();
  let suppressed = 0, lastSuppressed = '';
  return {
    shouldShow(title, body, now = Date.now()) {
      const sig = noticeSignature(title, body);
      const last = seen.get(sig);
      if (last !== undefined && now - last < windowMs) { suppressed++; lastSuppressed = sig; return false; }
      seen.set(sig, now);
      if (seen.size > 200) for (const [k, t] of seen) if (now - t >= windowMs) seen.delete(k);
      return true;
    },
    get suppressed() { return suppressed; },
    get lastSuppressed() { return lastSuppressed; },
    get windowMs() { return windowMs; }
  };
}

module.exports = { stopChild, planOrphanSweep, moveFile, shouldAutoRestart, shouldApplySetting, shouldStartCaptureOnOpen, createRestartBudget, createNoticeThrottle, noticeSignature };

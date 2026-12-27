'use strict';
// Pipe guards: a write to a pipe whose reader just died (FFmpeg exited, the
// audio helper was killed, an upload socket reset) does NOT throw at the
// write() call site. Node reports it asynchronously as an 'error' event
// (write EPIPE) on the stream, and a stream with no 'error' listener turns
// that into an uncaught exception — which Electron surfaces as the scary
// "Uncaught Exception: Error: write EPIPE" dialog. try/catch around write()
// can never catch it. Every pipe this app writes to therefore goes through
// safeWrite/safeEnd, and every child stdio stream gets guardStream() at
// spawn time (registerChild in main.js), so the async error is always
// swallowed and routed to a bounded recovery callback instead.
//
// Pure Node, no Electron: tools/verify.js executes this directly.

// Errors that only mean "the other end of the pipe is gone". They are
// recoverable by definition — the owning subsystem (encoder close handler,
// audio recovery, upload rejection) already decides what happens next — so
// they must never produce a fatal dialog or a scary notice.
const RECOVERABLE_CODES = new Set([
  'EPIPE',
  'ERR_STREAM_DESTROYED',
  'ERR_STREAM_WRITE_AFTER_END',
  'ERR_STREAM_PREMATURE_CLOSE'
]);

function isRecoverablePipeError(e) {
  if (!e) return false;
  if (e.code && RECOVERABLE_CODES.has(e.code)) return true;
  const message = e instanceof Error ? e.message : String(e);
  return /\bEPIPE\b|broken pipe|write after end|stream (was )?destroyed|premature close/i.test(message);
}

// Classify an error that reached the last-resort handler. Recoverable pipe
// errors are logged to Diagnostics only; anything else keeps the notice.
function classifyFatal(e) {
  return isRecoverablePipeError(e) ? 'recoverable-pipe' : 'fatal';
}

// One 'error' listener per stream, however many callers register interest.
// Callbacks are deduped by identity and each fires at most once: the first
// error marks the stream dead, later writes fail fast without re-notifying
// (the silence feeder ticks every 100 ms and must not spam recovery).
const guarded = new WeakMap();

function stateFor(stream) {
  let state = guarded.get(stream);
  if (!state) {
    state = { callbacks: new Set(), dead: false, error: null };
    guarded.set(stream, state);
    stream.on('error', e => failStream(stream, e));
  }
  return state;
}

function failStream(stream, e) {
  const state = guarded.get(stream);
  if (!state || state.dead) return;
  state.dead = true;
  state.error = e instanceof Error ? e : new Error(String(e));
  for (const cb of [...state.callbacks]) {
    try { cb(state.error); } catch { /* a recovery callback must never throw back into the stream */ }
  }
}

// Attach the swallow-and-route error handler. Safe on null/non-stream
// values (mock children, 'ignore' stdio slots) — returns the stream.
function guardStream(stream, onError, notifyIfDead = true) {
  if (!stream || typeof stream.on !== 'function') return stream;
  const state = stateFor(stream);
  if (typeof onError === 'function' && !state.callbacks.has(onError)) {
    state.callbacks.add(onError);
    // Registered after the stream already died: report immediately, once,
    // so a late subscriber still learns the pipe is gone. safeWrite opts
    // out: it is called per chunk, and a fresh callback identity per chunk
    // must not re-notify — its false return already signals the dead pipe.
    if (state.dead && notifyIfDead) { try { onError(state.error); } catch {} }
  }
  return stream;
}

function streamDead(stream) {
  if (!stream) return true;
  const state = guarded.get(stream);
  if (state && state.dead) return true;
  return stream.destroyed === true || stream.writableEnded === true || stream.writable === false;
}

// Write without ever throwing, synchronously or asynchronously. Returns
// write()'s backpressure signal (false = buffer full, wait for 'drain');
// false with onError invoked means the pipe is dead and the chunk was not
// accepted. The write callback catches per-write async failures on streams
// that report them there instead of (or as well as) the 'error' event.
function safeWrite(stream, chunk, { onError } = {}) {
  if (!stream || typeof stream.write !== 'function') {
    if (typeof onError === 'function') { try { onError(new Error('Pipe is unavailable.')); } catch {} }
    return false;
  }
  guardStream(stream, onError, false);
  if (streamDead(stream)) {
    const state = guarded.get(stream);
    if (state && !state.dead) {
      const e = new Error('write EPIPE: pipe is closed');
      e.code = 'EPIPE';
      failStream(stream, e);
    }
    return false;
  }
  try {
    return stream.write(chunk, e => { if (e) failStream(stream, e); }) !== false;
  } catch (e) {
    failStream(stream, e);
    return false;
  }
}

// End a pipe (optionally with a final chunk) with the same guarantees.
function safeEnd(stream, chunk, { onError } = {}) {
  if (!stream || typeof stream.end !== 'function') return false;
  guardStream(stream, onError, false);
  if (stream.destroyed === true || stream.writableEnded === true) return false;
  const state = guarded.get(stream);
  if (state && state.dead) return false;
  try {
    if (chunk === undefined || chunk === null) stream.end();
    else stream.end(chunk);
    return true;
  } catch (e) {
    failStream(stream, e);
    return false;
  }
}

// Guard every stdio slot of a spawned child (stdin/stdout/stderr and the
// extra fd-3 audio pipe). Readable sides matter too: a helper stdout that
// errors with no listener is the same uncaught-exception dialog.
function guardChild(child, onError) {
  if (!child) return child;
  const streams = new Set();
  if (Array.isArray(child.stdio)) for (const s of child.stdio) if (s) streams.add(s);
  for (const s of [child.stdin, child.stdout, child.stderr]) if (s) streams.add(s);
  for (const s of streams) guardStream(s, onError);
  return child;
}

module.exports = { isRecoverablePipeError, classifyFatal, guardStream, guardChild, safeWrite, safeEnd, streamDead };

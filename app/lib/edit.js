'use strict';
// Slow-mo export + montage combine (Phase 14, Medal-style editing).
// Pure filter-plan builders so the math is unit-testable without FFmpeg;
// main.js owns probing, encoding to the Discord size target, and catalog.

const SPEEDS = Object.freeze([0.25, 0.5, 0.75]);
const TRANSITIONS = Object.freeze(['cut', 'fade']);
const FADE_SECONDS = 0.5;

// Only the three offered speeds; anything else is not a slow-mo request.
function normalizeSpeed(value) {
  const n = Number(value);
  return SPEEDS.includes(n) ? n : null;
}
const speedLabel = speed => `${Math.round(speed * 100)}% speed`;
const slowDuration = (duration, speed) => {
  const d = Number(duration);
  return Number.isFinite(d) && d > 0 && normalizeSpeed(speed) ? d / speed : 0;
};

// atempo only accepts 0.5-100 per instance, so 0.25 chains two of them.
// Pitch-corrected = atempo (tempo changes, pitch stays). Not corrected =
// asetrate+aresample, which drops pitch like a slowed record.
function audioTempoFilter(speed, pitchCorrect) {
  if (pitchCorrect) {
    return speed < 0.5 ? 'atempo=0.5,atempo=' + (speed / 0.5) : 'atempo=' + speed;
  }
  return `asetrate=48000*${speed},aresample=48000`;
}

// Filter plan for one slow-mo export. `audioSource` is an FFmpeg stream
// spec like '0:a:0' or a filter label like '[aout]' from the mix remix;
// pass null for a silent clip. Returns filter_complex + map labels.
function slowMoPlan({ speed, pitchCorrect = true, audioSource = '0:a:0', mixFilter = null, width = 1920, fps = 60 }) {
  const s = normalizeSpeed(speed);
  if (!s) throw Error('Pick a slow-mo speed: 25%, 50% or 75%.');
  const parts = [];
  if (mixFilter) parts.push(mixFilter);
  parts.push(`[0:v]setpts=${(1 / s).toFixed(4)}*PTS,scale=w='min(${width},iw)':h=-2:flags=bicubic,fps=${fps}[v]`);
  let audioLabel = null;
  if (audioSource) {
    const src = audioSource.startsWith('[') ? audioSource : `[${audioSource}]`;
    parts.push(`${src}${audioTempoFilter(s, pitchCorrect !== false)},aresample=async=1:first_pts=0[a]`);
    audioLabel = '[a]';
  }
  return { filter: parts.join(';'), videoLabel: '[v]', audioLabel, speed: s };
}

// Montage plan: N clips (already probed: duration + hasAudio) in the
// order given, each optionally trimmed, normalized to one canvas/fps so
// mixed resolutions combine cleanly, then hard-cut (concat) or 0.5s
// crossfade (xfade + acrossfade). Silent clips get generated silence so
// the audio chain never breaks. Returns inputs are added by caller as
// -i per clip in order; trims use trim/atrim inside the filter so order
// and timing stay exact.
function montagePlan(items, { transition = 'cut', width = 1920, height = 1080, fps = 60 } = {}) {
  const list = Array.isArray(items) ? items : [];
  if (list.length < 2) throw Error('Pick at least 2 clips for a montage.');
  if (list.length > 20) throw Error('Montage is capped at 20 clips.');
  const fade = transition === 'fade';
  const parts = [];
  const durations = list.map((item, i) => {
    const total = Number(item && item.duration);
    if (!Number.isFinite(total) || total <= 0) throw Error(`Clip ${i + 1} has no readable duration.`);
    let start = 0, end = total;
    if (item.trim) {
      start = Math.max(0, Math.min(Number(item.trim.start) || 0, total));
      end = Math.max(start, Math.min(Number(item.trim.end) || total, total));
      if (end - start < 0.5) throw Error(`Clip ${i + 1} trim is shorter than 0.5 seconds.`);
    }
    const dur = end - start;
    parts.push(`[${i}:v]trim=start=${start.toFixed(2)}:end=${end.toFixed(2)},setpts=PTS-STARTPTS,` +
      `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,` +
      `fps=${fps},format=yuv420p,setsar=1[v${i}]`);
    if (item.hasAudio) {
      parts.push(`[${i}:a:0]atrim=start=${start.toFixed(2)}:end=${end.toFixed(2)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo[a${i}]`);
    } else {
      parts.push(`anullsrc=channel_layout=stereo:sample_rate=48000,atrim=0:${dur.toFixed(2)},asetpts=PTS-STARTPTS[a${i}]`);
    }
    return dur;
  });
  let totalDuration;
  if (!fade) {
    const pairs = list.map((_, i) => `[v${i}][a${i}]`).join('');
    parts.push(`${pairs}concat=n=${list.length}:v=1:a=1[v][a]`);
    totalDuration = durations.reduce((a, b) => a + b, 0);
  } else {
    // xfade offset = running total minus the fade overlap at each join.
    let vPrev = '[v0]', aPrev = '[a0]', running = durations[0];
    for (let i = 1; i < list.length; i++) {
      const offset = Math.max(0, running - FADE_SECONDS);
      const vOut = i === list.length - 1 ? '[v]' : `[vx${i}]`;
      const aOut = i === list.length - 1 ? '[a]' : `[ax${i}]`;
      parts.push(`${vPrev}[v${i}]xfade=transition=fade:duration=${FADE_SECONDS}:offset=${offset.toFixed(2)}${vOut}`);
      parts.push(`${aPrev}[a${i}]acrossfade=d=${FADE_SECONDS}${aOut}`);
      running += durations[i] - FADE_SECONDS;
      vPrev = vOut; aPrev = aOut;
    }
    totalDuration = running;
  }
  return { filter: parts.join(';'), videoLabel: '[v]', audioLabel: '[a]', totalDuration, transition: fade ? 'fade' : 'cut' };
}

module.exports = { SPEEDS, TRANSITIONS, FADE_SECONDS, normalizeSpeed, speedLabel, slowDuration, audioTempoFilter, slowMoPlan, montagePlan };

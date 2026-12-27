'use strict';
// Pure logic for the bundled WickedAudio helper (native/WickedAudio). The
// helper ships inside the main app (electron-builder extraResources ->
// resources/bin) and is only ever spawned/killed by app/main.js; the user
// never installs or runs it separately. Keeping these decisions pure lets
// tools/verify.js unit-test them without Windows audio hardware.

// Sanitize the helper's `devices` JSON before it reaches the UI: drop junk
// entries, dedupe endpoint ids, cap count/lengths, and disambiguate
// duplicate friendly names ("Speakers", "Speakers (2)") so two identical
// headsets stay distinguishable in the picker.
function sanitizeAudioDevices(raw) {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set();
  const nameCounts = new Map();
  const out = [];
  for (const item of raw) {
    if (!item || typeof item.id !== 'string' || !item.id || item.id.length > 512) continue;
    if (/[\u0000-\u001f\u007f]/.test(item.id)) continue;
    if (seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    let name = typeof item.name === 'string' && item.name.trim()
      ? item.name.trim().slice(0, 120) : 'Playback device';
    const seen = (nameCounts.get(name) || 0) + 1;
    nameCounts.set(name, seen);
    if (seen > 1) name = `${name} (${seen})`;
    out.push({ id: item.id, name, default: item.default === true });
    if (out.length >= 64) break;
  }
  return out;
}

// Decide what happens when the helper dies mid-capture (device unplugged,
// default switched, driver reset). Bounded respawns onto the Windows
// default endpoint keep game audio flowing into the same FFmpeg pipe;
// after that, silence is fed so video segments never stall, and the exact
// reason is surfaced. Never an unbounded restart loop.
const MAX_AUDIO_RECOVERIES = 3;
function planAudioRecovery(attempts) {
  const n = Number.isFinite(attempts) ? Math.max(0, Math.floor(attempts)) : 0;
  if (n < MAX_AUDIO_RECOVERIES) {
    return { action: 'respawn-default', attempt: n + 1, delayMs: 400 * (n + 1) };
  }
  return { action: 'silence', attempt: n, delayMs: 0 };
}

// Native capture bitrate follows Low-resource mode like every other path.
function nativeAudioBitrate(lowResource) {
  return lowResource ? '96k' : '128k';
}

module.exports = { sanitizeAudioDevices, planAudioRecovery, nativeAudioBitrate, MAX_AUDIO_RECOVERIES };

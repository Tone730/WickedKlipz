'use strict';
// Separate mic + game audio tracks (Phase 13, Medal-style).
//
// Capture layout when separate tracks are ON and the native helper carries
// game sound (audioMode 'both'):
//   track a:0 "Mix"        game+mic mixed — players/preview play this first
//   track a:1 "Game"       game/system only, preserved untouched
//   track a:2 "Microphone" mic only, preserved untouched
// Export/share can then remix Game/Microphone with volume sliders instead
// of being stuck with the balance baked in at record time. Old clips with a
// single audio track keep working everywhere (that track is the mix).
// Browser-loopback capture (no helper) still records one mixed track; the
// Settings label says separate tracks need the bundled Windows helper.
const clampVol = v => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(150, Math.round(n))) : 100;
};

// Mix settings from UI/settings, sanitized. Volumes are percent (0-150).
function sanitizeMix(input, fallback = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const fb = fallback && typeof fallback === 'object' ? fallback : {};
  return {
    gameVolume: clampVol(src.gameVolume ?? fb.gameVolume ?? 100),
    micVolume: clampVol(src.micVolume ?? fb.micVolume ?? 100),
    gameMuted: typeof src.gameMuted === 'boolean' ? src.gameMuted : !!fb.gameMuted,
    micMuted: typeof src.micMuted === 'boolean' ? src.micMuted : !!fb.micMuted,
  };
}
const mixIsDefault = mix => mix.gameVolume === 100 && mix.micVolume === 100 && !mix.gameMuted && !mix.micMuted;

// FFmpeg args fragment for the segment recorder. Input 0 is the
// MediaRecorder stream (video + mic), input 1 (native only) is the helper
// game-audio pipe. aresample=async=1 is the drift guard: helper pipe and
// mic clock differ slightly, and async resampling keeps them in sync over
// a long buffer instead of slowly sliding apart.
function captureAudioArgs({ useNative, audioMode, separate, lowResource }) {
  const gameBitrate = lowResource ? '96k' : '128k';
  const micBitrate = lowResource ? '64k' : '96k';
  if (useNative && audioMode === 'both' && separate) {
    return [
      '-filter_complex',
      '[0:a:0]aresample=async=1:first_pts=0,asplit=2[micmix][mic];' +
      '[1:a:0]aresample=async=1:first_pts=0,asplit=2[gamemix][game];' +
      '[gamemix][micmix]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[mix]',
      '-map', '0:v:0', '-map', '[mix]', '-map', '[game]', '-map', '[mic]',
      '-metadata:s:a:0', 'title=Mix',
      '-metadata:s:a:1', 'title=Game',
      '-metadata:s:a:2', 'title=Microphone',
      '-disposition:a:0', 'default', '-disposition:a:1', '0', '-disposition:a:2', '0',
      '-c:v', 'copy', '-c:a', 'libopus',
      '-b:a:0', gameBitrate, '-b:a:1', gameBitrate, '-b:a:2', micBitrate,
    ];
  }
  if (useNative && audioMode === 'both') {
    return [
      '-filter_complex',
      '[0:a:0]aresample=async=1:first_pts=0[mic];[1:a:0]aresample=async=1:first_pts=0[game];' +
      '[game][mic]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[aout]',
      '-map', '0:v:0', '-map', '[aout]',
      '-c:v', 'copy', '-c:a', 'libopus', '-b:a', gameBitrate,
    ];
  }
  if (useNative) {
    return ['-map', '0:v:0', '-map', '1:a:0', '-metadata:s:a:0', 'title=Game',
      '-c:v', 'copy', '-c:a', 'libopus', '-b:a', gameBitrate];
  }
  return ['-map', '0:v:0', '-map', '0:a?', '-c:v', 'copy', '-c:a', 'copy'];
}

// Parse `ffmpeg -i` stderr stream lines into audio track descriptors.
function parseAudioStreams(text) {
  const streams = [];
  let current = null;
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/Stream #0:(\d+)(?:\([^)]*\))?: Audio: ([^,]+)/);
    if (m) {
      current = { index: Number(m[1]), codec: m[2].trim(), title: '' };
      streams.push(current);
      continue;
    }
    const t = line.match(/^\s+title\s*:\s*(.+?)\s*$/i);
    if (t && current && !current.title) current.title = t[1];
    if (/Stream #0:\d+.*: (Video|Subtitle|Data):/.test(line)) current = null;
  }
  return streams;
}

// Which stream is which. Titles win; position is the fallback for clips
// recorded before titles existed (3 tracks = Mix/Game/Mic as recorded,
// 2 tracks = Game/Mic, 1 track = the mix).
function identifyTracks(streams) {
  const list = Array.isArray(streams) ? streams : [];
  const byTitle = name => list.find(s => String(s.title || '').toLowerCase() === name) || null;
  let mix = byTitle('mix'), game = byTitle('game'), mic = byTitle('microphone') || byTitle('mic');
  if (!game && !mic) {
    if (list.length >= 3) { mix = mix || list[0]; game = list[1]; mic = list[2]; }
    else if (list.length === 2) { game = list[0]; mic = list[1]; }
    else if (list.length === 1) { mix = list[0]; }
  }
  return { mix, game, mic, separate: !!(game && mic) };
}

// Export remix filter. Returns null when the plain first-track map is
// correct (single-track clip, or default mix on a separate-track clip —
// the Mix track already is game+mic at 100/100). Otherwise returns a
// filter_complex fragment + output label applying the sliders to the
// preserved Game/Microphone tracks. The original file is never touched.
function exportAudioPlan(streams, mixInput) {
  const mix = sanitizeMix(mixInput);
  const tracks = identifyTracks(streams);
  if (!tracks.separate) return null;
  if (mixIsDefault(mix) && tracks.mix) return null;
  const gameVol = mix.gameMuted ? 0 : mix.gameVolume / 100;
  const micVol = mix.micMuted ? 0 : mix.micVolume / 100;
  const filter =
    `[0:${tracks.game.index}]aresample=async=1:first_pts=0,volume=${gameVol.toFixed(2)}[gamevol];` +
    `[0:${tracks.mic.index}]aresample=async=1:first_pts=0,volume=${micVol.toFixed(2)}[micvol];` +
    '[gamevol][micvol]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.95[aout]';
  return { filter, label: '[aout]', mix };
}

module.exports = { sanitizeMix, mixIsDefault, captureAudioArgs, parseAudioStreams, identifyTracks, exportAudioPlan };

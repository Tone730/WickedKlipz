'use strict';
// Stage bin/ffmpeg.exe for packaging from the ffmpeg-static dependency.
//
// Why this exists: ffmpeg-static downloads its binary in a postinstall
// script, and that download does not always happen in CI (the first
// release dry run failed because app/node_modules/ffmpeg-static/ffmpeg.exe
// simply was not there after `npm ci`). So: if the binary is missing, run
// the package's own install.js explicitly, then copy it to bin/ and prove
// the staged copy actually runs. Any failure exits nonzero with the exact
// reason — never publish an installer without FFmpeg.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const pkgDir = path.join(root, 'app', 'node_modules', 'ffmpeg-static');
const binDir = path.join(root, 'bin');
const staged = path.join(binDir, 'ffmpeg.exe');

function fail(message) {
  console.error('stage-ffmpeg: ' + message);
  process.exit(1);
}

if (!fs.existsSync(path.join(pkgDir, 'package.json'))) {
  fail('app/node_modules/ffmpeg-static is not installed. Run `npm run deps:app` first.');
}

function sourceBinary() {
  // ffmpeg-static's index.js exports the platform binary path (or null).
  try {
    const exported = require(pkgDir);
    if (typeof exported === 'string' && exported) return exported;
  } catch { /* fall through to the conventional name */ }
  return path.join(pkgDir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
}

let source = sourceBinary();
if (!fs.existsSync(source) || fs.statSync(source).size === 0) {
  console.log('stage-ffmpeg: binary missing after install; running ffmpeg-static install.js explicitly…');
  const install = spawnSync(process.execPath, [path.join(pkgDir, 'install.js')], {
    cwd: pkgDir, stdio: 'inherit', windowsHide: true, timeout: 10 * 60 * 1000,
  });
  if (install.error) fail('ffmpeg-static install.js could not run: ' + install.error.message);
  if (install.status !== 0) fail(`ffmpeg-static install.js exited with code ${install.status}; see its output above.`);
  source = sourceBinary();
}
if (!fs.existsSync(source) || fs.statSync(source).size === 0) {
  fail(`ffmpeg-static binary still missing at ${source} after install.js. Refusing to stage an installer without FFmpeg.`);
}

fs.mkdirSync(binDir, { recursive: true });
fs.copyFileSync(source, staged);
if (!fs.existsSync(staged) || fs.statSync(staged).size === 0) {
  fail(`staged copy is missing or empty at ${staged}.`);
}

// Prove the staged binary runs (on the Windows release runner this is the
// exact file that ships inside the installer).
const probe = spawnSync(staged, ['-version'], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
if (probe.error) fail('staged bin/ffmpeg.exe could not run: ' + probe.error.message);
if (probe.status !== 0) fail(`staged bin/ffmpeg.exe -version exited with code ${probe.status}: ${(probe.stderr || '').slice(0, 300)}`);
console.log('stage-ffmpeg: OK —', String(probe.stdout || '').split(/\r?\n/)[0], `(${fs.statSync(staged).size} bytes -> bin/ffmpeg.exe)`);

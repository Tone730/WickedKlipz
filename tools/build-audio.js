'use strict';
// Builds the clean-room WASAPI helper (native/WickedAudio/WickedAudio.cpp)
// into bin/WickedAudio.exe (packaging) and the dev publish path main.js
// expects. This is what removes the old "upload the binary once" step:
// CI compiles the helper from in-repo source on every release build.
//
// Windows: MSVC cl.exe located through vswhere (present on GitHub's
// windows-latest runners and any VS install with the C++ workload).
// Anywhere else: set WICKED_AUDIO_CXX to a mingw/clang cross compiler to
// preflight the source; without it this is a clear skip, never a fake pass.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'native', 'WickedAudio', 'WickedAudio.cpp');
const outputs = [
  path.join(root, 'bin', 'WickedAudio.exe'),
  path.join(root, 'app', 'native', 'WickedAudio', 'publish', 'WickedAudio.exe'),
];

function fail(message) {
  console.error('build-audio: ' + message);
  process.exit(1);
}

if (!fs.existsSync(source)) fail('missing source ' + path.relative(root, source));
for (const out of outputs) fs.mkdirSync(path.dirname(out), { recursive: true });

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, ...options });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) fail(command + ' could not start: ' + result.error.message);
  if (result.status !== 0) {
    // Surface compiler errors as CI annotations too: job logs are not always
    // readable after the fact, and a bare exit code wastes a whole round.
    const tail = String(result.stdout || '') + String(result.stderr || '');
    for (const line of tail.split(/\r?\n/).filter(l => /error/i.test(l)).slice(0, 10)) {
      console.log('::error::build-audio: ' + line.trim());
    }
    fail(command + ' exited with code ' + result.status);
  }
}

const override = process.env.WICKED_AUDIO_CXX;
if (override) {
  // Cross-compile preflight (e.g. x86_64-w64-mingw32-clang++ on Linux).
  run(override, ['-O2', '-std=c++17', '-Wall', '-Wextra', '-o', outputs[0], source, '-lole32', '-luuid']);
} else if (process.platform === 'win32') {
  const vswhere = path.join(
    process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  let installPath = '';
  if (fs.existsSync(vswhere)) {
    const probe = spawnSync(vswhere, [
      '-latest', '-products', '*',
      '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
      '-property', 'installationPath',
    ], { encoding: 'utf8', windowsHide: true });
    installPath = String(probe.stdout || '').trim().split(/\r?\n/)[0] || '';
  }
  const vcvars = installPath
    ? path.join(installPath, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat')
    : '';
  if (!vcvars || !fs.existsSync(vcvars)) {
    fail('MSVC C++ tools not found via vswhere. Install the Visual Studio ' +
      '"Desktop development with C++" workload, or set WICKED_AUDIO_CXX.');
  }
  const obj = path.join(root, 'bin', 'WickedAudio.obj');
  // A generated .bat is the reliable way to run vcvars + cl: passing the
  // quoted vcvars path through cmd.exe /c argument quoting mangles it.
  const bat = path.join(root, 'bin', 'build-wickedaudio.bat');
  fs.writeFileSync(bat, [
    '@echo off',
    'call "' + vcvars + '" >nul',
    'if errorlevel 1 exit /b %errorlevel%',
    'cl /nologo /O2 /EHsc /std:c++17 /W3 /Fe:"' + outputs[0] + '" /Fo:"' + obj +
      '" "' + source + '" /link ole32.lib uuid.lib propsys.lib',
    'exit /b %errorlevel%',
    '',
  ].join('\r\n'));
  try {
    run('cmd.exe', ['/d', '/c', bat]);
  } finally {
    try { fs.unlinkSync(bat); } catch { /* cleanup is best-effort */ }
    try { fs.unlinkSync(obj); } catch { /* cleanup is best-effort */ }
  }
} else {
  console.log('build-audio: SKIP (not Windows and WICKED_AUDIO_CXX is not set; ' +
    'the release workflow builds WickedAudio.exe from source on Windows)');
  process.exit(0);
}

if (!fs.existsSync(outputs[0]) || fs.statSync(outputs[0]).size === 0) {
  fail('compiler reported success but bin/WickedAudio.exe is missing or empty');
}
fs.copyFileSync(outputs[0], outputs[1]);
console.log('build-audio: OK bin/WickedAudio.exe (' +
  fs.statSync(outputs[0]).size + ' bytes, built from native/WickedAudio/WickedAudio.cpp)');

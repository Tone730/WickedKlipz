'use strict';
// Sanity-check the recovered source tree against the pristine shipped ASAR.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const asar = require('@electron/asar');

const root = path.resolve(__dirname, '..');
const pristine = path.join(root, '_original', 'app.asar');
const working = path.join(root, 'app');
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

const originalHash = sha(pristine);
const listed = asar.listPackage(pristine).map(p => p.replace(/^[/\\]+/, '').replace(/\\/g, '/')).filter(Boolean);
const files = listed.filter(p => !p.endsWith('/'));

const required = ['main.js', 'preload.js', 'capture.js', 'renderer.js', 'overlay.js', 'package.json',
  'index.html', 'capture.html', 'overlay.html', 'lib/clip-utils.js', 'lib/segments.js', 'lib/updater.js'];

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
const leftovers = [];
const oldName = new RegExp('a' + 'ero', 'i'); // built at runtime so this file passes its own scan
for (const file of scanFiles) {
  const text = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  text.forEach((line, i) => { if (oldName.test(line)) leftovers.push(`${path.relative(root, file)}:${i + 1}`); });
}
console.log('Branding          :', leftovers.length ? `FAIL — ${leftovers.length} old-name reference(s)` : 'OK (no old-name references)');
if (leftovers.length) { console.log('  ' + leftovers.slice(0, 10).join('\n  ')); process.exitCode = 1; }

// Version and performance-path guards.
const staleVersion = [];
const oldVersion = new RegExp('v0' + '\\.8', 'i'); // built at runtime so this file passes its own scan
for (const file of scanFiles) {
  const text = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  text.forEach((line, i) => { if (oldVersion.test(line)) staleVersion.push(`${path.relative(root, file)}:${i + 1}`); });
}
console.log('Version string      :', staleVersion.length ? `FAIL — ${staleVersion.length} stale version reference(s)` : 'OK (v1.0)');
if (staleVersion.length) { console.log('  ' + staleVersion.slice(0, 10).join('\n  ')); process.exitCode = 1; }
const mainSrc = fs.readFileSync(path.join(working, 'main.js'), 'utf8');
const fastExport = /h264_amf/.test(mainSrc) && /preferredEncoder/.test(mainSrc) && /flags=bicubic/.test(mainSrc);
console.log('GPU export path     :', fastExport ? 'OK (auto-detect + software fallback)' : 'FAIL');
if (!fastExport) process.exitCode = 1;

const indexHtml = fs.readFileSync(path.join(working, 'index.html'), 'utf8');
const hasWLogo = /logo-emblem">W</.test(indexHtml) && /rail-crown">WC</.test(indexHtml);
console.log('W logo            :', hasWLogo ? 'OK' : 'FAIL');
if (!hasWLogo) process.exitCode = 1;
console.log('Native helper     :', fs.existsSync(path.join(root, 'bin', 'WickedAudio.exe')) ? 'OK WickedAudio.exe' : 'FAIL');
if (!fs.existsSync(path.join(root, 'bin', 'WickedAudio.exe'))) process.exitCode = 1;

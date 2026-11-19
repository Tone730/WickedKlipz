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

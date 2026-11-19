'use strict';
// Repack the working app/ tree into dist-packed/app.asar (+ app.asar.unpacked).
// This is the fast iteration path: npm run pack && npm run patch
const asar = require('@electron/asar');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');
const src = path.join(root, 'app');
const outDir = path.join(root, 'dist-packed');
const out = path.join(outDir, 'app.asar');

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

(async () => {
  if (!fs.existsSync(path.join(src, 'main.js'))) {
    throw new Error(`No app source found at ${src}`);
  }
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  // ffmpeg.exe is the only native file that must live outside the archive.
  // matchBase makes the basename glob apply at any depth.
  await asar.createPackageWithOptions(src, out, {
    unpack: 'ffmpeg.exe'
  });
  const unpacked = out + '.unpacked';
  console.log('Packed:', out);
  console.log('  asar  :', fs.statSync(out).size, 'bytes  sha256=' + sha256(out));
  if (fs.existsSync(unpacked)) {
    let count = 0;
    const walk = d => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else count++;
      }
    };
    walk(unpacked);
    console.log('  unpacked:', count, 'files at', unpacked);
  }
})().catch(e => {
  console.error(e);
  process.exitCode = 1;
});

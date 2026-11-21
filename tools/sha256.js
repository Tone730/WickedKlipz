'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');

module.exports = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

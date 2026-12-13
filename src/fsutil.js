'use strict';

const fs = require('fs');

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (e) { /* no-op */ }
}

/**
 * Write via a temp file + rename so a concurrent reader never sees a half-written bundle, then read
 * it back. Retries because another extension (or an antivirus scanner) may hold the file briefly.
 */
function writeVerified(file, content, opts) {
  const o = Object.assign({ retries: 3, backoffMs: 50 }, opts);
  let mode;
  try { mode = fs.statSync(file).mode; } catch (e) { mode = undefined; }
  for (let i = 0; i <= o.retries; i++) {
    const tmp = `${file}.aac-${process.pid}-${i}.tmp`;
    try {
      fs.writeFileSync(tmp, content, { encoding: 'utf8', mode });
      fs.renameSync(tmp, file);
      if (fs.readFileSync(file, 'utf8') === content) return true;
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (e2) { /* already gone */ }
    }
    sleepSync(o.backoffMs * (i + 1));
  }
  return false;
}

module.exports = { writeVerified };

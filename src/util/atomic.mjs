import fs from 'node:fs';
import path from 'node:path';
import {sha1Hex} from './hash.mjs';

/**
 * Atomically write a file: write to a unique temp file in the same directory,
 * fsync, then rename over the target. Readers never observe a half-written file.
 */
export function writeFileAtomic(filePath, data){
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, {recursive: true});
  const tmp = path.join(dir, `.${path.basename(filePath)}.tmp-${process.pid}-${sha1Hex(String(Math.random())).slice(0, 8)}`);
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx');
    fs.writeFileSync(fd, data);
    try { fs.fsyncSync(fd); } catch {}
    fs.closeSync(fd);
    fd = null;
    let renamed = false;
    let lastErr = null;
    for (let attempt = 0; attempt < 4 && !renamed; attempt++) {
      try {
        fs.renameSync(tmp, filePath);
        renamed = true;
      } catch (e) {
        lastErr = e;
        // Windows may transiently refuse while another process/AV holds the target.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (attempt + 1));
      }
    }
    if (!renamed) throw lastErr;
  } finally {
    if (fd != null) { try { fs.closeSync(fd); } catch {} }
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
  }
}
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import zlib from 'node:zlib';
import readline from 'node:readline';

/**
 * Stream lines from a compressed (.jsonl.zst) log. Decompression is fully
 * streaming; nothing is written to disk. Errors propagate to the caller after
 * previous lines have been delivered.
 */
export async function forEachZstLine(absPath, onLine, {highWaterMark = 1 << 20} = {}){
  const raw = fs.createReadStream(absPath, {highWaterMark});
  const dec = zlib.createZstdDecompress();
  raw.on('error', (e) => dec.destroy(e));
  const stream = raw.pipe(dec);
  const rl = readline.createInterface({input: stream, crlfDelay: Infinity});
  try {
    for await (const line of rl) onLine(line);
  } finally {
    try { rl.close(); } catch {}
    try { raw.destroy(); } catch {}
    try { dec.destroy(); } catch {}
  }
}

/**
 * Read complete lines from a plain .jsonl file starting at a byte offset.
 * A trailing partial line (no newline yet) is NOT returned and the returned
 * newOffset stays at the start of that partial line, so it will be parsed
 * exactly once when completed.
 * Returns {lines, newOffset}.
 */
export async function readPlainTail(absPath, startOffset, fileSize){
  if (!Number.isFinite(fileSize) || fileSize <= startOffset) {
    return {lines: [], newOffset: startOffset};
  }
  const len = fileSize - startOffset;
  const fh = await fsp.open(absPath, 'r');
  let buf;
  try {
    buf = Buffer.allocUnsafe(len);
    let total = 0;
    while (total < len) {
      const {bytesRead} = await fh.read(buf, total, len - total, startOffset + total);
      if (bytesRead <= 0) break;
      total += bytesRead;
    }
    buf = buf.subarray(0, total);
  } finally {
    await fh.close();
  }
  const lastNl = buf.lastIndexOf(0x0A);
  if (lastNl < 0) return {lines: [], newOffset: startOffset};
  const text = buf.subarray(0, lastNl).toString('utf8');
  const lines = text.length === 0 ? [] : text.split('\n').map((s) => (s.endsWith('\r') ? s.slice(0, -1) : s));
  return {lines, newOffset: startOffset + lastNl + 1};
}

/** Read the first `bytes` bytes of a file (for head fingerprints). */
export function readHeadBytes(absPath, bytes = 4096){
  let fd = null;
  try {
    fd = fs.openSync(absPath, 'r');
    const buf = Buffer.allocUnsafe(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n);
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch {} }
  }
}
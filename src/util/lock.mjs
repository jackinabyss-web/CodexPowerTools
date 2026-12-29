import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {sleep} from './paths.mjs';

function pidAlive(pid){
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === 'EPERM';
  }
}

/**
 * Exclusive cross-process lock backed by a lock file created with O_EXCL.
 * Stale locks (dead pid or older than staleMs) are moved aside and removed.
 * Returns {token, release()} or null on timeout.
 */
export async function acquireLock(lockPath, {
  timeoutMs = 20000,
  staleMs = 120000,
  pollMs = 100,
  now = Date.now,
  onWait = null,
  pidAliveImpl = pidAlive,
} = {}){
  fs.mkdirSync(path.dirname(lockPath), {recursive: true});
  const token = `${process.pid}-${now()}-${randomBytes(6).toString('hex')}`;
  const deadline = now() + timeoutMs;
  let waited = false;
  for (;;) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        fs.writeSync(fd, JSON.stringify({pid: process.pid, token, startedAt: now()}));
        try { fs.fsyncSync(fd); } catch {}
      } finally {
        fs.closeSync(fd);
      }
      let released = false;
      return {
        token,
        lockPath,
        release(){
          if (released) return;
          released = true;
          try {
            const raw = fs.readFileSync(lockPath, 'utf8');
            const j = JSON.parse(raw);
            if (j && j.token === token) fs.unlinkSync(lockPath);
          } catch {}
        },
      };
    } catch (e) {
      if (!e || e.code !== 'EEXIST') throw e;
      let stale = false;
      let lockData = null;
      try {
        lockData = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
        const age = now() - Number(lockData.startedAt || 0);
        if (lockData && lockData.pid === process.pid) {
          // Re-entrant same-process holder: treat as busy unless stale by age.
          stale = age > staleMs;
        } else if (!lockData || !pidAliveImpl(lockData.pid) || age > staleMs) {
          stale = true;
        }
      } catch {
        try {
          const st = fs.statSync(lockPath);
          if (now() - st.mtimeMs > staleMs) stale = true;
        } catch { continue; }
      }
      if (stale) {
        try {
          const tomb = `${lockPath}.stale-${randomBytes(4).toString('hex')}`;
          fs.renameSync(lockPath, tomb);
          try { fs.unlinkSync(tomb); } catch {}
        } catch {}
        continue;
      }
      if (now() >= deadline) return null;
      if (!waited) { waited = true; if (onWait) onWait(); }
      await sleep(pollMs);
    }
  }
}
import fs from 'node:fs';
import path from 'node:path';
import {sessionLines, writeAt, zstdBuf} from './helpers.mjs';

/**
 * Synthetic sample dataset for host-simulation / manual demos.
 * Not real user data. Dates are fixed around 2026-12-29 so cards have content
 * on that day; anonymous projects/models are used for tests elsewhere.
 */
export function createSampleCodexHome(codexHome, {relative = false} = {}){
  const sessions = [
    {
      rel: 'sessions/2026/12/29/rollout-2026-12-29T01-00-00-demo-1.jsonl',
      id: 'demo-s1', cwd: 'C:\\demo\\alpha', model: 'gpt-6.3-astra',
      ts: '2026-12-29T01:00:00.000Z',
      events: [
        {ts: '2026-12-29T01:00:02.000Z', tc: {cum: [20000, 12000, 0, 500, 100, 20500], last: [20000, 12000, 0, 500, 100, 20500]}},
        {ts: '2026-12-29T01:05:00.000Z', tc: {cum: [40000, 26000, 0, 1100, 250, 41100], last: [20000, 14000, 0, 600, 150, 20600]}},
        {ts: '2026-12-29T01:10:00.000Z', tc: {cum: [40000, 26000, 0, 1100, 250, 41100], last: [20000, 14000, 0, 600, 150, 20600]}},
      ],
    },
    {
      rel: 'sessions/2026/12/29/rollout-2026-12-29T02-00-00-demo-2.jsonl.zst',
      id: 'demo-s2', cwd: 'C:\\demo\\beta', model: 'gpt-5.5',
      ts: '2026-12-29T02:00:00.000Z',
      events: [
        {ts: '2026-12-29T02:00:03.000Z', tc: {cum: [8000, 3000, 0, 200, 20, 8200], last: [8000, 3000, 0, 200, 20, 8200]}},
        {ts: '2026-12-29T02:03:00.000Z', tc: {cum: [15000, 6000, 0, 450, 60, 15450], last: [7000, 3000, 0, 250, 40, 7250]}},
      ],
    },
    {
      rel: 'sessions/2026/12/28/rollout-2026-12-28T08-00-00-demo-3.jsonl',
      id: 'demo-s3', cwd: 'C:\\demo\\alpha', model: 'codex-auto-review',
      ts: '2026-12-28T08:00:00.000Z',
      events: [{ts: '2026-12-28T08:00:05.000Z', tc: {cum: [5000, 0, 0, 300, 0, 5300], last: [5000, 0, 0, 300, 0, 5300]}}],
    },
    {
      rel: 'sessions/2026/12/20/rollout-2026-12-20T10-00-00-demo-4.jsonl',
      id: 'demo-s4', cwd: 'C:\\demo\\gamma', model: 'gpt-6.3-astra',
      ts: '2026-12-20T10:00:00.000Z',
      events: [{ts: '2026-12-20T10:00:05.000Z', tc: {cum: [30000, 10000, 0, 1500, 200, 31500], last: [30000, 10000, 0, 1500, 200, 31500]}}],
    },
    {
      rel: 'sessions/2026/11/15/rollout-2026-11-15T09-00-00-demo-5.jsonl',
      id: 'demo-s5', cwd: 'C:\\demo\\beta', model: 'gpt-5.5',
      ts: '2026-11-15T09:00:00.000Z',
      events: [{ts: '2026-11-15T09:00:05.000Z', tc: {cum: [12000, 0, 0, 900, 0, 12900], last: [12000, 0, 0, 900, 0, 12900]}}],
    },
  ];
  // For the interactive test, anchor demo dates to today in the simulator's UTC+8 timezone.
  const day = 86400000;
  const shift = Math.floor((Date.now() + 8 * 3600000) / day) * day - Date.parse('2026-12-29T00:00:00Z');
  const move = ts => new Date(Date.parse(ts) + shift).toISOString();
  for (const s of sessions) {
    if (relative) {
      s.ts = move(s.ts);
      for (const e of s.events) e.ts = move(e.ts);
    }
    const content = sessionLines({id: s.id, cwd: s.cwd, model: s.model, tsBase: s.ts, events: s.events});
    const abs = path.join(codexHome, s.rel);
    if (s.rel.endsWith('.zst')) writeAt(abs, zstdBuf(content));
    else writeAt(abs, content);
  }
  return codexHome;
}

if (process.argv[1] && process.argv[1].endsWith('make-sample.mjs')) {
  const dir = process.argv[2];
  if (!dir) { console.error('usage: make-sample.mjs <codexHomeDir>'); process.exit(2); }
  if (fs.existsSync(dir)) throw new Error("Choose a new directory for sample logs");
  createSampleCodexHome(dir, {relative: true});
  console.log('sample codex home created at', dir);
}
import test from 'node:test';
import assert from 'node:assert/strict';
import {compilePriceTable} from '../src/pricing/table.mjs';
import {priceEvent} from '../src/pricing/calc.mjs';

const table = compilePriceTable({
  version: 't',
  currency: 'USD',
  models: {
    SEP: {longContextThreshold: 100000, cacheWriteTreatment: 'separate', short: {input: 10, cachedInput: 2, cacheWrite: 4, output: 30}, long: {input: 20, cachedInput: 4, cacheWrite: 8, output: 45}},
    INC: {longContextThreshold: 100000, cacheWriteTreatment: 'included', short: {input: 10, cachedInput: 2, cacheWrite: 4, output: 30}, long: {input: 20, cachedInput: 4, cacheWrite: 8, output: 45}},
    FREE: {longContextThreshold: 100000, cacheWriteTreatment: 'included_free', short: {input: 10, cachedInput: 2, cacheWrite: null, output: 30}, long: {input: 20, cachedInput: 4, cacheWrite: null, output: 45}},
    UNK: {longContextThreshold: 100000, cacheWriteTreatment: 'unknown', short: {input: 10, cachedInput: 2, cacheWrite: null, output: 30}, long: {input: 20, cachedInput: 4, cacheWrite: null, output: 45}},
    INC_NORATE: {longContextThreshold: 100000, cacheWriteTreatment: 'included', short: {input: 10, cachedInput: 2, cacheWrite: null, output: 30}, long: null},
    SEP_NORATE: {longContextThreshold: 100000, cacheWriteTreatment: 'separate', short: {input: 10, cachedInput: 2, cacheWrite: null, output: 30}, long: null},
    DATED: {effectiveFrom: '2026-06-01', cacheWriteTreatment: 'unknown', short: {input: 1, cachedInput: 0.1, cacheWrite: null, output: 2}, long: null},
  },
});
const ev = (model, input, cached = 0, cacheWrite = 0, output = 0) => ({model, input, cached, cacheWrite, output});

// $0.01 = 10_000_000_000 picoUSD
test('cache write mode: separate bills cacheWrite at write rate in addition to input', () => {
  // normal = 1000-600 = 400; 400*10 + 600*2 + 100*4 + 200*30 = 4000+1200+400+6000 = 11600 -> $0.0116
  const r = priceEvent(ev('SEP', 1000, 600, 100, 200), table, '2026-06-01');
  assert.equal(r.priced, true);
  assert.equal(r.picoUsd, 11600000000n);
});

test('cache write mode: included subtracts write from normal input AND bills it at write rate', () => {
  // input 1000 includes cached 600 and cacheWrite 100 -> normal = 300
  // 300*10 + 600*2 + 100*4 + 200*30 = 3000+1200+400+6000 = 10600 -> $0.0106
  const r = priceEvent(ev('INC', 1000, 600, 100, 200), table, '2026-06-01');
  assert.equal(r.priced, true);
  assert.equal(r.picoUsd, 10600000000n);
  // It must NOT silently drop the 100 write tokens: cost differs from included_free.
  const free = priceEvent(ev('FREE', 1000, 600, 100, 200), table, '2026-06-01');
  assert.equal(free.priced, true);
  assert.equal(free.picoUsd, 10200000000n); // 300*10 + 600*2 + 0 + 6000
  assert.ok(r.picoUsd - free.picoUsd === 400000000n); // 100 * $4/M
});

test('cache write mode: included_free charges zero for write tokens', () => {
  const r = priceEvent(ev('FREE', 1000, 600, 100, 200), table, '2026-06-01');
  assert.equal(r.picoUsd, 10200000000n);
});

test('cache write mode: unknown keeps tokens but marks event unpriced when cacheWrite > 0', () => {
  const r = priceEvent(ev('UNK', 1000, 600, 100, 200), table, '2026-06-01');
  assert.equal(r.priced, false);
  assert.equal(r.reason, 'cache_write_unknown');
  // cacheWrite == 0 is priceable under unknown mode
  const ok = priceEvent(ev('UNK', 1000, 600, 0, 200), table, '2026-06-01');
  assert.equal(ok.priced, true);
  assert.equal(ok.picoUsd, 11200000000n);
});

test('cache write mode: missing write rate never silently bills as free', () => {
  const inc = priceEvent(ev('INC_NORATE', 1000, 0, 100, 0), table, '2026-06-01');
  assert.equal(inc.priced, false);
  assert.equal(inc.reason, 'cache_write_rate_missing');
  const sep = priceEvent(ev('SEP_NORATE', 1000, 0, 100, 0), table, '2026-06-01');
  assert.equal(sep.priced, false);
  assert.equal(sep.reason, 'cache_write_rate_missing');
  // zero cacheWrite still fine
  const ok = priceEvent(ev('INC_NORATE', 1000, 0, 0, 0), table, '2026-06-01');
  assert.equal(ok.priced, true);
});

test('included mode with cacheWrite > available input is unpriced (no negative cost)', () => {
  const r = priceEvent(ev('INC', 500, 400, 200, 0), table, '2026-06-01');
  assert.equal(r.priced, false);
  assert.equal(r.reason, 'inconsistent_tokens');
});

test('separate mode: cacheWrite does not reduce normal input', () => {
  const a = priceEvent(ev('SEP', 1000, 600, 0, 200), table, '2026-06-01');
  const b = priceEvent(ev('SEP', 1000, 600, 100, 200), table, '2026-06-01');
  assert.equal(a.picoUsd, 11200000000n);
  assert.equal(b.picoUsd - a.picoUsd, 400000000n);
});

test('long-context threshold: <= threshold short, +1 token long, cached counts toward threshold', () => {
  const short = priceEvent(ev('UNK', 100000, 90000, 0, 100), table, '2026-06-01');
  assert.equal(short.tier, 'short');
  // 10000*10 + 90000*2 + 100*30 = 100000+180000+3000 = 283000 micro -> 2.83e11 pico? compute: 10000*10e6=1e11, 90000*2e6=1.8e11, 100*30e6=3e9 => 2.83e11
  assert.equal(short.picoUsd, 283000000000n);

  const long = priceEvent(ev('UNK', 100001, 90000, 0, 100), table, '2026-06-01');
  assert.equal(long.tier, 'long');
  // 10001*20 + 90000*4 + 100*45 = 200020+360000+4500 = 564520 -> 5.6452e11 pico
  assert.equal(long.picoUsd, 564520000000n);

  const cachedPushesLong = priceEvent(ev('UNK', 100001, 100001, 0, 0), table, '2026-06-01');
  assert.equal(cachedPushesLong.tier, 'long');
  assert.equal(cachedPushesLong.picoUsd, 100001n * 4000000n);
});

test('long context is decided per request: many short requests are not priced as long', () => {
  const e1 = priceEvent(ev('UNK', 60000, 0, 0, 10), table, '2026-06-01');
  const e2 = priceEvent(ev('UNK', 60000, 0, 0, 10), table, '2026-06-01');
  assert.equal(e1.tier, 'short');
  assert.equal(e2.tier, 'short');
  const shortEach = 60000n * 10000000n + 10n * 30000000n;
  assert.equal(e1.picoUsd, shortEach);
  assert.equal(e1.picoUsd + e2.picoUsd, shortEach * 2n);
  const longOnce = 120000n * 20000000n + 20n * 45000000n;
  assert.notEqual((e1.picoUsd + e2.picoUsd).toString(), longOnce.toString());
});

test('unknown model / not effective yet are unpriced with reasons', () => {
  const unk = priceEvent(ev('NO_SUCH_MODEL', 100, 0, 0, 10), table, '2026-06-01');
  assert.equal(unk.priced, false);
  assert.equal(unk.reason, 'unknown_model');
  const early = priceEvent(ev('DATED', 100, 0, 0, 10), table, '2026-05-31');
  assert.equal(early.priced, false);
  assert.equal(early.reason, 'not_effective');
  const ok = priceEvent(ev('DATED', 100, 0, 0, 10), table, '2026-06-01');
  assert.equal(ok.priced, true);
});

test('model alias and dated-suffix resolution', () => {
  const t2 = compilePriceTable({
    version: 't', currency: 'USD', aliases: {'gpt-x-alias': 'M'},
    models: {M: {cacheWriteTreatment: 'unknown', short: {input: 1, cachedInput: 0.1, cacheWrite: null, output: 2}, long: null}},
  });
  assert.equal(t2.resolve('gpt-x-alias').id, 'M');
  assert.equal(t2.resolve('M-2026-06-01').id, 'M');
  assert.equal(t2.resolve('m').id, 'M');
  assert.equal(t2.resolve('unknown'), null);
});

test('small amounts stay exact in picoUSD (no float drift)', () => {
  // 1 token at $0.20/M = 200 micro-tokens -> 200 picoUSD? 1 * 0.2e6 microUSD/1M = 0.2e6 picoUSD = $0.0000002
  const t3 = compilePriceTable({version: 't', currency: 'USD', models: {L: {cacheWriteTreatment: 'unknown', short: {input: 0.2, cachedInput: 0.02, cacheWrite: null, output: 1.2}, long: null}}});
  const r = priceEvent(ev('L', 1, 0, 0, 1), t3, '2026-06-01');
  // 1*0.2e6 + 1*1.2e6 = 1.4e6 picoUSD = $0.0000014
  assert.equal(r.picoUsd, 1400000n);
  assert.equal(r.picoUsd.toString(), '1400000');
});
/**
 * Per-request pricing.
 *
 * Cache-write treatment modes (declared per model in the pricing table):
 *   separate      : cacheWrite tokens are NOT part of input_tokens. They are
 *                   billed at the cache-write rate in addition to input tokens
 *                   (normalInput = input - cached).
 *   included      : cacheWrite tokens ARE part of input_tokens. They are
 *                   removed from normal input (so they are not billed at the
 *                   normal input rate) and billed at the cache-write rate:
 *                   normalInput = input - cached - cacheWrite; write = cacheWrite * writePrice.
 *                   A missing write rate makes the event unpriced (no silent free tokens).
 *   included_free : cacheWrite tokens ARE part of input_tokens and are not
 *                   charged beyond input (write price is zero by definition):
 *                   normalInput = input - cached - cacheWrite; write charge = 0.
 *   unknown       : whether/how cacheWrite is billed cannot be confirmed.
 *                   cacheWrite == 0 -> normal pricing (identical to any mode);
 *                   cacheWrite > 0  -> event is UNPRICED (tokens kept, gap flagged).
 *
 * Cost is accumulated as BigInt pico-USD (1e-12 USD):
 *   picoUSD = tokens * (microUSD per 1M tokens)
 * because 1 micro-USD / 1e6 tokens * 1 token = 1e-6 USD * 1e-6 = 1e-12 USD.
 */

function unpriced(reason, extra){
  return {priced: false, picoUsd: 0n, reason, ...(extra || {})};
}

export function priceEvent(ev, priceTable, localDateKey){
  const entry = priceTable.resolve(ev.model);
  if (!entry) return unpriced('unknown_model');
  if (entry.effectiveFrom && localDateKey && localDateKey < entry.effectiveFrom) {
    return unpriced('not_effective');
  }
  const useLong = !!(entry.long && entry.longContextThreshold !== null && ev.input > entry.longContextThreshold);
  const rates = useLong ? entry.long : entry.short;
  if (!rates) return unpriced('no_rate');

  const input = Number(ev.input) || 0;
  const cached = Number(ev.cached) || 0;
  const cacheWrite = Number(ev.cacheWrite) || 0;
  const output = Number(ev.output) || 0;
  if (input < 0 || cached < 0 || cacheWrite < 0 || output < 0) return unpriced('inconsistent_tokens');
  if (cached > input) return unpriced('inconsistent_tokens');

  const treatment = entry.cacheWriteTreatment;
  let normalInput;
  let writeTokens = 0;
  let writeRate = null;

  if (cacheWrite > 0) {
    if (treatment === 'separate') {
      normalInput = input - cached;
      writeTokens = cacheWrite;
      writeRate = rates.cacheWrite;
      if (writeRate === null) return unpriced('cache_write_rate_missing');
    } else if (treatment === 'included') {
      normalInput = input - cached - cacheWrite;
      writeTokens = cacheWrite;
      writeRate = rates.cacheWrite;
      if (writeRate === null) return unpriced('cache_write_rate_missing');
    } else if (treatment === 'included_free') {
      normalInput = input - cached - cacheWrite;
      writeTokens = 0;
    } else {
      // unknown: keep tokens, flag pricing gap
      return unpriced('cache_write_unknown');
    }
  } else {
    normalInput = input - cached;
  }

  if (normalInput < 0) return unpriced('inconsistent_tokens');
  if (cached > 0 && rates.cachedInput === null) return unpriced('cached_rate_missing');

  let pico = BigInt(normalInput) * rates.input
    + BigInt(cached) * (rates.cachedInput ?? 0n)
    + BigInt(writeTokens) * (writeRate ?? 0n)
    + BigInt(output) * rates.output;
  if (pico < 0n) return unpriced('inconsistent_tokens');
  return {priced: true, picoUsd: pico, tier: useLong ? 'long' : 'short'};
}
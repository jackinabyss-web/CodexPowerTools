import fs from 'node:fs';

export const CACHE_WRITE_TREATMENTS = ['separate', 'included', 'included_free', 'unknown'];

function toMicro(value){
  if (value === null || value === undefined || value === '-') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return BigInt(Math.round(n * 1e6)); // micro-USD per 1M tokens
}

function compileRates(r){
  if (!r || typeof r !== 'object') return null;
  return {
    input: toMicro(r.input),
    cachedInput: toMicro(r.cachedInput),
    cacheWrite: toMicro(r.cacheWrite),
    output: toMicro(r.output),
  };
}

/**
 * Load and validate a pricing table object. Prices are compiled to BigInt
 * micro-USD per 1M tokens for exact integer arithmetic.
 */
export function compilePriceTable(raw){
  if (!raw || typeof raw !== 'object') throw new Error('invalid pricing table');
  const models = new Map();
  for (const [id, m] of Object.entries(raw.models || {})) {
    if (!m || typeof m !== 'object') continue;
    const treatment = CACHE_WRITE_TREATMENTS.includes(m.cacheWriteTreatment) ? m.cacheWriteTreatment : 'unknown';
    const shortRates = compileRates(m.short);
    if (!shortRates || shortRates.input === null || shortRates.output === null) continue;
    models.set(id.toLowerCase(), {
      id,
      effectiveFrom: m.effectiveFrom || null,
      longContextThreshold: Number.isFinite(m.longContextThreshold) ? m.longContextThreshold : null,
      cacheWriteTreatment: treatment,
      deprecated: m.deprecated === true,
      note: m.note || null,
      short: shortRates,
      long: compileRates(m.long),
    });
  }
  const aliases = new Map();
  for (const [alias, target] of Object.entries(raw.aliases || {})) {
    if (typeof alias === 'string' && typeof target === 'string') aliases.set(alias.toLowerCase(), target.toLowerCase());
  }
  return {
    version: String(raw.version || 'unknown'),
    currency: String(raw.currency || 'USD'),
    verifiedAt: raw.verifiedAt || null,
    sources: Array.isArray(raw.sources) ? raw.sources : [],
    assumptions: Array.isArray(raw.assumptions) ? raw.assumptions : [],
    priceUnit: raw.priceUnit || null,
    models,
    aliases,
    resolve(modelId){
      if (typeof modelId !== 'string' || !modelId) return null;
      let key = modelId.trim().toLowerCase();
      if (models.has(key)) return models.get(key);
      if (aliases.has(key)) {
        const target = aliases.get(key);
        if (models.has(target)) return models.get(target);
      }
      const stripped = key.replace(/-\d{4}-\d{2}-\d{2}$/, '');
      if (stripped !== key) {
        if (models.has(stripped)) return models.get(stripped);
        if (aliases.has(stripped)) {
          const target = aliases.get(stripped);
          if (models.has(target)) return models.get(target);
        }
      }
      return null;
    },
    meta(){
      return {
        version: this.version,
        currency: this.currency,
        verifiedAt: this.verifiedAt,
        sources: this.sources,
        assumptions: this.assumptions,
        priceUnit: this.priceUnit,
        supportedModels: [...models.values()].map((m) => m.id),
      };
    },
  };
}

export function loadPriceTable(filePath){
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return compilePriceTable(raw);
}
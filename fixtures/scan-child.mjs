import fs from 'node:fs';
import path from 'node:path';
import {IndexService} from '../src/index/service.mjs';
import {loadPriceTable} from '../src/pricing/table.mjs';

const [codexHome, dataDir, pricePath] = process.argv.slice(2);
const priceTable = loadPriceTable(pricePath);
const svc = new IndexService({codexHome, dataDir, priceTable, tz: 'Asia/Shanghai'});
svc.init();
await svc.ensureFresh({checkUpdates: true, maxWaitMs: 20000});
// If another instance held the lock, wait for our own scan to finish.
if (svc.inflight) await svc.inflight;
const snap = svc.getSnapshot();
const total = snap.events.reduce((s, e) => s + e.total, 0);
process.stdout.write(JSON.stringify({ok: true, total, events: snap.eventsCount, revision: svc.revision, status: svc.status}));
process.exit(0);
/**
 * On-box ledger of recently ingested items and their own Tier-1/2 sources (/data/source_items.json).
 * Written by every ingest run, read by the public Discord writers (MIND to-do 045e3f51).
 * See source-items.ts for the rules.
 */
import fs from 'fs/promises';
import type { IngestItem } from './ingest-core';
import { mergeLedger, refItems, type SourceItem, type RefItem } from './source-items';
import { citedOnly } from './provenance-cite';

const DIR = process.env.OSIRIS_DATA_DIR || '/data';
const PATH = `${DIR}/source_items.json`;

export async function readSourceItems(): Promise<SourceItem[]> {
  try { const v = JSON.parse(await fs.readFile(PATH, 'utf8')); return Array.isArray(v) ? v : []; } catch { return []; }
}

/** Numbered items for one writer run (S1 = newest). Never throws. */
export async function loadRefItems(max = 120): Promise<RefItem[]> {
  return refItems(await readSourceItems(), max);
}

/** Record a feed's current items. Errors are swallowed: the ledger must never break ingest. */
export async function recordSourceItems(items: IngestItem[]): Promise<number> {
  try {
    const next = mergeLedger(await readSourceItems(), items, citedOnly);
    try { await fs.mkdir(DIR, { recursive: true }); } catch { /* exists */ }
    const tmp = `${PATH}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(next));
    await fs.rename(tmp, PATH);
    return next.length;
  } catch { return -1; }
}

#!/usr/bin/env node
/**
 * Regression: PDF receipts must sniff as .pdf, never .jpg.
 * Uses the Train download that Preview rejected as a "damaged" JPEG.
 *
 * Run: node scripts/check-receipt-sniff.mjs
 */
import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

function sniff(bytes) {
  if (bytes.byteLength < 4) throw new Error('empty');
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { extension: 'jpg', mimeType: 'image/jpeg' };
  }
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { extension: 'png', mimeType: 'image/png' };
  }
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
    return { extension: 'pdf', mimeType: 'application/pdf' };
  }
  throw new Error('unrecognised');
}

const samples = [
  {
    path: join(homedir(), 'Downloads', 'Train-2026-02-17 (1).jpg'),
    expect: 'pdf',
  },
  {
    path: join(homedir(), 'Downloads', 'Flight-2026-07-02-dd0a1c28 (1).jpg'),
    expect: 'jpg',
  },
];

let failed = 0;
for (const sample of samples) {
  if (!existsSync(sample.path)) {
    console.log(`skip (missing): ${sample.path}`);
    continue;
  }
  const bytes = new Uint8Array(readFileSync(sample.path));
  const result = sniff(bytes);
  const ok = result.extension === sample.expect;
  console.log(
    `${ok ? 'ok' : 'FAIL'} ${sample.path} → .${result.extension} (expected .${sample.expect})`
  );
  if (!ok) failed += 1;
}

// Synthetic fixtures so CI without Downloads still passes.
const pdf = sniff(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]));
const jpg = sniff(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]));
if (pdf.extension !== 'pdf' || jpg.extension !== 'jpg') {
  console.error('FAIL synthetic magic fixtures');
  failed += 1;
} else {
  console.log('ok synthetic %PDF → pdf, FF D8 FF → jpg');
}

process.exit(failed ? 1 : 0);

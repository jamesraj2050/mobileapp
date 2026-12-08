#!/usr/bin/env node
/**
 * Regression guard: React Native rejects `new Blob([ArrayBuffer|Uint8Array])`.
 * Receipt extract/upload must never reconstruct bodies that way (including via
 * patterns that obviously feed typed arrays into Blob).
 *
 * Run: node scripts/check-rn-blob-safety.mjs
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_DIRS = ['src/services', 'src/storage', 'src/app'];
const ALLOW_FILES = new Set([
  // HTML report downloads on web only — string Blob, not ArrayBuffer.
  'src/app/trip/[id]/review.tsx',
  'src/app/tax-work/[year]/review.tsx',
]);

const DANGEROUS = [
  {
    name: 'new Blob([typedArray/arrayBuffer])',
    // new Blob([bytes]) / new Blob([buffer]) / new Blob([uint8])
    re: /new\s+Blob\s*\(\s*\[\s*(bytes|buffer|u8|uint8|arrayBuffer|data)\b/i,
  },
  {
    name: 'arrayBuffer then Blob for receipt body',
    re: /\.arrayBuffer\s*\(\s*\)[\s\S]{0,200}new\s+Blob\s*\(/m,
  },
];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|js|jsx)$/.test(name)) out.push(full);
  }
  return out;
}

const files = SCAN_DIRS.flatMap((dir) => walk(join(ROOT, dir)));
let failures = 0;

for (const file of files) {
  const rel = relative(ROOT, file).replaceAll('\\', '/');
  if (ALLOW_FILES.has(rel)) continue;
  // Only enforce on receipt-related modules + screens that call extract/upload.
  const scoped =
    /receipt|extract|upload|api\.ts|sync\.ts|tax-work-sync|capture|add\.tsx/i.test(
      rel
    );
  if (!scoped) continue;

  const source = readFileSync(file, 'utf8');
  for (const rule of DANGEROUS) {
    if (rule.re.test(source)) {
      console.error(`FAIL ${rel}: ${rule.name}`);
      failures += 1;
    }
  }

  // Extra: receipt extract/upload helpers must not call fetch(...).blob() on a
  // local file path without Platform.OS === 'web' guard nearby in receipt-body.
  if (
    /receipt-prepare|api\.ts/.test(rel) &&
    /fileResponse\.blob\s*\(|await\s+fetch\([^)]*\)\s*\.blob|const body = await .*\.blob\s*\(/.test(
      source
    ) &&
    !/Platform\.OS === 'web'|postLocalFileBinary|localFileByteSize/.test(source)
  ) {
    console.error(
      `FAIL ${rel}: local fetch().blob() without RN-safe upload helper`
    );
    failures += 1;
  }
}

if (failures > 0) {
  console.error(`\n${failures} React Native Blob safety check(s) failed.`);
  process.exit(1);
}

console.log('OK: no RN-unsafe ArrayBuffer→Blob patterns in receipt paths.');

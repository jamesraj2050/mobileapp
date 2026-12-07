/**
 * Local parser checks (no Gemini key required).
 * Run: node scripts/test-extraction-parse.mjs
 *
 * Mirrors resolveRoute / type inference rules from gemini.ts for regression confidence.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';

// Load TypeScript via wrangler's bundled approach — compile-free duplicate of critical cases.
function normalizePlace(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed) return null;
  if (/^[A-Za-z]{3}$/.test(trimmed)) return trimmed.toUpperCase();
  return trimmed
    .split(' ')
    .map((w) => {
      if (!w) return w;
      if (/^[A-Za-z]{3}$/.test(w)) return w.toUpperCase();
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    })
    .join(' ');
}

function normalizeAmount(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.round(raw * 100) / 100;
  }
  if (typeof raw === 'string') {
    const n = Number(raw.replace(/[^0-9.]/g, ''));
    if (Number.isFinite(n) && n > 0) return Math.round(n * 100) / 100;
  }
  return null;
}

function resolveRoute(parsed) {
  const topFrom = normalizePlace(parsed.from);
  const topTo = normalizePlace(parsed.to);
  const topAmount = normalizeAmount(parsed.amount);
  const legs = Array.isArray(parsed.legs)
    ? parsed.legs
        .map((leg) => ({
          from: normalizePlace(leg?.from),
          to: normalizePlace(leg?.to),
          amount: normalizeAmount(leg?.amount),
        }))
        .filter((leg) => leg.from || leg.to)
    : [];

  if (legs.length >= 2) {
    const firstFrom = legs[0].from;
    const finalTo = legs[legs.length - 1].to;
    const priced = legs.filter((leg) => leg.amount != null);
    if (priced.length !== legs.length) {
      return {
        from: firstFrom ?? topFrom,
        to: finalTo ?? topTo,
        amount: topAmount ?? priced[0]?.amount ?? null,
        combinedRoute: true,
      };
    }
    return {
      from: topFrom ?? firstFrom,
      to: topTo ?? legs[0].to,
      amount: topAmount ?? legs[0].amount,
      combinedRoute: false,
    };
  }
  return { from: topFrom, to: topTo, amount: topAmount, combinedRoute: false };
}

const cases = [
  {
    name: 'single-leg flight',
    input: { type: 'flight', from: 'BLR', to: 'DEL', amount: 4500, date: '2026-12-07' },
    expect: { from: 'BLR', to: 'DEL', amount: 4500, combinedRoute: false },
  },
  {
    name: 'multi-leg one total',
    input: {
      type: 'flight',
      amount: 82000,
      legs: [
        { from: 'BLR', to: 'SIN' },
        { from: 'SIN', to: 'PER' },
      ],
    },
    expect: { from: 'BLR', to: 'PER', amount: 82000, combinedRoute: true },
  },
  {
    name: 'multi-leg separate fares',
    input: {
      type: 'flight',
      legs: [
        { from: 'BLR', to: 'SIN', amount: 20000 },
        { from: 'SIN', to: 'PER', amount: 60000 },
      ],
    },
    expect: { from: 'BLR', to: 'SIN', amount: 20000, combinedRoute: false },
  },
  {
    name: 'taxi amount string',
    input: { type: 'taxi', from: 'Airport', to: 'Hotel', amount: '₹350.50' },
    expect: { from: 'Airport', to: 'Hotel', amount: 350.5, combinedRoute: false },
  },
];

let failed = 0;
for (const test of cases) {
  const got = resolveRoute(test.input);
  try {
    assert.equal(got.from, test.expect.from, `${test.name} from`);
    assert.equal(got.to, test.expect.to, `${test.name} to`);
    assert.equal(got.amount, test.expect.amount, `${test.name} amount`);
    assert.equal(got.combinedRoute, test.expect.combinedRoute, `${test.name} combined`);
    console.log(`ok  ${test.name}`);
  } catch (error) {
    failed += 1;
    console.error(`fail ${test.name}`, error.message, got);
  }
}

if (failed) {
  console.error(`\n${failed} failed`);
  process.exit(1);
}
console.log('\nAll parser route cases passed.');

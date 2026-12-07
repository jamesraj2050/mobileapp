/**
 * Local Gemini extract benchmark against the same models/prompt as production.
 * Usage:
 *   GEMINI_API_KEY=... node scripts/bench-extract.mjs ../../tmp/receipts/flight_sq.jpg
 *
 * Or with wrangler (pulls secret when available via env injection in CI):
 *   node scripts/bench-extract.mjs <imagePath>
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
  console.error('GEMINI_API_KEY required');
  process.exit(2);
}

const file = process.argv[2];
if (!file) {
  console.error('Usage: node scripts/bench-extract.mjs <image.jpg>');
  process.exit(2);
}

const bytes = readFileSync(file);
const b64 = bytes.toString('base64');
const models = [
  process.env.GEMINI_MODEL || 'gemini-2.0-flash-lite',
  'gemini-2.0-flash',
  'gemini-2.5-flash',
];

const prompt = `Extract expense fields from this receipt or ticket.
Return ONLY JSON: {"type":"flight"|"train"|"taxi"|"meal"|null,"amount":number|null,"date":"YYYY-MM-DD"|null,"from":string|null,"to":string|null,"merchant":string|null}`;

async function run(model) {
  const started = Date.now();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              { inline_data: { mime_type: 'image/jpeg', data: b64 } },
              { text: prompt },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
          maxOutputTokens: 256,
        },
      }),
    });
    const json = await response.json();
    const ms = Date.now() - started;
    const text =
      json?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
    return {
      model,
      ms,
      status: response.status,
      ok: response.ok,
      error: json?.error?.message,
      text: text.slice(0, 400),
    };
  } catch (error) {
    return {
      model,
      ms: Date.now() - started,
      status: 0,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      text: '',
    };
  } finally {
    clearTimeout(timer);
  }
}

console.log('file', basename(file), 'bytes', bytes.length);
for (const model of models) {
  const result = await run(model);
  console.log(JSON.stringify(result));
  if (result.ok && result.text) break;
}

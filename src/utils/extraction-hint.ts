import type { ReceiptExtraction } from '@/services/api';

const FIELD_ORDER = ['type', 'from', 'to', 'date', 'amount'] as const;

type FieldKey = (typeof FIELD_ORDER)[number];

/** Build a clear success / partial / empty message after AI extract. */
export function buildExtractionHint(
  extraction: ReceiptExtraction,
  filled: string[],
  options?: { combinedRoute?: boolean; includeRouteFields?: boolean }
): string {
  const includeRoute = options?.includeRouteFields !== false;
  const expected: FieldKey[] = includeRoute
    ? [...FIELD_ORDER]
    : ['type', 'date', 'amount'];

  const present = new Set(
    filled
      .map((item) => item.toLowerCase())
      .filter((item): item is FieldKey => (FIELD_ORDER as readonly string[]).includes(item))
  );

  if (extraction.type) present.add('type');
  if (includeRoute && extraction.from) present.add('from');
  if (includeRoute && extraction.to) present.add('to');
  if (extraction.date) present.add('date');
  if (extraction.amount != null) present.add('amount');

  const filledLabels = expected.filter((key) => present.has(key));
  const missingLabels = expected.filter((key) => !present.has(key));
  const routeNote =
    options?.combinedRoute || extraction.combinedRoute
      ? ' Connecting legs combined into one From → To with the total fare.'
      : '';

  if (filledLabels.length === 0) {
    return "We couldn't read this receipt automatically. Please fill in the details.";
  }

  if (missingLabels.length === 0) {
    return `Filled ${filledLabels.join(', ')} from the receipt.${routeNote} Edit if needed.`;
  }

  return `We filled ${filledLabels.join(', ')}. Still needed: ${missingLabels.join(', ')}.${routeNote}`;
}

/** Friendly copy when the extract request itself fails (network / AI). */
export const EXTRACTION_FAILED_HINT =
  "We couldn't read this receipt automatically. Please fill in the details.";

/**
 * Never show raw native/JS errors (Blob, ArrayBuffer, stack fragments) in the form notice.
 * Optionally append a short diagnostic code (e.g. AI_TIMEOUT) so the next test is actionable.
 */
export function toFriendlyExtractHint(error: unknown): string {
  const diag =
    error && typeof error === 'object' && 'diag' in error
      ? String((error as { diag?: string }).diag || '')
      : '';
  const withDiag = (message: string) => (diag ? `${message} (${diag})` : message);

  const raw = error instanceof Error ? error.message : String(error ?? '');
  if (!raw) return withDiag(EXTRACTION_FAILED_HINT);
  if (/blob|arraybuffer|arraybufferview|native module|exception|stack/i.test(raw)) {
    return withDiag(EXTRACTION_FAILED_HINT);
  }
  if (/timed out|timeout|aborted/i.test(raw)) {
    return withDiag('Receipt AI timed out. Check your connection and try again.');
  }
  if (/failed to fetch|network request failed|cannot reach/i.test(raw)) {
    return withDiag('Cannot reach the receipt service. Check your connection and try again.');
  }
  if (raw.length < 140) return withDiag(raw);
  return withDiag(EXTRACTION_FAILED_HINT);
}

/** True when the hint means the user still needs to complete or retry AI. */
export function extractionNeedsRetry(hint: string | null | undefined): boolean {
  if (!hint) return false;
  return (
    /couldn't read|still needed|please add|please fill|enter .* manually|unavailable|timed out|try again|cannot reach/i.test(
      hint
    )
  );
}

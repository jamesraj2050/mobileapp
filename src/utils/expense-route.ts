import type { ExpenseDetails } from '@/types/expense';

/** Compact "From to To" for reports; empty when neither side is set. Uses stored values as-is (including collapsed multi-leg routes). */
export function expenseRouteLabel(details?: ExpenseDetails | null): string {
  const from = details?.fromLocation?.trim() ?? '';
  const to = details?.toLocation?.trim() ?? '';
  if (from && to) return `${from} to ${to}`;
  return from || to;
}

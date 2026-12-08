import type { Trip } from '@/types/expense';

/**
 * Locked trips are stored as status `finished` so v22/v23 apps stay compatible.
 * New UI copy uses Locked / Unlock report.
 */
export function isTripLocked(trip: Pick<Trip, 'status'>): boolean {
  return trip.status === 'finished';
}

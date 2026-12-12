import { expenseTypeMeta } from '@/constants/expense-types';
import type { Trip } from '@/types/expense';
import { formatCurrency, formatEmptyTotal } from '@/utils/currency';
import { expenseRouteLabel } from '@/utils/expense-route';
import { formatDate } from '@/utils/format';
import { tripTotalsByCurrency } from '@/storage/local-store';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function expenseStatementFileName(trip: Trip): string {
  const tripName = (trip.name || `${trip.from}-${trip.to}`)
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `Trip-Report-${tripName || trip.id.slice(0, 8)}`;
}

export function buildExpenseStatementHtml(
  trip: Trip,
  profileCurrency?: string | null
): string {
  const expenses = [...trip.expenses].sort((a, b) => a.date.localeCompare(b.date));
  const totals = tripTotalsByCurrency(trip, profileCurrency);
  const rows =
    expenses.length > 0
      ? expenses
          .map((expense, index) => {
            const type = expenseTypeMeta(expense.type).label;
            const route = expenseRouteLabel(expense.details);
            return `
              <tr>
                <td class="serial">${index + 1}</td>
                <td>${escapeHtml(formatDate(expense.date))}</td>
                <td>${escapeHtml(type)}</td>
                <td class="route">${route ? escapeHtml(route) : '—'}</td>
                <td class="amount">${escapeHtml(formatCurrency(expense.amount, expense.currency))}</td>
                <td class="receipt">${expense.receiptStatus === 'attached' ? 'Yes' : 'No'}</td>
              </tr>`;
          })
          .join('')
      : '<tr><td colspan="6" class="empty">No expenses recorded</td></tr>';

  const totalRows =
    totals.length > 0
      ? totals
          .map(
            ([currency, amount], index) => `
              <tr>
                <td colspan="4" class="total-label">${index === 0 ? 'Total' : ''}</td>
                <td class="amount total-amount">${escapeHtml(formatCurrency(amount, currency))}</td>
                <td></td>
              </tr>`
          )
          .join('')
      : `
              <tr>
                <td colspan="4" class="total-label">Total</td>
                <td class="amount total-amount">${escapeHtml(formatEmptyTotal(profileCurrency))}</td>
                <td></td>
              </tr>`;

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(expenseStatementFileName(trip))}</title>
    <style>
      @page { margin: 18px; size: A4 landscape; }
      * { box-sizing: border-box; }
      body { margin: 0; color: #000; font-family: Arial, Helvetica, sans-serif; font-size: 11px; }
      table { width: 100%; border-collapse: collapse; table-layout: fixed; }
      th, td { border: 1px solid #000; padding: 6px 5px; vertical-align: middle; word-wrap: break-word; }
      .meta th { width: 110px; text-align: left; font-weight: 700; }
      .meta td { font-weight: 600; }
      .report { margin-top: 12px; }
      .report thead th { background: #FFF200; text-align: left; font-weight: 700; }
      .report th:nth-child(1), .report td:nth-child(1) { width: 48px; }
      .report th:nth-child(2), .report td:nth-child(2) { width: 88px; }
      .report th:nth-child(3), .report td:nth-child(3) { width: 110px; }
      .report th:nth-child(4), .report td:nth-child(4) { width: 160px; }
      .report th:nth-child(5), .report td:nth-child(5) { width: 120px; }
      .report th:nth-child(6), .report td:nth-child(6) { width: 88px; }
      .serial, .receipt { text-align: center; }
      .route { font-size: 10px; }
      .amount { text-align: right; white-space: nowrap; }
      .empty { height: 80px; text-align: center; }
      .total-label { text-align: right; font-weight: 700; }
      .total-amount { background: #FFF200; font-weight: 800; }
      @media print {
        body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
      }
    </style>
  </head>
  <body>
    <table class="meta">
      <tbody>
        <tr><th>Trip Name</th><td>${escapeHtml(trip.name || `${trip.from} to ${trip.to}`)}</td></tr>
        <tr><th>Start Date</th><td>${escapeHtml(formatDate(trip.startDate))}</td></tr>
        <tr><th>End Date</th><td>${escapeHtml(formatDate(trip.endDate))}</td></tr>
      </tbody>
    </table>
    <table class="report">
      <thead>
        <tr>
          <th>SL No</th>
          <th>Date</th>
          <th>Type of expense</th>
          <th>Route (From to To)</th>
          <th>Amount</th>
          <th>Receipt</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
      <tfoot>${totalRows}</tfoot>
    </table>
  </body>
</html>`;
}

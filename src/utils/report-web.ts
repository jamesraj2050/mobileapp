/**
 * Opens the report HTML in a new window and triggers the browser print dialog
 * so the user can Save as PDF — the simplest reliable web PDF path (expo-print
 * file generation is native-only).
 */
export function printHtmlAsPdfOnWeb(html: string): void {
  const reportWindow = globalThis.window?.open('', '_blank');
  if (!reportWindow) {
    throw new Error('Allow pop-ups to generate the PDF report');
  }
  reportWindow.document.open();
  reportWindow.document.write(html);
  reportWindow.document.close();
  reportWindow.focus();
  // Delay so layout/fonts settle before the print dialog.
  reportWindow.setTimeout(() => {
    reportWindow.print();
  }, 250);
}

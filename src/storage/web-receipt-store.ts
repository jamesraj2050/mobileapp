/**
 * Durable receipt storage for Expo web.
 * `expo-file-system` has no documentDirectory on web, so blob: URLs die on refresh
 * and background upload retries forever with "Receipt upload will retry".
 */

const DB_NAME = 'ttr-receipts';
const DB_VERSION = 1;
const STORE = 'receipts';

export const IDB_RECEIPT_SCHEME = 'idb-receipt:v1/';

type ReceiptRecord = {
  path: string;
  mimeType: string;
  /** Stored as Blob for efficient round-trips in the browser. */
  content: Blob;
};

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available in this browser'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'path' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
  });
}

export function isIdbReceiptUri(uri: string | null | undefined): boolean {
  return !!uri?.startsWith(IDB_RECEIPT_SCHEME);
}

export function makeIdbReceiptUri(userId: string, expenseId: string): string {
  return `${IDB_RECEIPT_SCHEME}${encodeURIComponent(userId)}/${encodeURIComponent(expenseId)}`;
}

export async function putWebReceipt(
  path: string,
  content: Blob,
  mimeType: string
): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put({ path, content, mimeType } satisfies ReceiptRecord);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
  });
  db.close();
}

export async function getWebReceipt(
  path: string
): Promise<{ blob: Blob; mimeType: string } | null> {
  if (!isIdbReceiptUri(path)) return null;
  const db = await openDb();
  const record = await new Promise<ReceiptRecord | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get(path);
    req.onsuccess = () => resolve(req.result as ReceiptRecord | undefined);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB read failed'));
  });
  db.close();
  if (!record?.content) return null;
  return {
    blob: record.content,
    mimeType: record.mimeType || record.content.type || 'image/jpeg',
  };
}

/** Temporary blob: URL for APIs that need a fetchable URI (manipulator / download). */
export async function createObjectUrlFromIdbReceipt(path: string): Promise<{
  uri: string;
  mimeType: string;
  revoke: () => void;
}> {
  const record = await getWebReceipt(path);
  if (!record) {
    throw new Error('Stored receipt is missing — re-attach the receipt and try again.');
  }
  const uri = URL.createObjectURL(record.blob);
  return {
    uri,
    mimeType: record.mimeType,
    revoke: () => URL.revokeObjectURL(uri),
  };
}

export async function deleteWebReceipt(path: string): Promise<void> {
  if (!isIdbReceiptUri(path)) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(path);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed'));
  });
  db.close();
}

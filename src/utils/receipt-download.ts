/**
 * Web receipt download helpers.
 *
 * Two failure modes we have hit in production:
 * 1. Revoking a blob: URL immediately after <a download>.click() truncates the
 *    file — Preview then reports a damaged JPEG.
 * 2. Saving PDF/PNG bytes with a hardcoded .jpg extension — Preview reports the
 *    same "damaged" error because the bytes are not JPEG at all
 *    (e.g. Train-*.jpg that is actually %PDF-1.4).
 *
 * Always sniff magic bytes for the real extension, and never revoke the object
 * URL until the browser has had time to finish writing the file.
 */

export type SniffedReceipt = {
  mimeType: string;
  extension: string;
  isPdf: boolean;
};

/** Identify receipt bytes by magic header; rejects JSON/HTML error bodies. */
export function sniffReceiptFormat(bytes: Uint8Array): SniffedReceipt {
  if (bytes.byteLength < 4) {
    throw new Error('Downloaded receipt is empty or incomplete');
  }

  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mimeType: 'image/jpeg', extension: 'jpg', isPdf: false };
  }
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { mimeType: 'image/png', extension: 'png', isPdf: false };
  }
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return { mimeType: 'image/gif', extension: 'gif', isPdf: false };
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { mimeType: 'image/webp', extension: 'webp', isPdf: false };
  }
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
    return { mimeType: 'application/pdf', extension: 'pdf', isPdf: true };
  }
  if (bytes.byteLength >= 12) {
    const box = String.fromCharCode(bytes[4]!, bytes[5]!, bytes[6]!, bytes[7]!);
    if (box === 'ftyp') {
      const brand = String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!);
      if (/heic|heif|mif1|msf1/i.test(brand)) {
        return { mimeType: 'image/heic', extension: 'heic', isPdf: false };
      }
    }
  }

  const head = Array.from(bytes.slice(0, Math.min(80, bytes.byteLength)))
    .map((b) => String.fromCharCode(b))
    .join('')
    .trimStart();
  if (head.startsWith('{') || head.startsWith('[') || head.startsWith('<!')) {
    throw new Error('Server returned an error page instead of the receipt image');
  }

  throw new Error('Downloaded file is not a recognised receipt image or PDF');
}

/** Encode each path segment of an R2 receipt key (keep `/` separators). */
export function encodeReceiptKeyPath(key: string): string {
  return key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function sanitizeDownloadBase(name: string): string {
  const cleaned = name.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || 'receipt';
}

/** Copy into a standalone ArrayBuffer so Blob never sees a SharedArrayBuffer view. */
function bytesToStandaloneBlob(bytes: Uint8Array, mimeType: string): Blob {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return new Blob([buffer], { type: mimeType });
}

/**
 * Trigger a browser file download from raw bytes.
 * Re-sniffs magic bytes so PDFs are never saved as `.jpg`.
 * Returns the final file name that was offered to the browser.
 */
export async function downloadBytesInBrowser(
  bytes: Uint8Array,
  fileNameBase: string,
  _hint?: SniffedReceipt
): Promise<{ fileName: string; sniffed: SniffedReceipt }> {
  // Always trust magic bytes over any caller-provided mime/extension hint.
  const sniffed = sniffReceiptFormat(bytes);
  const fileName = `${sanitizeDownloadBase(fileNameBase)}.${sniffed.extension}`;
  const blob = bytesToStandaloneBlob(bytes, sniffed.mimeType);

  const nav = globalThis.navigator as Navigator & {
    msSaveOrOpenBlob?: (blob: Blob, fileName?: string) => boolean;
  };
  if (typeof nav.msSaveOrOpenBlob === 'function') {
    nav.msSaveOrOpenBlob(blob, fileName);
    return { fileName, sniffed };
  }

  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = fileName;
  link.rel = 'noopener';
  // Do not set target=_blank — Safari can ignore download= and open a blank tab
  // instead of writing the file with the sniffed extension.
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  globalThis.setTimeout(() => {
    link.remove();
  }, 2_000);
  // Revoking immediately truncates the download in Chrome/Safari (Preview: "damaged").
  globalThis.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);

  return { fileName, sniffed };
}

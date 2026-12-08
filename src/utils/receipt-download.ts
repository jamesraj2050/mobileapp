/**
 * Web receipt download helpers.
 * Browsers truncate or corrupt files when blob: object URLs are revoked
 * immediately after <a download>.click() — Preview then reports a damaged JPEG.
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

/**
 * Trigger a browser file download from raw bytes.
 * Delays revokeObjectURL so Chrome/Safari can finish writing the file.
 */
export function downloadBytesInBrowser(
  bytes: Uint8Array,
  fileNameBase: string,
  sniffed: SniffedReceipt
): void {
  const fileName = `${sanitizeDownloadBase(fileNameBase)}.${sniffed.extension}`;
  // Copy into a fresh ArrayBuffer-backed view — some browsers reject SharedArrayBuffer slices.
  const copy = Uint8Array.from(bytes);
  const blob = new Blob([copy], { type: sniffed.mimeType });
  const objectUrl = URL.createObjectURL(blob);

  // IE / legacy Edge
  const nav = globalThis.navigator as Navigator & {
    msSaveOrOpenBlob?: (blob: Blob, fileName?: string) => boolean;
  };
  if (typeof nav.msSaveOrOpenBlob === 'function') {
    nav.msSaveOrOpenBlob(blob, fileName);
    return;
  }

  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = fileName;
  link.rel = 'noopener';
  link.target = '_blank';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  // Keep the node briefly — some browsers cancel if removed in the same tick.
  globalThis.setTimeout(() => {
    link.remove();
  }, 2_000);
  // Revoking immediately truncates the download in Chrome/Safari (Preview: "damaged" JPEG).
  globalThis.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
}

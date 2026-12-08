import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';

import { isPdfMimeOrUri, normalizeReceiptMime } from '@/services/api';
import { localFileByteSize } from '@/services/receipt-body';
import {
  createObjectUrlFromIdbReceipt,
  isIdbReceiptUri,
} from '@/storage/web-receipt-store';

/** Hard limit for every receipt object stored in R2 / cloud. */
export const MAX_CLOUD_RECEIPT_BYTES = 100 * 1024;

/** Keep extract images small so Gemini responds in a few seconds. */
const MAX_EXTRACT_EDGE = 1280;
const AI_JPEG_COMPRESS = 0.7;

export class PdfNeedsImageError extends Error {
  constructor() {
    super(
      'We read this PDF with AI, but cloud storage only keeps photos under 100 KB. Please scan or photograph the PDF so it can sync.'
    );
    this.name = 'PdfNeedsImageError';
  }
}

/**
 * Higher-quality prep for Gemini extract only (not for cloud storage).
 * PDFs pass through; images become ≤1600px JPEG.
 */
export async function prepareReceiptForAi(
  uri: string,
  mimeType?: string | null
): Promise<{ uri: string; mimeType: string }> {
  const normalized = normalizeReceiptMime(mimeType, uri);
  if (isPdfMimeOrUri(normalized, uri)) {
    return { uri, mimeType: 'application/pdf' };
  }

  try {
    const saved = await manipulateAsync(
      uri,
      [{ resize: { width: MAX_EXTRACT_EDGE } }],
      { compress: AI_JPEG_COMPRESS, format: SaveFormat.JPEG }
    );
    return { uri: saved.uri, mimeType: 'image/jpeg' };
  } catch {
    return {
      uri,
      mimeType: normalized.startsWith('image/') ? normalized : 'image/jpeg',
    };
  }
}

/**
 * Compress for cloud storage: must be ≤ 100 KB JPEG.
 * Runs after AI extract on a separate copy so compression never hurts extraction.
 *
 * PDFs: not re-encoded here (no reliable PDF→image without a native/web PDF renderer).
 * Callers should catch PdfNeedsImageError and keep the form usable.
 */
export async function prepareReceiptForStorage(
  uri: string,
  mimeType?: string | null
): Promise<{ uri: string; mimeType: string }> {
  let workingUri = uri;
  let revokeTemp: (() => void) | null = null;
  let normalized = normalizeReceiptMime(mimeType, uri);

  if (isIdbReceiptUri(uri)) {
    const temp = await createObjectUrlFromIdbReceipt(uri);
    workingUri = temp.uri;
    revokeTemp = temp.revoke;
    normalized = normalizeReceiptMime(mimeType || temp.mimeType, workingUri);
  }

  try {
    if (isPdfMimeOrUri(normalized, workingUri)) {
      // Feasible conversion needs pdf.js (web) or a native PDF renderer (mobile build).
      // Do not silently upload the PDF — surface a clear next step instead.
      throw new PdfNeedsImageError();
    }

    const widths = [1200, 1000, 800, 640, 512, 420, 360];
    const qualities = [0.72, 0.58, 0.45, 0.34, 0.26, 0.2];

    let lastUri = workingUri;
    for (const width of widths) {
      for (const quality of qualities) {
        try {
          const saved = await manipulateAsync(
            workingUri,
            [{ resize: { width } }],
            { compress: quality, format: SaveFormat.JPEG }
          );
          lastUri = saved.uri;
          // Never use fetch(uri).blob() on native — that rebuilds Blob from ArrayBuffer.
          const size = await localFileByteSize(saved.uri);
          if (size > 0 && size <= MAX_CLOUD_RECEIPT_BYTES) {
            return { uri: saved.uri, mimeType: 'image/jpeg' };
          }
        } catch {
          // try next step
        }
      }
    }

    const finalSize = await localFileByteSize(lastUri).catch(() => Number.POSITIVE_INFINITY);
    if (finalSize <= MAX_CLOUD_RECEIPT_BYTES) {
      return { uri: lastUri, mimeType: 'image/jpeg' };
    }
    throw new Error(
      'Could not compress this receipt under 100 KB. Try a clearer, closer photo of the receipt.'
    );
  } finally {
    revokeTemp?.();
  }
}

import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';

import { isPdfMimeOrUri, normalizeReceiptMime } from '@/services/api';

const MAX_EXTRACT_EDGE = 1600;
const JPEG_COMPRESS = 0.72;

/**
 * Normalize a local receipt for AI extract + upload reliability.
 * - PDFs: pass through (Worker uses Files API)
 * - Images (incl. HEIC/odd gallery types): resize and re-encode as JPEG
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
      { compress: JPEG_COMPRESS, format: SaveFormat.JPEG }
    );
    return { uri: saved.uri, mimeType: 'image/jpeg' };
  } catch {
    // If manipulator fails (rare web/PDF mis-detect), send original.
    return {
      uri,
      mimeType: normalized.startsWith('image/') ? normalized : 'image/jpeg',
    };
  }
}

import { Platform } from 'react-native';

import { getWebReceipt, isIdbReceiptUri } from '@/storage/web-receipt-store';

/**
 * React Native's Blob cannot be constructed from ArrayBuffer / Uint8Array.
 * `fetch(fileUri).blob()` often does exactly that under the hood and throws:
 * "Creating blobs from 'ArrayBuffer' and 'ArrayBufferView' are not supported".
 *
 * Use this module for receipt extract/upload body handling instead.
 */

async function readWebBlob(uri: string): Promise<Blob> {
  if (isIdbReceiptUri(uri)) {
    const record = await getWebReceipt(uri);
    if (!record) throw new Error('Could not read prepared receipt');
    return record.blob;
  }
  const response = await fetch(uri);
  if (!response.ok) throw new Error('Could not read prepared receipt');
  return response.blob();
}

/** Byte size of a local file without constructing a Blob from an ArrayBuffer. */
export async function localFileByteSize(uri: string): Promise<number> {
  if (Platform.OS === 'web') {
    const blob = await readWebBlob(uri);
    return blob.size;
  }

  const FileSystem = await import('expo-file-system/legacy');
  const info = await FileSystem.getInfoAsync(uri);
  if (!info.exists) throw new Error('Could not read prepared receipt');
  if ('size' in info && typeof info.size === 'number') return info.size;
  throw new Error('Could not determine receipt file size');
}

/**
 * Copy content:// (and similar) URIs to a cache file:// path so uploadAsync works.
 * No-op for file:// and web blob:/http(s) URIs.
 */
export async function ensureUploadableFileUri(uri: string): Promise<string> {
  if (Platform.OS === 'web') return uri;
  if (uri.startsWith('file:')) return uri;

  const FileSystem = await import('expo-file-system/legacy');
  const base = FileSystem.cacheDirectory;
  if (!base) return uri;

  const dest = `${base}receipt-body-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await FileSystem.copyAsync({ from: uri, to: dest });
  return dest;
}

export type BinaryUploadResult = {
  status: number;
  bodyText: string;
};

type BinaryUploadDeps = {
  apiBaseUrl: () => string;
  loadAccessToken: () => Promise<string>;
  refreshAccessToken: () => Promise<string>;
  clearSession: () => Promise<void>;
};

/**
 * POST a local file as the raw request body (not multipart).
 * Native: expo-file-system uploadAsync BINARY_CONTENT (never touches Blob).
 * Web: fetch(uri).blob() is safe in browsers.
 */
export async function postLocalFileBinary(
  deps: BinaryUploadDeps,
  input: {
    path: string;
    fileUri: string;
    headers: Record<string, string>;
  }
): Promise<BinaryUploadResult> {
  const url = `${deps.apiBaseUrl()}${input.path}`;

  if (Platform.OS === 'web') {
    // Browser Blob is fine — only RN rejects ArrayBuffer-backed Blobs.
    const body = await readWebBlob(input.fileUri);
    const perform = (accessToken: string) =>
      fetch(url, {
        method: 'POST',
        headers: {
          ...input.headers,
          Authorization: `Bearer ${accessToken}`,
        },
        body,
      });

    let accessToken = await deps.loadAccessToken();
    let response = await perform(accessToken);
    if (response.status === 401) {
      accessToken = await deps.refreshAccessToken();
      response = await perform(accessToken);
      if (response.status === 401) await deps.clearSession();
    }
    return { status: response.status, bodyText: await response.text() };
  }

  const FileSystem = await import('expo-file-system/legacy');
  const fileUri = await ensureUploadableFileUri(input.fileUri);

  const perform = (accessToken: string) =>
    FileSystem.uploadAsync(url, fileUri, {
      httpMethod: 'POST',
      uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
      headers: {
        ...input.headers,
        Authorization: `Bearer ${accessToken}`,
      },
    });

  let accessToken = await deps.loadAccessToken();
  let result = await perform(accessToken);
  if (result.status === 401) {
    accessToken = await deps.refreshAccessToken();
    result = await perform(accessToken);
    if (result.status === 401) await deps.clearSession();
  }

  return { status: result.status, bodyText: result.body ?? '' };
}

/** Map low-level extract failures to a short, non-technical user message. */
export function sanitizeExtractErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  if (/blob|arraybuffer|arraybufferview/i.test(raw)) {
    return "We couldn't read this receipt automatically. Please fill in the details.";
  }
  if (/aborted|timeout/i.test(raw)) {
    return 'Receipt AI timed out. Check your connection and try again.';
  }
  if (/failed to fetch|network request failed/i.test(raw)) {
    return 'Cannot reach the receipt service. Check your connection and try again.';
  }
  if (raw && raw.length < 120 && !/exception|stack|native /i.test(raw)) {
    return raw;
  }
  return "We couldn't read this receipt automatically. Please fill in the details.";
}

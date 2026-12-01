export type Fetcher = typeof fetch;

export type Download = { kind: 'file'; data: Buffer; type?: string } | { kind: 'too-large'; size?: number };

export type DownloadOptions = {
  maxBytes: number;
  timeoutMs: number;
  headers?: Record<string, string>;
  fetcher?: Fetcher;
};

export const downloadCapped = async (
  url: string,
  { maxBytes, timeoutMs, headers, fetcher = fetch }: DownloadOptions,
): Promise<Download> => {
  const response = await fetcher(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok || !response.body) {
    throw new Error(`Download failed with HTTP ${response.status}: ${url}`);
  }
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > maxBytes) {
    await response.body.cancel();
    return { kind: 'too-large', size: declared };
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxBytes) {
      return { kind: 'too-large' };
    }
    chunks.push(chunk);
  }
  const type = response.headers.get('content-type')?.split(';')[0].trim() || undefined;
  return { kind: 'file', data: Buffer.concat(chunks), type };
};

export const formatBytes = (bytes: number): string => {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
};

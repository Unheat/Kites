import { afterEach, describe, expect, it, vi } from 'vitest';
import { blobToDataUrl } from './blobDataUrl';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('blobToDataUrl', () => {
  it('encodes a typed blob into a matching base64 data URL', async () => {
    const payload = new Uint8Array([72, 101, 108, 108, 111]); // "Hello"
    const blob = new Blob([payload], { type: 'image/png' });

    const dataUrl = await blobToDataUrl(blob);

    expect(dataUrl.startsWith('data:image/png;base64,')).toBe(true);
    // btoa('Hello') === 'SGVsbG8='
    expect(dataUrl.endsWith('SGVsbG8=')).toBe(true);
  });

  it.each([
    ['default fallback MIME', undefined, 'data:image/png;base64,'],
    ['custom fallback MIME', 'application/octet-stream', 'data:application/octet-stream;base64,'],
  ])('applies the %s to untyped blobs', async (_label, fallback, prefix) => {
    const untyped = new Blob([new Uint8Array([1, 2, 3])]);

    const dataUrl = await blobToDataUrl(untyped, fallback);

    expect(dataUrl.startsWith(prefix)).toBe(true);
  });

  it('keeps the blob type over a custom fallback MIME type', async () => {
    const typed = new Blob([new Uint8Array([72])], { type: 'image/webp' });

    const dataUrl = await blobToDataUrl(typed, 'application/octet-stream');

    expect(dataUrl.startsWith('data:image/webp;base64,')).toBe(true);
  });

  it('encodes an empty blob as an empty base64 payload', async () => {
    const dataUrl = await blobToDataUrl(new Blob([], { type: 'image/png' }));

    expect(dataUrl).toBe('data:image/png;base64,');
  });

  it('round-trips the original bytes through the produced data URL', async () => {
    const payload = new Uint8Array(512).map((_, index) => index % 256);
    const blob = new Blob([payload], { type: 'image/jpeg' });

    const dataUrl = await blobToDataUrl(blob);
    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    const decoded = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

    expect(Array.from(decoded)).toEqual(Array.from(payload));
  });

  it('rejects with the FileReader error when the blob cannot be read', async () => {
    vi.stubGlobal('FileReader', class {
      error: Error | null = new Error('read failed');
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL(): void {
        this.onerror?.();
      }
    });

    await expect(blobToDataUrl(new Blob(['x'], { type: 'image/png' }))).rejects.toThrow('read failed');
  });

  it('falls back to a generic error when FileReader reports no error object', async () => {
    vi.stubGlobal('FileReader', class {
      error: Error | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL(): void {
        this.onerror?.();
      }
    });

    await expect(blobToDataUrl(new Blob(['x'], { type: 'image/png' }))).rejects.toThrow('Failed to read blob as data URL');
  });
});

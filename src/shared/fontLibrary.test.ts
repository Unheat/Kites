import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FontLibraryError,
  deleteFont,
  downloadCatalogFont,
  ensureFontsRegistered,
  importFontFile,
  listLibrary,
  preloadFontFamilies,
  registerFontFace,
  sha256Hex,
} from './fontLibrary';
import { FONT_CATALOG, findCatalogEntryByFamily, type FontCatalogEntry } from './fontCatalog';

// db is stubbed: the service must persist through db.fonts.put and register in-document.
const putMock = vi.fn(async (record: unknown) => record);
const getMock = vi.fn();
const deleteMock = vi.fn();
const toArrayMock = vi.fn(async (): Promise<unknown[]> => []);
vi.mock('../db', () => ({
  db: {
    fonts: {
      put: (record: unknown) => putMock(record),
      get: (id: string) => getMock(id),
      delete: (id: string) => deleteMock(id),
      toArray: () => toArrayMock(),
    },
  },
}));

// Minimal FontFace/document harness: a face "loads" unless the bytes are the
// sentinel invalid payload, mirroring real browser rejection of corrupt files.
// A zero-length buffer stands in for corrupt/unparseable font data.
const INVALID_FONT_BYTES = new ArrayBuffer(0);
vi.stubGlobal('FontFace', class {
  family: string;
  source: ArrayBuffer;
  constructor(family: string, source: ArrayBuffer) {
    this.family = family;
    this.source = source;
  }
  load(): Promise<this> {
    if (this.source.byteLength === 0) return Promise.reject(new Error('Invalid font data'));
    return Promise.resolve(this);
  }
});
// document.fonts.load stands in for the browser's explicit face requests;
// preloadFontFamilies must call it per family because canvas text never triggers loads.
const fontAddMock = vi.fn();
const fontDeleteMock = vi.fn();
const fontLoadMock = vi.fn(async (_spec: string = '') => [] as unknown[]);
const documentStub = { fonts: { add: fontAddMock, delete: fontDeleteMock, load: fontLoadMock, ready: Promise.resolve() } };
vi.stubGlobal('document', documentStub);

const fixtureBytes = new TextEncoder().encode('kites');
// sha256("kites"), precomputed with shasum -a 256
const FIXTURE_SHA256 = '8bf991c1d3ded9ce1991eb8df42c04e1ffd4f7e744a72af9f5d6c7d5167b1305';
// sha256("") — matches the corrupt zero-length payload so the hash gate passes.
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/** @returns A catalog entry whose pinned hash matches the fixture bytes. */
function fixtureEntry(overrides: Partial<FontCatalogEntry> = {}): FontCatalogEntry {
  return { ...FONT_CATALOG[0], id: 'fixture', family: 'Fixture Font', label: 'Fixture Font', sha256: FIXTURE_SHA256, ...overrides };
}

describe('fontLibrary', () => {
  beforeEach(() => {
    putMock.mockClear();
    getMock.mockReset();
    deleteMock.mockReset();
    toArrayMock.mockReset();
    toArrayMock.mockResolvedValue([]);
    fontAddMock.mockClear();
    fontDeleteMock.mockClear();
    fontLoadMock.mockClear();
  });

  it('computes the hex SHA-256 of raw bytes', async () => {
    expect(await sha256Hex(fixtureBytes.buffer as ArrayBuffer)).toBe(FIXTURE_SHA256);
  });

  it('downloads, verifies, persists, and registers a matching catalog font', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, arrayBuffer: async () => fixtureBytes.buffer })));
    const installed = await downloadCatalogFont(fixtureEntry());
    expect(installed).toEqual({ id: 'fixture', family: 'Fixture Font', label: 'Fixture Font', source: 'catalog' });
    expect(putMock).toHaveBeenCalledTimes(1);
    expect(fontAddMock).toHaveBeenCalledTimes(1);
    expect(fontAddMock.mock.calls[0][0].family).toBe('Fixture Font');
  });

  it('refuses the install when bytes do not match the pinned hash', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, arrayBuffer: async () => new TextEncoder().encode('tampered').buffer })));
    await expect(downloadCatalogFont(fixtureEntry())).rejects.toThrow(/integrity check failed/i);
    expect(putMock).not.toHaveBeenCalled();
  });

  it('rejects when the font download network request fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down'); }));
    await expect(downloadCatalogFont(fixtureEntry({ family: 'Network Font' }))).rejects.toThrow('network down');
    expect(putMock).not.toHaveBeenCalled();
  });

  it('rejects when FontFace.load fails after a hash match', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, arrayBuffer: async () => INVALID_FONT_BYTES })));
    await expect(downloadCatalogFont(fixtureEntry({ family: 'Corrupt Font', sha256: EMPTY_SHA256 }))).rejects.toThrow(/Invalid font data/);
    expect(fontAddMock).not.toHaveBeenCalled();
  });

  it('refuses the install when the download HTTP status is not OK', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })));
    await expect(downloadCatalogFont(FONT_CATALOG[0])).rejects.toThrow(/HTTP 404/);
    expect(putMock).not.toHaveBeenCalled();
  });

  it('exposes stable codes for UI localization on every download failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })));
    await expect(downloadCatalogFont(FONT_CATALOG[0])).rejects.toMatchObject({
      name: 'FontLibraryError',
      code: 'http-error',
      status: 404,
    });

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down'); }));
    await expect(downloadCatalogFont(fixtureEntry())).rejects.toMatchObject({
      name: 'FontLibraryError',
      code: 'network-error',
    });

    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, arrayBuffer: async () => new TextEncoder().encode('tampered').buffer })));
    await expect(downloadCatalogFont(fixtureEntry())).rejects.toMatchObject({
      name: 'FontLibraryError',
      code: 'integrity-failed',
    });

    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, arrayBuffer: async () => INVALID_FONT_BYTES })));
    await expect(
      downloadCatalogFont(fixtureEntry({ family: 'Corrupt Font', sha256: EMPTY_SHA256 })),
    ).rejects.toMatchObject({
      name: 'FontLibraryError',
      code: 'invalid-font',
    });

    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, arrayBuffer: async () => fixtureBytes.buffer })));
    putMock.mockRejectedValueOnce(new Error('quota exceeded'));
    await expect(downloadCatalogFont(fixtureEntry())).rejects.toMatchObject({
      name: 'FontLibraryError',
      code: 'persist-failed',
    });
  });

  it('exposes stable codes for import failures', async () => {
    await expect(importFontFile(new File([INVALID_FONT_BYTES], 'Broken.ttf'))).rejects.toMatchObject({
      name: 'FontLibraryError',
      code: 'invalid-font',
    });

    const unreadable = {
      name: 'Broken.ttf',
      arrayBuffer: async () => { throw new Error('read failed'); },
    } as unknown as File;
    await expect(importFontFile(unreadable)).rejects.toBeInstanceOf(FontLibraryError);
    await expect(importFontFile(unreadable)).rejects.toMatchObject({ code: 'read-failed' });

    putMock.mockRejectedValueOnce(new Error('quota exceeded'));
    await expect(importFontFile(new File([fixtureBytes], 'Good.ttf'))).rejects.toMatchObject({
      name: 'FontLibraryError',
      code: 'persist-failed',
    });
  });

  it.each(['Chewy', 'Klee One'])('downloads and registers the %s catalog entry', async (family) => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, arrayBuffer: async () => fixtureBytes.buffer })));
    const entry = findCatalogEntryByFamily(family)!;
    const installed = await downloadCatalogFont({ ...entry, sha256: FIXTURE_SHA256 });
    expect(installed).toEqual({ id: entry.id, family, label: family, source: 'catalog' });
    expect(putMock).toHaveBeenCalledTimes(1);
    expect(fontAddMock.mock.calls[0][0].family).toBe(family);
  });

  describe('registerFontFace', () => {
    it('registers a family once and skips the second call', async () => {
      await registerFontFace('Idem Font', fixtureBytes.buffer as ArrayBuffer);
      await registerFontFace('Idem Font', fixtureBytes.buffer as ArrayBuffer);
      expect(fontAddMock).toHaveBeenCalledTimes(1);
      expect(fontAddMock.mock.calls[0][0].family).toBe('Idem Font');
    });
  });

  describe('importFontFile', () => {
    it('sanitizes the filename, persists the record, and registers the face', async () => {
      const file = new File([fixtureBytes], 'My Font (v2)!.ttf');
      const installed = await importFontFile(file);
      expect(installed.family).toBe('My Font _v2__');
      expect(installed.label).toBe('My Font _v2__');
      expect(installed.source).toBe('import');
      expect(installed.id).toMatch(/^import-My_Font__v2__-\d+$/);
      expect(putMock).toHaveBeenCalledTimes(1);
      expect(putMock.mock.calls[0][0]).toMatchObject({ family: 'My Font _v2__', source: 'import' });
      expect(fontAddMock).toHaveBeenCalledTimes(1);
    });

    it('falls back to Imported Font when the filename has no stem', async () => {
      const installed = await importFontFile(new File([fixtureBytes], '.woff2'));
      expect(installed.family).toBe('Imported Font');
      expect(installed.label).toBe('Imported Font');
    });

    it('rejects a file that FontFace.load cannot parse without persisting it', async () => {
      await expect(importFontFile(new File([INVALID_FONT_BYTES], 'Broken.ttf'))).rejects.toThrow(/Invalid font data/);
      expect(putMock).not.toHaveBeenCalled();
      expect(fontAddMock).not.toHaveBeenCalled();
    });
  });

  describe('deleteFont', () => {
    it('deletes the record, unregisters its FontFace, and clears the family so it can register again', async () => {
      await registerFontFace('Delete Font', fixtureBytes.buffer as ArrayBuffer);
      expect(fontAddMock).toHaveBeenCalledTimes(1);
      const firstFace = fontAddMock.mock.calls[0][0];

      getMock.mockResolvedValue({ id: 'delete-id', family: 'Delete Font' });
      await deleteFont('delete-id');
      expect(deleteMock).toHaveBeenCalledWith('delete-id');
      expect(fontDeleteMock).toHaveBeenCalledTimes(1);
      expect(fontDeleteMock).toHaveBeenCalledWith(firstFace);

      await registerFontFace('Delete Font', fixtureBytes.buffer as ArrayBuffer);
      expect(fontAddMock).toHaveBeenCalledTimes(2);
      const secondFace = fontAddMock.mock.calls[1][0];
      expect(secondFace).not.toBe(firstFace);

      getMock.mockResolvedValue({ id: 'delete-id-2', family: 'Delete Font' });
      await deleteFont('delete-id-2');
      expect(fontDeleteMock).toHaveBeenLastCalledWith(secondFace);
    });

    it('deletes a missing record without throwing or touching document.fonts', async () => {
      getMock.mockResolvedValue(undefined);
      await expect(deleteFont('missing')).resolves.toBeUndefined();
      expect(deleteMock).toHaveBeenCalledWith('missing');
      expect(fontDeleteMock).not.toHaveBeenCalled();
    });

    it('deletes a record whose face was never registered in this document', async () => {
      getMock.mockResolvedValue({ id: 'unregistered-id', family: 'Never Registered' });
      await expect(deleteFont('unregistered-id')).resolves.toBeUndefined();
      expect(deleteMock).toHaveBeenCalledWith('unregistered-id');
      expect(fontDeleteMock).not.toHaveBeenCalled();
    });
  });

  describe('ensureFontsRegistered', () => {
    it('shares one in-flight promise, logs per-face failures, and registers valid faces', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      toArrayMock.mockResolvedValue([
        { id: 'bad', family: 'Persisted Bad', label: 'Persisted Bad', source: 'import', data: INVALID_FONT_BYTES },
        { id: 'good', family: 'Persisted Good', label: 'Persisted Good', source: 'import', data: fixtureBytes.buffer },
      ]);
      const first = ensureFontsRegistered();
      const second = ensureFontsRegistered();
      expect(second).toBe(first);
      await Promise.all([first, second]);
      expect(toArrayMock).toHaveBeenCalledTimes(1);
      expect(fontAddMock).toHaveBeenCalledTimes(1);
      expect(fontAddMock.mock.calls[0][0].family).toBe('Persisted Good');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Persisted Bad'), expect.any(Error));
      warn.mockRestore();
    });
  });

  describe('listLibrary', () => {
    it('sorts installed fonts by label and filters installed families from pending', async () => {
      toArrayMock.mockResolvedValue([
        { id: 'z', family: 'Zeta', label: 'Zeta', source: 'import', data: fixtureBytes.buffer },
        { id: 'a', family: 'Alpha', label: 'Alpha', source: 'catalog', data: fixtureBytes.buffer },
        { id: 'b', family: 'Bangers', label: 'Bangers', source: 'catalog', data: fixtureBytes.buffer },
      ]);
      const { installed, pending } = await listLibrary();
      expect(installed.map((f) => f.label)).toEqual(['Alpha', 'Bangers', 'Zeta']);
      expect(installed.map((f) => f.source)).toEqual(['catalog', 'catalog', 'import']);
      expect(pending.map((entry) => entry.family)).not.toContain('Bangers');
      expect(pending).toHaveLength(FONT_CATALOG.length - 1);
    });

    it('lists the new KITE-88 entries as pending until installed', async () => {
      toArrayMock.mockResolvedValue([
        { id: 'chewy', family: 'Chewy', label: 'Chewy', source: 'catalog', data: fixtureBytes.buffer },
      ]);
      const { pending } = await listLibrary();
      const families = pending.map((entry) => entry.family);
      expect(families).toContain('Comic Relief');
      expect(families).toContain('Klee One');
      expect(families).not.toContain('Chewy');
      expect(pending.find((entry) => entry.family === 'Klee One')?.sizeBytes).toBe(8724204);
    });
  });

  describe('preloadFontFamilies', () => {
    it('requests every non-generic family in a stack, quoted, normal and bold', async () => {
      await preloadFontFamilies(['"Kites Comic", "CC Wild Words", sans-serif']);
      const requested = fontLoadMock.mock.calls.map(([spec]) => spec);
      expect(requested).toEqual([
        '16px "Kites Comic"',
        'bold 16px "Kites Comic"',
        '16px "CC Wild Words"',
        'bold 16px "CC Wild Words"',
      ]);
    });

    it('deduplicates families shared across stacks', async () => {
      await preloadFontFamilies(['"Kites Comic", "CC Wild Words"', 'WildWords, "CC Wild Words"']);
      const requested = fontLoadMock.mock.calls.map(([spec]) => String(spec));
      expect(requested).toHaveLength(6);
      expect(requested.filter((spec) => spec.includes('CC Wild Words'))).toHaveLength(2);
    });

    it('resolves when a face fails to load so the stack falls back instead of blocking', async () => {
      fontLoadMock.mockRejectedValueOnce(new Error('missing face'));
      await expect(preloadFontFamilies(['"Absent Font"'])).resolves.toBeUndefined();
    });

    it('requests nothing for generic-only or empty stacks', async () => {
      await preloadFontFamilies(['sans-serif, serif, monospace']);
      await preloadFontFamilies(['']);
      await preloadFontFamilies([]);
      expect(fontLoadMock).not.toHaveBeenCalled();
    });

    it('strips single quotes around family names', async () => {
      await preloadFontFamilies(["'Kites Comic', sans-serif"]);
      expect(fontLoadMock.mock.calls.map(([spec]) => spec)).toEqual([
        '16px "Kites Comic"',
        'bold 16px "Kites Comic"',
      ]);
    });

    it('returns early when document or document.fonts is unavailable', async () => {
      vi.stubGlobal('document', undefined);
      await expect(preloadFontFamilies(['"Kites Comic"'])).resolves.toBeUndefined();
      vi.stubGlobal('document', {});
      await expect(preloadFontFamilies(['"Kites Comic"'])).resolves.toBeUndefined();
      vi.stubGlobal('document', documentStub);
      expect(fontLoadMock).not.toHaveBeenCalled();
    });
  });
});

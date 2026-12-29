import { describe, expect, it } from 'vitest';
import { orderEnginesByCatalog, type OrderableEngine } from './engineOrdering';

describe('orderEnginesByCatalog', () => {
  it('pins defaults first, then follows catalog order regardless of install state', () => {
    const engines: OrderableEngine[] = [
      { id: 'v3-mobile', name: 'PaddleOCR v3 Mobile', isDownloaded: true },
      { id: 'v6-tiny', name: 'PaddleOCR v6 Tiny', isDownloaded: false },
      { id: 'v6-small', name: 'PaddleOCR v6 Small', isDownloaded: true },
      { id: 'v5-mobile', name: 'PaddleOCR v5 Mobile', isDownloaded: true },
      { id: 'v6-medium', name: 'PaddleOCR v6 Medium', isDownloaded: false },
    ];
    const catalog = ['v6-small', 'v6-medium', 'v6-tiny', 'v5-mobile', 'v3-mobile'];

    expect(orderEnginesByCatalog(engines, ['v6-small'], catalog).map((engine) => engine.id)).toEqual([
      'v6-small',
      'v6-medium',
      'v6-tiny',
      'v5-mobile',
      'v3-mobile',
    ]);
    expect(engines.map((engine) => engine.id)).toEqual([
      'v3-mobile',
      'v6-tiny',
      'v6-small',
      'v5-mobile',
      'v6-medium',
    ]);
  });

  it('keeps the default pinned even when the catalog lists it later', () => {
    const engines: OrderableEngine[] = [
      { id: 'b', name: 'Beta' },
      { id: 'a', name: 'Alpha' },
    ];

    expect(orderEnginesByCatalog(engines, ['b'], ['a', 'b']).map((engine) => engine.id)).toEqual(['b', 'a']);
  });

  it('places engines missing from the catalog after catalogued ones, alphabetically', () => {
    const engines: OrderableEngine[] = [
      { id: 'zeta', name: 'Zeta' },
      { id: 'alpha', name: 'Alpha' },
      { id: 'known', name: 'Known' },
    ];

    expect(orderEnginesByCatalog(engines, [], ['known']).map((engine) => engine.id)).toEqual([
      'known',
      'alpha',
      'zeta',
    ]);
  });
});

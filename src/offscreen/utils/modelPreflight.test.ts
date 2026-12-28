import { describe, expect, it } from 'vitest';
import { checkModelLoadability } from './modelPreflight';

/**
 * Builds adapter capabilities for a test case.
 *
 * @param features - GPU features the adapter reports.
 * @param bufferSize - Largest storage buffer binding the adapter allows, in bytes.
 * @returns Capability object shaped like a probed adapter.
 */
const capabilities = (features: string[], bufferSize = 1024 * 1024 * 1024) => ({
  features: new Set(features),
  maxStorageBufferBindingSize: bufferSize,
});

describe('checkModelLoadability', () => {
  it('rejects a model whose required feature the adapter lacks', () => {
    const verdict = checkModelLoadability(
      { model_id: 'Qwen3.5-0.8B-q4f16_1-MLC', required_features: ['shader-f16'] },
      capabilities([])
    );
    expect(verdict.ok).toBe(false);
    expect(verdict.ok === false && verdict.reason).toContain('shader-f16');
  });

  it('accepts the same model when the adapter has the feature', () => {
    const verdict = checkModelLoadability(
      { model_id: 'Qwen3.5-0.8B-q4f16_1-MLC', required_features: ['shader-f16'] },
      capabilities(['shader-f16'])
    );
    expect(verdict).toEqual({ ok: true });
  });

  it('rejects a model that needs a larger storage buffer than the device allows', () => {
    const verdict = checkModelLoadability(
      { model_id: 'gemma-4-E2B-it-q4f16_1-MLC', buffer_size_required_bytes: 192 * 1024 * 1024 },
      capabilities(['shader-f16'], 128 * 1024 * 1024)
    );
    expect(verdict.ok).toBe(false);
    expect(verdict.ok === false && verdict.reason).toContain('storage buffer');
  });

  it('accepts a record that asks for nothing', () => {
    expect(checkModelLoadability({ model_id: 'Qwen3-0.6B-q4f16_1-MLC' }, capabilities([]))).toEqual({ ok: true });
  });

  it('does not block when the adapter cannot report its features', () => {
    // A device that does not expose `features` is unverifiable, not incompatible: refusing it
    // would break working hardware, and the load path still raises its own error.
    expect(
      checkModelLoadability({ model_id: 'x', required_features: ['shader-f16'] }, {})
    ).toEqual({ ok: true });
  });

  it('accepts a model whose buffer requirement exactly equals the device limit', () => {
    const limit = 128 * 1024 * 1024;
    expect(checkModelLoadability(
      { model_id: 'm', buffer_size_required_bytes: limit },
      capabilities([], limit)
    )).toEqual({ ok: true });
    expect(checkModelLoadability(
      { model_id: 'm', buffer_size_required_bytes: limit + 1 },
      capabilities([], limit)
    ).ok).toBe(false);
  });

  it('accepts a buffer requirement when the adapter cannot report its limit', () => {
    expect(checkModelLoadability(
      { model_id: 'm', buffer_size_required_bytes: 192 * 1024 * 1024 },
      { features: new Set() }
    )).toEqual({ ok: true });
    expect(checkModelLoadability(
      { model_id: 'm', buffer_size_required_bytes: 192 * 1024 * 1024 },
      {}
    )).toEqual({ ok: true });
  });

  it('lists every missing feature in the rejection reason', () => {
    const verdict = checkModelLoadability(
      { model_id: 'm', required_features: ['shader-f16', 'subgroups'] },
      capabilities([])
    );
    expect(verdict.ok).toBe(false);
    expect(verdict.ok === false && verdict.reason).toContain('shader-f16, subgroups');
  });

  it('names the model or falls back to "the model" in rejection reasons', () => {
    const featureVerdict = checkModelLoadability({ required_features: ['shader-f16'] }, capabilities([]));
    expect(featureVerdict.ok === false && featureVerdict.reason).toContain('which the model requires');
    const bufferVerdict = checkModelLoadability(
      { buffer_size_required_bytes: 192 * 1024 * 1024 },
      capabilities([], 128 * 1024 * 1024)
    );
    expect(bufferVerdict.ok === false && bufferVerdict.reason).toContain('but the model needs');
  });

  it('accepts an empty required_features array', () => {
    expect(checkModelLoadability({ model_id: 'm', required_features: [] }, capabilities([])))
      .toEqual({ ok: true });
  });

  it('rounds needed MB up and limit MB down in the rejection reason', () => {
    const needed = 192 * 1024 * 1024 + 1;
    const limit = 128 * 1024 * 1024 + (1024 * 1024 - 1);
    const verdict = checkModelLoadability(
      { model_id: 'm', buffer_size_required_bytes: needed },
      capabilities([], limit)
    );
    expect(verdict.ok).toBe(false);
    expect(verdict.ok === false && verdict.reason).toContain('128 MB');
    expect(verdict.ok === false && verdict.reason).toContain('193 MB');
  });
});

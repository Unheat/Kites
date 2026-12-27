/**
 * translationEngines.ts
 *
 * Canonical translation engine kinds and their feature capabilities.
 * Platform-independent: no Chrome or DOM dependencies.
 */

import type { CustomApiConfig } from './types';

/** Canonical translation engine kinds and their feature capabilities. */
export const TRANSLATION_ENGINE_CAPABILITIES: readonly {
  /** Stable engine kind identifier. */
  id: 'custom-api' | 'webllm' | 'cloudflare-translate' | 'gg-translate';
  /** User-facing engine family label. */
  label: string;
  /** Whether the engine may receive story context (Custom API only, per-API opt-in). */
  supportsStoryContext: boolean;
  /** Whether the engine accepts glossary entries. */
  supportsGlossary: boolean;
  /** Whether the engine accepts a custom prompt. */
  supportsCustomPrompt: boolean;
}[] = [
  { id: 'custom-api', label: 'Custom API (BYOK)', supportsStoryContext: true, supportsGlossary: true, supportsCustomPrompt: true },
  { id: 'webllm', label: 'WebLLM (local)', supportsStoryContext: false, supportsGlossary: true, supportsCustomPrompt: true },
  { id: 'cloudflare-translate', label: 'Cloud Shared Pool', supportsStoryContext: false, supportsGlossary: true, supportsCustomPrompt: true },
  { id: 'gg-translate', label: 'Google Translate', supportsStoryContext: false, supportsGlossary: false, supportsCustomPrompt: false },
] as const;

/** Invariant id union for the translation engine capability catalog. */
export type TranslationEngineKindId = (typeof TRANSLATION_ENGINE_CAPABILITIES)[number]['id'];

/** Capability record for one translation engine kind. */
export type TranslationEngineCapability = (typeof TRANSLATION_ENGINE_CAPABILITIES)[number];

/** Minimal registry shape needed to classify a local WebLLM model id. */
export interface TranslationEngineRegistryEntry {
  /** Engine family recorded in the bundled model registry. */
  engine?: string;
}

/**
 * Resolves the canonical engine kind for a configured engine id.
 *
 * @param engineId - Active or fallback engine identifier.
 * @param customApis - Saved custom API configurations.
 * @param registryEntry - Optional bundled model registry record.
 * @returns Canonical engine kind, or undefined when the id is unknown.
 */
export function resolveTranslationEngineKind(
  engineId: string,
  customApis: readonly Pick<CustomApiConfig, 'id'>[] | undefined,
  registryEntry?: TranslationEngineRegistryEntry,
): TranslationEngineKindId | undefined {
  if (!engineId) return undefined;
  if (customApis?.some((api) => api.id === engineId)) return 'custom-api';
  if (engineId === 'gg-translate') return 'gg-translate';
  if (engineId === 'cloudflare-translate') return 'cloudflare-translate';
  if (registryEntry?.engine === 'webllm' || engineId.endsWith('-MLC')) return 'webllm';
  return undefined;
}

/**
 * Returns the capability record for a canonical engine kind.
 *
 * @param kind - Canonical engine kind.
 * @returns The matching capability record.
 */
export function getTranslationEngineCapability(kind: TranslationEngineKindId): TranslationEngineCapability {
  switch (kind) {
    case 'custom-api':
      return TRANSLATION_ENGINE_CAPABILITIES[0];
    case 'webllm':
      return TRANSLATION_ENGINE_CAPABILITIES[1];
    case 'cloudflare-translate':
      return TRANSLATION_ENGINE_CAPABILITIES[2];
    case 'gg-translate':
      return TRANSLATION_ENGINE_CAPABILITIES[3];
    default: {
      const unreachable: never = kind;
      throw new Error(`Unknown translation engine kind: ${String(unreachable)}`);
    }
  }
}

/**
 * Checks whether an engine may receive story context for a request.
 *
 * Only Custom API supports story context, and only when that specific saved API has
 * `storyContextEnabled === true`. WebLLM, Google Translate, and the Cloudflare shared pool are
 * always excluded.
 *
 * @param engineId - Engine identifier to check.
 * @param customApis - Saved custom API configurations.
 * @param registryEntry - Optional bundled model registry record.
 * @returns True when the engine supports story context and has opted in.
 */
export function engineSupportsStoryContext(
  engineId: string,
  customApis: readonly CustomApiConfig[] | undefined,
  registryEntry?: TranslationEngineRegistryEntry,
): boolean {
  const kind = resolveTranslationEngineKind(engineId, customApis, registryEntry);
  if (!kind) return false;
  const capability = getTranslationEngineCapability(kind);
  if (!capability.supportsStoryContext) return false;
  if (kind === 'custom-api') {
    return customApis?.find((api) => api.id === engineId)?.storyContextEnabled === true;
  }
  return true;
}

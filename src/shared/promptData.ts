/*
 * promptData.ts
 *
 * Shared serialization helpers for untrusted prompt data blocks (glossary, story context).
 * Platform-independent: no Chrome or DOM dependencies.
 */

/**
 * Escapes serialized JSON for embedding inside a prompt data block.
 *
 * Replaces `<`, `>`, `&`, U+2028, and U+2029 with JSON unicode escapes so the data cannot close a
 * tag-like delimiter or inject a line separator while remaining valid JSON.
 *
 * @param json - Serialized JSON string to escape.
 * @returns Escaped JSON text safe to place inside a prompt block.
 */
export function escapeJsonForPrompt(json: string): string {
  return json
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

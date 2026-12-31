/**
 * SSE wire encoding for the Worker's OpenAI-compatible streaming response.
 *
 * The extension's pool client and any OpenAI-compatible SSE reader consume these events:
 * `data: {"object":"chat.completion.chunk",...}` deltas, a final chunk carrying
 * `finish_reason` plus `usage` when available, then `data: [DONE]`. A mid-stream failure closes
 * the response with an `event: error` SSE event instead of `[DONE]`.
 */

import type { OpenAIChatUsage } from '../types';

/** Stable identifiers shared by every chunk of one streamed completion. */
export interface SseStreamIdentity {
  id: string;
  created: number;
  model: string;
}

/**
 * Encodes one OpenAI-compatible content or reasoning delta event.
 *
 * @param identity - Completion id, created timestamp and model name.
 * @param delta - Delta fields (`content` and/or `reasoning_content`).
 * @returns Raw SSE frame text.
 */
export function encodeSseDelta(
  identity: SseStreamIdentity,
  delta: { content?: string; reasoning_content?: string }
): string {
  return `data: ${JSON.stringify({
    id: identity.id,
    object: 'chat.completion.chunk',
    created: identity.created,
    model: identity.model,
    choices: [{ index: 0, delta, finish_reason: null }],
  })}\n\n`;
}

/**
 * Encodes the final chunk (finish_reason plus optional usage) followed by `[DONE]`.
 *
 * @param identity - Completion id, created timestamp and model name.
 * @param finishReason - Normalized finish reason.
 * @param usage - Provider usage totals, when reported.
 * @returns Raw SSE frame text for the final chunk and stream terminator.
 */
export function encodeSseFinal(
  identity: SseStreamIdentity,
  finishReason: string,
  usage?: OpenAIChatUsage
): string {
  const chunk: Record<string, unknown> = {
    id: identity.id,
    object: 'chat.completion.chunk',
    created: identity.created,
    model: identity.model,
    choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
  };
  if (usage) chunk.usage = usage;
  return `data: ${JSON.stringify(chunk)}\n\n` + 'data: [DONE]\n\n';
}

/**
 * Encodes a mid-stream error event and closes the stream.
 *
 * @param code - Machine-readable error code.
 * @param message - Client-safe message without provider text.
 * @returns Raw SSE error event frame.
 */
export function encodeSseError(code: string, message: string): string {
  return `event: error\ndata: ${JSON.stringify({
    error: { message, type: 'provider_error', code },
  })}\n\n`;
}

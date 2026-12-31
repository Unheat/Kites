/**
 * Shared HTTP status helpers for upstream adapters.
 *
 * Keeps Retry-After parsing and non-2xx failure classification in one place so the legacy
 * non-streaming path, the streamed waterfall and the provider-health probe agree.
 */

import { classifyUpstreamError, type UpstreamErrorClass } from '../routing/errorTaxonomy';
import { readUpstreamErrorBody } from './responseBody';

/** HTTP statuses providers use to reject a streaming request itself. */
export const STREAM_REJECTION_STATUSES: ReadonlySet<number> = new Set([400, 404, 422, 501]);

/**
 * Reports whether an upstream HTTP status means "this provider rejected streaming".
 *
 * @param status - Upstream HTTP status code.
 * @returns True for 400, 404, 422 and 501.
 */
export function isStreamRejectionStatus(status: number): boolean {
  return STREAM_REJECTION_STATUSES.has(status);
}

/**
 * Parses HTTP Retry-After header supporting both delta-seconds (e.g. "120")
 * and RFC 2822 / RFC 7231 HTTP-date formats.
 *
 * @param header - Raw header string from HTTP response.
 * @returns Cooldown duration in integer seconds, or undefined if absent/unparseable.
 */
export function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!trimmed) return undefined;

  const seconds = parseInt(trimmed, 10);
  if (!isNaN(seconds) && /^\d+$/.test(trimmed)) {
    return seconds > 0 ? seconds : undefined;
  }

  const dateParsed = Date.parse(trimmed);
  if (!isNaN(dateParsed)) {
    const diffSec = Math.ceil((dateParsed - Date.now()) / 1000);
    return diffSec > 0 ? diffSec : undefined;
  }

  return undefined;
}

/** Classified non-2xx upstream failure, shared by streaming and non-streaming adapters. */
export interface UpstreamHttpFailure {
  statusCode: number;
  error: string;
  errorClass: UpstreamErrorClass;
  retryAfterSeconds?: number;
  /** True when the status is one providers use to reject streaming itself. */
  isStreamRejected?: boolean;
}

/**
 * Classifies a non-2xx upstream response without retaining provider prose.
 *
 * @param response - Non-OK upstream response.
 * @param label - Provider label used in the generic error text.
 * @returns Classified failure with bounded Retry-After hint and streaming-rejection flag.
 */
export async function classifyHttpFailure(
  response: Response,
  label: string
): Promise<UpstreamHttpFailure> {
  const retryAfter = parseRetryAfter(response.headers.get('Retry-After'));
  const classification = classifyUpstreamError(await readUpstreamErrorBody(response));
  return {
    statusCode: response.status,
    error: `${label} returned HTTP status ${response.status}`,
    errorClass: classification.errorClass,
    retryAfterSeconds: retryAfter ?? classification.retryAfterSeconds,
    ...(isStreamRejectionStatus(response.status) ? { isStreamRejected: true } : {}),
  };
}

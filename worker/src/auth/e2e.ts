/**
 * Staging-Only E2E Machine Credential Verifier
 *
 * Provides a headless bearer credential for CI smoke tests against the staging Worker only.
 * Registration is environment-gated in AuthManager: production never resolves this verifier,
 * so the same token is a 401 there. The configured secret is compared in constant time and
 * never logged; the returned identity is stable so the HMAC user hash and quota bucket do not
 * drift between smoke runs.
 */

import { Env } from '../types';
import { IAuthProviderVerifier, VerifiedIdentity } from './types';

/** Canonical provider id for the staging machine credential. */
export const E2E_AUTH_PROVIDER = 'e2e';

/** Stable subject so every smoke run shares one quota bucket. */
export const E2E_AUTH_SUBJECT = 'e2e-smoke';

/**
 * Reports whether the staging-only machine credential is configured for this environment.
 *
 * @param env - Worker environment bindings.
 * @returns True only when ENVIRONMENT is `staging` and E2E_BEARER_TOKEN is a non-empty string.
 */
export function isE2eAuthEnabled(env: Env): boolean {
  return (
    env.ENVIRONMENT === 'staging' &&
    typeof env.E2E_BEARER_TOKEN === 'string' &&
    env.E2E_BEARER_TOKEN.trim() !== ''
  );
}

/**
 * Compares two strings in constant time by digesting both to fixed-length SHA-256 output first,
 * so neither input length nor the first differing byte leaks through comparison timing.
 *
 * @param provided - Token supplied by the caller.
 * @param expected - Configured secret token.
 * @returns True when both strings are identical.
 */
async function constantTimeEqual(provided: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [providedDigest, expectedDigest] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  const a = new Uint8Array(providedDigest);
  const b = new Uint8Array(expectedDigest);
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/**
 * Verifier for the staging-only machine bearer token.
 *
 * `canHandle` claims any non-empty token; the verifier is registered after Google so
 * Google-shaped tokens still dispatch to their own verifier, and `verify` fails closed outside
 * staging or when the secret is unset.
 */
export class E2eBearerVerifier implements IAuthProviderVerifier {
  readonly provider = E2E_AUTH_PROVIDER;

  /**
   * Claims a token for this verifier. Only consulted when the verifier is active for the env.
   *
   * @param token - Raw bearer token.
   * @returns True when the token is a non-empty string.
   */
  canHandle(token: string): boolean {
    return typeof token === 'string' && token.trim() !== '';
  }

  /**
   * Verifies the configured staging e2e token and returns its stable machine identity.
   *
   * @param token - Raw bearer token from the Authorization header.
   * @param env - Worker environment bindings holding ENVIRONMENT and E2E_BEARER_TOKEN.
   * @returns Stable identity with provider `e2e` and subject `e2e-smoke`.
   * @throws Error when not in staging, when the secret is unset, or when the token mismatches.
   */
  async verify(token: string, env: Env): Promise<VerifiedIdentity> {
    if (!isE2eAuthEnabled(env)) {
      throw new Error('E2E authentication is not enabled in this environment');
    }
    const expected = (env.E2E_BEARER_TOKEN as string).trim();
    const matches = await constantTimeEqual(token.trim(), expected);
    if (!matches) {
      throw new Error('Invalid E2E bearer token');
    }
    return { sub: E2E_AUTH_SUBJECT, provider: E2E_AUTH_PROVIDER };
  }
}

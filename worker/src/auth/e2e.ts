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
import { constantTimeTokenMatches } from '../security/token-match';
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
    const matches = await constantTimeTokenMatches(token.trim(), expected);
    if (!matches) {
      throw new Error('Invalid E2E bearer token');
    }
    return { sub: E2E_AUTH_SUBJECT, provider: E2E_AUTH_PROVIDER };
  }
}

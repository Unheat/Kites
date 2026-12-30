/**
 * AuthManager - Registry and Dispatcher for Authentication Strategies
 *
 * Follows Open/Closed Principle: easily register new providers (Apple, GitHub)
 * without touching router/DO logic.
 */

import { Env } from '../types';
import { IAuthProviderVerifier, VerifiedIdentity } from './types';
import { GoogleAuthVerifier } from './google';
import { E2eBearerVerifier, isE2eAuthEnabled } from './e2e';

interface ConditionalVerifier {
  isEnabled: (env: Env) => boolean;
  verifier: IAuthProviderVerifier;
}

export class AuthManager {
  private verifiers: IAuthProviderVerifier[] = [];
  private conditionalVerifiers: ConditionalVerifier[] = [];

  /**
   * Register a new authentication provider verifier strategy.
   * Enables chaining during instance configuration.
   *
   * @param verifier - The auth provider verifier implementation to register.
   * @returns This AuthManager instance for method chaining.
   */
  register(verifier: IAuthProviderVerifier): this {
    this.verifiers.push(verifier);
    return this;
  }

  /**
   * Register a verifier that is active only for environments matching the predicate.
   * Production and unset environments never resolve verifiers whose predicate is false.
   *
   * @param isEnabled - Predicate evaluated against the current env on each verification.
   * @param verifier - Auth provider verifier implementation to register conditionally.
   * @returns This AuthManager instance for method chaining.
   */
  registerWhen(isEnabled: (env: Env) => boolean, verifier: IAuthProviderVerifier): this {
    this.conditionalVerifiers.push({ isEnabled, verifier });
    return this;
  }

  /**
   * Resolve the active verifier chain for one environment.
   *
   * @param env - Worker environment bindings.
   * @returns Always-on verifiers followed by conditional verifiers enabled for this env.
   */
  private resolveVerifiers(env: Env): IAuthProviderVerifier[] {
    const active = this.conditionalVerifiers
      .filter((entry) => entry.isEnabled(env))
      .map((entry) => entry.verifier);
    return active.length === 0 ? this.verifiers : [...this.verifiers, ...active];
  }

  /**
   * Verify an authentication token by dispatching to the first registered verifier
   * that claims to handle it.
   *
   * @param token - The raw bearer token from the Authorization header.
   * @param env - Worker environment bindings for provider-specific configuration.
   * @returns The verified user identity from the matching provider.
   * @throws Error if token is missing, or no registered verifier can handle the token.
   */
  async verifyToken(token: string, env: Env): Promise<VerifiedIdentity> {
    if (!token || typeof token !== 'string' || token.trim() === '') {
      throw new Error('Missing or empty authentication token');
    }

    const trimmed = token.trim();
    const verifier = this.resolveVerifiers(env).find((v) => v.canHandle(trimmed));
    if (!verifier) {
      throw new Error('Unsupported authentication provider or malformed token');
    }
    return await verifier.verify(trimmed, env);
  }
}

// Pre-configured singleton instance. The e2e machine credential is active only in staging with
// a non-empty secret; production resolves only the Google verifier.
export const authManager = new AuthManager()
  .register(new GoogleAuthVerifier())
  .registerWhen(isE2eAuthEnabled, new E2eBearerVerifier());

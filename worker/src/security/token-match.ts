/**
 * Constant-time comparison for shared Worker tokens.
 *
 * Digests both inputs before comparing so the work does not depend on the token length or on
 * where the submitted value first diverges from the configured secret.
 */

const textEncoder = new TextEncoder();

/**
 * Compare a submitted token against a configured secret in constant time.
 *
 * @param provided - Token supplied by the caller.
 * @param expected - Configured secret from the Worker environment.
 * @returns True only when both non-empty tokens are identical.
 */
export async function constantTimeTokenMatches(provided: string, expected: string): Promise<boolean> {
  if (!provided || !expected) return false;

  const [providedDigest, expectedDigest] = await Promise.all([
    crypto.subtle.digest('SHA-256', textEncoder.encode(provided)),
    crypto.subtle.digest('SHA-256', textEncoder.encode(expected)),
  ]);
  const a = new Uint8Array(providedDigest);
  const b = new Uint8Array(expectedDigest);

  let diff = 0;
  for (let index = 0; index < a.length; index += 1) {
    diff |= a[index] ^ b[index];
  }
  return diff === 0;
}

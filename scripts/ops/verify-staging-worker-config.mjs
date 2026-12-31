/**
 * Verifies that `worker/wrangler.jsonc` still targets the staging Worker before CI deploys it.
 *
 * The Worker Staging E2E workflow runs on same-repo pull requests with the repository's Cloudflare
 * credentials. Wrangler reads the PR checkout's config, so a PR that edits `env.staging.name` or
 * `env.staging.routes` could retarget the deploy at the production Worker. This guard fails the
 * deploy unless the staging target is explicitly the staging Worker, has no routes, and keeps
 * `ENVIRONMENT: staging`.
 *
 * Usage: node scripts/ops/verify-staging-worker-config.mjs [wrangler.jsonc path]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Expected staging deploy target; production is never a valid value here. */
export const EXPECTED_STAGING_TARGET = {
  name: 'kites-translate-pool-staging',
  routes: [],
  environment: 'staging',
};

/**
 * Parses JSONC (comments and trailing commas) without touching string contents.
 *
 * @param {string} source - Raw JSONC text.
 * @returns {unknown} Parsed JSON value.
 */
export function parseJsonc(source) {
  let cleaned = '';
  let inString = false;
  let escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    const next = source[index + 1];
    if (inString) {
      cleaned += character;
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') {
      inString = true;
      cleaned += character;
      continue;
    }
    if (character === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') index += 1;
      cleaned += '\n';
      continue;
    }
    if (character === '/' && next === '*') {
      index += 2;
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) index += 1;
      index += 1;
      continue;
    }
    if (character === ',') {
      let look = index + 1;
      while (look < source.length) {
        if (/\s/.test(source[look])) {
          look += 1;
          continue;
        }
        if (source[look] === '/' && source[look + 1] === '/') {
          while (look < source.length && source[look] !== '\n') look += 1;
          continue;
        }
        if (source[look] === '/' && source[look + 1] === '*') {
          look += 2;
          while (look < source.length && !(source[look] === '*' && source[look + 1] === '/')) look += 1;
          look += 2;
          continue;
        }
        break;
      }
      if (source[look] === '}' || source[look] === ']') continue;
    }
    cleaned += character;
  }
  return JSON.parse(cleaned);
}

/**
 * Lists every reason the staging deploy target is not the expected staging Worker.
 *
 * @param {unknown} config - Parsed `wrangler.jsonc` object.
 * @returns {string[]} Violations; empty when the deploy target is safe.
 */
export function stagingConfigViolations(config) {
  const violations = [];
  const staging = config && typeof config === 'object' ? config.env?.staging : undefined;
  if (!staging || typeof staging !== 'object') {
    return ['env.staging is missing; refusing to deploy without an explicit staging target'];
  }
  if (staging.name !== EXPECTED_STAGING_TARGET.name) {
    violations.push(
      `env.staging.name must be "${EXPECTED_STAGING_TARGET.name}" (got ${JSON.stringify(staging.name)})`
    );
  }
  if (!Array.isArray(staging.routes) || staging.routes.length !== 0) {
    violations.push(
      `env.staging.routes must be an empty array so staging cannot bind production routes (got ${JSON.stringify(staging.routes)})`
    );
  }
  if (staging.vars?.ENVIRONMENT !== EXPECTED_STAGING_TARGET.environment) {
    violations.push(
      `env.staging.vars.ENVIRONMENT must be "${EXPECTED_STAGING_TARGET.environment}" (got ${JSON.stringify(staging.vars?.ENVIRONMENT)})`
    );
  }
  return violations;
}

/**
 * Reads and verifies a wrangler config file.
 *
 * @param {string} configPath - Path to `wrangler.jsonc`.
 * @returns {{ violations: string[], config: any }} Verification result.
 */
export function verifyStagingConfigFile(configPath) {
  const config = parseJsonc(fs.readFileSync(configPath, 'utf8'));
  return { violations: stagingConfigViolations(config), config };
}

/**
 * CLI entry point.
 *
 * @returns {void}
 */
function main() {
  const configPath = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.join(REPO_ROOT, 'worker', 'wrangler.jsonc');
  let result;
  try {
    result = verifyStagingConfigFile(configPath);
  } catch (error) {
    console.error(
      `staging deploy config unreadable: ${configPath}: ${error instanceof Error ? error.message : String(error)}`
    );
    process.exitCode = 1;
    return;
  }
  if (result.violations.length > 0) {
    console.error(`staging deploy config rejected (${configPath}):`);
    for (const violation of result.violations) console.error(`  - ${violation}`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `staging deploy config verified: ${EXPECTED_STAGING_TARGET.name} ` +
    `(routes: none, ENVIRONMENT: ${EXPECTED_STAGING_TARGET.environment})`
  );
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main();
}

import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

interface VerifyConfigModule {
  EXPECTED_STAGING_TARGET: { name: string; routes: unknown[]; environment: string };
  parseJsonc: (source: string) => any;
  stagingConfigViolations: (config: unknown) => string[];
  verifyStagingConfigFile: (configPath: string) => { violations: string[]; config: any };
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const scriptPath = path.join(repoRoot, 'scripts/ops/verify-staging-worker-config.mjs');
const wranglerPath = path.join(repoRoot, 'worker/wrangler.jsonc');
const workflowPath = path.join(repoRoot, '.github/workflows/worker-e2e.yml');
const script = (await import(/* @vite-ignore */ pathToFileURL(scriptPath).href)) as VerifyConfigModule;

describe('Worker Staging E2E workflow hardening', () => {
  it('accepts the committed worker/wrangler.jsonc staging target', () => {
    const result = script.verifyStagingConfigFile(wranglerPath);
    expect(result.violations).toEqual([]);
    expect(result.config.env.staging.name).toBe('kites-translate-pool-staging');
  });

  it('rejects a staging config retargeted at production', () => {
    const base = script.verifyStagingConfigFile(wranglerPath).config;

    const renamed = structuredClone(base);
    renamed.env.staging.name = 'kites-translate-pool';
    expect(script.stagingConfigViolations(renamed).join('\n')).toContain('env.staging.name');

    const routed = structuredClone(base);
    routed.env.staging.routes = [{ pattern: 'api.12094852.xyz', custom_domain: true }];
    expect(script.stagingConfigViolations(routed).join('\n')).toContain('env.staging.routes');

    const inheritedRoutes = structuredClone(base);
    delete inheritedRoutes.env.staging.routes;
    expect(script.stagingConfigViolations(inheritedRoutes).join('\n')).toContain('env.staging.routes');

    const productionVars = structuredClone(base);
    productionVars.env.staging.vars.ENVIRONMENT = 'production';
    expect(script.stagingConfigViolations(productionVars).join('\n')).toContain('env.staging.vars.ENVIRONMENT');

    const missingStaging = structuredClone(base);
    delete missingStaging.env;
    expect(script.stagingConfigViolations(missingStaging).join('\n')).toContain('env.staging is missing');
  });

  it('parses JSONC comments and trailing commas without breaking URLs in strings', () => {
    const parsed = script.parseJsonc(`{
      // line comment
      "url": "https://api.12094852.xyz/health", /* block comment */
      "routes": [{ "pattern": "api.12094852.xyz", "custom_domain": true, },],
    }`);
    expect(parsed.url).toBe('https://api.12094852.xyz/health');
    expect(parsed.routes).toEqual([{ pattern: 'api.12094852.xyz', custom_domain: true }]);
  });

  it('exits non-zero when the CLI is pointed at a retargeted config', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'kites-staging-config-'));
    try {
      const base = script.verifyStagingConfigFile(wranglerPath).config;
      const retargeted = structuredClone(base);
      retargeted.env.staging.name = 'kites-translate-pool';
      const configPath = path.join(dir, 'wrangler.jsonc');
      writeFileSync(configPath, JSON.stringify(retargeted));

      const failed = spawnSync(process.execPath, [scriptPath, configPath], { cwd: repoRoot, encoding: 'utf8' });
      expect(failed.status).toBe(1);
      expect(failed.stderr).toContain('staging deploy config rejected');
      expect(failed.stderr).toContain('env.staging.name');

      const passed = spawnSync(process.execPath, [scriptPath, wranglerPath], { cwd: repoRoot, encoding: 'utf8' });
      expect(passed.status).toBe(0);
      expect(passed.stdout).toContain('staging deploy config verified: kites-translate-pool-staging');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('verifies the staging target before deploying and scopes Cloudflare credentials to the deploy step', () => {
    const workflow = readFileSync(workflowPath, 'utf8');

    const jobHeader = workflow.slice(workflow.indexOf('jobs:'), workflow.indexOf('steps:'));
    expect(jobHeader).not.toContain('CLOUDFLARE_API_TOKEN');
    expect(jobHeader).not.toContain('CLOUDFLARE_ACCOUNT_ID');

    const verifyIndex = workflow.indexOf('node scripts/ops/verify-staging-worker-config.mjs');
    const deployIndex = workflow.indexOf('- name: Deploy Worker to Staging');
    expect(verifyIndex).toBeGreaterThan(-1);
    expect(deployIndex).toBeGreaterThan(verifyIndex);

    const detectBlock = workflow.slice(
      workflow.indexOf('- name: Detect Cloudflare Credentials'),
      workflow.indexOf('- name: Deploy Worker to Staging')
    );
    expect(detectBlock).toContain('has_token=${{ secrets.CLOUDFLARE_API_TOKEN != \'\' }}');

    const deployBlock = workflow.slice(deployIndex, workflow.indexOf('- name: Wait for Staging Deploy Propagation'));
    expect(deployBlock).toContain("if: steps.cloudflare.outputs.has_token == 'true'");
    expect(deployBlock).toContain('CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}');
    expect(deployBlock).toContain('CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}');
    expect(deployBlock).toContain('npx wrangler deploy --env staging');

    expect(workflow.match(/CLOUDFLARE_API_TOKEN/g) ?? []).toHaveLength(3);
    expect(workflow.match(/CLOUDFLARE_ACCOUNT_ID/g) ?? []).toHaveLength(2);
  });

  it('runs on shared translation contract changes for pull requests and main pushes', () => {
    const workflow = readFileSync(workflowPath, 'utf8');
    expect(workflow.match(/- 'src\/shared\/translation\/\*\*'/g) ?? []).toHaveLength(2);
    expect(workflow.match(/- 'scripts\/ops\/verify-staging-worker-config\.mjs'/g) ?? []).toHaveLength(2);
  });
});

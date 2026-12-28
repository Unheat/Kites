import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Reads the shipped manifest from the repository root.
 *
 * @returns Parsed manifest object.
 */
const readManifest = (): {
  default_locale?: string;
  name?: string;
  description?: string;
  commands?: Record<string, { description?: string }>;
} => JSON.parse(readFileSync(join(process.cwd(), 'manifest.json'), 'utf8'));

describe('extension manifest', () => {
  it('localizes the extension name, description and command descriptions through _locales', () => {
    const manifest = readManifest();
    expect(manifest.default_locale).toBe('en');
    expect(manifest.name).toBe('__MSG_ext_name__');
    expect(manifest.description).toBe('__MSG_ext_description__');
    const commands = Object.values(manifest.commands ?? {});
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) {
      expect(command.description).toMatch(/^__MSG_[A-Za-z0-9_]+__$/);
    }
  });
});

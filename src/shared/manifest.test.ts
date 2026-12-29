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
  permissions?: string[];
  action?: { default_popup?: string };
  side_panel?: { default_path?: string };
  commands?: Record<string, { description?: string }>;
} => JSON.parse(readFileSync(join(process.cwd(), 'manifest.json'), 'utf8'));

describe('extension manifest', () => {
  it('keeps unlimited storage, the side panel document, and the popup entry', () => {
    const manifest = readManifest();
    expect(manifest.permissions).toEqual(expect.arrayContaining(['unlimitedStorage', 'sidePanel']));
    expect(manifest.side_panel?.default_path).toBe('sidepanel.html');
    expect(manifest.action?.default_popup).toBe('popup.html');
  });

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

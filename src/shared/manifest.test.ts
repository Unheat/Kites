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
  it('asks for unlimited storage, so WebLLM weights are not evictable', () => {
    // WebLLM keeps multi-GB weights in the extension origin's CacheStorage. Without this
    // permission the whole origin is quota-managed, and eviction is whole-origin rather than
    // per-file, so losing it takes the Studio project data with it.
    expect(readManifest().permissions).toContain('unlimitedStorage');
  });

  it('registers the side panel document while keeping the popup as the toolbar entry', () => {
    const manifest = readManifest();
    expect(manifest.permissions).toContain('sidePanel');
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

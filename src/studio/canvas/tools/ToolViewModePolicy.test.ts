import { describe, expect, it } from 'vitest';
import { ToolViewModePolicy } from './ToolViewModePolicy';
import type { StudioTool } from '../../types';

describe('ToolViewModePolicy', () => {
  it.each([
    ['ocr', true, true, true],
    ['inpaint', true, true, true],
    ['color', true, true, true],
    ['erase', false, true, true],
    ['paint', false, true, true],
    ['select', false, false, true],
    ['text', false, false, true],
    ['warp', false, false, true],
    ['image', false, false, true],
  ] as Array<[StudioTool, boolean, boolean, boolean]>)(
    'allows the %s tool only in its permitted view modes',
    (tool, original, inpainted, translated) => {
      expect(ToolViewModePolicy.isToolAllowed(tool, 'original')).toBe(original);
      expect(ToolViewModePolicy.isToolAllowed(tool, 'inpainted')).toBe(inpainted);
      expect(ToolViewModePolicy.isToolAllowed(tool, 'translated')).toBe(translated);
    },
  );

  it('rejects unknown tools', () => {
    expect(ToolViewModePolicy.isToolAllowed('unknown' as StudioTool, 'translated')).toBe(false);
  });

  it('specifies text furniture visibility strictly in translated mode', () => {
    expect(ToolViewModePolicy.shouldShowTextFurniture('original')).toBe(false);
    expect(ToolViewModePolicy.shouldShowTextFurniture('inpainted')).toBe(false);
    expect(ToolViewModePolicy.shouldShowTextFurniture('translated')).toBe(true);
  });
});

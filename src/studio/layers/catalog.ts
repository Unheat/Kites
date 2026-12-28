import type { BlendMode } from 'ag-psd';

/**
 * Canonical catalog of Studio layer kinds. UI lists, validators and factories derive
 * their choices from this array so a new kind cannot be added in one place only.
 */
export const LAYER_KINDS = [
  {
    id: 'background',
    label: 'Original Scan',
    defaultName: 'Original Scan',
    defaultVisible: true,
    defaultLocked: true,
    defaultOpacity: 1,
    defaultBlendMode: 'normal',
    deletable: false,
  },
  {
    id: 'raster',
    label: 'Clean Plate',
    defaultName: 'Cleaned Background',
    defaultVisible: true,
    defaultLocked: false,
    defaultOpacity: 1,
    defaultBlendMode: 'normal',
    deletable: false,
  },
  {
    id: 'image',
    label: 'Image',
    defaultName: 'Sticker',
    defaultVisible: true,
    defaultLocked: false,
    defaultOpacity: 1,
    defaultBlendMode: 'normal',
    deletable: true,
  },
  {
    id: 'text',
    label: 'Text',
    defaultName: 'Text',
    defaultVisible: true,
    defaultLocked: false,
    defaultOpacity: 1,
    defaultBlendMode: 'normal',
    deletable: true,
  },
] as const;

/** Layer kind identifier derived from the canonical catalog. */
export type LayerKind = (typeof LAYER_KINDS)[number]['id'];

/** Shape of one layer kind catalog entry. */
export type LayerKindDefinition = (typeof LAYER_KINDS)[number];

/** Lookup table for layer kind defaults and capabilities. */
export const LAYER_KIND_BY_ID = Object.fromEntries(
  LAYER_KINDS.map((kind) => [kind.id, kind])
) as Record<LayerKind, LayerKindDefinition>;

/**
 * Checks whether an untrusted value is a known layer kind.
 *
 * @param value - Candidate value from persisted or external data.
 * @returns True when the value names a catalog layer kind.
 */
export function isLayerKind(value: unknown): value is LayerKind {
  return typeof value === 'string' && LAYER_KINDS.some((kind) => kind.id === value);
}

/**
 * Canonical blend-mode catalog mapping each layer blend mode to its Canvas 2D
 * composite operation and Photoshop PSD blend-mode name.
 */
export const LAYER_BLEND_MODES = [
  { id: 'normal', label: 'Normal', canvasComposite: 'source-over', psdBlendMode: 'normal' },
  { id: 'multiply', label: 'Multiply', canvasComposite: 'multiply', psdBlendMode: 'multiply' },
  { id: 'screen', label: 'Screen', canvasComposite: 'screen', psdBlendMode: 'screen' },
  { id: 'overlay', label: 'Overlay', canvasComposite: 'overlay', psdBlendMode: 'overlay' },
  { id: 'darken', label: 'Darken', canvasComposite: 'darken', psdBlendMode: 'darken' },
  { id: 'lighten', label: 'Lighten', canvasComposite: 'lighten', psdBlendMode: 'lighten' },
  { id: 'color-dodge', label: 'Color Dodge', canvasComposite: 'color-dodge', psdBlendMode: 'color dodge' },
  { id: 'color-burn', label: 'Color Burn', canvasComposite: 'color-burn', psdBlendMode: 'color burn' },
  { id: 'hard-light', label: 'Hard Light', canvasComposite: 'hard-light', psdBlendMode: 'hard light' },
  { id: 'soft-light', label: 'Soft Light', canvasComposite: 'soft-light', psdBlendMode: 'soft light' },
  { id: 'difference', label: 'Difference', canvasComposite: 'difference', psdBlendMode: 'difference' },
  { id: 'exclusion', label: 'Exclusion', canvasComposite: 'exclusion', psdBlendMode: 'exclusion' },
  { id: 'hue', label: 'Hue', canvasComposite: 'hue', psdBlendMode: 'hue' },
  { id: 'saturation', label: 'Saturation', canvasComposite: 'saturation', psdBlendMode: 'saturation' },
  { id: 'color', label: 'Color', canvasComposite: 'color', psdBlendMode: 'color' },
  { id: 'luminosity', label: 'Luminosity', canvasComposite: 'luminosity', psdBlendMode: 'luminosity' },
] as const satisfies readonly {
  id: string;
  label: string;
  canvasComposite: GlobalCompositeOperation;
  psdBlendMode: BlendMode;
}[];

/** Layer blend mode identifier derived from the canonical catalog. */
export type LayerBlendMode = (typeof LAYER_BLEND_MODES)[number]['id'];

/** Shape of one blend-mode catalog entry. */
export type LayerBlendModeDefinition = (typeof LAYER_BLEND_MODES)[number];

/** Lookup table for blend-mode canvas and PSD mappings. */
export const LAYER_BLEND_MODE_BY_ID = Object.fromEntries(
  LAYER_BLEND_MODES.map((mode) => [mode.id, mode])
) as Record<LayerBlendMode, LayerBlendModeDefinition>;

/**
 * Checks whether an untrusted value is a known layer blend mode.
 *
 * @param value - Candidate value from persisted or external data.
 * @returns True when the value names a catalog blend mode.
 */
export function isLayerBlendMode(value: unknown): value is LayerBlendMode {
  return typeof value === 'string' && LAYER_BLEND_MODES.some((mode) => mode.id === value);
}

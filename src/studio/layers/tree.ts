import { t } from '../../shared/i18n';
import type { ImageLayer, TextObject } from '../types';
import {
  LAYER_KIND_BY_ID,
  isLayerBlendMode,
  isLayerKind,
  type LayerBlendMode,
  type LayerKind,
} from './catalog';
import type { LayerNode, LayerSceneRefs, PageLayerTree, PersistedImageLayer } from './types';

/** Stable id of the original-scan background layer. */
export const BACKGROUND_LAYER_ID = 'layer:background';

/** Stable id of the clean-plate raster layer. */
export const RASTER_LAYER_ID = 'layer:raster';

/** Minimum permitted layer opacity. */
export const MIN_LAYER_OPACITY = 0;

/** Maximum permitted layer opacity. */
export const MAX_LAYER_OPACITY = 1;

/** Default layer opacity when none is declared. */
export const DEFAULT_LAYER_OPACITY = 1;

let fallbackIdCounter = 0;

/**
 * Builds the stable layer id that references a text object.
 *
 * @param refId - TextObject id (persisted TextBlock id as a string, or a generated bubble id).
 * @returns Layer node id for the text layer.
 */
export function textLayerId(refId: string): string {
  return `layer:text:${refId}`;
}

/**
 * Builds the stable layer id that references an image layer.
 *
 * @param refId - ImageLayer id.
 * @returns Layer node id for the image layer.
 */
export function imageLayerId(refId: string): string {
  return `layer:image:${refId}`;
}

/**
 * Clamps a layer opacity to the inclusive 0..1 range, falling back to 1 for non-finite input.
 *
 * @param value - Candidate opacity.
 * @returns Clamped opacity.
 */
export function clampLayerOpacity(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_LAYER_OPACITY;
  return Math.min(MAX_LAYER_OPACITY, Math.max(MIN_LAYER_OPACITY, value));
}

function nextLayerId(kind: LayerKind): string {
  fallbackIdCounter += 1;
  return `layer:${kind}:${Date.now().toString(36)}:${fallbackIdCounter}`;
}

/**
 * Creates a layer node populated from the kind catalog defaults and optional overrides.
 *
 * @param kind - Layer kind from the canonical catalog.
 * @param overrides - Partial node fields overriding catalog defaults.
 * @returns New layer node.
 */
export function createLayerNode(kind: LayerKind, overrides: Partial<LayerNode> = {}): LayerNode {
  const definition = LAYER_KIND_BY_ID[kind];
  const node: LayerNode = {
    id: overrides.id ?? nextLayerId(kind),
    kind,
    name: overrides.name?.trim() || t(`studio.layers.defaultNames.${kind}`, { defaultValue: definition.defaultName }),
    visible: overrides.visible ?? definition.defaultVisible,
    locked: overrides.locked ?? definition.defaultLocked,
    opacity: clampLayerOpacity(overrides.opacity ?? definition.defaultOpacity),
    blendMode:
      overrides.blendMode && isLayerBlendMode(overrides.blendMode)
        ? overrides.blendMode
        : definition.defaultBlendMode,
  };
  if (overrides.refId !== undefined) node.refId = overrides.refId;
  if (overrides.image !== undefined) node.image = overrides.image;
  return node;
}

/**
 * Creates a text layer node referencing a live text object.
 *
 * @param obj - Runtime text object.
 * @param index - Zero-based position used for the fallback layer name.
 * @returns New text layer node.
 */
export function createTextLayerNode(obj: TextObject, index = 0): LayerNode {
  const name = obj.text?.trim().slice(0, 24) || t('studio.layers.defaultNames.textIndexed', { index: index + 1 });
  return createLayerNode('text', {
    id: textLayerId(obj.id),
    refId: obj.id,
    name,
    visible: obj.isVisible !== false,
    locked: obj.isLocked === true,
    opacity: obj.opacity ?? DEFAULT_LAYER_OPACITY,
  });
}

/**
 * Creates an image layer node referencing a runtime sticker layer and carrying its
 * persisted geometry and bytes.
 *
 * @param layer - Runtime image layer.
 * @param index - Zero-based position used for the fallback layer name.
 * @returns New image layer node.
 */
export function createImageLayerNode(layer: ImageLayer, index = 0): LayerNode {
  const image: PersistedImageLayer = {
    x: layer.x,
    y: layer.y,
    width: layer.width,
    height: layer.height,
    rotation: layer.rotation,
    flipH: layer.flipH,
    flipV: layer.flipV,
  };
  if (layer.blob) image.blob = layer.blob;
  return createLayerNode('image', {
    id: imageLayerId(layer.id),
    refId: layer.id,
    name: layer.name?.trim() || t('studio.layers.defaultNames.imageIndexed', { index: index + 1 }),
    visible: layer.isVisible !== false,
    locked: layer.isLocked === true,
    opacity: layer.opacity ?? DEFAULT_LAYER_OPACITY,
    image,
  });
}

/**
 * Builds the default layer tree for a page: background (locked) -> raster ->
 * image layers (stickers) -> text layers.
 *
 * @param scene - Optional live scene objects to include as image/text layers.
 * @returns Bottom-first layer tree.
 */
export function createDefaultLayerTree(scene: Partial<LayerSceneRefs> = {}): PageLayerTree {
  const layers: LayerNode[] = [
    createLayerNode('background', { id: BACKGROUND_LAYER_ID }),
    createLayerNode('raster', { id: RASTER_LAYER_ID }),
  ];
  (scene.imageLayers ?? []).forEach((layer, index) => layers.push(createImageLayerNode(layer, index)));
  (scene.textObjects ?? []).forEach((obj, index) => layers.push(createTextLayerNode(obj, index)));
  return { version: 1, layers };
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * Checks whether an untrusted value is a Blob, including cross-realm Blobs whose
 * prototype differs from the current global `Blob` after structured cloning.
 *
 * @param value - Candidate value.
 * @returns True when the value exposes the Blob byte interface.
 */
export function isBlobLike(value: unknown): value is Blob {
  if (!value || typeof value !== 'object') return false;
  if (typeof Blob !== 'undefined' && value instanceof Blob) return true;
  const candidate = value as { size?: unknown; type?: unknown; arrayBuffer?: unknown; slice?: unknown };
  return (
    typeof candidate.size === 'number' &&
    typeof candidate.type === 'string' &&
    typeof candidate.arrayBuffer === 'function' &&
    typeof candidate.slice === 'function'
  );
}

function normalizeImagePayload(raw: Partial<PersistedImageLayer>): PersistedImageLayer {
  const image: PersistedImageLayer = {
    x: finiteNumber(raw.x, 0),
    y: finiteNumber(raw.y, 0),
    width: Math.max(1, finiteNumber(raw.width, 1)),
    height: Math.max(1, finiteNumber(raw.height, 1)),
    rotation: finiteNumber(raw.rotation, 0),
    flipH: raw.flipH === true,
    flipV: raw.flipV === true,
  };
  if (isBlobLike(raw.blob)) image.blob = raw.blob;
  return image;
}

/**
 * Validates and normalizes an untrusted persisted layer tree at the storage boundary:
 * drops invalid kinds and duplicate ids, clamps opacity, restores catalog defaults and
 * guarantees the background and raster base layers exist.
 *
 * @param tree - Persisted or partially formed tree.
 * @returns Normalized bottom-first layer tree.
 */
export function normalizeLayerTree(tree: PageLayerTree | null | undefined): PageLayerTree {
  const rawLayers = Array.isArray(tree?.layers) ? tree.layers : [];
  const seen = new Set<string>();
  const layers: LayerNode[] = [];

  for (const raw of rawLayers) {
    if (!raw || typeof raw !== 'object' || !isLayerKind(raw.kind)) continue;
    const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id : nextLayerId(raw.kind);
    if (seen.has(id)) continue;
    seen.add(id);
    const definition = LAYER_KIND_BY_ID[raw.kind];
    const node: LayerNode = {
      id,
      kind: raw.kind,
      name: typeof raw.name === 'string' && raw.name.trim()
        ? raw.name.trim()
        : t(`studio.layers.defaultNames.${raw.kind}`, { defaultValue: definition.defaultName }),
      visible: typeof raw.visible === 'boolean' ? raw.visible : definition.defaultVisible,
      locked: typeof raw.locked === 'boolean' ? raw.locked : definition.defaultLocked,
      opacity: clampLayerOpacity(typeof raw.opacity === 'number' ? raw.opacity : definition.defaultOpacity),
      blendMode: isLayerBlendMode(raw.blendMode) ? raw.blendMode : definition.defaultBlendMode,
    };
    if (typeof raw.refId === 'string' && raw.refId) node.refId = raw.refId;
    if (raw.image && typeof raw.image === 'object') {
      node.image = normalizeImagePayload(raw.image);
    }
    layers.push(node);
  }

  if (!layers.some((layer) => layer.kind === 'background')) {
    layers.unshift(createLayerNode('background', { id: BACKGROUND_LAYER_ID }));
  }
  if (!layers.some((layer) => layer.kind === 'raster')) {
    const backgroundIndex = layers.findIndex((layer) => layer.kind === 'background');
    layers.splice(backgroundIndex + 1, 0, createLayerNode('raster', { id: RASTER_LAYER_ID }));
  }

  return { version: 1, layers };
}

/**
 * Finds one layer node by id.
 *
 * @param tree - Layer tree to search.
 * @param id - Layer node id.
 * @returns Matching node, or undefined.
 */
export function findLayer(tree: PageLayerTree, id: string): LayerNode | undefined {
  return tree.layers.find((layer) => layer.id === id);
}

/**
 * Inserts a layer node at a bottom-first index.
 *
 * @param tree - Source tree.
 * @param node - Node to insert.
 * @param index - Target bottom-first index; defaults to the top of the stack.
 * @returns New tree with the node inserted.
 */
export function addLayer(tree: PageLayerTree, node: LayerNode, index: number = tree.layers.length): PageLayerTree {
  const clamped = Math.max(0, Math.min(tree.layers.length, index));
  const layers = [...tree.layers];
  layers.splice(clamped, 0, node);
  return { ...tree, layers };
}

/**
 * Removes a layer node by id.
 *
 * @param tree - Source tree.
 * @param id - Layer node id to remove.
 * @returns New tree without the node, or the same tree when absent.
 */
export function removeLayer(tree: PageLayerTree, id: string): PageLayerTree {
  if (!tree.layers.some((layer) => layer.id === id)) return tree;
  return { ...tree, layers: tree.layers.filter((layer) => layer.id !== id) };
}

/**
 * Moves a layer to an absolute bottom-first index.
 *
 * @param tree - Source tree.
 * @param id - Layer node id to move.
 * @param toIndex - Target bottom-first index (clamped to the stack bounds).
 * @returns New tree with the layer moved, or the same tree when unchanged.
 */
export function moveLayer(tree: PageLayerTree, id: string, toIndex: number): PageLayerTree {
  const from = tree.layers.findIndex((layer) => layer.id === id);
  if (from < 0) return tree;
  const clamped = Math.max(0, Math.min(tree.layers.length - 1, toIndex));
  if (from === clamped) return tree;
  const layers = [...tree.layers];
  const [moved] = layers.splice(from, 1);
  layers.splice(clamped, 0, moved);
  return { ...tree, layers };
}

/**
 * Reorders a dragged layer to the target layer's bottom-first position.
 *
 * @param tree - Source tree.
 * @param draggedId - Layer node id being dragged.
 * @param targetId - Layer node id whose slot the dragged layer takes.
 * @returns New tree with the layer reordered.
 */
export function reorderLayer(tree: PageLayerTree, draggedId: string, targetId: string): PageLayerTree {
  const from = tree.layers.findIndex((layer) => layer.id === draggedId);
  const to = tree.layers.findIndex((layer) => layer.id === targetId);
  if (from < 0 || to < 0 || from === to) return tree;
  return moveLayer(tree, draggedId, to);
}

function updateLayer(
  tree: PageLayerTree,
  id: string,
  updater: (node: LayerNode) => LayerNode
): PageLayerTree {
  let changed = false;
  const layers = tree.layers.map((layer) => {
    if (layer.id !== id) return layer;
    const next = updater(layer);
    if (next !== layer) changed = true;
    return next;
  });
  return changed ? { ...tree, layers } : tree;
}

/**
 * Sets one layer's visibility flag.
 *
 * @param tree - Source tree.
 * @param id - Layer node id.
 * @param visible - New visibility.
 * @returns Updated tree.
 */
export function setLayerVisible(tree: PageLayerTree, id: string, visible: boolean): PageLayerTree {
  return updateLayer(tree, id, (node) => (node.visible === visible ? node : { ...node, visible }));
}

/**
 * Sets one layer's lock flag.
 *
 * @param tree - Source tree.
 * @param id - Layer node id.
 * @param locked - New lock state.
 * @returns Updated tree.
 */
export function setLayerLocked(tree: PageLayerTree, id: string, locked: boolean): PageLayerTree {
  return updateLayer(tree, id, (node) => (node.locked === locked ? node : { ...node, locked }));
}

/**
 * Sets one layer's opacity, clamped to 0..1.
 *
 * @param tree - Source tree.
 * @param id - Layer node id.
 * @param opacity - New opacity.
 * @returns Updated tree.
 */
export function setLayerOpacity(tree: PageLayerTree, id: string, opacity: number): PageLayerTree {
  const clamped = clampLayerOpacity(opacity);
  return updateLayer(tree, id, (node) => (node.opacity === clamped ? node : { ...node, opacity: clamped }));
}

/**
 * Sets one layer's blend mode.
 *
 * @param tree - Source tree.
 * @param id - Layer node id.
 * @param blendMode - Blend mode from the canonical catalog.
 * @returns Updated tree, or the same tree for an unknown blend mode.
 */
export function setLayerBlendMode(tree: PageLayerTree, id: string, blendMode: LayerBlendMode): PageLayerTree {
  if (!isLayerBlendMode(blendMode)) return tree;
  return updateLayer(tree, id, (node) => (node.blendMode === blendMode ? node : { ...node, blendMode }));
}

/**
 * Renames one layer; blank names fall back to the kind's catalog default name.
 *
 * @param tree - Source tree.
 * @param id - Layer node id.
 * @param name - New layer name.
 * @returns Updated tree.
 */
export function renameLayer(tree: PageLayerTree, id: string, name: string): PageLayerTree {
  const trimmed = name.trim();
  return updateLayer(tree, id, (node) => {
    const nextName = trimmed || t(`studio.layers.defaultNames.${node.kind}`, {
      defaultValue: LAYER_KIND_BY_ID[node.kind].defaultName,
    });
    return node.name === nextName ? node : { ...node, name: nextName };
  });
}

/**
 * Returns the layer nodes in topmost-first order for the Layers panel.
 *
 * @param tree - Bottom-first layer tree.
 * @returns Reversed copy of the layer list.
 */
export function layersTopmostFirst(tree: PageLayerTree): LayerNode[] {
  return [...tree.layers].reverse();
}

import type { ImageLayer, TextObject } from '../types';
import {
  DEFAULT_LAYER_OPACITY,
  clampLayerOpacity,
  createImageLayerNode,
  createTextLayerNode,
  normalizeLayerTree,
} from './tree';
import type { LayerNode, LayerSceneRefs, PageLayerTree, PersistedImageLayer } from './types';

function syncImageNode(node: LayerNode, layer: ImageLayer): LayerNode {
  const image: PersistedImageLayer = {
    x: layer.x,
    y: layer.y,
    width: layer.width,
    height: layer.height,
    rotation: layer.rotation,
    flipH: layer.flipH,
    flipV: layer.flipV,
  };
  const blob = layer.blob ?? node.image?.blob;
  if (blob) image.blob = blob;
  return { ...node, image };
}

/**
 * Reconciles a persisted layer tree with the live scene: keeps nodes whose text/image
 * reference still exists (preserving order, names and layer properties), drops stale
 * nodes, updates image geometry from runtime layers, and appends new image/text nodes
 * at the top of the stack.
 *
 * @param tree - Persisted or in-memory layer tree.
 * @param scene - Live text objects and image layers.
 * @returns Reconciled bottom-first layer tree.
 */
export function reconcileLayerTree(tree: PageLayerTree, scene: LayerSceneRefs): PageLayerTree {
  const normalized = normalizeLayerTree(tree);
  const textById = new Map(scene.textObjects.map((obj) => [obj.id, obj]));
  const imageById = new Map(scene.imageLayers.map((layer) => [layer.id, layer]));
  const usedText = new Set<string>();
  const usedImage = new Set<string>();
  const layers: LayerNode[] = [];

  for (const node of normalized.layers) {
    if (node.kind === 'text') {
      const refId = node.refId;
      if (!refId || !textById.has(refId) || usedText.has(refId)) continue;
      usedText.add(refId);
      layers.push(node);
    } else if (node.kind === 'image') {
      const refId = node.refId;
      const layer = refId ? imageById.get(refId) : undefined;
      if (!refId || !layer || usedImage.has(refId)) continue;
      usedImage.add(refId);
      layers.push(syncImageNode(node, layer));
    } else {
      layers.push(node);
    }
  }

  scene.imageLayers.forEach((layer, index) => {
    if (usedImage.has(layer.id)) return;
    usedImage.add(layer.id);
    layers.push(createImageLayerNode(layer, index));
  });
  scene.textObjects.forEach((obj, index) => {
    if (usedText.has(obj.id)) return;
    usedText.add(obj.id);
    layers.push(createTextLayerNode(obj, index));
  });

  return { ...normalized, layers };
}

function syncTextObjectProps(obj: TextObject, node: LayerNode): TextObject {
  const visibleMatches = node.visible ? obj.isVisible !== false : obj.isVisible === false;
  const lockedMatches = node.locked ? obj.isLocked === true : obj.isLocked !== true;
  const opacityMatches =
    node.opacity === 1
      ? obj.opacity === undefined || obj.opacity === 1
      : obj.opacity === node.opacity;
  if (visibleMatches && lockedMatches && opacityMatches) return obj;
  return { ...obj, isVisible: node.visible, isLocked: node.locked, opacity: node.opacity };
}

function syncImageLayerProps(layer: ImageLayer, node: LayerNode): ImageLayer {
  const visibleMatches = node.visible ? layer.isVisible !== false : layer.isVisible === false;
  const lockedMatches = node.locked ? layer.isLocked === true : layer.isLocked !== true;
  if (visibleMatches && lockedMatches && layer.opacity === node.opacity) return layer;
  return { ...layer, isVisible: node.visible, isLocked: node.locked, opacity: node.opacity };
}

/**
 * Mirrors runtime layer properties (visibility, lock, opacity) onto matching tree
 * nodes. Used before reconciling restored undo/redo snapshots so stale tree
 * properties do not overwrite the restored runtime state.
 *
 * @param tree - Layer tree to update.
 * @param scene - Runtime text objects and image layers carrying authoritative properties.
 * @returns Tree with matching node properties synced from the runtime scene.
 */
export function syncLayerTreeFromScene(tree: PageLayerTree, scene: LayerSceneRefs): PageLayerTree {
  const textById = new Map(scene.textObjects.map((obj) => [obj.id, obj]));
  const imageById = new Map(scene.imageLayers.map((layer) => [layer.id, layer]));
  let changed = false;
  const layers = tree.layers.map((node) => {
    if (node.kind === 'text' && node.refId) {
      const obj = textById.get(node.refId);
      if (!obj) return node;
      const visible = obj.isVisible !== false;
      const locked = obj.isLocked === true;
      const opacity = clampLayerOpacity(obj.opacity ?? DEFAULT_LAYER_OPACITY);
      if (node.visible === visible && node.locked === locked && node.opacity === opacity) return node;
      changed = true;
      return { ...node, visible, locked, opacity };
    }
    if (node.kind === 'image' && node.refId) {
      const layer = imageById.get(node.refId);
      if (!layer) return node;
      const visible = layer.isVisible !== false;
      const locked = layer.isLocked === true;
      const opacity = clampLayerOpacity(layer.opacity ?? DEFAULT_LAYER_OPACITY);
      if (node.visible === visible && node.locked === locked && node.opacity === opacity) return node;
      changed = true;
      return { ...node, visible, locked, opacity };
    }
    return node;
  });
  return changed ? { ...tree, layers } : tree;
}

/**
 * Mirrors tree-level properties (visibility, lock, opacity) and tree order back onto
 * the runtime text objects and image layers. Objects whose properties already match
 * keep their identity so unrelated renders do not reset editor state.
 *
 * @param tree - Layer tree whose properties are authoritative.
 * @param scene - Live text objects and image layers.
 * @returns Runtime scene arrays ordered and updated to match the tree.
 */
export function applyLayerTreeToScene(tree: PageLayerTree, scene: LayerSceneRefs): LayerSceneRefs {
  const reconciled = reconcileLayerTree(tree, scene);
  const textById = new Map(scene.textObjects.map((obj) => [obj.id, obj]));
  const imageById = new Map(scene.imageLayers.map((layer) => [layer.id, layer]));
  const textObjects: TextObject[] = [];
  const imageLayers: ImageLayer[] = [];

  for (const node of reconciled.layers) {
    if (node.kind === 'text' && node.refId) {
      const obj = textById.get(node.refId);
      if (obj) textObjects.push(syncTextObjectProps(obj, node));
    } else if (node.kind === 'image' && node.refId) {
      const layer = imageById.get(node.refId);
      if (layer) imageLayers.push(syncImageLayerProps(layer, node));
    }
  }

  return { textObjects, imageLayers };
}

/**
 * Maps the current canvas selection (text or image) to its layer node id.
 *
 * @param tree - Layer tree to search.
 * @param selection - Current canvas selection ids.
 * @returns Matching layer node id, or null when the selection has no layer.
 */
export function resolveSelectedLayerId(
  tree: PageLayerTree,
  selection: { selectedTextId: string | null; selectedImageLayerId: string | null }
): string | null {
  if (selection.selectedTextId) {
    return (
      tree.layers.find((layer) => layer.kind === 'text' && layer.refId === selection.selectedTextId)?.id ?? null
    );
  }
  if (selection.selectedImageLayerId) {
    return (
      tree.layers.find((layer) => layer.kind === 'image' && layer.refId === selection.selectedImageLayerId)?.id ??
      null
    );
  }
  return null;
}

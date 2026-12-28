import type { ImageLayer, TextObject } from '../types';
import type { LayerBlendMode, LayerKind } from './catalog';

export type { LayerBlendMode, LayerKind } from './catalog';

/**
 * Persisted sticker payload stored on an image layer node. Geometry mirrors the
 * runtime `ImageLayer`; `blob` carries the original bytes so stickers survive reload.
 */
export interface PersistedImageLayer {
  /** Original sticker image bytes, when available. */
  blob?: Blob;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  flipH: boolean;
  flipV: boolean;
}

/**
 * One node in a page's layer tree. The tree is authoritative for layer-level
 * properties (visibility, lock, opacity, blend mode, name, order); runtime
 * `TextObject`/`ImageLayer` records remain authoritative for content and geometry.
 */
export interface LayerNode {
  id: string;
  kind: LayerKind;
  name: string;
  visible: boolean;
  locked: boolean;
  /** Layer opacity in the inclusive range 0..1. */
  opacity: number;
  blendMode: LayerBlendMode;
  /** TextObject id for text layers or ImageLayer id for image layers. */
  refId?: string;
  /** Persisted sticker geometry and bytes for image layers. */
  image?: PersistedImageLayer;
}

/**
 * Persisted per-page layer tree. `layers` is ordered bottom-first, matching
 * Photoshop's layer stack and the order used by the shared renderer.
 */
export interface PageLayerTree {
  version: 1;
  layers: LayerNode[];
}

/** Live scene objects referenced by a layer tree. */
export interface LayerSceneRefs {
  textObjects: TextObject[];
  imageLayers: ImageLayer[];
}

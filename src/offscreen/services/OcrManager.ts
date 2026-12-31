import type { IOcrEngine, OcrResult, PreparedPageLine } from '../engines/ocr/BaseOcrEngine';
import { PaddleOcrEngine } from '../engines/ocr/PaddleOcrEngine';
import { resolveOcrTier } from '../engines/ocr/ocrRegistry';
import type { Point2D } from '../../shared/utils/geometry';
import { Quadrilateral, Graph, calculateBoundingBox, computeMinAreaRect, polygonArea, quadrilateralCanMergeRegion, splitTextRegion, calculateBoxTiltDegrees } from '../../shared/utils/geometry';
import { clusterLinesIntoUtterances } from '../utils/utteranceSplitter';
import { findBogusContainerIndices } from '../../shared/utils/regionOwnership';
import { defaultArtworkClassifier } from '../../shared/sfx/SoundEffectClassifier';
import { FREE_TEXT_BUCKET } from './PageBubbleOwnership';
import type { ArtworkKind, IArtworkClassifier, OcrBlockDescriptor } from '../../shared/sfx/ArtworkClassifier';
import { DEFAULT_SFX_POLICY, isPreservedArtwork, resolveSfxPolicyStrategy, type SfxPolicyId } from '../../shared/sfx/sfxPolicy';
import {
  isScanlatorWatermark,
  isThoughtBubbleTailOrnament,
  isStandaloneDigitOrOrnamentNoise,
  isStandaloneDigitOrParticleNoise,
  cleanStrayOcrArtifacts,
  isOnomatopoeiaOrShout,
  isNonLatinSource,
  hasNativeScriptForLang,
  isNativeDialogueLine,
  stripTrailingWatermarkDebris,
  isStandaloneNoiseStroke,
} from '../../shared/utils/textCleaning';

/** Fewer blocks than this cannot establish a body-text baseline, so size rules stay disabled. */
const MIN_BLOCKS_FOR_BASELINE = 3;

/** Rotation angle at which a recognized line stops looking like reading text and starts looking like artwork. */
const HIGH_TILT_ANGLE_DEG = 12.0;

/** Confidence floor for a generic high-tilt line before it is treated as an artifact. */
const HIGH_TILT_SCORE_FLOOR = 0.60;

/** Confidence floor for low-confidence noise that sits near a dominant, high-confidence line. */
const NEIGHBORHOOD_SUPPRESSION_SCORE_FLOOR = 0.60;

/**
 * Confidence floor for a line that carries multi-character native dialogue.
 *
 * Well below the artifact floors: real dialogue stays dialogue even when the scan is skewed or the
 * recognizer is unsure. Only scores this low are indistinguishable from screentone or fold texture.
 */
const NATIVE_DIALOGUE_SCORE_FLOOR = 0.20;


/**
 * Share of a proximity component that must agree on one owner before the whole component adopts it.
 *
 * Ownership is resolved per line, so a sentence whose columns straddle a balloon edge can land in
 * two buckets and be rendered as two separate translations. Two thirds keeps a multi-column
 * utterance together (2 of 3 lines confirming) while still splitting a 1:1 weld, where a single
 * misread stroke column would otherwise drag the dialogue out of its balloon again.
 */
const OWNERSHIP_COMPONENT_MAJORITY = 2 / 3;

/**
 * Relaxed merge limits for two side-by-side columns that share one balloon.
 *
 * Donor merging requires aligned column edges; staggered columns of one sentence never align, so the
 * owner is used as the stronger evidence with its own size and gap bounds.
 */
const SHARED_OWNER_FONT_RATIO = 3;
const SHARED_OWNER_ASPECT_TOL = 2;
const SHARED_OWNER_MIN_Y_OVERLAP = 0.5;
const SHARED_OWNER_MAX_GAP_CHARS = 4;

/** Minimum height for a box to count as a vertical text column rather than a stray stroke. */
const VERTICAL_COLUMN_MIN_HEIGHT_PX = 100;

/** Aspect ratio floor separating a vertical column from a squat or landscape box. */
const VERTICAL_COLUMN_MIN_ASPECT = 1.25;

/**
 * Whether a text box has the shape of a vertical text column (manga CJK reading order).
 *
 * Vertical columns are tall and narrow, and their recognition confidence is low by nature — a
 * skewed column can decode to unrecognizable debris such as "Wn". When the recognizer itself
 * fails, shape is the only evidence left that the crop holds text and not artwork, so the noise
 * floors consult this instead of the recognized characters.
 *
 * @param box - Axis-aligned bounding box of the recognized line.
 * @returns True when the box is tall enough and narrow enough to be a vertical column.
 */
function isVerticalTextColumn(box: { width: number; height: number }): boolean {
  return box.height >= VERTICAL_COLUMN_MIN_HEIGHT_PX
    && box.height > box.width * VERTICAL_COLUMN_MIN_ASPECT;
}

/**
 * 1:1 Cotrans is_valuable_char check (generic2.py).
 * Checks if a character is not punctuation, whitespace, digit, or control character.
 */
export function isValuableChar(ch: string): boolean {
  if (!ch) return false;
  if (/[\s\d]/.test(ch)) return false;
  if (/[\u0000-\u001F\u007F-\u009F]/.test(ch)) return false;
  if (/\p{P}/u.test(ch) || /[!"#$%&'()*+,-./:;<=>?@[\]^_`{|}~]/.test(ch)) return false;
  return true;
}

/**
 * 1:1 Cotrans is_valuable_text check (generic2.py).
 * Returns true if text contains at least one valuable character.
 */
export function isValuableText(text: string): boolean {
  if (!text) return false;
  for (const ch of text) {
    if (isValuableChar(ch)) return true;
  }
  return false;
}

/**
 * Determines whether speech bubbles on a page should be ordered Right-to-Left (Japanese manga, traditional Chinese vertical manhua)
 * or Left-to-Right (Western comics, webtoons, horizontal manhua/manhwa).
 * Ported 1:1 from Cotrans `sort_regions(regions, right_to_left=True/False)` in textblock.py:423.
 *
 * @param sourceLang - Source language code if provided (e.g. 'ja', 'zh', 'en', 'vi', 'ko').
 * @param mergedDirections - Majority directions of the merged bubbles ('h' | 'v').
 * @param mergedTexts - Text contents of the merged speech bubbles.
 * @returns True for RTL reading order (manga / vertical manhua), false for LTR reading order (western comics/webtoons).
 */
export function isRightToLeftReadingOrder(
  sourceLang?: string,
  mergedDirections?: ('h' | 'v')[],
  mergedTexts?: string[]
): boolean {
  if (sourceLang && sourceLang.trim().toLowerCase() !== 'auto') {
    const lang = sourceLang.trim().toLowerCase();
    if (lang.startsWith('ja') || lang === 'jpn') {
      return true;
    }
    // Explicit RTL writing systems (Arabic, Hebrew, Persian, Urdu)
    if (['ar', 'ara', 'he', 'heb', 'fa', 'pes', 'ur', 'urd'].includes(lang)) {
      return true;
    }
    // Chinese (Simplified or Traditional):
    // Traditional manhua / Taiwanese & Hong Kong comics formatted vertically read Right-to-Left (manga order).
    // Modern digital webtoons formatted horizontally read Left-to-Right.
    if (lang.startsWith('zh')) {
      if (mergedDirections && mergedDirections.length > 0) {
        const vCount = mergedDirections.filter(d => d === 'v').length;
        const hCount = mergedDirections.length - vCount;
        return vCount > 0 && vCount >= hCount;
      }
      return false;
    }
    // Explicit non-Japanese / non-RTL languages (English, Vietnamese, Korean, European languages)
    return false;
  }

  // Fallback when sourceLang is 'auto' or undefined:
  // If Japanese kana characters are detected, treat as Japanese manga (RTL).
  if (mergedTexts && mergedTexts.some(t => /[\u3040-\u30ff]/.test(t))) {
    return true;
  }
  // If vertical text blocks are predominant, treat as traditional vertical manga/manhua (RTL).
  // A majority check protects horizontal webtoons containing a lone vertical SFX from being inverted.
  if (mergedDirections && mergedDirections.length > 0) {
    const vCount = mergedDirections.filter(d => d === 'v').length;
    const hCount = mergedDirections.length - vCount;
    if (vCount > 0 && vCount >= hCount) {
      return true;
    }
  }

  // Default to LTR for pure horizontal text without Japanese indicators
  return false;
}

import type { ModelInitializationStage } from '../../shared/types';

/**
 * Available OCR tiers. Defaults to 'v6-small'.
 * Dynamically maps to any preset registered in ocrRegistry.
 */
export type OcrTier = string;

/** Reports start and completion of model initialization stages. */
export type InitializationLifecycleCallback = (
  phase: 'started' | 'finished',
  stage?: ModelInitializationStage,
  modelName?: string
) => void;

/** Coordinates OCR engine initialization, inference leases, and cache lifecycle. */
export class OcrManager {
  /** Artwork classifier; injected so a model-backed classifier can replace the rule set. */
  private readonly artworkClassifier: IArtworkClassifier;

  /**
   * @param artworkClassifier - Classifier deciding whether an OCR block is drawing, not language.
   */
  constructor(artworkClassifier: IArtworkClassifier = defaultArtworkClassifier) {
    this.artworkClassifier = artworkClassifier;
  }

  private activeTier: string | null = null;
  private activeEngine: IOcrEngine | null = null;
  private activeUsers = 0;
  private usersDrained: Promise<void> | null = null;
  private resolveUsersDrained: (() => void) | null = null;
  private lifecycleQueue: Promise<void> = Promise.resolve();

  /**
   * Runs one lifecycle mutation after earlier mutations finish, while keeping a rejected
   * mutation from poisoning the queue for later retries.
   *
   * @param operation - Lifecycle mutation to serialize.
   * @returns The operation result.
   */
  private async serializeLifecycle<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.lifecycleQueue;
    let releaseQueue!: () => void;
    this.lifecycleQueue = new Promise<void>(resolve => { releaseQueue = resolve; });
    await previous;
    try {
      return await operation();
    } finally {
      releaseQueue();
    }
  }

  /**
   * Waits until all operations using the current engine have released it.
   *
   * @returns A promise resolved when no active engine users remain.
   */
  private async waitForUsersToDrain(): Promise<void> {
    if (this.activeUsers === 0) return;
    if (!this.usersDrained) {
      this.usersDrained = new Promise<void>(resolve => { this.resolveUsersDrained = resolve; });
    }
    await this.usersDrained;
  }

  /**
   * Releases one operation's engine lease and wakes a pending tier switch when last user exits.
   *
   * @returns Nothing.
   */
  private releaseEngine(): void {
    this.activeUsers -= 1;
    if (this.activeUsers === 0) {
      this.resolveUsersDrained?.();
      this.resolveUsersDrained = null;
      this.usersDrained = null;
    }
  }

  /**
   * Acquires a counted lease on requested engine so tier replacement cannot destroy it in use.
   *
   * @param tier - OCR model tier or registry alias.
   * @param onInitialization - Optional lifecycle progress callback.
   * @returns Engine and idempotent release callback.
   */
  private async acquireEngine(
    tier: OcrTier,
    onInitialization?: InitializationLifecycleCallback,
  ): Promise<{ engine: IOcrEngine; release: () => void }> {
    return this.serializeLifecycle(async () => {
      const canonicalTier = resolveOcrTier(tier);
      let engine = this.activeEngine;
      const isCurrent =
        !engine ||
        typeof engine.isProviderCurrent !== 'function' ||
        (await engine.isProviderCurrent());

      if (!engine || this.activeTier !== canonicalTier || !isCurrent) {
        engine = await this.loadEngineInsideLifecycle(canonicalTier, onInitialization);
      }
      this.activeUsers += 1;
      let released = false;
      return {
        engine,
        release: () => {
          if (released) return;
          released = true;
          this.releaseEngine();
        },
      };
    });
  }

  /**
   * Replaces current OCR engine while caller owns lifecycle serialization.
   *
   * @param canonicalTier - Canonical OCR registry tier.
   * @param onInitialization - Optional callback notified around genuine cold initialization.
   * @returns Initialized replacement engine.
   */
  private async loadEngineInsideLifecycle(
    canonicalTier: string,
    onInitialization?: InitializationLifecycleCallback,
  ): Promise<IOcrEngine> {
    if (canonicalTier === 'none') throw new Error('[OcrManager] None OCR engine is not yet implemented.');
    await this.waitForUsersToDrain();
    if (this.activeEngine) {
      console.log(`[OcrManager] Destroying OCR engine: ${this.activeTier}...`);
      await this.activeEngine.destroy();
      this.activeEngine = null;
      this.activeTier = null;
    }
    console.log(`[OcrManager] Instantiating OCR Engine for tier: ${canonicalTier}...`);
    const engine = new PaddleOcrEngine(canonicalTier);
    onInitialization?.('started', 'ocr', canonicalTier);
    try {
      await engine.init();
    } catch (error) {
      console.error(`[OcrManager] Failed to initialize OCR tier: ${canonicalTier}`, error);
      await engine.destroy().catch(destroyError => console.error('[OcrManager] Failed to destroy partial engine', destroyError));
      throw error;
    } finally {
      onInitialization?.('finished', 'ocr', canonicalTier);
    }
    this.activeTier = canonicalTier;
    this.activeEngine = engine;
    return engine;
  }

  /**
   * 1:1 port of Cotrans ocr/common.py `_generate_text_direction`.
   * Groups text lines into coarse components (quadrilateral_can_merge_region with
   * aspect_ratio_tol=1) and assigns every line the component's majority reading
   * direction. This assignedDirection drives Quadrilateral.distance() during the
   * MST split, exactly like Cotrans sets assigned_direction during the OCR stage.
   *
   * @param quads - All valid text line quadrilaterals (mutated in place).
   */
  private assignTextDirections(quads: Quadrilateral[]): void {
    const graph = new Graph();
    for (let i = 0; i < quads.length; i++) graph.addNode(i);
    for (let i = 0; i < quads.length; i++) {
      for (let j = i + 1; j < quads.length; j++) {
        // Cotrans call: quadrilateral_can_merge_region(ubox, vbox, aspect_ratio_tol=1)
        if (quadrilateralCanMergeRegion(quads[i], quads[j], 1.9, 2, 0.6, 1.5, 1.5, 1)) {
          graph.addEdge(i, j);
        }
      }
    }

    for (const component of graph.connectedComponents()) {
      const nodes = Array.from(component);
      // Majority vote (Counter.most_common(1): highest count, first-seen wins ties)
      const counts = new Map<'h' | 'v', number>();
      for (const n of nodes) {
        const dir = quads[n].direction;
        counts.set(dir, (counts.get(dir) || 0) + 1);
      }
      let majorityDir: 'h' | 'v' = quads[nodes[0]].direction;
      let bestCount = -1;
      for (const n of nodes) {
        const dir = quads[n].direction;
        const c = counts.get(dir)!;
        if (c > bestCount) {
          bestCount = c;
          majorityDir = dir;
        }
      }
      for (const n of nodes) {
        quads[n].assignedDirection = majorityDir;
      }
    }
  }

  /**
   * 1:1 port of the Cotrans textline_merge majority direction vote, including the
   * top-2 tie-break that picks the direction of the most extreme aspect-ratio line.
   *
   * @param quads - The text lines of one merged region.
   * @returns The region's majority reading direction.
   */
  private majorityDirection(quads: Quadrilateral[]): 'h' | 'v' {
    const counts = new Map<'h' | 'v', number>();
    for (const q of quads) {
      counts.set(q.direction, (counts.get(q.direction) || 0) + 1);
    }

    if (counts.size === 1) {
      return quads[0].direction;
    }

    const hCount = counts.get('h') || 0;
    const vCount = counts.get('v') || 0;
    if (hCount === vCount) {
      // Tie: use the direction of the line with the most extreme aspect ratio
      let maxAspectRatio = -100;
      let majorityDir: 'h' | 'v' = quads[0].direction;
      for (const q of quads) {
        if (q.aspect_ratio > maxAspectRatio) {
          maxAspectRatio = q.aspect_ratio;
          majorityDir = q.direction;
        }
        if (1.0 / q.aspect_ratio > maxAspectRatio) {
          maxAspectRatio = 1.0 / q.aspect_ratio;
          majorityDir = q.direction;
        }
      }
      return majorityDir;
    }
    return hCount > vCount ? 'h' : 'v';
  }

  /**
   * Evaluates proximity and geometry to group multiple text lines into single cohesive blocks.
   * [ARCHITECTURE NOTE]: This logic is strictly decoupled. If a "Combine Text Bubbles" toggle is requested in the future, simply bypass calling this function to instantly revert to raw, uncombined text boxes.
   * Based on the strict `quadrilateral_can_merge_region` logic from Cotrans.
   * Uses convex hull to generate accurate bounding polygons for merged blocks,
   * and concatenates text right-to-left.
   */
  /**
   * Whether two columns of one balloon form a side-by-side pair that must stay one sentence.
   *
   * Requires the same owner (already checked by the caller), a substantial shared vertical span,
   * compatible glyph sizes, no horizontal-vs-vertical aspect conflict, and an ink gap within a few
   * characters. That is enough to treat staggered columns of one balloon as one utterance without
   * merging stacked lobes or lines from different balloons.
   *
   * @param a - First prepared textline.
   * @param b - Second prepared textline.
   * @returns True when the pair should merge despite the donor alignment requirement.
   */
  private isSideBySideColumnPair(a: Quadrilateral, b: Quadrilateral): boolean {
    const charSize = Math.min(a.font_size, b.font_size);
    if (charSize <= 0) return false;
    if (Math.max(a.font_size, b.font_size) / charSize > SHARED_OWNER_FONT_RATIO) return false;
    if (a.aspect_ratio > SHARED_OWNER_ASPECT_TOL && b.aspect_ratio < 1 / SHARED_OWNER_ASPECT_TOL) return false;
    if (b.aspect_ratio > SHARED_OWNER_ASPECT_TOL && a.aspect_ratio < 1 / SHARED_OWNER_ASPECT_TOL) return false;
    const overlapY = Math.min(a.aabb.y + a.aabb.height, b.aabb.y + b.aabb.height) - Math.max(a.aabb.y, b.aabb.y);
    if (overlapY < SHARED_OWNER_MIN_Y_OVERLAP * Math.min(a.aabb.height, b.aabb.height)) return false;
    const gap = a.pts ? a.polyDistance(b) : Infinity;
    // A gap wider than most of the narrower column is a gutter between two panels/bubbles, not
    // spacing between columns of one sentence. The measured stepped caption panels have a 46px
    // gutter against a 45px column; one sentence's columns stay well inside their own width.
    const maxGap = Math.min(charSize * SHARED_OWNER_MAX_GAP_CHARS, Math.min(a.aabb.width, b.aabb.width) * 0.8);
    return gap <= maxGap;
  }

  /**
   * Keeps a proximity component's lines in one bucket when they overwhelmingly share an owner.
   *
   * The merge graph is proximity-based and knows nothing about balloons: a sentence written across
   * columns may touch a balloon edge on one column only. Splitting such a component would translate
   * one sentence twice, so the component adopts its majority balloon owner instead (free text can
   * never win a component). A genuine 1:1 weld has
   * no majority and is left split, which is what keeps a misread stroke column out of a balloon.
   *
   * @param quads - Prepared textline quadrilaterals in merge input order.
   * @param buckets - Per-line bucket ids, mutated in place.
   * @returns The buckets with component majorities applied.
   */
  private applyComponentOwnership(
    quads: Quadrilateral[],
    buckets: number[],
  ): number[] {
    const proximity = new Graph();
    for (let i = 0; i < quads.length; i++) proximity.addNode(i);
    for (let i = 0; i < quads.length; i++) {
      for (let j = i + 1; j < quads.length; j++) {
        if (quadrilateralCanMergeRegion(quads[i], quads[j], 1.9, 2, 1, 3, 2, 1.3)) {
          proximity.addEdge(i, j);
        }
      }
    }
    for (const component of proximity.connectedComponents()) {
      const members = Array.from(component);
      if (members.length < 2) continue;
      const counts = new Map<number, number>();
      for (const member of members) {
        counts.set(buckets[member], (counts.get(buckets[member]) ?? 0) + 1);
      }
      // Only a real balloon can win the component: letting FREE_TEXT_BUCKET stand as a
      // candidate let a pair of free stroke columns outvote one balloon-owned line and
      // weld the dialogue onto the unowned free text — the exact escape from its balloon
      // this gate exists to prevent, in reverse. A component without a balloon majority
      // stays split.
      let winner: number | undefined;
      let winnerCount = 0;
      for (const [bucket, count] of counts) {
        if (bucket === FREE_TEXT_BUCKET) continue;
        if (count > winnerCount) {
          winner = bucket;
          winnerCount = count;
        }
      }
      if (winner === undefined) continue;
      if (winnerCount / members.length < OWNERSHIP_COMPONENT_MAJORITY) continue;
      // A free line only joins the winning balloon when it actually reaches that balloon's
      // territory. A sound effect sitting beside the balloon can be proximity-connected to its
      // dialogue, but welding it in widens the region and pushes the translated text outside the
      // bubble. The union of the winning lines is a conservative stand-in for the balloon box.
      const winnerBoxes = members
        .filter((member) => buckets[member] === winner)
        .map((member) => quads[member].aabb);
      const left = Math.min(...winnerBoxes.map((box) => box.x));
      const top = Math.min(...winnerBoxes.map((box) => box.y));
      const right = Math.max(...winnerBoxes.map((box) => box.x + box.width));
      const bottom = Math.max(...winnerBoxes.map((box) => box.y + box.height));
      for (const member of members) {
        if (buckets[member] !== FREE_TEXT_BUCKET) {
          buckets[member] = winner;
          continue;
        }
        const box = quads[member].aabb;
        const reachesBalloon = box.x < right && box.x + box.width > left
          && box.y < bottom && box.y + box.height > top;
        if (reachesBalloon) buckets[member] = winner;
      }
    }
    return buckets;
  }

  /**
   * Resolves the page's line ownership before merging.
   *
   * The partitioner receives the cleaned, filtered lines and returns one bucket id per line. Lines
   * sharing a bucket may be merged; different buckets never merge. Ownership therefore exists
   * before any region does, which is what keeps balloon text and neighbouring artwork apart.
   *
   * @param quads - Prepared textline quadrilaterals, in merge input order.
   * @param texts - Prepared line texts, parallel to `quads`.
   * @param scores - Recognition scores, parallel to `quads`.
   * @param partition - Caller-supplied ownership policy.
   * @returns One bucket id per line.
   */
  private async resolveLineBuckets(
    quads: Quadrilateral[],
    texts: string[],
    scores: number[],
    partition: (lines: PreparedPageLine[]) => Promise<number[]>,
  ): Promise<number[]> {
    const lines: PreparedPageLine[] = quads.map((quad, index) => {
      const aabb = quad.aabb;
      return {
        box: { x: aabb.x, y: aabb.y, w: aabb.width, h: aabb.height },
        polygon: quad.pts,
        text: texts[index] ?? '',
        score: scores[index] ?? 0,
        fontSize: quad.font_size,
        direction: quad.direction,
      };
    });
    const buckets = await partition(lines);
    // Internal contract: ownership must be defined for every line, exactly once.
    if (buckets.length !== lines.length) {
      throw new Error(`partitionLines returned ${buckets.length} buckets for ${lines.length} lines`);
    }
    return buckets;
  }

  /**
   * Computes each block's glyph size relative to the page's body-text baseline.
   *
   * Both sides use the same unit: the block's glyph size (Cotrans block font size; a single-line
   * block without one falls back to its box short side). The baseline is the character-weighted
   * median of those same glyph sizes, so a merged multi-line box cannot inflate the reference.
   * Weighting by character count keeps body dialogue dominant so oversized lettering cannot
   * inflate its own reference.
   *
   * A multi-line block without a font size has no measurable glyph size: it is left out of the
   * baseline and gets no ratio instead of guessing. Fewer than MIN_BLOCKS_FOR_BASELINE measurable
   * blocks disable every size rule.
   *
   * @param boxes - Final merged boxes, in output order.
   * @param texts - Final merged texts, parallel to `boxes`.
   * @param fontSizes - Cotrans block font size per block (source pixels).
   * @param lineCounts - Number of source OCR lines merged into each block.
   * @returns Per-block glyph ratio and the baseline value, or `undefined` ratios when unmeasurable.
   */
  private static computeGlyphRatios(
    boxes: { w: number; h: number }[],
    texts: string[],
    fontSizes: number[],
    lineCounts: number[],
  ): { glyphRatios: (number | undefined)[]; baseline: number | undefined } {
    const glyphSizes = boxes.map((box, index) => {
      const fontSize = fontSizes[index];
      if (fontSize && fontSize > 0) return fontSize;
      return (lineCounts[index] ?? 1) <= 1 ? Math.min(box.w, box.h) : 0;
    });
    const measurable = glyphSizes
      .map((size, index) => ({ size, weight: Math.max(Array.from(texts[index] ?? '').length, 1) }))
      .filter((pair) => pair.size > 0)
      .sort((a, b) => a.size - b.size);
    if (measurable.length < MIN_BLOCKS_FOR_BASELINE) {
      return { glyphRatios: boxes.map(() => undefined), baseline: undefined };
    }
    const totalWeight = measurable.reduce((sum, pair) => sum + pair.weight, 0);
    let accumulated = 0;
    let baseline = measurable[measurable.length - 1].size;
    for (const pair of measurable) {
      accumulated += pair.weight;
      if (accumulated >= totalWeight / 2) { baseline = pair.size; break; }
    }
    const glyphRatios = glyphSizes.map((size) => (size > 0 ? size / baseline : undefined));
    return { glyphRatios, baseline };
  }

  /**
   * Classifies a page with at most one raw OCR line without entering the merge path.
   *
   * The single-line guard is intentional legacy (devlog 102): one-line pages must not run the
   * merge graph or the geometry filter battery. That guard also skipped artwork classification and
   * preserve-mask exclusion, so a one-line Studio crop or one-line page translated and erased its
   * fragments and sound effects. This scoped path runs only the text rules on that line. There is
   * no page baseline, so the size rule cannot fire, and no ownership policy runs, so `inBubble` is
   * false — the same state as a multi-line page without ownership.
   *
   * @param result - Original recognizer result.
   * @param text - The single recognized line, or empty when the result has no line.
   * @param score - Recognition confidence for that line, or 0 when absent.
   * @param rawPolygons - Recognized line polygons; index 0 belongs to the single line.
   * @param sfxPolicy - Resolved sound-effect policy identifier.
   * @returns The original result plus artwork marks; preserved artwork is removed from the erase mask.
   */
  private classifySingleLine(
    result: OcrResult,
    text: string,
    score: number,
    rawPolygons: Point2D[][],
    sfxPolicy: SfxPolicyId,
  ): OcrResult {
    const match = this.artworkClassifier.classify({
      text,
      glyphRatio: undefined,
      lineCount: 1,
      score,
      inBubble: false,
    });
    if (!match.isArtwork || !match.kind) return { ...result, rawPolygons };
    const strategy = resolveSfxPolicyStrategy(sfxPolicy);
    const preserved = isPreservedArtwork(match.kind, strategy);
    const artwork: { index: number; kind: ArtworkKind }[] = [{ index: 0, kind: match.kind }];
    console.log(
      `[OcrManager] Marked 1 artwork block(s): #0 ${match.kind} "${text}" ` +
      `(ratio=n/a, lines=1, inBubble=false, score=${score.toFixed(2)})`,
    );
    return {
      ...result,
      artwork,
      rawPolygons: preserved ? rawPolygons.filter((_, index) => index !== 0) : rawPolygons,
    };
  }

  private async mergeTextBlocks(
    result: OcrResult,
    context?: { sourceLang?: string; pageWidth?: number; pageHeight?: number; sfxPolicy?: SfxPolicyId },
    options?: { partitionLines?: (lines: PreparedPageLine[]) => Promise<number[]> },
  ): Promise<OcrResult> {
    const sfxPolicy = context?.sfxPolicy ?? DEFAULT_SFX_POLICY;
    // Merge algorithm entry point
    const rawTexts = [...result.texts];
    const rawPolygons = [...(result.polygons || [])];
    const rawScores = [...(result.scores || [])];
    if (rawPolygons.length === 0) return { ...result, rawPolygons };
    if (rawTexts.length <= 1) {
      return this.classifySingleLine(result, rawTexts[0] ?? '', rawScores[0] ?? 0, rawPolygons, sfxPolicy);
    }

    // XianScan clean_stray_ocr_artifacts: per-line rewrite BEFORE any filtering so
    // trailing digit runs after ellipsis ("ちょっと…200000") and slash debris are
    // cleaned once and every downstream filter sees the cleaned text.
    for (let i = 0; i < rawTexts.length; i++) {
      rawTexts[i] = cleanStrayOcrArtifacts(rawTexts[i]);
    }
    const sourceLang = context?.sourceLang;

    // XianScan fusion.rs:72-146 line pre-filter battery (geometry + score only).
    // Active only when page dimensions are provided. Drops: giant artwork
    // hallucinations, high-tilt low-confidence lines, non-Latin slanted non-native
    // lines, margin-flush architectural texture noise, and thin sliver subsegments.
    const pageWidth = context?.pageWidth;
    const pageHeight = context?.pageHeight;
    const allLineIndices = rawTexts
      .map((_, i) => i)
      .filter(i => rawTexts[i].trim() && rawPolygons[i] && rawPolygons[i].length >= 3);
    let universe = allLineIndices;
    // Per-line decision trail, printed once per page so a bubble that stays in the source language
    // can be attributed to a stage from a normal console capture instead of another instrumented build.
    const auditDrops = new Map<number, string>();
    if (pageWidth && pageHeight) {
      const survivors: number[] = [];
      for (const i of allLineIndices) {
        const poly = rawPolygons[i];
        const box = calculateBoundingBox(poly);
        const score = rawScores[i] || 0;
        const t = rawTexts[i].trim();
        // Donor-faithful tilt (XianScan `calculate_box_angle`). A raw atan2 of two polygon corners
        // reads a 15deg vertical column as ~75deg and never damps artwork, which is what pushed
        // genuine bubble columns into this drop.
        const angleDeg = Math.abs(calculateBoxTiltDegrees(poly));
        const isVerticalColumn = isVerticalTextColumn(box);
        // 1. Giant artwork hallucination
        if (box.width >= pageWidth * 0.60 && box.height >= 120 && score < 0.75) {
          console.log(`[OcrManager] Battery: dropped giant hallucination "${t}" (${Math.round(box.width)}x${Math.round(box.height)}, score=${score.toFixed(2)})`);
          auditDrops.set(i, 'giant-artwork');
          continue;
        }
        // 2. High-tilt non-dialogue with low confidence. Multi-character native dialogue is real
        // reading text even when the scan is skewed (scanned pages are rarely level), so it only
        // falls at the noise floor. The donor applies this rule to regions where bubble membership
        // is already known (`if !is_bubble` in region_builder/filter.rs); a line-level port cannot
        // use that guard, so native-script evidence is the substitute.
        if (angleDeg >= HIGH_TILT_ANGLE_DEG && score < (isNativeDialogueLine(t, sourceLang) ? NATIVE_DIALOGUE_SCORE_FLOOR : HIGH_TILT_SCORE_FLOOR)) {
          console.log(`[OcrManager] Battery: dropped high-tilt line "${t}" (${angleDeg.toFixed(1)}deg, ${Math.round(box.width)}x${Math.round(box.height)}, score=${score.toFixed(2)})`);
          auditDrops.set(i, 'high-tilt');
          continue;
        }
        // 3b. Non-Latin source + slanted + no native script. Deliberately not exempted by column
        // shape: this rule only fires when the recognizer produced no native characters, and a
        // column whose recognition failed must be fixed at recognition, not passed downstream as
        // Latin debris that would erase the art and print gibberish over it.
        if (sourceLang && isNonLatinSource(sourceLang) && angleDeg >= 10.0 && !hasNativeScriptForLang(t, sourceLang)) {
          console.log(`[OcrManager] Battery: dropped slanted non-native line "${t}" (${angleDeg.toFixed(1)}deg, ${Math.round(box.width)}x${Math.round(box.height)})`);
          auditDrops.set(i, 'slanted-non-native');
          continue;
        }
        // 4. Margin-flush architectural / border texture noise. Legitimate speech bubbles
        // often sit flush against the page edge (left vertical CJK columns especially), so
        // a low recognition score alone must not kill them: keep boxes whose recognized
        // text contains the source language's native script (border texture does not
        // recognize as real characters) or whose portrait shape marks a vertical column.
        const isMarginFlush = box.x <= 5 || box.x + box.width >= pageWidth - 5;
        if (isMarginFlush && score < 0.75
          && !hasNativeScriptForLang(t, sourceLang)
          && !isVerticalColumn) {
          console.log(`[OcrManager] Battery: dropped margin-flush line "${t}" (score=${score.toFixed(2)})`);
          auditDrops.set(i, 'margin-flush');
          continue;
        }
        survivors.push(i);
      }

      // 4b. Thin sliver subsegments (h <= 25) overlapping a normal-height line
      const normalIndices = survivors.filter(i => {
        const b = calculateBoundingBox(rawPolygons[i]);
        return b.height >= 28 && (rawScores[i] || 0) >= 0.65 && b.height <= b.width * 1.25;
      });
      universe = survivors.filter(i => {
        const b = calculateBoundingBox(rawPolygons[i]);
        if (b.height > b.width * 1.25 || b.height > 25) return true;
        const t = rawTexts[i].trim();
        const isSliver = normalIndices.some(ni => {
          const nb = calculateBoundingBox(rawPolygons[ni]);
          const ix = Math.min(b.x + b.width, nb.x + nb.width) - Math.max(b.x, nb.x);
          const iy = Math.min(b.y + b.height, nb.y + nb.height) - Math.max(b.y, nb.y);
          if (ix <= 0 || iy <= 0) return false;
          const overlapY = iy / b.height;
          const overlapX = ix / Math.min(b.width, nb.width);
          const nt = rawTexts[ni].trim();
          const isSub = nt.includes(t) && nt.length > t.length;
          return (overlapY >= 0.60 && overlapX >= 0.50) || (overlapY >= 0.50 && isSub);
        });
        if (isSliver) {
          console.log(`[OcrManager] Battery: dropped thin sliver "${rawTexts[i].trim()}" (h=${Math.round(b.height)})`);
          auditDrops.set(i, 'thin-sliver');
        }
        return !isSliver;
      });
      console.log(`[OcrManager] Battery: ${allLineIndices.length} -> ${universe.length} lines after geometry pre-filter`);
    }

    // XianScan-style orphan punctuation recovery. Cotrans deliberately drops pure punctuation
    // as noise, but vertical manga often detects a terminal `!`/`?` in its own small quad.
    const purePunctuation = /^[！!？?…~〜ー─―.]+$/;
    const claimedPunctuationOwners = new Map<number, number>();
    for (const punctuationIndex of universe) {
      const punctuation = rawTexts[punctuationIndex]?.trim();
      const punctuationPolygon = rawPolygons[punctuationIndex];
      if (!punctuation || !purePunctuation.test(punctuation) || !punctuationPolygon || punctuationPolygon.length < 3) continue;

      const punctuationBox = calculateBoundingBox(punctuationPolygon);
      let closestIndex = -1;
      let closestDistance = Number.POSITIVE_INFINITY;
      for (const lineIndex of universe) {
        if (lineIndex === punctuationIndex || !isValuableText(rawTexts[lineIndex] || '')) continue;
        const linePolygon = rawPolygons[lineIndex];
        if (!linePolygon || linePolygon.length < 3) continue;
        const lineBox = calculateBoundingBox(linePolygon);
        const horizontalGap = Math.max(lineBox.x - (punctuationBox.x + punctuationBox.width), punctuationBox.x - (lineBox.x + lineBox.width), 0);
        const verticalGap = Math.max(lineBox.y - (punctuationBox.y + punctuationBox.height), punctuationBox.y - (lineBox.y + lineBox.height), 0);
        const characterSize = Math.max(8, Math.min(lineBox.width, lineBox.height));
        const distance = Math.hypot(horizontalGap, verticalGap);
        if (distance <= characterSize * 1.5 && distance < closestDistance) {
          closestIndex = lineIndex;
          closestDistance = distance;
        }
      }

      if (closestIndex >= 0) {
        const lineBox = calculateBoundingBox(rawPolygons[closestIndex]);
        const append = punctuationBox.y >= lineBox.y || punctuationBox.x >= lineBox.x;
        rawTexts[closestIndex] = append
          ? `${rawTexts[closestIndex]}${punctuation}`
          : `${punctuation}${rawTexts[closestIndex]}`;
        claimedPunctuationOwners.set(punctuationIndex, closestIndex);
        console.log(`[OcrManager] Attached orphan punctuation "${punctuation}" to "${rawTexts[closestIndex]}"`);
      }
    }

    // Stage 1: Cotrans Noise Filtering (area > 16, non-empty text, and isValuableText - manga_translator.py)
    const validIndices: number[] = [];
    for (const i of universe) {
      const poly = rawPolygons[i];
      let txt = rawTexts[i];
      if (!poly || poly.length < 3) continue;
      if (!txt || !txt.trim()) continue;
      if (claimedPunctuationOwners.has(i)) continue;

      if (!isValuableText(txt)) {
        console.log(`[OcrManager] Filtered out non-valuable noise line "${txt}"`);
        continue;
      }

      // XianScan noise rule: standalone 1-2 char Latin/digit noise (e.g. "er", "u", "N") on
      // speedlines and clothing folds with low score (< 0.65) is background artifact.
      // SFX/shout exemption: real sound effects ("GO!", "KYAA") must survive.
      let trimmedTxt = txt.trim();

      // XianScan noise rule: standalone speedline and sword slash strokes
      // (e.g. "一", "丨", "丿", "─━") misread by OCR as single-stroke CJK kanji.
      if (isStandaloneNoiseStroke(trimmedTxt)) {
        console.log(`[OcrManager] Filtered out speedline stroke noise "${trimmedTxt}"`);
        continue;
      }

      // XianScan noise rule: standalone 1-2 char Latin/digit noise (e.g. "er", "u", "N") on
      // speedlines and clothing folds with low score (< 0.65) is background artifact.
      // SFX/shout exemption: real sound effects ("GO!", "KYAA") must survive.
      const isShortLatinNoise = trimmedTxt.length <= 2
        && /^[a-zA-Z0-9]+$/.test(trimmedTxt)
        && (rawScores[i] || 0) < 0.65
        && !isOnomatopoeiaOrShout(trimmedTxt);
      if (isShortLatinNoise) {
        console.log(`[OcrManager] Filtered out short Latin noise line "${trimmedTxt}" (score=${rawScores[i]})`);
        continue;
      }

      // XianScan strip_trailing_watermark_debris: a watermark FUSED to the end of a
      // dialogue line is cut (with polygon rescale) rather than dropping the whole line.
      if (sourceLang) {
        const debris = stripTrailingWatermarkDebris(trimmedTxt, sourceLang);
        if (debris.keepRatio <= 0.10) {
          console.log(`[OcrManager] Dropped line dominated by watermark debris "${trimmedTxt}"`);
          continue;
        }
        if (debris.keepRatio < 0.99) {
          rawTexts[i] = debris.text;
          const poly = rawPolygons[i];
          if (poly && poly.length === 4) {
            const polyBox = calculateBoundingBox(poly);
            if (polyBox.height > polyBox.width) {
              // Vertical line: shrink the bottom edge (points 2,3) upward (analyzer.rs multiline variant)
              poly[2] = { x: poly[2].x, y: poly[1].y + (poly[2].y - poly[1].y) * debris.keepRatio };
              poly[3] = { x: poly[3].x, y: poly[0].y + (poly[3].y - poly[0].y) * debris.keepRatio };
            } else {
              // Horizontal line: shrink the right edge (points 1,2) leftward (analyzer.rs single-line variant)
              poly[1] = { x: poly[0].x + (poly[1].x - poly[0].x) * debris.keepRatio, y: poly[1].y };
              poly[2] = { x: poly[3].x + (poly[2].x - poly[3].x) * debris.keepRatio, y: poly[2].y };
            }
          }
          console.log(`[OcrManager] Stripped trailing watermark debris "${trimmedTxt}" -> "${debris.text}" (keepRatio=${debris.keepRatio.toFixed(2)})`);
          // Keep downstream checks (watermark, thought-tail, furigana) on the CLEANED text
          txt = debris.text;
          trimmedTxt = debris.text.trim();
        }
      }

      // XianScan text_clean ports: scanlator watermark, thought-bubble tail, digit ornaments
      if (isScanlatorWatermark(trimmedTxt)) {
        console.log(`[OcrManager] Filtered out scanlator watermark "${trimmedTxt}"`);
        continue;
      }
      if (isThoughtBubbleTailOrnament(trimmedTxt)) {
        console.log(`[OcrManager] Filtered out thought-bubble tail ornament "${trimmedTxt}"`);
        continue;
      }
      if (isStandaloneDigitOrOrnamentNoise(trimmedTxt)) {
        console.log(`[OcrManager] Filtered out ornament/digit noise "${trimmedTxt}"`);
        continue;
      }

      const area = polygonArea(poly);
      if (area < 16) continue; // Cotrans area filter (area > 16)

      // Conservative furigana heuristic: small kana beside a larger Kanji-bearing base.
      // Retain ambiguous readings rather than erase dialogue beside kana/Latin sound effects.
      const b1 = calculateBoundingBox(poly);
      const fs1 = Math.min(b1.width, b1.height);
      let isFurigana = false;

      for (let j = 0; j < rawTexts.length; j++) {
        if (i === j) continue;

        // Only kana readings are eligible for automatic removal; other annotations stay visible.
        const isKanaOnly = (str: string) => /^[\u3040-\u30ff\s\.\-‥]+$/.test(str.trim());
        const hasKanji = (str: string) => /[\u4e00-\u9faf]/.test(str);

        // Kana/Latin or misrecognized bases are intentionally insufficient evidence to delete text.
        if (hasKanji(txt) || !isKanaOnly(txt) || !hasKanji(rawTexts[j])) continue;

        const poly2 = rawPolygons[j];
        if (!poly2 || poly2.length < 3) continue;
        const b2 = calculateBoundingBox(poly2);
        const fs2 = Math.min(b2.width, b2.height);

        // If main CJK line j is significantly larger than CJK line i (fs1 < 0.45 * fs2) and runs parallel right next to it
        if (fs1 < 0.45 * fs2) {
          const isBothV = b1.height > b1.width * 1.2 && b2.height > b2.width * 1.2;
          const isBothH = b1.width > b1.height * 1.2 && b2.width > b2.height * 1.2;
          
          if (isBothV) {
            // Parallel vertical lines: Furigana runs side-by-side horizontally (small X gap)
            const xGap = Math.abs(b1.x - b2.x);
            const yOverlap = Math.max(0, Math.min(b1.y + b1.height, b2.y + b2.height) - Math.max(b1.y, b2.y));
            if (xGap < fs2 * 1.5 && yOverlap > fs1 * 0.5) {
              isFurigana = true;
              console.log(`[OcrManager] Filtered out vertical Furigana line "${txt}" (fs=${fs1} vs main fs=${fs2})`);
              break;
            }
          } else if (isBothH) {
            // Parallel horizontal lines: Furigana runs above/below vertically (small Y gap)
            const yGap = Math.abs(b1.y - b2.y);
            const xOverlap = Math.max(0, Math.min(b1.x + b1.width, b2.x + b2.width) - Math.max(b1.x, b2.x));
            if (yGap < fs2 * 1.5 && xOverlap > fs1 * 0.5) {
              isFurigana = true;
              console.log(`[OcrManager] Filtered out horizontal Furigana line "${txt}" (fs=${fs1} vs main fs=${fs2})`);
              break;
            }
          }
        }
      }

      if (isFurigana) continue;

      validIndices.push(i);
    }

    // XianScan builder.rs:189-205: in non-Latin sources, once native-script lines exist
    // on the page, pure-Latin words and digit/particle noise are clothing-fold/screentone
    // artifacts. Dialogue punctuation and sound effects are exempt. Runs at page level
    // (the source applies it per-container; a page-level native anchor is the faithful
    // approximation without containers). Skips entirely for Latin sources / no context.
    let langPrunedIndices = validIndices;
    if (sourceLang && isNonLatinSource(sourceLang)) {
      const anyNative = validIndices.some(idx => hasNativeScriptForLang(rawTexts[idx], sourceLang));
      if (anyNative) {
        langPrunedIndices = validIndices.filter(idx => {
          const t = rawTexts[idx].trim();
          if (!t) return false;
          if (hasNativeScriptForLang(t, sourceLang)) return true;
          if (/[！？!?…]/.test(t)) return true;
          if (isOnomatopoeiaOrShout(t)) return true;
          const isPureLatinWord = /^[\x20-\x7E]+$/.test(t) && /[a-zA-Z]/.test(t);
          const isNoiseOrDigit = isStandaloneDigitOrParticleNoise(t) || isThoughtBubbleTailOrnament(t);
          if (isPureLatinWord || isNoiseOrDigit) {
            console.log(`[OcrManager] Pruned non-native Latin noise "${t}" (source=${sourceLang})`);
            return false;
          }
          return true;
        });
      }
    }

    const filteredTexts = langPrunedIndices.map(i => rawTexts[i]);
    const filteredPolygons = langPrunedIndices.map(i => rawPolygons[i]);
    const filteredScores = langPrunedIndices.map(i => rawScores[i]);

    // One decision table per page. A bubble that stays untranslated on the reader means its line was
    // dropped somewhere in this pass, and this table names the stage for every detected line.
    const keptIndices = new Set(langPrunedIndices);
    const survivedGeometry = new Set(universe);
    const auditRows = allLineIndices.map((i) => {
      const box = calculateBoundingBox(rawPolygons[i]);
      const angle = Math.abs(calculateBoxTiltDegrees(rawPolygons[i]));
      const decision = keptIndices.has(i)
        ? 'kept'
        : auditDrops.get(i) ?? (survivedGeometry.has(i) ? 'noise-or-language-filter' : 'geometry');
      const text = rawTexts[i].slice(0, 24).replace(/\s+/g, ' ');
      return `  #${String(i).padStart(2, '0')} score=${(rawScores[i] || 0).toFixed(2)} ` +
        `${Math.round(box.width)}x${Math.round(box.height)} ${angle.toFixed(1)}deg "${text}" -> ${decision}`;
    });
    console.log(
      `[OcrAudit] ${allLineIndices.length} lines -> ${universe.length} after geometry -> ` +
      `${langPrunedIndices.length} after noise/language filters\n${auditRows.join('\n')}`
    );

    // PaddleOCR can report a complete line plus a nested substring slice, or two identical
    // quads for one physical glyph run. Drop the weaker duplicate before Cotrans MST.
    // Handles both vertical columns (substring slices) and horizontal rows (partial lines).
    const duplicateIndices = new Set<number>();
    for (let i = 0; i < filteredTexts.length; i++) {
      const textA = filteredTexts[i].trim();
      const scoreA = filteredScores[i] || 0;
      const boxA = calculateBoundingBox(filteredPolygons[i]);
      for (let j = i + 1; j < filteredTexts.length; j++) {
        const textB = filteredTexts[j].trim();
        const scoreB = filteredScores[j] || 0;
        const boxB = calculateBoundingBox(filteredPolygons[j]);

        // Geometric containment: intersection over the SMALLER box.
        const interW = Math.max(0, Math.min(boxA.x + boxA.width, boxB.x + boxB.width) - Math.max(boxA.x, boxB.x));
        const interH = Math.max(0, Math.min(boxA.y + boxA.height, boxB.y + boxB.height) - Math.max(boxA.y, boxB.y));
        const interArea = interW * interH;
        if (interArea <= 0) continue;
        const areaA = Math.max(1, boxA.width * boxA.height);
        const areaB = Math.max(1, boxB.width * boxB.height);
        const coversSmaller = interArea / Math.min(areaA, areaB);
        if (coversSmaller < 0.5) continue;

        // Text relationship: exact duplicate, or one is a substring slice of the other.
        const aContainsB = textA.length > textB.length && textA.includes(textB);
        const bContainsA = textB.length > textA.length && textB.includes(textA);
        const identical = textA === textB;
        if (!identical && !aContainsB && !bContainsA) continue;

        // Keep the longer text (the nested slice is its partial read); on identical
        // content keep the higher OCR confidence. Confidence never beats length —
        // a high-confidence slice is still missing glyphs the longer line captured.
        if (aContainsB) {
          duplicateIndices.add(j);
        } else if (bContainsA) {
          duplicateIndices.add(i);
        } else {
          duplicateIndices.add(scoreA >= scoreB ? j : i);
        }
      }
    }

    // A box that swallows several unrelated readings gets translated alongside them, so one
    // balloon renders two or three times. The donor dedup requires shared text and never fires
    // here; regionOwnership.ts covers the case with a containment + text-disagreement rule.
    const containerCandidates = filteredTexts
      .map((text, index) => ({ text, box: calculateBoundingBox(filteredPolygons[index]) }))
      .filter((_, index) => !duplicateIndices.has(index));
    const keptPositions = filteredTexts
      .map((_, index) => index)
      .filter((index) => !duplicateIndices.has(index));
    for (const position of findBogusContainerIndices(containerCandidates)) {
      duplicateIndices.add(keptPositions[position]);
    }

    const texts = filteredTexts.filter((_, index) => !duplicateIndices.has(index));
    const polygons = filteredPolygons.filter((_, index) => !duplicateIndices.has(index));
    const scores = filteredScores.filter((_, index) => !duplicateIndices.has(index));
    // Raw-array index aligned with each filtered line, so claimed punctuation can follow its owner
    // through duplicate removal and low-confidence suppression.
    const rawIndices = langPrunedIndices.filter((_, index) => !duplicateIndices.has(index));


    if (texts.length === 0) {
      // Nothing to translate, so nothing should be erased.
      return {
        ...result,
        texts: [],
        polygons: [],
        scores: [],
        boxes: [],
        directions: [],
        fontSizes: [],
        angles: [],
        lineCounts: [],
        rawPolygons: [],
      };
    }

    // Build Cotrans Quadrilateral objects once (sorts points, derives direction/font_size)
    const quads = polygons.map(p => new Quadrilateral(p));

    // Stage 1.5: assign per-line reading direction (Cotrans _generate_text_direction)
    this.assignTextDirections(quads);

    // XianScan low-confidence suppression (builder.rs:278-282), NEIGHBORHOOD-GATED:
    // the source suppresses weak lines inside a container that also holds a strong
    // line. We have no containers pre-merge, so the gate is "can actually merge with"
    // a high-confidence line. A faint whisper bubble elsewhere on the page cannot
    // merge with the strong line and is untouched.
    let workingTexts = texts;
    let workingScores = scores;
    let workingQuads = quads;
    let workingRawIndices = rawIndices;
    const pageMaxScore = scores.reduce((m, s) => Math.max(m, s || 0), 0);
    if (pageMaxScore >= 0.70) {
      const suppressed = new Set<number>();
      for (let i = 0; i < texts.length; i++) {
        const scoreI = scores[i] || 0;
        // Multi-character dialogue containing native script (>= 2 chars) is genuine text,
        // not single-char screentone/clothing fold noise. Only suppress if below the noise floor.
        const suppressionThreshold = isNativeDialogueLine(texts[i], sourceLang)
          ? NATIVE_DIALOGUE_SCORE_FLOOR
          : NEIGHBORHOOD_SUPPRESSION_SCORE_FLOOR;
        if (scoreI >= suppressionThreshold || scoreI >= pageMaxScore * 0.85) continue;
        for (let j = 0; j < texts.length; j++) {
          if (i === j || (scores[j] || 0) < 0.70) continue;
          if (quadrilateralCanMergeRegion(quads[i], quads[j], 1.9, 2, 1, 3, 2, 1.3)) {
            suppressed.add(i);
            console.log(`[OcrManager] Suppressed low-confidence line "${texts[i].trim()}" (score=${scoreI.toFixed(2)}) near high-confidence line (score=${(scores[j] || 0).toFixed(2)})`);
            break;
          }
        }
      }
      if (suppressed.size > 0) {
        const kept = texts.map((_, i) => i).filter(i => !suppressed.has(i));
        workingTexts = kept.map(i => texts[i]);
        workingScores = kept.map(i => scores[i]);
        workingQuads = kept.map(i => quads[i]);
        workingRawIndices = kept.map(i => rawIndices[i]);
      }
    }

    const mergedPolygons: any[] = [];
    const mergedTexts: string[] = [];
    const mergedScores: number[] = [];
    const mergedBoxes: { x: number, y: number, w: number, h: number }[] = [];
    const mergedDirections: ('h' | 'v')[] = [];
    const mergedFontSizes: number[] = [];
    const mergedAngles: number[] = [];
    const mergedLineCounts: number[] = [];
    const mergedGroupLineIndices: number[][] = [];

    // Step 0: page ownership, resolved per raw line BEFORE the merge graph runs.
    // The merge graph may only connect lines that share an owner, so a line sitting outside a
    // balloon can never be welded onto a balloon's dialogue. Undefined = one bucket (disabled
    // tier and every caller that does not supply a partitioner).
    const buckets = options?.partitionLines
      ? this.applyComponentOwnership(
          workingQuads,
          await this.resolveLineBuckets(workingQuads, workingTexts, workingScores, options.partitionLines),
        )
      : undefined;

    // Step 1: divide into text region candidates (textline_merge/__init__.py merge graph).
    // Cotrans call: quadrilateral_can_merge_region(ubox, vbox, aspect_ratio_tol=1.3,
    // font_size_ratio_tol=2, char_gap_tolerance=1, char_gap_tolerance2=3)
    const mergeGraph = new Graph();
    for (let i = 0; i < workingQuads.length; i++) mergeGraph.addNode(i);
    for (let i = 0; i < workingQuads.length; i++) {
      for (let j = i + 1; j < workingQuads.length; j++) {
        // Ownership gate: never connect lines with different owners.
        if (buckets && buckets[i] !== buckets[j]) continue;
        if (quadrilateralCanMergeRegion(workingQuads[i], workingQuads[j], 1.9, 2, 1, 3, 2, 1.3)) {
          mergeGraph.addEdge(i, j);
          continue;
        }
        // Two columns of ONE balloon that sit side by side belong to one sentence even when their gaps
        // or staggers exceed the page tolerance. The donor rule requires aligned top/bottom edges for
        // vertical columns, which staggered columns never have, so one sentence arrived as two
        // translated regions. Stacked lobes inside a balloon are excluded, so two separate speeches
        // sharing a balloon stay separate regions.
        if (!buckets || buckets[i] === FREE_TEXT_BUCKET) {
          // Free-text columns of one caption have no balloon to borrow evidence from. Apply the
          // same relaxed column rule when BOTH lines are free: captions and rectangular narration
          // boxes are commonly two staggered vertical columns, and the donor alignment rule would
          // emit them as two translated regions. A balloon/free pair still stays split, which is
          // what keeps a misread stroke column from being welded back onto dialogue.
          if (buckets && buckets[i] === FREE_TEXT_BUCKET && buckets[j] === FREE_TEXT_BUCKET
            && this.isSideBySideColumnPair(workingQuads[i], workingQuads[j])) {
            mergeGraph.addEdge(i, j);
          }
          continue;
        }
        if (!this.isSideBySideColumnPair(workingQuads[i], workingQuads[j])) continue;
        mergeGraph.addEdge(i, j);
      }
    }


    // Step 2: postprocess - further split each region using Cotrans Kruskal MST statistics
    const finalGroups: number[][] = [];
    for (const component of mergeGraph.connectedComponents()) {
      const splitSets = splitTextRegion(workingQuads, component);
      for (const set of splitSets) {
        finalGroups.push(Array.from(set));
      }
    }

    // Step 2b: post-merge utterance splitting (XianScan cluster_lines_into_utterances port).
    // Splits multi-utterance connected speech balloons (e.g. staggered vertical lobes) into independent groups.
    const postSplitGroups: number[][] = [];
    for (const groupIndices of finalGroups) {
      if (groupIndices.length <= 1) {
        postSplitGroups.push(groupIndices);
        continue;
      }
      const linesForCluster = groupIndices.map((idx) => ({
        id: idx,
        polygon: workingQuads[idx].pts,
        text: workingTexts[idx] || '',
      }));
      const fullText = groupIndices.map((idx) => workingTexts[idx] || '').join('');
      const isCjk = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/.test(fullText);
      const groupQuads = groupIndices.map((idx) => workingQuads[idx]);
      const dir = this.majorityDirection(groupQuads);
      const isVert = dir === 'v';

      // A single balloon can still hold several stacked utterances (a figure-8 or a two-lobe
      // balloon), so ownership alone must not suppress the lobe splitter. Two columns of ONE
      // sentence are kept together by the splitter's lobe-shift ratio, not by skipping it wholesale.
      const splitResults = clusterLinesIntoUtterances(linesForCluster, isCjk, isVert);
      for (const res of splitResults) {
        postSplitGroups.push(res.map((l) => l.id));
      }
    }

    // Step 3: emit one merged region per final group that contains non-empty text
    const validFinalGroups: number[][] = [];
    for (const groupIndices of postSplitGroups) {
      const groupQuads = groupIndices.map(idx => workingQuads[idx]);

      // Majority direction vote with Cotrans top-2 tie-break
      const majorityDir = this.majorityDirection(groupQuads);

      // Sort textlines in reading order (1:1 textline_merge/__init__.py)
      if (majorityDir === 'h') {
        // Horizontal text: sort top-to-bottom (Y ascending)
        groupIndices.sort((a, b) => workingQuads[a].centroid.y - workingQuads[b].centroid.y);
      } else {
        // Vertical manga: sort right-to-left (X descending)
        groupIndices.sort((a, b) => workingQuads[b].centroid.x - workingQuads[a].centroid.x);
      }

      // 1:1 Cotrans CJK aware text concatenation (textblock.py)
      let groupText = '';
      if (groupIndices.length > 0) {
        groupText = workingTexts[groupIndices[0]] || '';
        for (let k = 1; k < groupIndices.length; k++) {
          const txt = workingTexts[groupIndices[k]] || '';
          const lastChar = groupText.slice(-1);
          const firstChar = txt.slice(0, 1);
          const isLastCJK = lastChar >= '\u3000' && lastChar <= '\u9fff';
          const isFirstCJK = firstChar >= '\u3000' && firstChar <= '\u9fff';

          if (isLastCJK || isFirstCJK) {
            groupText += txt;
          } else {
            groupText += ' ' + txt;
          }
        }
      }

      // Do not emit empty or whitespace-only groups: no text will be placed on top
      if (!groupText.trim()) continue;

      console.log(`[OcrManager] Merged Speech Bubble: "${groupText}" (${majorityDir}) from ${groupIndices.length} lines`);
      const groupScore = groupIndices.reduce((sum, idx) => sum + (workingScores[idx] || 1), 0) / groupIndices.length;

      // 1:1 Cotrans block font size: int(min(textline font sizes)) (textline_merge dispatch)
      const groupFontSize = Math.floor(Math.min(...groupIndices.map(idx => workingQuads[idx].font_size)));

      // 1:1 Cotrans average angle calculation and threshold snapping (textline_merge/__init__.py):
      // angle = rad2deg(mean(line angles)) - 90, snapped to 0 below 3 degrees
      const meanAngleRad = groupIndices.reduce((sum, idx) => sum + workingQuads[idx].angle, 0) / groupIndices.length;
      let angleDeg = (meanAngleRad * 180) / Math.PI - 90;
      if (Math.abs(angleDeg) < 3) {
        angleDeg = 0;
      }

      // 1:1 Cotrans min_rect computation (textblock.py min_rect property - ALWAYS 4 points)
      const groupPolygons = groupIndices.map(idx => workingQuads[idx].pts);
      const minRect = computeMinAreaRect(groupPolygons, angleDeg);
      const minBox = calculateBoundingBox(minRect);

      validFinalGroups.push(groupIndices);
      mergedTexts.push(groupText);
      mergedScores.push(groupScore);
      mergedPolygons.push(minRect);
      mergedBoxes.push({ x: minBox.x, y: minBox.y, w: minBox.width, h: minBox.height });
      mergedDirections.push(majorityDir);
      mergedFontSizes.push(groupFontSize);
      mergedAngles.push(angleDeg);
      // Cotrans used_rows: number of source OCR lines merged into this region.
      mergedLineCounts.push(groupIndices.length);
      // Prepared-line indices of this region, so pre-merge ownership can be projected onto it.
      mergedGroupLineIndices.push([...groupIndices]);
    }

    // Cotrans sort_regions (textblock.py:423): order blocks top-to-bottom, right-to-left for manga
    // or top-to-bottom, left-to-right for western comics, webtoons, and LTR scripts.
    // Graph connected-component order is arbitrary; without this, translation receives
    // bubbles in random spatial order which breaks cross-bubble context quality.
    // Candidates MUST be pre-sorted by centerY ascending (Cotrans line 426) — the
    // insertion logic below is only correct under that precondition.
    const rightToLeft = isRightToLeftReadingOrder(sourceLang, mergedDirections, mergedTexts);
    const rows: number[] = []; // indices into mergedBoxes, in panel reading order
    const candidates = mergedBoxes
      .map((b, index) => ({ index, centerY: b.y + b.h / 2 }))
      .sort((a, b) => a.centerY - b.centerY);
    for (const { index: cand } of candidates) {
      const b = mergedBoxes[cand];
      const centerY = b.y + b.h / 2;
      const centerX = b.x + b.w / 2;
      let placed = false;
      for (let i = 0; i < rows.length; i++) {
        const r = mergedBoxes[rows[i]];
        if (centerY > r.y + r.h) continue;
        if (centerY < r.y) {
          // pass the row: belongs after current row
          rows.splice(i + 1, 0, cand);
          placed = true;
          break;
        }
        // Same row band: right-to-left for manga reading order, or left-to-right for western/webtoon reading order
        const rCenterX = r.x + r.w / 2;
        if (rightToLeft ? centerX > rCenterX : centerX < rCenterX) {
          rows.splice(i, 0, cand);
          placed = true;
          break;
        }
      }
      if (!placed) rows.push(cand);
    }

    const pick = <T>(arr: T[]): T[] => rows.map(i => arr[i]);

    // Sound effects are artwork. They survive the noise filters by design (real SFX must not be
    // pruned as junk), which is exactly why they need their own state: a box that passed every
    // filter is otherwise assumed to be dialogue, so it gets translated and its art erased.
    const finalTexts = pick(mergedTexts);
    const finalScores = pick(mergedScores);

    // Classification runs on text plus one size ratio, so it works independently of bubble mode.
    // A dictionary hit catches lettering; the size ratio catches brush strokes
    // read as text; a bare glyph or two is never language.
    const finalBoxes = pick(mergedBoxes);
    const finalFontSizes = pick(mergedFontSizes);
    const finalLineCounts = pick(mergedLineCounts);
    const { glyphRatios, baseline } = OcrManager.computeGlyphRatios(
      finalBoxes, finalTexts, finalFontSizes, finalLineCounts,
    );
    if (baseline !== undefined) {
      console.log(`[OcrManager] Glyph baseline: ${baseline.toFixed(1)}px`);
    }
    const artwork: { index: number; kind: ArtworkKind }[] = [];
    const inBubbleFlags: boolean[] = [];
    finalTexts.forEach((text, index) => {
      // Ownership evidence for the classifiers: a block whose lines are balloon-owned is
      // dialogue context, which vetoes script-noise heuristics on short in-bubble text.
      const groupIndices = validFinalGroups[rows[index]];
      const inBubble = Boolean(
        buckets && groupIndices?.some((idx) => buckets[idx] !== FREE_TEXT_BUCKET),
      );
      inBubbleFlags[index] = inBubble;
      const block: OcrBlockDescriptor = {
        text,
        glyphRatio: glyphRatios[index],
        lineCount: finalLineCounts[index],
        score: finalScores[index],
        inBubble,
      };
      const match = this.artworkClassifier.classify(block);
      if (match.isArtwork && match.kind) artwork.push({ index, kind: match.kind });
    });
    if (artwork.length > 0) {
      console.log(
        `[OcrManager] Marked ${artwork.length} artwork block(s): ` +
        artwork.map((a) => {
          const ratio = glyphRatios[a.index];
          return `#${a.index} ${a.kind} "${finalTexts[a.index]}" ` +
            `(ratio=${ratio === undefined ? 'n/a' : ratio.toFixed(2)}, ` +
            `lines=${finalLineCounts[a.index]}, inBubble=${inBubbleFlags[a.index]}, ` +
            `score=${(finalScores[a.index] ?? 0).toFixed(2)})`;
        }).join(', ')
      );
    }

    // INVARIANT: Only inpaint regions where replacement text will actually be rendered!
    // If a line was suppressed (low confidence), filtered out as noise, or dropped from
    // the final text groups, no translated text will be drawn over it — so inpainting
    // must NEVER erase it (preventing empty, blanked-out speech bubbles).
    const maskPolygons: Point2D[][] = [];
    // Claimed orphan punctuation is not a renderable line, so it never enters workingQuads; keep
    // its quad keyed by owner raw line so a surviving owner still erases the source punctuation ink.
    const punctuationByOwner = new Map<number, Point2D[][]>();
    for (const [punctuationIndex, ownerIndex] of claimedPunctuationOwners) {
      const punctuationPolygon = rawPolygons[punctuationIndex];
      if (!punctuationPolygon) continue;
      const owned = punctuationByOwner.get(ownerIndex);
      if (owned) owned.push(punctuationPolygon);
      else punctuationByOwner.set(ownerIndex, [punctuationPolygon]);
    }
    // `rows` is the final text order, so a position in `sfxIndices` maps back to a merged group.
    // Under the 'translate-plainly' policy the caller wants the lettering erased and replaced, so
    // the preserve-only exclusion does not apply.
    // Fragments and drawing are never erased: nothing would be rendered in their place. Sound
    // effects and display lettering follow the policy.
    const artworkStrategy = resolveSfxPolicyStrategy(sfxPolicy);
    const preserved = artwork.filter((a) => isPreservedArtwork(a.kind, artworkStrategy));
    const sfxGroups = new Set(preserved.map((a) => rows[a.index]));
    for (const cand of rows) {
      if (sfxGroups.has(cand)) continue; // SFX lettering is art: never erased.
      const groupIndices = validFinalGroups[cand];
      if (!groupIndices) continue;
      for (const idx of groupIndices) {
        if (workingQuads[idx]?.pts) {
          maskPolygons.push(workingQuads[idx].pts);
        }
        const claimedPunctuation = punctuationByOwner.get(workingRawIndices[idx]);
        if (claimedPunctuation) {
          for (const punctuationPolygon of claimedPunctuation) {
            maskPolygons.push(punctuationPolygon);
          }
        }
      }
    }

    return {
      texts: pick(mergedTexts),
      artwork,
      polygons: pick(mergedPolygons),
      scores: pick(mergedScores),
      boxes: pick(mergedBoxes),
      directions: pick(mergedDirections),
      fontSizes: pick(mergedFontSizes),
      angles: pick(mergedAngles),
      lineCounts: pick(mergedLineCounts),
      groupLineIndices: pick(mergedGroupLineIndices),
      detectionScores: result.detectionScores,
      rawPolygons: maskPolygons,
      maskRawCanvas: result.maskRawCanvas
    };
  }

  /**
   * Process the image buffer to extract text and bounding boxes.
   *
   * @param imageBuffer - The raw ArrayBuffer of the image.
   * @param tier - OCR model tier.
   * @param context - Optional pipeline context. `sourceLang` activates language-aware
   * filters (XianScan lang.rs); `pageWidth`/`pageHeight` activate the geometry
   * pre-filter battery. All undefined = legacy behavior (no language/geometry filters).
   * @param onInitialization - Optional callback notified around genuine cold initialization.
   * @param options - Optional line-ownership policy; omitted keeps the single-bucket legacy merge.
   * @returns A promise that resolves to the standardized OCR result.
   */
  async processImage(
    imageBuffer: ArrayBuffer,
    tier: OcrTier = 'v6-small',
    context?: { sourceLang?: string; pageWidth?: number; pageHeight?: number; sfxPolicy?: SfxPolicyId },
    onInitialization?: InitializationLifecycleCallback,
    options?: { partitionLines?: (lines: PreparedPageLine[]) => Promise<number[]> },
  ): Promise<OcrResult> {
    const { engine, release } = await this.acquireEngine(tier, onInitialization);
    try {
      const rawResult = await engine.recognize(imageBuffer);
      return await this.mergeTextBlocks(rawResult, context, options);
    } finally {
      release();
    }
  }

  /**
   * Removes cached OCR files after active recognition completes and the session is unloaded.
   *
   * @param removeFiles - Family-specific Cache API removal operation.
   * @returns Result returned by the cache removal operation.
   */
  async deleteModel<T>(removeFiles: () => Promise<T>): Promise<T> {
    return this.serializeLifecycle(async () => {
      await this.waitForUsersToDrain();
      if (this.activeEngine) {
        await this.activeEngine.destroy();
        this.activeEngine = null;
        this.activeTier = null;
      }
      return removeFiles();
    });
  }

  /**
   * Unloads the engine from memory to free up VRAM/RAM.
   *
   * @returns A promise that resolves when cleanup is complete.
   */
  async cleanup(): Promise<void> {
    await this.serializeLifecycle(async () => {
      await this.waitForUsersToDrain();
      if (this.activeEngine) {
        await this.activeEngine.destroy();
        this.activeEngine = null;
        this.activeTier = null;
      }
    });
  }

  /**
   * Alias for cleanup to satisfy uniform subsystem manager interface.
   */
  async destroy(): Promise<void> {
    return this.cleanup();
  }
}

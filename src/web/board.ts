import { edgeBetween, type Grid } from '../engine/grid.ts';
import { canonicalFenceSides } from '../engine/rules/foreign.ts';
import { parseKey, type ShapeKey } from '../engine/shape.ts';
import type { Puzzle } from '../engine/types.ts';
import type { Hint, Mistake } from './analysis.ts';
import { Haptics } from './haptics.ts';
import { isBoardOverlay, isBoardViewportControl, preventBoardTouchDefault } from './boardTouch.ts';
import { visibleBounds, boardRotationTransform, pointOnRotatedBoard, sizeBoard, type BoardRotation } from './boardGeometry.ts';
import {
  borderEdgeCoord, borderEdgesOnStroke, nearestBorder, paintCellsOnStroke,
  type BoardPoint, type StrokeAxis,
} from './boardStroke.ts';
import {
  clampBoardView, defaultBoardView, movePinch, startPinch,
  type BoardView, type PinchStart, type ScreenPoint,
} from './boardViewport.ts';
import { HUES, NONE, PlayerState, WALL, huePool } from './model.ts';
import { boardDevicePixelRatio, completionAnimationActive, COMPLETION_FRAME_MS } from './renderPerformance.ts';
import { boardPalette, tintedPane } from './boardPalette.ts';
import { GlassTextureCache } from './art/glassMaterials.ts';
import { getTheme } from './theme.ts';

/** Resolve once on startup / theme changes; never read styles in the render loop. */
let palette = boardPalette('classic');
let paintColors = HUES.map((hue) => tintedPane(hue, palette));

export function refreshBoardPalette(): void {
  palette = boardPalette(getTheme());
  paintColors = HUES.map((hue) => tintedPane(hue, palette));
}
const CLUE_FONT = "'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, serif";
function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Rose Window shape glyphs (distinguishable by shape regardless of pane colour). */
export const ROSE_GLYPHS = ['○', '△', '□', '☆', '◇', '♡'] as const;

/** Watchtower dice-dot offsets (fraction of circle radius) for 1..4 regions. */
export const WATCHTOWER_DOTS: Record<number, readonly (readonly [number, number])[]> = {
  1: [[0, 0]],
  2: [[-0.42, 0.42], [0.42, -0.42]],
  3: [[-0.42, 0.42], [0, 0], [0.42, -0.42]],
  4: [[-0.42, -0.42], [0.42, -0.42], [-0.42, 0.42], [0.42, 0.42]],
};

/** Rotatable Palisade (fenceShape) canonical bitmask -> diamond sides [NW, NE, SW, SE]. */
export const FENCE_DIAMOND_SIDES: Record<number, readonly [number, number, number, number]> = {
  0: [0, 0, 0, 0],
  1: [0, 0, 0, 1],
  3: [1, 1, 0, 0],
  5: [0, 1, 1, 0],
  7: [0, 1, 1, 1],
  15: [1, 1, 1, 1],
};
const LONG_PRESS_MS = 450;
const MOVE_SLOP = 8;
const BOARD_ROTATION_KEY = 'pbp:boardRotation';

function savedBoardRotation(): BoardRotation {
  try {
    const value = Number(localStorage.getItem(BOARD_ROTATION_KEY));
    if (value === 0 || value === 90 || value === 180 || value === 270) return value;
  } catch { /* Storage may be unavailable in a private browser. */ }
  return 0;
}
/** a second tap on a just-cleared painted cell within this time walls its region instead */
const DOUBLE_TAP_MS = 320;
/** Border band width, as a fraction of the cell size on each side of an edge (was 0.2; halved). */
// Finger tolerance is measured in screen pixels and capped as a fraction of the cell.

export interface BoardCallbacks {
  /** called after any change to the player's marks */
  onChange(): void;
  /** area counter shown/hidden (long press on a cell) */
  onArea(info: { cell: number; count: number } | null): void;
  /** called when board interaction dismisses an active hint without making a change */
  onHintClear?(): void;
}

type Hit = { cell: number; zone: 'inner' | 'band'; edge: number };

/**
 * Canvas board with touch-first gestures. Nothing changes on pointer-down;
 * the gesture is decided by what happens next, so a drag that starts near a
 * border never leaves a stray wall behind:
 *   tap empty cell          start a new paint region (auto colour)
 *   tap painted cell        erase that cell (press-and-drag from it extends instead)
 *   double-tap painted cell walls the whole region (the first tap's erase is taken back)
 *   drag (from anywhere)    paint: extend the region of the start cell (never across a wall);
 *                           if the drag's first new cell is already part of that same
 *                           region, the whole stroke erases instead
 *   tap on a border         toggle a wall; drag along borders to draw/erase a continuous line
 *   right-click / drag      erase paint or delete borders
 *   long-press on a cell    show the size of its paint region, or of the empty area around it
 */
export class Board {
  readonly canvas: HTMLCanvasElement;
  /** wraps the canvas; receives the gestures (on iOS a switch on top of the canvas gets the touches) */
  private stage: HTMLElement;
  /** Clipped play area between the rule strip and the bottom toolbar. */
  private viewport: HTMLElement;
  /** the stone wall around the window (#board-wrap) */
  private wrap: HTMLElement;
  private resetViewButton: HTMLButtonElement;
  private rotateButton: HTMLButtonElement;
  private rotationAngle: HTMLElement;
  private rotation: BoardRotation = savedBoardRotation();
  private haptics: Haptics;
  private ctx: CanvasRenderingContext2D;
  puzzle: Puzzle | null = null;
  grid: Grid | null = null;
  ps: PlayerState | null = null;
  /** selected paint hue index (0..HUES.length-1), or null for automatic colour selection */
  selectedHue: number | null = null;
  /** when set, this state is drawn instead of the player's and input is ignored (solution reveal) */
  reveal: PlayerState | null = null;
  hint: Hint | Mistake | null = null;
  /** 1 = where to look, 2 = what to do */
  hintStage = 1;
  walkthrough: WalkthroughOverlay | null = null;
  /** cells violating a rule (drawn with dark-red hatching) */
  errors: Set<number> = new Set();
  /** fixed walls the player painted across (drawn hatched) */
  errorEdges: Set<number> = new Set();
  private hatch: CanvasPattern | null = null;
  private hatchKey = '';
  /** Largest bounding dimension among polyomino clues on the current puzzle (for uniform tile scale). */
  private maxPolyDim = 4;
  private resizeObserver: ResizeObserver | null = null;
  /** A single deterministic texture tile, replaced when theme/DPR/cell-scale changes. */
  private readonly grainCache = new GlassTextureCache();
  /** the window is finished by the player (lights up) */
  private complete = false;
  /** 0 = puzzle in progress, 1 = finished window; animated between the two */
  private lit = 0;
  private litFrom = 0;
  private litT0 = 0;
  private litDur = 1;
  /** when the play of light on the finished window began */
  private shineT0 = 0;
  private now = 0;
  private anim: number | null = null;
  private drawRequest: number | null = null;
  private cell = 64;
  private pad = 12;
  private offsetX = 0;
  private offsetY = 0;
  get angle(): BoardRotation { return this.rotation; }
  /** Drawing dimensions before any mobile display scaling. */
  private logicalWidth = 0;
  private logicalHeight = 0;
  private cb: BoardCallbacks;

  // Camera state: stage transform only; painting always uses logical canvas coordinates.
  private view: BoardView = defaultBoardView();
  private touchPoints = new Map<number, ScreenPoint>();
  private pinch: PinchStart | null = null;
  /** Prevent the remaining finger from painting when a pinch ends. */
  private blockPainting = false;

  // gesture state
  private pointerId = -1;
  private downButton = 0;
  private downPointerType = '';
  private downShift = false;
  /** Latest non-touch cursor position for Hold-Ctrl region area inspection. */
  private hoverClientPos: [number, number] | null = null;
  private ctrlInspecting = false;
  private ctrlInspectCell = -1;
  /** Touch slop is measured in visible screen pixels, not scaled board pixels. */
  private downClientPos: [number, number] = [0, 0];
  private downBoardPos: BoardPoint | null = null;
  private downHit: Hit | null = null;
  private moved = false;
  private changed = false;
  private gesture: 'none' | 'paint' | 'wall' | 'consumed' = 'none';
  private lastBoardPos: BoardPoint | null = null;
  private strokeWallValue: 0 | 1 = WALL;
  private wallAxis: StrokeAxis | null = null;
  private wallLineCoord = 0;
  private wallTurnOrigin: BoardPoint | null = null;
  private strokeEdges = new Set<number>();
  /** decided lazily, the first time a paint drag reaches a cell other than the start cell */
  private dragMode: 'extend' | 'erase' | null = null;
  private brush = 0;
  private longTimer: number | null = null;
  private areaCells: number[] | null = null;
  /** the painted cell a tap just cleared, for the double-tap that walls its region */
  private lastErase: { cell: number; at: number; rev: number } | null = null;

  constructor(canvas: HTMLCanvasElement, cb: BoardCallbacks) {
    this.canvas = canvas;
    this.stage = canvas.parentElement!;
    this.viewport = this.stage.parentElement!;
    this.wrap = this.viewport.parentElement!;
    this.resetViewButton = this.viewport.querySelector<HTMLButtonElement>('#board-reset')!;
    this.rotateButton = document.querySelector<HTMLButtonElement>('#board-rotate')!;
    this.rotationAngle = this.rotateButton.querySelector<HTMLElement>('#board-rotation-angle')!;
    this.rotationAngle.textContent = `${this.rotation}°`;
    this.ctx = canvas.getContext('2d')!;
    refreshBoardPalette();
    this.cb = cb;
    this.haptics = new Haptics(this.stage, canvas);
    // Listening and capturing on the viewport lets a second finger land in
    // the play-area margin, and preserves the gesture outside the stage.
    const viewport = this.viewport;
    viewport.addEventListener('pointerdown', (e) => this.onDown(e));
    viewport.addEventListener('pointermove', (e) => this.onMove(e));
    viewport.addEventListener('pointerup', (e) => this.onUp(e));
    viewport.addEventListener('pointercancel', (e) => this.onCancel(e));
    viewport.addEventListener('lostpointercapture', (e) => this.onCancel(e));
    viewport.addEventListener('pointerleave', (e) => {
      if (e.pointerType !== 'touch') {
        this.hoverClientPos = null;
        if (this.ctrlInspecting) this.clearCtrlArea();
      }
    });
    viewport.addEventListener('contextmenu', (e) => e.preventDefault());
    this.resetViewButton.addEventListener('click', () => this.resetView());
    this.rotateButton.addEventListener('click', () => this.rotateBoard());
    // Block browser zoom/selection during board gestures, but do not cancel
    // touchstart/touchend on the overlay buttons: that suppresses their click
    // events on Android WebView and mobile Chrome. iOS haptics instead relies
    // on native touch handling for the invisible switch over the board.
    if (!this.haptics.overlay) for (const t of ['touchstart', 'touchmove', 'touchend'] as const) {
      viewport.addEventListener(t, preventBoardTouchDefault, { passive: false });
    }
    window.addEventListener('resize', () => this.layout());
    window.addEventListener('blur', () => this.cancelInteraction());
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Control' && !e.repeat && this.pointerId === -1 && this.hoverClientPos) {
        this.ctrlInspecting = true;
        this.updateCtrlArea();
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.key === 'Control' && this.ctrlInspecting) this.clearCtrlArea();
    });
    if (typeof ResizeObserver === 'function') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.viewport.clientWidth > 0 && this.viewport.clientHeight > 0) this.layout();
      });
      this.resizeObserver.observe(viewport);
    }
  }

  setPuzzle(p: Puzzle, ps: PlayerState): void {
    this.puzzle = p;
    this.ps = ps;
    this.grid = ps.grid;
    let polyMax = 1;
    for (const clue of p.clues) {
      if (clue.type !== 'polyomino') continue;
      let w = 0;
      let h = 0;
      for (const [px, py] of parseKey(clue.shape)) {
        if (px + 1 > w) w = px + 1;
        if (py + 1 > h) h = py + 1;
      }
      polyMax = Math.max(polyMax, w, h);
    }
    this.maxPolyDim = polyMax;
    this.reveal = null;
    this.hint = null;
    this.errors = new Set();
    this.errorEdges = new Set();
    this.brush = 0;
    this.lastErase = null;
    this.areaCells = null;
    this.ctrlInspecting = false;
    this.ctrlInspectCell = -1;
    this.downHit = null;
    this.moved = false;
    this.changed = false;
    this.gesture = 'none';
    this.dragMode = null;
    this.cancelLongPress();
    this.touchPoints.clear();
    this.pinch = null;
    this.blockPainting = false;
    this.pointerId = -1;
    this.downBoardPos = null;
    this.lastBoardPos = null;
    this.wallAxis = null;
    this.wallTurnOrigin = null;
    this.strokeEdges.clear();
    this.haptics.end(false);
    this.grainCache.invalidate();
    this.resetView();
    // A different puzzle must not inherit an in-flight victory animation.
    if (this.anim !== null) cancelAnimationFrame(this.anim);
    if (this.drawRequest !== null) cancelAnimationFrame(this.drawRequest);
    this.anim = null;
    this.drawRequest = null;
    this.complete = false;
    this.lit = 0;
    this.litFrom = 0;
    this.canvas.classList.remove('lit');
    this.wrap.classList.remove('lit');
    this.layout();
  }

  // -- geometry ----------------------------------------------------------------

  layout(): void {
    if (!this.grid) return;
    const hasWatchtower = this.puzzle?.clues.some((c) => c.type === 'watchtower') ?? false;
    this.pad = hasWatchtower ? 16 : 12;
    // The flex viewport already excludes the rule strip and toolbar. Query
    // its actual inner dimensions instead of estimating the occupied space.
    const bounds = visibleBounds(this.grid);
    const size = sizeBoard(
      bounds.width, bounds.height,
      this.viewport.clientWidth, this.viewport.clientHeight, this.pad, this.rotation,
    );
    this.cell = size.cell;
    this.logicalWidth = size.logicalWidth;
    this.logicalHeight = size.logicalHeight;
    const dpr = boardDevicePixelRatio(window.devicePixelRatio || 1);
    // The CSS size retains logical aspect and input mapping, independently of DPR.
    this.canvas.style.width = `${size.displayWidth}px`;
    this.canvas.style.height = `${size.displayHeight}px`;
    const quarterTurn = this.rotation === 90 || this.rotation === 270;
    const width = Math.round((quarterTurn ? size.logicalHeight : size.logicalWidth) * dpr);
    const height = Math.round((quarterTurn ? size.logicalWidth : size.logicalHeight) * dpr);
    // Assigning canvas.width/height clears and reallocates its backing buffer.
    // Avoid doing so when a toolbar or completion status changes but its size does not.
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.ctx.setTransform(...boardRotationTransform(this.rotation, this.logicalWidth, this.logicalHeight, dpr));
    this.offsetX = bounds.left * this.cell;
    this.offsetY = bounds.top * this.cell;
    this.ctx.translate(-this.offsetX, -this.offsetY);
    this.applyView();
    this.draw();
  }

  /** Clockwise quarter-turns change only the view, never the puzzle state. */
  private rotateBoard(): void {
    this.stopPainting();
    this.touchPoints.clear();
    this.pinch = null;
    this.blockPainting = false;
    this.lastErase = null;
    if (this.hint) { this.hint = null; this.cb.onHintClear?.(); }
    this.rotation = ((this.rotation + 90) % 360) as BoardRotation;
    this.rotationAngle.textContent = `${this.rotation}°`;
    try {
      localStorage.setItem(BOARD_ROTATION_KEY, String(this.rotation));
    } catch { /* Rotating must work even without persistent storage. */ }
    // A different aspect ratio needs a fresh fit, not the previous zoom/pan.
    this.view = defaultBoardView();
    this.layout();
  }

  /** Show the entire board again without changing the puzzle's marks. */
  private resetView(): void {
    this.view = defaultBoardView();
    this.applyView();
  }

  private applyView(): void {
    this.view = clampBoardView(
      this.view,
      this.stage.clientWidth, this.stage.clientHeight,
      this.viewport.clientWidth, this.viewport.clientHeight,
    );
    const { zoom, panX, panY } = this.view;
    this.stage.style.transform = zoom === 1 ? '' : `translate(${panX}px, ${panY}px) scale(${zoom})`;
    this.resetViewButton.hidden = zoom === 1;
  }

  private beginPinch(): void {
    // A finger already painting is finalized without a new tap or wall.
    this.stopPainting();
    this.lastErase = null;
    this.blockPainting = true;
    const [a, b] = [...this.touchPoints.values()];
    const rect = this.stage.getBoundingClientRect();
    // getBoundingClientRect includes the existing CSS translation; recover the
    // center of the *untransformed* stage so a new pinch cannot jump.
    const stageCenter: ScreenPoint = [
      rect.left + rect.width / 2 - this.view.panX,
      rect.top + rect.height / 2 - this.view.panY,
    ];
    this.pinch = startPinch(a, b, this.view, stageCenter);
  }

  private updatePinch(): void {
    if (!this.pinch || this.touchPoints.size < 2) return;
    const [a, b] = [...this.touchPoints.values()];
    this.view = movePinch(
      this.pinch, a, b,
      this.stage.clientWidth, this.stage.clientHeight,
      this.viewport.clientWidth, this.viewport.clientHeight,
    );
    this.applyView();
  }

  private borderTolerance(pointerType = this.downPointerType): number {
    const scale = this.logicalWidth > 0
      ? this.canvas.getBoundingClientRect().width /
        (this.rotation === 90 || this.rotation === 270 ? this.logicalHeight : this.logicalWidth) : 1;
    const isMouse = pointerType !== '' && pointerType !== 'touch';
    const frac = isMouse ? 0.18 : 0.24;
    const px = isMouse ? 8 : 11;
    return Math.min(this.cell * frac, px / Math.max(0.1, scale));
  }

  private hit(px: number, py: number, pointerType = ''): Hit | null {
    const g = this.grid!;
    const x = Math.floor((px - this.pad) / this.cell);
    const y = Math.floor((py - this.pad) / this.cell);
    if (x < 0 || y < 0 || x >= g.w || y >= g.h) return null;
    const c = y * g.w + x;
    if (!g.active[c]) return null;
    const edge = nearestBorder(g, this.pad, this.cell, [px, py], this.borderTolerance(pointerType), null, 0.14);
    return edge >= 0 ? { cell: c, zone: 'band', edge } : { cell: c, zone: 'inner', edge: -1 };
  }

  private pos(e: PointerEvent): [number, number] {
    return this.boardPoint(e.clientX, e.clientY);
  }

  private boardPoint(clientX: number, clientY: number): [number, number] {
    const [x, y] = pointOnRotatedBoard(
      clientX, clientY,
      this.canvas.getBoundingClientRect(),
      this.logicalWidth, this.logicalHeight, this.rotation,
    );
    return [x + this.offsetX, y + this.offsetY];
  }

  // -- gestures ----------------------------------------------------------------

  private safeSetPointerCapture(pointerId: number): boolean {
    try {
      if (!this.viewport.hasPointerCapture(pointerId)) this.viewport.setPointerCapture(pointerId);
      return true;
    } catch {
      return false;
    }
  }

  private safeReleasePointerCapture(pointerId: number): void {
    try {
      if (this.viewport.hasPointerCapture(pointerId)) this.viewport.releasePointerCapture(pointerId);
    } catch { /* Pointer may already have been released or cancelled. */ }
  }

  private updateCtrlArea(): void {
    if (!this.ps || !this.grid || this.reveal || this.pointerId !== -1 || !this.hoverClientPos || document.querySelector('dialog[open]')) {
      this.clearCtrlArea();
      return;
    }
    const [px, py] = this.boardPoint(this.hoverClientPos[0], this.hoverClientPos[1]);
    const x = Math.floor((px - this.pad) / this.cell);
    const y = Math.floor((py - this.pad) / this.cell);
    if (x < 0 || y < 0 || x >= this.grid.w || y >= this.grid.h) {
      if (this.areaCells) {
        this.ctrlInspectCell = -1;
        this.areaCells = null;
        this.cb.onArea(null);
        this.requestDraw();
      }
      return;
    }
    const c = y * this.grid.w + x;
    if (!this.grid.active[c]) {
      if (this.areaCells) {
        this.ctrlInspectCell = -1;
        this.areaCells = null;
        this.cb.onArea(null);
        this.requestDraw();
      }
      return;
    }
    if (this.ctrlInspectCell === c && this.areaCells !== null) return;
    const { count, cells } = this.ps.areaOf(c);
    this.ctrlInspectCell = c;
    this.areaCells = cells;
    this.cb.onArea({ cell: c, count });
    this.requestDraw();
  }

  private clearCtrlArea(): void {
    this.ctrlInspecting = false;
    this.ctrlInspectCell = -1;
    if (this.areaCells) {
      this.areaCells = null;
      this.cb.onArea(null);
      this.requestDraw();
    }
  }

  /** Abort any active pointer drag/pinch cleanly before external mutations (undo, clear, etc.). */
  cancelInteraction(): void {
    // Edits already made by the aborted stroke stay on the board (and in the
    // undo history), so main still has to save them and refresh its UI.
    const changed = this.changed;
    this.cancelLongPress();
    if (this.pointerId !== -1) this.safeReleasePointerCapture(this.pointerId);
    for (const id of this.touchPoints.keys()) this.safeReleasePointerCapture(id);
    this.touchPoints.clear();
    this.pinch = null;
    this.blockPainting = false;
    this.lastErase = null;
    this.gesture = 'none';
    this.dragMode = null;
    this.brush = 0;
    this.ctrlInspecting = false;
    this.ctrlInspectCell = -1;
    if (this.areaCells) {
      this.areaCells = null;
      this.cb.onArea(null);
    }
    this.pointerId = -1;
    this.downHit = null;
    this.downBoardPos = null;
    this.lastBoardPos = null;
    this.wallAxis = null;
    this.wallTurnOrigin = null;
    this.strokeEdges.clear();
    this.haptics.end(false);
    this.changed = false;
    this.requestDraw();
    if (changed) this.cb.onChange();
  }

  private onDown(e: PointerEvent): void {
    if (!this.ps || this.reveal || isBoardViewportControl(e.target) || isBoardOverlay(e.target)) return;
    if (e.pointerType === 'touch') {
      // A third finger must not replace either of the two tracked fingers.
      if (this.touchPoints.size >= 2) return;
      if (!this.safeSetPointerCapture(e.pointerId)) return;
      this.touchPoints.set(e.pointerId, [e.clientX, e.clientY]);
      if (this.touchPoints.size === 2) {
        e.preventDefault();
        this.beginPinch();
        return;
      }
    } else if (e.button !== 0 && e.button !== 2) {
      return;
    }
    if (this.blockPainting || this.pointerId !== -1) return;
    const p = this.pos(e);
    const hit = this.hit(p[0], p[1], e.pointerType);
    if (!hit) return;
    e.preventDefault();
    if (this.ctrlInspecting) this.clearCtrlArea();
    const isMouse = e.pointerType !== 'touch';
    const isRight = isMouse && e.button === 2;
    this.pointerId = e.pointerId;
    this.downButton = e.button;
    this.downPointerType = e.pointerType;
    this.downShift = isMouse && !isRight && e.shiftKey;
    this.safeSetPointerCapture(e.pointerId);
    this.haptics.begin();
    this.downClientPos = [e.clientX, e.clientY];
    this.downBoardPos = p;
    this.downHit = hit;
    this.moved = false;
    this.changed = false;
    this.gesture = 'none';
    this.dragMode = null;
    this.lastBoardPos = p;
    this.wallAxis = null;
    this.wallTurnOrigin = null;
    this.strokeEdges.clear();
    // Left click & touch toggle borders (add on empty edge, delete on existing wall);
    // right click deletes borders only.
    this.strokeWallValue = isRight
      ? NONE
      : (hit.edge >= 0 && this.ps.edge[hit.edge] === WALL ? NONE : WALL);
    if (this.hint !== null) {
      this.hint = null;
      this.cb.onHintClear?.();
      this.requestDraw();
    }
    const ps = this.ps;
    // Nothing is changed yet: a wall waits for release, paint waits for a tap or a move.
    this.brush = isRight ? 0 : ps.paint[hit.cell];
    // Touch keeps long-press area inspection; desktop uses Hold Ctrl instead.
    if (isMouse || hit.zone === 'band' || isRight) return;
    this.startLongPress(() => {
      const { count, cells } = ps.areaOf(hit.cell);
      this.areaCells = cells;
      this.cb.onArea({ cell: hit.cell, count });
      this.gesture = 'consumed';
      this.requestDraw();
    });
  }

  private applyWallEdge(edge: number): void {
    const ps = this.ps;
    if (!ps || edge < 0 || this.strokeEdges.has(edge)) return;
    this.strokeEdges.add(edge);
    if (!ps.fixed[edge] && ps.edge[edge] !== this.strokeWallValue) {
      this.change(() => ps.setEdge(edge, this.strokeWallValue));
    }
  }

  private onMove(e: PointerEvent): void {
    if (e.pointerType !== 'touch') {
      this.hoverClientPos = [e.clientX, e.clientY];
      if (this.pointerId === -1) {
        if (e.ctrlKey) {
          this.ctrlInspecting = true;
          this.updateCtrlArea();
        } else if (this.ctrlInspecting) {
          this.clearCtrlArea();
        }
      }
    }
    if (this.touchPoints.has(e.pointerId)) {
      this.touchPoints.set(e.pointerId, [e.clientX, e.clientY]);
      if (this.pinch) {
        e.preventDefault();
        this.updatePinch();
        return;
      }
    }
    if (this.blockPainting || !this.ps || e.pointerId !== this.pointerId) return;
    if (e.pointerType !== 'touch') {
      const expectedMask = this.downButton === 2 ? 2 : 1;
      if ((e.buttons & expectedMask) === 0) {
        this.releasePointer(e, false);
        return;
      }
    }
    const p = this.pos(e);
    if (!this.moved && Math.hypot(e.clientX - this.downClientPos[0], e.clientY - this.downClientPos[1]) > MOVE_SLOP) {
      this.moved = true;
      this.cancelLongPress();
    }
    if (!this.moved || this.gesture === 'consumed') return;
    const ps = this.ps;
    const start = this.downHit!;
    const from = this.lastBoardPos ?? this.pos(e);
    const isMouse = this.downPointerType !== 'touch';
    const isRight = isMouse && this.downButton === 2;
    const tol = this.borderTolerance();
    // Require the pointer to enter the inner 50% of an edge segment before
    // adding/deleting it during a sweep so slight overshoot onto an adjacent
    // block never alters an unwanted border.
    const STROKE_EDGE_MARGIN = 0.25;

    if (this.gesture === 'none') {
      const startPos = this.downBoardPos ?? from;
      const dx = Math.abs(p[0] - startPos[0]);
      const dy = Math.abs(p[1] - startPos[1]);
      const dragAxis: StrokeAxis = dx >= dy ? 'horizontal' : 'vertical';
      const startAxisEdge = nearestBorder(ps.grid, this.pad, this.cell, startPos, tol, dragAxis);
      const curAxisEdge = nearestBorder(ps.grid, this.pad, this.cell, p, tol, dragAxis);
      // An intentional line drag must begin on a boundary and travel along that boundary axis.
      // For right-drag on a painted cell, only lock into border-delete mode if there is actually
      // a removable player wall on that border; otherwise erase the painted tile underneath.
      const alongBorder = start.zone === 'band' && startAxisEdge >= 0 && curAxisEdge >= 0;
      const hasStartWall = startAxisEdge >= 0 && !ps.fixed[startAxisEdge] && ps.edge[startAxisEdge] === WALL;
      const hasCurWall = curAxisEdge >= 0 && !ps.fixed[curAxisEdge] && ps.edge[curAxisEdge] === WALL;
      const rightBorderSweep = isRight && (
        hasStartWall
        || (!ps.paint[start.cell] && (alongBorder || (startAxisEdge >= 0 && hasCurWall)))
      );
      this.gesture = (!isRight && alongBorder) || rightBorderSweep ? 'wall' : 'paint';
      if (this.gesture === 'wall') {
        const anchorEdge = startAxisEdge >= 0 ? startAxisEdge : curAxisEdge >= 0 ? curAxisEdge : start.edge;
        if (anchorEdge >= 0) {
          // Determine add vs delete from the actual edge along the drag axis (not a perpendicular corner edge).
          if (!isRight) {
            this.strokeWallValue = ps.edge[anchorEdge] === WALL ? NONE : WALL;
          }
          const info = borderEdgeCoord(ps.grid, this.pad, this.cell, anchorEdge);
          this.wallAxis = info.axis;
          this.wallLineCoord = info.coord;
          this.wallTurnOrigin = startPos;
          // Ensure a border drag starting near a corner (0.14..0.25) never skips its anchor edge.
          if (startAxisEdge >= 0) this.applyWallEdge(anchorEdge);
          const initialEdges = borderEdgesOnStroke(ps.grid, this.pad, this.cell, startPos, p, tol, this.wallAxis, STROKE_EDGE_MARGIN);
          for (const edge of initialEdges) {
            const eInfo = borderEdgeCoord(ps.grid, this.pad, this.cell, edge);
            if (Math.abs(eInfo.coord - this.wallLineCoord) <= 1) this.applyWallEdge(edge);
          }
        }
        this.lastBoardPos = p;
        return;
      }
      if (this.gesture === 'paint') {
        if (isRight) {
          if (ps.paint[start.cell]) this.change(() => ps.erasePaint(start.cell));
        } else if (!this.brush) {
          this.change(() => { this.brush = ps.newRegion(start.cell, this.selectedHue ?? undefined); });
        }
      }
    }
    if (this.gesture === 'wall') {
      if (!this.wallAxis) {
        const dx = Math.abs(p[0] - from[0]);
        const dy = Math.abs(p[1] - from[1]);
        const axis: StrokeAxis = dx >= dy ? 'horizontal' : 'vertical';
        const hitEdge = nearestBorder(ps.grid, this.pad, this.cell, p, tol, axis, STROKE_EDGE_MARGIN);
        if (hitEdge >= 0) {
          if (!isRight) {
            this.strokeWallValue = ps.edge[hitEdge] === WALL ? NONE : WALL;
          }
          const info = borderEdgeCoord(ps.grid, this.pad, this.cell, hitEdge);
          this.wallAxis = info.axis;
          this.wallLineCoord = info.coord;
          this.wallTurnOrigin = p;
          this.applyWallEdge(hitEdge);
        }
        this.lastBoardPos = p;
        return;
      }
      const perpDist = this.wallAxis === 'horizontal'
        ? Math.abs(p[1] - this.wallLineCoord)
        : Math.abs(p[0] - this.wallLineCoord);
      const turnOrigin = this.wallTurnOrigin ?? from;
      const alongDelta = this.wallAxis === 'horizontal'
        ? Math.abs(p[0] - turnOrigin[0])
        : Math.abs(p[1] - turnOrigin[1]);
      const perpDelta = this.wallAxis === 'horizontal'
        ? Math.abs(p[1] - turnOrigin[1])
        : Math.abs(p[0] - turnOrigin[0]);
      const stayBand = tol;
      const turnThreshold = Math.max(this.cell * 0.34, tol * 1.6);
      if (perpDist <= stayBand) {
        this.wallTurnOrigin = p;
        for (const edge of borderEdgesOnStroke(ps.grid, this.pad, this.cell, from, p, tol, this.wallAxis, STROKE_EDGE_MARGIN)) {
          const eInfo = borderEdgeCoord(ps.grid, this.pad, this.cell, edge);
          if (Math.abs(eInfo.coord - this.wallLineCoord) <= 1) this.applyWallEdge(edge);
        }
      } else if (perpDist >= turnThreshold && perpDelta > alongDelta * 1.4) {
        const nextAxis: StrokeAxis = this.wallAxis === 'horizontal' ? 'vertical' : 'horizontal';
        const turnEdge = nearestBorder(ps.grid, this.pad, this.cell, p, tol, nextAxis, STROKE_EDGE_MARGIN);
        if (turnEdge >= 0) {
          const info = borderEdgeCoord(ps.grid, this.pad, this.cell, turnEdge);
          this.wallAxis = info.axis;
          this.wallLineCoord = info.coord;
          this.wallTurnOrigin = p;
          for (const edge of borderEdgesOnStroke(ps.grid, this.pad, this.cell, turnOrigin, p, tol, this.wallAxis, STROKE_EDGE_MARGIN)) {
            const eInfo = borderEdgeCoord(ps.grid, this.pad, this.cell, edge);
            if (Math.abs(eInfo.coord - this.wallLineCoord) <= 1) this.applyWallEdge(edge);
          }
        }
      } else if (perpDist >= this.cell * 0.72) {
        const parallelEdge = nearestBorder(ps.grid, this.pad, this.cell, p, tol, this.wallAxis, STROKE_EDGE_MARGIN);
        if (parallelEdge >= 0) {
          const info = borderEdgeCoord(ps.grid, this.pad, this.cell, parallelEdge);
          this.wallLineCoord = info.coord;
          this.wallTurnOrigin = p;
          this.applyWallEdge(parallelEdge);
        }
      }
      this.lastBoardPos = p;
      return;
    }
    // Replay all intermediate cells (fast or coalesced touch events may skip many).
    for (const cell of paintCellsOnStroke(ps.grid, this.pad, this.cell, from, p)) {
      if (isRight) {
        if (ps.paint[cell]) this.change(() => ps.erasePaint(cell));
        continue;
      }
      if (!this.brush) continue;
      if (this.dragMode === null && cell !== start.cell) {
        this.dragMode = ps.paint[cell] === this.brush ? 'erase' : 'extend';
        if (this.dragMode === 'erase' && ps.paint[start.cell]) {
          this.change(() => ps.erasePaint(start.cell));
        }
      }
      if (this.dragMode === 'erase') {
        if (ps.paint[cell]) this.change(() => ps.erasePaint(cell));
      } else if (ps.canExtend(cell, this.brush)) {
        this.change(() => ps.extend(cell, this.brush, this.selectedHue !== null));
      }
    }
    this.lastBoardPos = p;
  }

  private onUp(e: PointerEvent): void {
    this.releasePointer(e, true);
  }

  private onCancel(e: PointerEvent): void {
    this.releasePointer(e, false);
  }

  private releasePointer(e: PointerEvent, allowTap: boolean): void {
    this.touchPoints.delete(e.pointerId);
    this.safeReleasePointerCapture(e.pointerId);
    if (this.blockPainting) {
      if (this.touchPoints.size < 2) this.pinch = null;
      if (this.touchPoints.size === 0) this.blockPainting = false;
      return; // No painting when one finger remains after a pinch.
    }
    if (e.pointerId !== this.pointerId) return;
    this.pointerId = -1;
    this.cancelLongPress();
    if (this.areaCells) {
      this.areaCells = null;
      this.cb.onArea(null);
      this.requestDraw();
    }
    const ps = this.ps;
    const hit = this.downHit;
    if (!ps || !hit) {
      this.haptics.end(false);
      return;
    }
    const isMouse = this.downPointerType !== 'touch';
    const isRight = isMouse && this.downButton === 2;
    const isShift = this.downShift;
    this.downShift = false;
    const tap = allowTap && !this.moved && this.gesture === 'none';
    const now = performance.now();
    // Touch keeps double-tap region bordering; desktop uses Shift + Left-click.
    const doubleTap = !isMouse && !isRight && tap && hit.zone === 'inner'
      && this.lastErase !== null
      && this.lastErase.cell === hit.cell
      && this.lastErase.rev === ps.revision
      && now - this.lastErase.at < DOUBLE_TAP_MS;
    this.lastErase = null;
    if (doubleTap) {
      // Second tap on the cell the first tap cleared: take the erase back and
      // wall the region instead.
      ps.discardLastChange();
      const id = ps.paint[hit.cell];
      if (id) {
        const hasUnfixedBorder = ps.regionCells(id).some((c) => {
          const es = ps.grid.adjEdge[c];
          for (let i = 0; i < es.length; i++) {
            if (ps.paint[ps.grid.adj[c][i]] !== id && !ps.fixed[es[i]]) return true;
          }
          return false;
        });
        if (hasUnfixedBorder) this.change(() => ps.wallAround(id));
        else this.changed = true;
      } else this.changed = true;
    } else if (tap && isShift && ps.paint[hit.cell]) {
      // Shift + Left-click on a painted cell borders (or unborders) its whole region.
      const id = ps.paint[hit.cell];
      const hasUnfixedBorder = ps.regionCells(id).some((c) => {
        const es = ps.grid.adjEdge[c];
        for (let i = 0; i < es.length; i++) {
          if (ps.paint[ps.grid.adj[c][i]] !== id && !ps.fixed[es[i]]) return true;
        }
        return false;
      });
      if (hasUnfixedBorder) this.change(() => ps.wallAround(id));
    } else if (tap && hit.zone === 'band' && (!isRight || (!ps.fixed[hit.edge] && ps.edge[hit.edge] === WALL))) {
      // Left click & touch toggle a border; right click deletes an existing player border
      // (if no player border exists on that edge, fall through to erase the painted tile).
      if (!ps.fixed[hit.edge]) {
        if (isRight) {
          this.change(() => ps.setEdge(hit.edge, NONE));
        } else {
          this.change(() => ps.toggleWall(hit.edge));
        }
      }
    } else if (tap && ps.paint[hit.cell]) {
      const regionId = ps.paint[hit.cell];
      if (!isRight && this.selectedHue !== null && ps.hue[regionId] !== this.selectedHue) {
        this.change(() => ps.recolorRegion(regionId, this.selectedHue!));
      } else {
        // a plain tap/right-click on a painted cell erases it
        this.change(() => ps.erasePaint(hit.cell));
        if (!isMouse && !isRight) this.lastErase = { cell: hit.cell, at: now, rev: ps.revision };
      }
    } else if (tap && !isRight) {
      this.change(() => ps.newRegion(hit.cell, this.selectedHue ?? undefined));
    }
    this.haptics.end(allowTap && this.changed);
    if (this.changed) this.cb.onChange();
    this.changed = false;
    this.downHit = null;
    this.downBoardPos = null;
    this.lastBoardPos = null;
    this.wallAxis = null;
    this.wallTurnOrigin = null;
    this.strokeEdges.clear();
    this.requestDraw();
  }

  /** Finish a pending paint stroke when a second finger joins. */
  private stopPainting(): void {
    this.cancelLongPress();
    if (this.areaCells) {
      this.areaCells = null;
      this.cb.onArea(null);
    }
    this.pointerId = -1;
    this.downHit = null;
    this.downBoardPos = null;
    this.lastBoardPos = null;
    this.wallAxis = null;
    this.wallTurnOrigin = null;
    this.strokeEdges.clear();
    this.haptics.end(false);
    if (this.changed) this.cb.onChange();
    this.changed = false;
    this.requestDraw();
  }

  /** Apply a state change inside one undo step per gesture. */
  private change(fn: () => void): void {
    if (!this.ps) return;
    if (!this.changed) {
      this.ps.beginChange();
      this.changed = true;
    }
    fn();
    this.haptics.tick();
    this.requestDraw();
  }

  private startLongPress(fn: () => void): void {
    this.cancelLongPress();
    this.longTimer = window.setTimeout(() => {
      this.longTimer = null;
      fn();
    }, LONG_PRESS_MS);
  }

  private cancelLongPress(): void {
    if (this.longTimer !== null) {
      clearTimeout(this.longTimer);
      this.longTimer = null;
    }
  }

  // -- drawing -------------------------------------------------------------------

  private edgeSegment(e: number): [number, number, number, number] {
    const g = this.grid!;
    const a = g.edgeA[e];
    const ax = a % g.w;
    const ay = (a - ax) / g.w;
    const s = this.cell;
    const p = this.pad;
    if (g.edgeB[e] === a + 1) {
      const x = p + (ax + 1) * s;
      return [x, p + ay * s, x, p + (ay + 1) * s];
    }
    const y = p + (ay + 1) * s;
    return [p + ax * s, y, p + (ax + 1) * s, y];
  }

  /**
   * Completion: the window "lights up". The player's borders become leading,
   * the glass deepens and glows, cutting lines and clues fade, and light plays
   * over the glass for as long as the window stays finished. Never used for
   * the solution reveal.
   */
  setComplete(done: boolean): void {
    if (done === this.complete) return;
    this.complete = done;
    this.canvas.classList.toggle('lit', done);
    this.wrap.classList.toggle('lit', done);
    if (prefersReducedMotion()) {
      if (this.anim !== null) {
        cancelAnimationFrame(this.anim);
        this.anim = null;
      }
      this.lit = done ? 1 : 0;
      this.litFrom = this.lit;
      this.draw();
      return;
    }
    this.litFrom = this.lit;
    this.litT0 = performance.now();
    this.litDur = done ? 1100 : 350;
    if (done) this.shineT0 = this.litT0 + 400;
    if (this.anim === null) this.anim = requestAnimationFrame((t) => this.tick(t));
  }

  /** One animation frame: the light ramp, then the play of light while finished. */
  private tick(now: number): void {
    const k = Math.min(1, (now - this.litT0) / this.litDur);
    const ease = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    this.lit = this.litFrom + ((this.complete ? 1 : 0) - this.litFrom) * ease;
    // the play of light is slow: half the frame rate is plenty once the ramp is over
    const more = completionAnimationActive(
      now, this.litT0, this.litDur, this.shineT0,
      this.complete, prefersReducedMotion(), this.reveal !== null,
    );
    // Paint at most ~30 FPS during the short transition; always draw its final frame.
    if (now - this.now >= COMPLETION_FRAME_MS || !more) {
      this.now = now;
      this.draw();
    }
    this.anim = more ? requestAnimationFrame((t) => this.tick(t)) : null;
  }

  /** Schedule at most one board draw per browser frame during rapid input. */
  requestDraw(): void {
    if (this.drawRequest !== null) return;
    this.drawRequest = requestAnimationFrame(() => {
      this.drawRequest = null;
      this.draw();
    });
  }

  /**
   * Light on the finished glass: a sunbeam sweeping across the window (strong
   * once, then faintly every so often) and two soft patches of light that drift
   * slowly, as if clouds were passing outside.
   */
  private drawShine(): void {
    const g = this.grid!;
    const ctx = this.ctx;
    const s = this.cell;
    const pad = this.pad;
    const t = (this.now - this.shineT0) / 1000;
    if (t < 0) return;
    const W = g.w * s;
    const H = g.h * s;
    ctx.save();
    ctx.beginPath();
    for (let c = 0; c < g.cells; c++) if (g.active[c]) ctx.rect(pad + (c % g.w) * s, pad + Math.floor(c / g.w) * s, s, s);
    ctx.clip();

    // drifting patches of light
    const cx = pad + W / 2;
    const cy = pad + H / 2;
    const R = Math.max(W, H);
    const patches: [number, number, number, number][] = [
      [cx + 0.32 * W * Math.sin(t * 0.21), cy + 0.28 * H * Math.cos(t * 0.17 + 1), 0.55 * R, 0.2],
      [cx + 0.3 * W * Math.cos(t * 0.13 + 2), cy + 0.3 * H * Math.sin(t * 0.19 + 3), 0.45 * R, 0.14],
    ];
    const fade = Math.min(1, t / 2.5);
    for (const [px, py, r, a] of patches) {
      const grad = ctx.createRadialGradient(px, py, 0, px, py, r);
      grad.addColorStop(0, `rgba(255,244,220,${a * fade})`);
      grad.addColorStop(1, 'rgba(255,244,220,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(pad, pad, W, H);
    }

    // sunbeam: a soft diagonal band crossing the window from top-left to bottom-right
    const PERIOD = 14;
    const SWEEP = 2.4;
    const phase = t % PERIOD;
    if (phase < SWEEP) {
      const first = t < PERIOD;
      const u = phase / SWEEP;
      const eased = u * u * (3 - 2 * u);
      const d = Math.SQRT1_2;
      const pMin = (pad + pad) * d;
      const pMax = (pad + W + pad + H) * d;
      const w = 0.18 * (pMax - pMin);
      const c = pMin - w + (pMax - pMin + 2 * w) * eased;
      const grad = ctx.createLinearGradient((c - w) * d, (c - w) * d, (c + w) * d, (c + w) * d);
      const a = (first ? 0.8 : 0.4) * Math.sin(Math.PI * u);
      grad.addColorStop(0, 'rgba(255,250,235,0)');
      grad.addColorStop(0.35, `rgba(255,250,235,${a * 0.35})`);
      grad.addColorStop(0.5, `rgba(255,252,240,${a})`);
      grad.addColorStop(0.65, `rgba(255,250,235,${a * 0.35})`);
      grad.addColorStop(1, 'rgba(255,250,235,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(pad, pad, W, H);
    }
    ctx.restore();
  }

  draw(): void {
    // A forced layout/animation draw supersedes a pending input redraw.
    if (this.drawRequest !== null) {
      cancelAnimationFrame(this.drawRequest);
      this.drawRequest = null;
    }
    const g = this.grid;
    const p = this.puzzle;
    const ps = this.reveal ?? this.ps;
    const ctx = this.ctx;
    if (!g || !p || !ps) return;
    const s = this.cell;
    const pad = this.pad;
    const lit = this.reveal ? 0 : this.lit;
    // Clear in device pixels: the board drawing transform may be rotated.
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.restore();
    const theme = getTheme();
    const dpr = window.devicePixelRatio || 1;
    const nextHatchKey = `${theme}:${dpr}`;
    if (!this.hatch || this.hatchKey !== nextHatchKey) {
      this.hatch = makeHatch(ctx, theme, dpr);
      this.hatchKey = nextHatchKey;
    }
    const grain = this.grainCache.get(ctx, theme, dpr, s);
    const cellX = (c: number) => pad + (c % g.w) * s;
    const cellY = (c: number) => pad + Math.floor(c / g.w) * s;

    // -- glass ------------------------------------------------------------------
    // Each paint region is one pane: a flat colour, then light coming through
    // from behind (a radial highlight over the pane), then the grain of the glass.
    const panes = new Map<number, { x0: number; y0: number; x1: number; y1: number; cells: number[] }>();
    for (let c = 0; c < g.cells; c++) {
      if (!g.active[c]) continue;
      const id = ps.paint[c];
      const x = c % g.w;
      const y = (c - x) / g.w;
      let b = panes.get(id);
      if (!b) panes.set(id, (b = { x0: x, y0: y, x1: x, y1: y, cells: [] }));
      b.x0 = Math.min(b.x0, x);
      b.y0 = Math.min(b.y0, y);
      b.x1 = Math.max(b.x1, x);
      b.y1 = Math.max(b.y1, y);
      b.cells.push(c);
    }
    for (const [id, b] of panes) {
      const painted = id > 0;
      const base = painted ? (paintColors[ps.hue[id] ?? 0] ?? paintColors[0]) : palette.clearGlass;
      ctx.save();
      ctx.beginPath();
      for (const c of b.cells) ctx.rect(cellX(c), cellY(c), s, s);
      ctx.clip();
      ctx.fillStyle = painted && lit > 0 ? mix(base, deepen(base), lit) : base;
      ctx.fillRect(pad + b.x0 * s, pad + b.y0 * s, (b.x1 - b.x0 + 1) * s, (b.y1 - b.y0 + 1) * s);
      if (painted) {
        // light behind the pane, centred a little above the middle
        const cx = pad + ((b.x0 + b.x1 + 1) / 2) * s;
        const cy = pad + ((b.y0 + b.y1 + 1) / 2) * s - s * 0.15;
        const r = Math.max(b.x1 - b.x0 + 1, b.y1 - b.y0 + 1) * s * 0.8;
        const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
        grad.addColorStop(0, `rgba(255,255,255,${palette.paintHighlightCenter + 0.25 * lit})`);
        grad.addColorStop(0.55, `rgba(255,255,255,${palette.paintHighlightMid + 0.1 * lit})`);
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(cx - r, cy - r, 2 * r, 2 * r);
        ctx.fillStyle = `rgba(20,10,40,${0.05 * (1 - lit)})`;
        ctx.fillRect(pad + b.x0 * s, pad + b.y0 * s, (b.x1 - b.x0 + 1) * s, (b.y1 - b.y0 + 1) * s);
      } else {
        // clear glass: cool, with a faint sheen from the top-left
        const grad = ctx.createLinearGradient(pad + b.x0 * s, pad + b.y0 * s, pad + (b.x1 + 1) * s, pad + (b.y1 + 1) * s);
        grad.addColorStop(0, palette.emptySheen);
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(pad + b.x0 * s, pad + b.y0 * s, (b.x1 - b.x0 + 1) * s, (b.y1 - b.y0 + 1) * s);
      }
      if (grain) {
        ctx.globalAlpha = painted ? 0.85 : 0.45;
        ctx.fillStyle = grain;
        ctx.fillRect(pad + b.x0 * s, pad + b.y0 * s, (b.x1 - b.x0 + 1) * s, (b.y1 - b.y0 + 1) * s);
        ctx.globalAlpha = 1;
      }
      ctx.restore();
    }
    // cells that carry a clue: their error hatching leaves the middle clear so the clue stays readable
    const clueCells = new Set<number>();
    for (const clue of p.clues) {
      if (
        clue.type === 'areaNumber' || clue.type === 'polyomino' || clue.type === 'palisade' ||
        clue.type === 'fenceShape' || clue.type === 'compass' ||
        clue.type === 'replicas' || clue.type === 'calipers' || clue.type === 'anchor' ||
        clue.type === 'balloon' || clue.type === 'balance' || clue.type === 'areaAffinity' ||
        clue.type === 'polyominoAffinity'
      ) clueCells.add(clue.cell);
      else if (clue.type === 'rose') for (const sym of clue.symbols) clueCells.add(sym.cell);
    }
    // Lunar Lights DLC: etched glass swirl filigree overlay and dashed material seams
    const etchedSet = p.etched?.length ? new Set(p.etched) : null;
    if (etchedSet) {
      ctx.save();
      for (const c of etchedSet) {
        if (!g.active[c]) continue;
        const x = cellX(c), y = cellY(c);
        ctx.fillStyle = theme === 'dark' ? 'rgba(8,10,18,0.28)' : 'rgba(22,18,32,0.16)';
        ctx.fillRect(x, y, s, s);
        ctx.strokeStyle = theme === 'dark' ? 'rgba(225,220,255,0.20)' : 'rgba(20,16,28,0.20)';
        ctx.lineWidth = Math.max(0.85, s * 0.025);
        const swirls: [number, number, number][] = [
          [0.26, 0.30, 0.14], [0.74, 0.28, 0.12], [0.30, 0.74, 0.12], [0.72, 0.70, 0.15],
        ];
        for (const [fx, fy, fr] of swirls) {
          const sx = x + fx * s, sy = y + fy * s, sr = fr * s;
          ctx.beginPath();
          ctx.arc(sx, sy, sr, 0, Math.PI * 1.55);
          ctx.arc(sx, sy, sr * 0.52, Math.PI * 1.55, Math.PI * 0.25, true);
          ctx.stroke();
        }
      }
      // Subtle dashed seam between adjacent etched and pristine cells
      ctx.strokeStyle = theme === 'dark' ? 'rgba(240,235,255,0.34)' : 'rgba(25,20,18,0.34)';
      ctx.lineWidth = Math.max(1, s * 0.026);
      ctx.setLineDash([Math.max(2.5, s * 0.075), Math.max(2, s * 0.06)]);
      ctx.beginPath();
      for (let e = 0; e < g.edges; e++) {
        if (ps.edge[e] !== NONE || ps.fixed[e]) continue;
        if (etchedSet.has(g.edgeA[e]) === etchedSet.has(g.edgeB[e])) continue;
        const [x1, y1, x2, y2] = this.edgeSegment(e);
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }
    for (let c = 0; c < g.cells; c++) {
      if (!g.active[c]) continue;
      if (this.errors.has(c) && this.hatch) {
        ctx.fillStyle = this.hatch;
        const x = cellX(c);
        const y = cellY(c);
        if (clueCells.has(c)) {
          const t = Math.max(6, s * 0.2);
          ctx.fillRect(x, y, s, t);
          ctx.fillRect(x, y + s - t, s, t);
          ctx.fillRect(x, y + t, t, s - 2 * t);
          ctx.fillRect(x + s - t, y + t, t, s - 2 * t);
        } else {
          ctx.fillRect(x, y, s, s);
        }
      }
      if (this.areaCells?.includes(c)) {
        ctx.fillStyle = palette.areaHighlight;
        ctx.fillRect(cellX(c), cellY(c), s, s);
      }
    }

    // cutting lines between cells whose border is undecided (they vanish when the window is done)
    if (lit < 1) {
      ctx.strokeStyle = palette.undecided;
      ctx.globalAlpha = 1 - lit;
      ctx.lineWidth = 1;
      ctx.lineCap = 'butt';
      const dashes = s >= 56 ? 8 : s >= 40 ? 7 : 6;
      const unit = s / (dashes * 2 - 1);
      ctx.setLineDash([unit, unit]);
      ctx.beginPath();
      for (let e = 0; e < g.edges; e++) {
        if (ps.edge[e] !== NONE || ps.fixed[e]) continue;
        const [x1, y1, x2, y2] = this.edgeSegment(e);
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.setLineDash([]);
    }

    // Hint stage-1 tint underneath clues so clue ink stays legible.
    if (this.hint?.kind === 'step') {
      const h = this.hint;
      ctx.fillStyle = theme === 'dark' ? 'rgba(251,191,36,0.28)' : 'rgba(255,196,0,0.34)';
      for (const c of h.region) ctx.fillRect(cellX(c), cellY(c), s, s);
      if (this.hintStage >= 2 && h.value !== 'wall' && h.focus >= 0) {
        ctx.fillRect(cellX(h.focus), cellY(h.focus), s, s);
      }
    }
    if (this.walkthrough && this.walkthrough.focusCells.length > 0) {
      ctx.save();
      ctx.fillStyle = theme === 'dark' ? 'rgba(56,189,248,0.22)' : 'rgba(14,165,233,0.20)';
      ctx.strokeStyle = theme === 'dark' ? 'rgba(125,211,252,0.65)' : 'rgba(2,132,199,0.55)';
      ctx.lineWidth = Math.max(1.5, s * 0.045);
      for (const c of this.walkthrough.focusCells) {
        if (!g.active[c]) continue;
        const x = cellX(c);
        const y = cellY(c);
        ctx.fillRect(x, y, s, s);
        ctx.strokeRect(x + 1, y + 1, s - 2, s - 2);
      }
      ctx.restore();
    }
    if (this.walkthrough?.conflictCells && this.walkthrough.conflictCells.length > 0) {
      ctx.save();
      ctx.fillStyle = theme === 'dark' ? 'rgba(248,113,113,0.32)' : 'rgba(220,38,38,0.28)';
      ctx.strokeStyle = theme === 'dark' ? '#f87171' : '#dc2626';
      ctx.lineWidth = Math.max(2, s * 0.06);
      for (const c of this.walkthrough.conflictCells) {
        if (!g.active[c]) continue;
        const x = cellX(c);
        const y = cellY(c);
        ctx.fillRect(x, y, s, s);
        ctx.strokeRect(x + 1.5, y + 1.5, s - 3, s - 3);
      }
      ctx.restore();
    }

    // clues, etched into the glass (they fade once the window is done)
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.globalAlpha = 1 - 0.6 * lit;
    const clueFont = `700 ${Math.round(s * 0.44)}px ${CLUE_FONT}`;
    for (const clue of p.clues) {
      if (clue.type === 'areaNumber') this.text(String(clue.value), clue.cell, clueFont);
      else if (clue.type === 'rose') for (const sym of clue.symbols) this.roseTile(sym.symbol, sym.cell);
      else if (clue.type === 'polyomino') this.miniShape(clue.shape, clue.cell);
      else if (clue.type === 'palisade') this.palisadeTile(clue.sides, clue.cell, false);
      else if (clue.type === 'fenceShape') this.fenceDiamond(canonicalFenceSides(clue.sides), clue.cell);
      else if (clue.type === 'compass') {
        const dirs = [clue.up, clue.right, clue.down, clue.left];
        const shift = (this.rotation / 90) & 3;
        const [up, right, down, left] = [0, 1, 2, 3].map((d) => dirs[(d - shift + 4) & 3]);
        this.compassTile(clue.cell, up, right, down, left);
      } else if (clue.type === 'replicas') this.replicaTile(clue.symbol, clue.cell);
      else if (clue.type === 'calipers') this.caliperTile(clue.aspect, clue.cell);
      else if (clue.type === 'anchor') this.anchorTile(clue.side, clue.cell);
      else if (clue.type === 'balloon') this.balloonTile(clue.side, clue.cell);
      else if (clue.type === 'balance') this.balanceTile(clue.lean, clue.cell);
      else if (clue.type === 'areaAffinity') this.areaAffinityTile(clue.material, clue.value, clue.cell);
      else if (clue.type === 'polyominoAffinity') this.polyAffinityTile(clue.material, clue.shape, clue.cell);
      else if (clue.type === 'crossbridge') this.crossbridgeVertex(clue.x, clue.y, clue.pair);
    }
    ctx.globalAlpha = 1;
    if (lit > 0 && this.complete) this.drawShine();

    // hint outlines (drawn with a contrasting under-stroke so they remain clear on Amber/Orange/Ruby panes)
    if (this.hint?.kind === 'step') {
      const h = this.hint;
      if (this.hintStage >= 2) {
        if (h.value === 'wall') {
          const [x1, y1, x2, y2] = this.edgeSegment(h.edge);
          ctx.lineCap = 'round';
          ctx.strokeStyle = 'rgba(20,16,12,0.75)';
          ctx.lineWidth = 9.5;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
          ctx.strokeStyle = '#fbbf24';
          ctx.lineWidth = 6;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        } else if (h.focus >= 0) {
          const fx = cellX(h.focus);
          const fy = cellY(h.focus);
          ctx.lineCap = 'butt';
          ctx.setLineDash([5, 4]);
          ctx.strokeStyle = 'rgba(20,16,12,0.75)';
          ctx.lineWidth = 5;
          ctx.strokeRect(fx + 3, fy + 3, s - 6, s - 6);
          ctx.strokeStyle = '#fbbf24';
          ctx.lineWidth = 2.6;
          ctx.strokeRect(fx + 3, fy + 3, s - 6, s - 6);
          ctx.setLineDash([]);
        }
      }
    } else if (this.hint?.kind === 'mistake') {
      const m = this.hint;
      ctx.lineCap = 'butt';
      ctx.setLineDash([5, 4]);
      for (const c of m.cells) {
        const rx = cellX(c) + 3;
        const ry = cellY(c) + 3;
        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.lineWidth = 5;
        ctx.strokeRect(rx, ry, s - 6, s - 6);
        ctx.strokeStyle = '#dc2626';
        ctx.lineWidth = 2.6;
        ctx.strokeRect(rx, ry, s - 6, s - 6);
      }
      ctx.setLineDash([]);
      // a wrong wall is recoloured in the wall pass below
    }

    // -- leading -----------------------------------------------------------------
    // Fixed walls and the frame are thick lead came. Player-drawn
    // borders are thin lines until the window is done, then they become lead too.
    const lead: [number, number, number, number][] = [];
    const baseLeadW = Math.min(7.5, Math.max(4.5, s * 0.14));
    const leadW = baseLeadW + 1.5 * lit;
    const playerW = 2.2;
    // Corners touched by lead (fixed walls, even a bad one still drawn thick, and the
    // frame) are collected first: a player-drawn wall needs a bigger gap there to clear
    // the lead's own thickness, or the gap just reads as "swallowed" by the black line.
    const leadCorners = new Set<string>();
    const corner = (x: number, y: number) => leadCorners.add(`${Math.round(x)},${Math.round(y)}`);
    for (let e = 0; e < g.edges; e++) {
      if (ps.fixed[e] !== 1) continue;
      const seg = this.edgeSegment(e);
      corner(seg[0], seg[1]);
      corner(seg[2], seg[3]);
      if (!this.errorEdges.has(e)) lead.push(seg);
    }
    // outer frame: every side of an active cell facing a hole or the outside
    const act = (nx: number, ny: number) => nx >= 0 && ny >= 0 && nx < g.w && ny < g.h && g.active[ny * g.w + nx] === 1;
    for (let c = 0; c < g.cells; c++) {
      if (!g.active[c]) continue;
      const x = c % g.w;
      const y = (c - x) / g.w;
      const X0 = pad + x * s;
      const Y0 = pad + y * s;
      const sides: [number, number, number, number][] = [];
      if (!act(x - 1, y)) sides.push([X0, Y0, X0, Y0 + s]);
      if (!act(x + 1, y)) sides.push([X0 + s, Y0, X0 + s, Y0 + s]);
      if (!act(x, y - 1)) sides.push([X0, Y0, X0 + s, Y0]);
      if (!act(x, y + 1)) sides.push([X0, Y0 + s, X0 + s, Y0 + s]);
      for (const seg of sides) {
        corner(seg[0], seg[1]);
        corner(seg[2], seg[3]);
        lead.push(seg);
      }
    }
    // baseGap: a small breathing room between two player-drawn strokes that share a
    // corner. leadGap: enough to actually clear the lead's own half-width, so the gap
    // isn't just painted back over once the lead is stroked (see strokeLead below).
    const baseGap = 3 * (1 - lit);
    const leadGap = (leadW / 2 + 3) * (1 - lit);
    for (let e = 0; e < g.edges; e++) {
      const fixed = ps.fixed[e] === 1;
      if (!fixed && ps.edge[e] !== WALL) continue;
      const bad = this.errorEdges.has(e);
      if (fixed && !bad) continue; // already in `lead`, drawn below
      const seg = this.edgeSegment(e);
      const wrong = this.hint?.kind === 'mistake' && this.hint.edge === e;
      const [x1, y1, x2, y2] = seg;
      let [sx1, sy1, sx2, sy2] = seg;
      if (!fixed) {
        const g1 = leadCorners.has(`${Math.round(x1)},${Math.round(y1)}`) ? leadGap : baseGap;
        const g2 = leadCorners.has(`${Math.round(x2)},${Math.round(y2)}`) ? leadGap : baseGap;
        if (x1 === x2) {
          sy1 += g1;
          sy2 -= g2;
        } else {
          sx1 += g1;
          sx2 -= g2;
        }
      }
      ctx.strokeStyle = bad ? (theme === 'dark' ? '#f87171' : '#7f1d1d') : wrong ? '#ef4444' : lit > 0 ? mix(palette.playerWall, palette.initialWall, lit) : palette.playerWall;
      ctx.lineWidth = fixed ? baseLeadW : wrong ? Math.min(7, baseLeadW) : playerW + (leadW - playerW) * lit;
      ctx.lineCap = fixed || lit > 0.5 ? 'square' : 'round';
      ctx.beginPath();
      ctx.moveTo(sx1, sy1);
      ctx.lineTo(sx2, sy2);
      ctx.stroke();
      if (bad && this.hatch) {
        // a hatched band across the wall, like the original's error mark
        const t = Math.max(10, s * 0.28);
        ctx.fillStyle = this.hatch;
        if (x1 === x2) ctx.fillRect(x1 - t / 2, y1, t, y2 - y1);
        else ctx.fillRect(x1, y1 - t / 2, x2 - x1, t);
      }
    }
    this.strokeLead(lead, leadW);

    // edge markers styled after The Artisan of Glimmith:
    //   gemini     = white square with black ♊
    //   delta      = black square with upright white Δ
    //   inequality = white circle with dark chevron
    //   difference = white diamond with dark number
    ctx.globalAlpha = 1 - 0.6 * lit;
    const lightBadgeFill = '#fbf7ef';
    const lightBadgeStroke = '#2b2420';
    const lightBadgeInk = '#191512';
    const darkBadgeFill = '#1b1817';
    const darkBadgeStroke = '#e7dfd1';
    const darkBadgeInk = '#fbf7ef';
    for (const clue of p.clues) {
      if (clue.type !== 'gemini' && clue.type !== 'delta' && clue.type !== 'inequality' && clue.type !== 'difference') continue;
      const e = edgeBetween(g, clue.edge.a, clue.edge.b);
      const [x1, y1, x2, y2] = this.edgeSegment(e);
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const r = s * 0.175;
      if (clue.type === 'difference') {
        const dr = Math.max(7.2, s * 0.2);
        const text = String(clue.value);
        ctx.fillStyle = lightBadgeFill;
        ctx.strokeStyle = lightBadgeStroke;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(mx, my - dr);
        ctx.lineTo(mx + dr, my);
        ctx.lineTo(mx, my + dr);
        ctx.lineTo(mx - dr, my);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        this.drawUpright(mx, my, () => {
          ctx.fillStyle = lightBadgeInk;
          const fontPx = Math.max(7.5, Math.round(dr * (text.length > 1 ? 0.8 : 1.05)));
          ctx.font = `700 ${fontPx}px ${CLUE_FONT}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(text, mx, my + dr * 0.05);
        });
        continue;
      }
      if (clue.type === 'inequality') {
        ctx.fillStyle = lightBadgeFill;
        ctx.strokeStyle = lightBadgeStroke;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(mx, my, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.strokeStyle = lightBadgeInk;
        ctx.lineWidth = Math.max(1.5, r * 0.22);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        // Symmetric around (mx, my) so the chevron sits dead-center inside the circle.
        const halfAxis = r * 0.36;
        const halfCross = r * 0.44;
        ctx.beginPath();
        // a chevron whose open side faces the larger region: the marked edge is
        // vertical (cells left/right) or horizontal (cells above/below)
        const larger = clue.larger === 'a' ? clue.edge.a : clue.edge.b;
        const vertical = x1 === x2;
        const toward = vertical ? (larger % g.w < (larger === clue.edge.a ? clue.edge.b : clue.edge.a) % g.w ? -1 : 1) : larger < (larger === clue.edge.a ? clue.edge.b : clue.edge.a) ? -1 : 1;
        // the point of the chevron lies on the smaller side
        if (vertical) {
          ctx.moveTo(mx + toward * halfAxis, my - halfCross);
          ctx.lineTo(mx - toward * halfAxis, my);
          ctx.lineTo(mx + toward * halfAxis, my + halfCross);
        } else {
          ctx.moveTo(mx - halfCross, my + toward * halfAxis);
          ctx.lineTo(mx, my - toward * halfAxis);
          ctx.lineTo(mx + halfCross, my + toward * halfAxis);
        }
        ctx.stroke();
        continue;
      }
      // Gemini (white square with ♊) and Delta (black square with upright Δ)
      const sq = s * 0.165;
      const rad = Math.min(4, sq * 0.25);
      this.drawUpright(mx, my, () => {
        ctx.fillStyle = clue.type === 'gemini' ? lightBadgeFill : darkBadgeFill;
        ctx.strokeStyle = clue.type === 'gemini' ? lightBadgeStroke : darkBadgeStroke;
        ctx.lineWidth = 1.4;
        roundedRect(ctx, mx - sq, my - sq, sq * 2, sq * 2, rad);
        ctx.fill();
        ctx.stroke();
        if (clue.type === 'gemini') {
          drawGeminiGlyph(ctx, mx, my, sq, lightBadgeInk);
        } else {
          drawDeltaGlyph(ctx, mx, my, sq, darkBadgeInk);
        }
      });
    }

    // watchtowers: white circle on the vertex with dice dots indicating the region count
    for (const clue of p.clues) {
      if (clue.type !== 'watchtower') continue;
      const cx = pad + clue.x * s;
      const cy = pad + clue.y * s;
      const r = s * 0.19;
      ctx.fillStyle = lightBadgeFill;
      ctx.strokeStyle = lightBadgeStroke;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      this.drawUpright(cx, cy, () => {
        const dots = WATCHTOWER_DOTS[clue.count];
        ctx.fillStyle = lightBadgeInk;
        if (dots) {
          const dotR = Math.max(1.1, r * 0.17);
          const spread = r < 7 ? 0.9 : 1;
          for (const [dx, dy] of dots) {
            ctx.beginPath();
            ctx.arc(cx + dx * spread * r, cy + dy * spread * r, dotR, 0, Math.PI * 2);
            ctx.fill();
          }
        } else {
          ctx.font = `700 ${Math.round(r * 1.35)}px ${CLUE_FONT}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(clue.count), cx, cy + r * 0.06);
        }
      });
    }
    ctx.globalAlpha = 1;

    // area counter
    if (this.areaCells && this.areaCells.length) {
      const areaCount = this.areaCells.length;
      let sx = 0;
      let sy = 0;
      for (const c of this.areaCells) {
        sx += (c % g.w) + 0.5;
        sy += Math.floor(c / g.w) + 0.5;
      }
      const cx = pad + (sx / areaCount) * s;
      const cy = pad + (sy / areaCount) * s;
      ctx.fillStyle = palette.counterFill;
      ctx.beginPath();
      ctx.arc(cx, cy, s * 0.42, 0, Math.PI * 2);
      ctx.fill();
      this.drawUpright(cx, cy, () => {
        ctx.fillStyle = palette.counterInk;
        const sizeScale = areaCount >= 100 ? 0.34 : 0.45;
        ctx.font = `bold ${Math.round(s * sizeScale)}px sans-serif`;
        ctx.fillText(String(areaCount), cx, cy + 1);
      });
    }

    if (this.walkthrough) {
      const wt = this.walkthrough;
      const edgeCoords = (e: number): [number, number, number, number, boolean] => {
        const a = g.edgeA[e];
        const b = g.edgeB[e];
        const ax = a % g.w;
        const ay = (a - ax) / g.w;
        const bx = b % g.w;
        const by = (b - bx) / g.w;
        if (ax === bx) {
          const y = pad + Math.max(ay, by) * s;
          const x = pad + ax * s;
          return [x, y, x + s, y, true];
        }
        const x = pad + Math.max(ax, bx) * s;
        const y = pad + ay * s;
        return [x, y, x, y + s, false];
      };

      ctx.save();
      ctx.lineCap = 'round';
      // 1. Context edges (existing walls/clues supporting the deduction)
      for (const fe of wt.focusEdges) {
        if (fe.role !== 'context') continue;
        const [x1, y1, x2, y2] = edgeCoords(fe.edge);
        ctx.strokeStyle = theme === 'dark' ? 'rgba(251,191,36,0.75)' : 'rgba(217,119,6,0.68)';
        ctx.lineWidth = Math.max(4, s * 0.16);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
      // 2. Target, assumed, and conflict edges
      for (const fe of wt.focusEdges) {
        if (fe.role === 'context') continue;
        const [x1, y1, x2, y2, horiz] = edgeCoords(fe.edge);
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2;
        if (fe.role === 'wall') {
          ctx.strokeStyle = theme === 'dark' ? 'rgba(251,113,133,0.34)' : 'rgba(225,29,72,0.28)';
          ctx.lineWidth = Math.max(9, s * 0.32);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();

          ctx.strokeStyle = theme === 'dark' ? '#fb7185' : '#e11d48';
          ctx.lineWidth = Math.max(3, s * 0.13);
          ctx.setLineDash(wt.applied ? [] : [Math.max(4, s * 0.14), Math.max(3, s * 0.1)]);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
          ctx.setLineDash([]);
        } else if (fe.role === 'assume-wall' || fe.role === 'assume-join') {
          ctx.strokeStyle = theme === 'dark' ? 'rgba(192,132,252,0.34)' : 'rgba(147,51,234,0.26)';
          ctx.lineWidth = Math.max(9, s * 0.32);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();

          ctx.strokeStyle = theme === 'dark' ? '#c084fc' : '#9333ea';
          ctx.lineWidth = Math.max(2.8, s * 0.12);
          ctx.setLineDash([Math.max(4, s * 0.14), Math.max(3, s * 0.1)]);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
          ctx.setLineDash([]);

          if (fe.role === 'assume-join') {
            const half = Math.max(4, s * 0.18);
            ctx.beginPath();
            if (horiz) {
              ctx.moveTo(mx, my - half);
              ctx.lineTo(mx, my + half);
            } else {
              ctx.moveTo(mx - half, my);
              ctx.lineTo(mx + half, my);
            }
            ctx.stroke();
          }
        } else if (fe.role === 'conflict') {
          ctx.strokeStyle = theme === 'dark' ? 'rgba(248,113,113,0.42)' : 'rgba(220,38,38,0.34)';
          ctx.lineWidth = Math.max(10, s * 0.35);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();

          ctx.strokeStyle = theme === 'dark' ? '#f87171' : '#dc2626';
          ctx.lineWidth = Math.max(3.2, s * 0.14);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          const xr = Math.max(4, s * 0.14);
          ctx.moveTo(mx - xr, my - xr);
          ctx.lineTo(mx + xr, my + xr);
          ctx.moveTo(mx + xr, my - xr);
          ctx.lineTo(mx - xr, my + xr);
          ctx.stroke();
        } else {
          ctx.strokeStyle = theme === 'dark' ? 'rgba(52,211,153,0.28)' : 'rgba(5,150,105,0.22)';
          ctx.lineWidth = Math.max(8, s * 0.28);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();

          ctx.strokeStyle = theme === 'dark' ? '#34d399' : '#059669';
          ctx.lineWidth = Math.max(2.5, s * 0.1);
          ctx.setLineDash([Math.max(3, s * 0.12), Math.max(3, s * 0.1)]);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
          ctx.setLineDash([]);

          // Perpendicular green join bridge across the edge midpoint
          const half = Math.max(4, s * 0.17);
          ctx.lineWidth = Math.max(2.5, s * 0.1);
          ctx.beginPath();
          if (horiz) {
            ctx.moveTo(mx, my - half);
            ctx.lineTo(mx, my + half);
          } else {
            ctx.moveTo(mx - half, my);
            ctx.lineTo(mx + half, my);
          }
          ctx.stroke();
        }
      }
      // 3. Focus vertices (Bricky / Loopy / Watchtower corners)
      for (const v of wt.focusVertices) {
        const vx = pad + v.x * s;
        const vy = pad + v.y * s;
        const r = Math.max(6, s * 0.22);
        ctx.fillStyle = theme === 'dark' ? 'rgba(251,191,36,0.26)' : 'rgba(245,158,11,0.24)';
        ctx.strokeStyle = theme === 'dark' ? '#fbbf24' : '#d97706';
        ctx.lineWidth = Math.max(2, s * 0.07);
        ctx.beginPath();
        ctx.arc(vx, vy, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  /** Lead came: a bar with a thin light catching its upper-left edge. */
  private strokeLead(segs: [number, number, number, number][], w: number): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.lineCap = 'square';
    ctx.strokeStyle = palette.initialWall;
    ctx.lineWidth = w;
    ctx.beginPath();
    for (const [x1, y1, x2, y2] of segs) {
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
    }
    ctx.stroke();
    ctx.strokeStyle = palette.leadHighlight;
    ctx.lineWidth = 1.2;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    const o = w / 2 - 1.4;
    for (const [x1, y1, x2, y2] of segs) {
      if (x1 === x2) {
        ctx.moveTo(x1 - o, y1 + 1);
        ctx.lineTo(x2 - o, y2 - 1);
      } else {
        ctx.moveTo(x1 + 1, y1 - o);
        ctx.lineTo(x2 - 1, y2 - o);
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  /** Counter-rotate around (cx, cy) so clues keep their upright orientation when the board rotates. */
  private drawUpright(cx: number, cy: number, fn: () => void): void {
    if (this.rotation === 0) {
      fn();
      return;
    }
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((-this.rotation * Math.PI) / 180);
    ctx.translate(-cx, -cy);
    fn();
    ctx.restore();
  }

  private text(t: string, cell: number, font: string): void {
    const g = this.grid!;
    const x = cell % g.w;
    const y = (cell - x) / g.w;
    const ctx = this.ctx;
    const cx = this.pad + (x + 0.5) * this.cell;
    const cy = this.pad + (y + 0.5) * this.cell;
    this.drawUpright(cx, cy, () => {
      const py = cy + 1;
      ctx.font = font;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = palette.inkHalo;
      ctx.lineWidth = 3;
      ctx.strokeText(t, cx, py);
      ctx.fillStyle = palette.ink;
      ctx.fillText(t, cx, py);
    });
  }

  /** Rose Window vector shape glyph (consistent optical size and stroke weight across platforms). */
  private roseTile(symbol: number, cell: number): void {
    const g = this.grid!;
    const x = cell % g.w;
    const y = (cell - x) / g.w;
    const ctx = this.ctx;
    const s = this.cell;
    const cx = this.pad + (x + 0.5) * s;
    const cy = this.pad + (y + 0.5) * s;
    const r = s * 0.215;
    if (symbol < 0 || symbol >= ROSE_GLYPHS.length) {
      this.text(String(symbol), cell, `700 ${Math.round(s * 0.4)}px ${CLUE_FONT}`);
      return;
    }
    this.drawUpright(cx, cy, () => {
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      const trace = () => {
        ctx.beginPath();
        if (symbol === 0) {
          // ○ Circle
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
        } else if (symbol === 1) {
          // △ Equilateral triangle (optically centred)
          const topY = cy - r * 1.02;
          const botY = cy + r * 0.82;
          const halfW = r * 1.06;
          ctx.moveTo(cx, topY);
          ctx.lineTo(cx + halfW, botY);
          ctx.lineTo(cx - halfW, botY);
          ctx.closePath();
        } else if (symbol === 2) {
          // □ Square
          const hr = r * 0.88;
          ctx.rect(cx - hr, cy - hr, hr * 2, hr * 2);
        } else if (symbol === 3) {
          // ☆ Five-pointed star
          const outer = r * 1.12;
          const inner = r * 0.48;
          for (let i = 0; i < 10; i++) {
            const rad = i % 2 === 0 ? outer : inner;
            const ang = -Math.PI / 2 + (i * Math.PI) / 5;
            const px = cx + Math.cos(ang) * rad;
            const py = cy + Math.sin(ang) * rad + r * 0.05;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
        } else if (symbol === 4) {
          // ◇ Diamond
          const dr = r * 1.08;
          ctx.moveTo(cx, cy - dr);
          ctx.lineTo(cx + dr * 0.86, cy);
          ctx.lineTo(cx, cy + dr);
          ctx.lineTo(cx - dr * 0.86, cy);
          ctx.closePath();
        } else {
          // ♡ Heart
          const hr = r * 0.96;
          ctx.moveTo(cx, cy + hr * 0.92);
          ctx.bezierCurveTo(cx - hr * 1.35, cy + hr * 0.15, cx - hr * 1.15, cy - hr * 0.95, cx, cy - hr * 0.25);
          ctx.bezierCurveTo(cx + hr * 1.15, cy - hr * 0.95, cx + hr * 1.35, cy + hr * 0.15, cx, cy + hr * 0.92);
          ctx.closePath();
        }
      };
      const strokeW = Math.max(1.7, s * 0.044);
      const haloW = strokeW + Math.max(2, s * 0.052);
      trace();
      ctx.strokeStyle = palette.inkHalo;
      ctx.lineWidth = haloW;
      ctx.stroke();
      trace();
      ctx.strokeStyle = palette.ink;
      ctx.lineWidth = strokeW;
      ctx.stroke();
      ctx.restore();
    });
  }

  /** Compass clue: diagonal X cross dividing the cell into N/S/W/E directional count quadrants. */
  private compassTile(cell: number, up: number, right: number, down: number, left: number): void {
    const g = this.grid!;
    const x = cell % g.w;
    const y = (cell - x) / g.w;
    const ctx = this.ctx;
    const s = this.cell;
    const cx = this.pad + (x + 0.5) * s;
    const cy = this.pad + (y + 0.5) * s;
    const arm = s * 0.28;
    const off = s * 0.255;
    const singleFont = `700 ${Math.max(8, Math.round(s * 0.23))}px ${CLUE_FONT}`;
    const doubleFont = `700 ${Math.max(7, Math.round(s * 0.19))}px ${CLUE_FONT}`;
    this.drawUpright(cx, cy, () => {
      ctx.save();
      ctx.lineCap = 'round';
      // Halo behind the diagonal X
      ctx.strokeStyle = palette.inkHalo;
      ctx.lineWidth = Math.max(3, s * 0.068);
      ctx.beginPath();
      ctx.moveTo(cx - arm, cy - arm);
      ctx.lineTo(cx + arm, cy + arm);
      ctx.moveTo(cx + arm, cy - arm);
      ctx.lineTo(cx - arm, cy + arm);
      ctx.stroke();
      ctx.strokeStyle = palette.ink;
      ctx.lineWidth = Math.max(1.5, s * 0.036);
      ctx.beginPath();
      ctx.moveTo(cx - arm, cy - arm);
      ctx.lineTo(cx + arm, cy + arm);
      ctx.moveTo(cx + arm, cy - arm);
      ctx.lineTo(cx - arm, cy + arm);
      ctx.stroke();
      if (up < 0 && right < 0 && down < 0 && left < 0) {
        ctx.fillStyle = palette.ink;
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(2, s * 0.055), 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = palette.inkHalo;
        ctx.lineWidth = 2.6;
        ctx.fillStyle = palette.ink;
        const put = (val: number, px: number, py: number) => {
          if (val < 0) return;
          const t = String(val);
          ctx.font = t.length > 1 ? doubleFont : singleFont;
          ctx.strokeText(t, px, py);
          ctx.fillText(t, px, py);
        };
        put(up, cx, cy - off + 0.5);
        put(down, cx, cy + off + 0.5);
        put(left, cx - off, cy + 0.5);
        put(right, cx + off, cy + 0.5);
      }
      ctx.restore();
    });
  }

  private crossbridgeVertex(vx: number, vy: number, pair: 'main' | 'anti'): void {
    const px = this.pad + vx * this.cell;
    const py = this.pad + vy * this.cell;
    const r = this.cell * 0.28;
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(px, py);
    if (pair === 'anti') ctx.rotate(Math.PI / 2);
    // Smooth curved diagonal lead-came corner bridge matching official ss_4.jpg & thumb_crossbridges.png
    const drawArc = (stroke: string, lw: number) => {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lw;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(0, -r);
      ctx.quadraticCurveTo(0, 0, r, 0);
      ctx.moveTo(0, r);
      ctx.quadraticCurveTo(0, 0, -r, 0);
      ctx.stroke();
    };
    drawArc('#f5f0e6', Math.max(4, this.cell * 0.1));
    drawArc('#1e2228', Math.max(2, this.cell * 0.055));
    ctx.restore();
  }

  /** Rotatable Palisade (fenceShape): 45°-rotated diamond with dashed open sides and centre dot, matching the original game. */
  private replicaTile(symbol: number, cell: number): void {
    const g = this.grid!;
    const cx = this.pad + ((cell % g.w) + 0.5) * this.cell;
    const cy = this.pad + (Math.floor(cell / g.w) + 0.5) * this.cell;
    const r = this.cell * 0.34;
    const letter = String.fromCharCode(65 + (symbol % 26));
    const accents = ['#a8342a', '#2e4a38', '#6b4480', '#38588f', '#9a6220', '#2b7a78'];
    const accent = accents[symbol % accents.length];
    this.drawUpright(cx, cy, () => {
      const ctx = this.ctx;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(cx - r * 0.85, cy - r);
      ctx.lineTo(cx + r * 0.42, cy - r);
      ctx.lineTo(cx + r * 0.85, cy - r * 0.57);
      ctx.lineTo(cx + r * 0.85, cy + r);
      ctx.lineTo(cx - r * 0.85, cy + r);
      ctx.closePath();
      ctx.fillStyle = '#f7efe0';
      ctx.fill();
      ctx.strokeStyle = '#2e261f';
      ctx.lineWidth = Math.max(1.4, this.cell * 0.042);
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx + r * 0.42, cy - r);
      ctx.lineTo(cx + r * 0.42, cy - r * 0.57);
      ctx.lineTo(cx + r * 0.85, cy - r * 0.57);
      ctx.fillStyle = '#e2d4b8';
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(cx - r * 0.54, cy, Math.max(1.5, r * 0.14), 0, Math.PI * 2);
      ctx.arc(cx + r * 0.54, cy, Math.max(1.5, r * 0.14), 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#2e261f';
      ctx.font = `700 ${Math.round(this.cell * 0.36)}px Georgia, serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(letter, cx, cy + this.cell * 0.02);
      ctx.restore();
    });
  }

  private caliperTile(aspect: 'tall' | 'wide' | 'equal', cell: number): void {
    const g = this.grid!;
    const cx = this.pad + ((cell % g.w) + 0.5) * this.cell;
    const cy = this.pad + (Math.floor(cell / g.w) + 0.5) * this.cell;
    const shift = (this.rotation / 90) & 3;
    const eff = aspect === 'equal' ? 'equal' : (shift % 2 === 1 ? (aspect === 'tall' ? 'wide' : 'tall') : aspect);
    const s = this.cell * 0.34;
    const vw = eff === 'tall' ? s * 0.34 : eff === 'wide' ? s * 0.30 : s * 0.32;
    const vx = eff === 'wide' ? s * 0.98 : eff === 'tall' ? s * 0.55 : s * 0.82;
    const vy = eff === 'tall' ? s * 1.02 : eff === 'wide' ? s * 0.55 : s * 0.82;
    this.drawUpright(cx, cy, () => {
      const ctx = this.ctx;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.beginPath();
      ctx.moveTo(-vw, -vy); ctx.lineTo(vw, -vy);
      ctx.lineTo(vw * 0.62, -vy * 0.72); ctx.lineTo(vw * 0.62, -vw * 0.62);
      ctx.lineTo(vx * 0.72, -vw * 0.62); ctx.lineTo(vx, -vw);
      ctx.lineTo(vx, vw); ctx.lineTo(vx * 0.72, vw * 0.62);
      ctx.lineTo(vw * 0.62, vw * 0.62); ctx.lineTo(vw * 0.62, vy * 0.72);
      ctx.lineTo(vw, vy); ctx.lineTo(-vw, vy);
      ctx.lineTo(-vw * 0.62, vy * 0.72); ctx.lineTo(-vw * 0.62, vw * 0.62);
      ctx.lineTo(-vx * 0.72, vw * 0.62); ctx.lineTo(-vx, vw);
      ctx.lineTo(-vx, -vw); ctx.lineTo(-vx * 0.72, -vw * 0.62);
      ctx.lineTo(-vw * 0.62, -vw * 0.62); ctx.lineTo(-vw * 0.62, -vy * 0.72);
      ctx.closePath();
      ctx.fillStyle = '#1b1c20';
      ctx.strokeStyle = '#f5f0e6';
      ctx.lineWidth = Math.max(1.5, this.cell * 0.045);
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.fill();
      ctx.restore();
    });
  }

  private anchorTile(side: 'up' | 'right' | 'down' | 'left', cell: number): void {
    const g = this.grid!;
    const cx = this.pad + ((cell % g.w) + 0.5) * this.cell;
    const cy = this.pad + (Math.floor(cell / g.w) + 0.5) * this.cell;
    const angle = side === 'down' ? 0 : side === 'left' ? Math.PI / 2 : side === 'up' ? Math.PI : -Math.PI / 2;
    const u = this.cell * 0.022;
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const draw = (stroke: string, lw: number) => {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.arc(0, -10.5 * u, 3.2 * u, 0, Math.PI * 2);
      ctx.moveTo(0, -7 * u); ctx.lineTo(0, 10 * u);
      ctx.moveTo(-6 * u, -4 * u); ctx.lineTo(6 * u, -4 * u);
      ctx.moveTo(-10 * u, 4 * u);
      ctx.bezierCurveTo(-10 * u, 11 * u, -4 * u, 13 * u, 0, 13 * u);
      ctx.bezierCurveTo(4 * u, 13 * u, 10 * u, 11 * u, 10 * u, 4 * u);
      ctx.moveTo(-12.5 * u, 5.5 * u); ctx.lineTo(-10 * u, 1.5 * u); ctx.lineTo(-6.5 * u, 4.5 * u);
      ctx.moveTo(12.5 * u, 5.5 * u); ctx.lineTo(10 * u, 1.5 * u); ctx.lineTo(6.5 * u, 4.5 * u);
      ctx.stroke();
    };
    draw('#f5f0e6', Math.max(3.6, 4.4 * u));
    draw('#1e2228', Math.max(1.8, 2.3 * u));
    ctx.restore();
  }

  private balloonTile(side: 'up' | 'right' | 'down' | 'left', cell: number): void {
    const g = this.grid!;
    const cx = this.pad + ((cell % g.w) + 0.5) * this.cell;
    const cy = this.pad + (Math.floor(cell / g.w) + 0.5) * this.cell;
    const angle = side === 'up' ? 0 : side === 'right' ? Math.PI / 2 : side === 'down' ? Math.PI : -Math.PI / 2;
    const u = this.cell * 0.022;
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(0, -14 * u);
    ctx.bezierCurveTo(-7.5 * u, -14 * u, -11 * u, -8.5 * u, -11 * u, -3 * u);
    ctx.bezierCurveTo(-11 * u, 3 * u, -5.5 * u, 7 * u, -3 * u, 8.5 * u);
    ctx.lineTo(3 * u, 8.5 * u);
    ctx.bezierCurveTo(5.5 * u, 7 * u, 11 * u, 3 * u, 11 * u, -3 * u);
    ctx.bezierCurveTo(11 * u, -8.5 * u, 7.5 * u, -14 * u, 0, -14 * u);
    ctx.closePath();
    ctx.fillStyle = '#f7f4ec';
    ctx.fill();
    ctx.strokeStyle = '#1e2228';
    ctx.lineWidth = Math.max(1.5, 2.1 * u);
    ctx.stroke();
    ctx.lineWidth = Math.max(0.9, 1.3 * u);
    ctx.beginPath();
    ctx.moveTo(0, -14 * u); ctx.bezierCurveTo(-3.8 * u, -8 * u, -3.8 * u, 3 * u, -2 * u, 8.5 * u);
    ctx.moveTo(0, -14 * u); ctx.bezierCurveTo(3.8 * u, -8 * u, 3.8 * u, 3 * u, 2 * u, 8.5 * u);
    ctx.moveTo(-2.5 * u, 8.5 * u); ctx.lineTo(-2 * u, 12 * u); ctx.lineTo(2 * u, 12 * u); ctx.lineTo(2.5 * u, 8.5 * u);
    ctx.stroke();
    ctx.fillStyle = '#1e2228';
    ctx.fillRect(-3 * u, 11.8 * u, 6 * u, 4 * u);
    ctx.restore();
  }

  private balanceTile(lean: 'equal' | 'etched' | 'pristine', cell: number): void {
    const g = this.grid!;
    const cx = this.pad + ((cell % g.w) + 0.5) * this.cell;
    const cy = this.pad + (Math.floor(cell / g.w) + 0.5) * this.cell;
    const r = this.cell * 0.29;
    this.drawUpright(cx, cy, () => {
      const ctx = this.ctx;
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = lean === 'etched' ? '#3a3d45' : '#f7f4ec';
      ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
      if (lean === 'equal') {
        ctx.fillStyle = '#3a3d45';
        ctx.fillRect(cx, cy - r, r, r * 2);
      } else if (lean === 'pristine') {
        ctx.fillStyle = '#3a3d45';
        ctx.fillRect(cx + r * 0.42, cy - r, r, r * 2);
      } else {
        ctx.fillStyle = '#f7f4ec';
        ctx.fillRect(cx - r, cy - r, r * 0.58, r * 2);
      }
      if (lean !== 'pristine') {
        ctx.strokeStyle = 'rgba(255,255,255,0.45)';
        ctx.lineWidth = Math.max(0.9, r * 0.09);
        ctx.beginPath();
        ctx.arc(cx + r * 0.42, cy - r * 0.22, r * 0.2, 0, Math.PI * 1.5);
        ctx.moveTo(cx + r * 0.55, cy + r * 0.3);
        ctx.arc(cx + r * 0.38, cy + r * 0.3, r * 0.17, 0, Math.PI * 1.5);
        ctx.stroke();
      }
      ctx.restore();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle = '#1e2228';
      ctx.lineWidth = Math.max(1.6, this.cell * 0.045);
      ctx.stroke();
    });
  }

  private areaAffinityTile(material: 'etched' | 'pristine', value: number, cell: number): void {
    const g = this.grid!;
    const cx = this.pad + ((cell % g.w) + 0.5) * this.cell;
    const cy = this.pad + (Math.floor(cell / g.w) + 0.5) * this.cell;
    const r = this.cell * 0.30;
    const dark = material === 'etched';
    this.drawUpright(cx, cy, () => {
      const ctx = this.ctx;
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = dark ? '#2e3138' : '#f7f4ec';
      ctx.fill();
      ctx.strokeStyle = dark ? '#f5f0e6' : '#1e2228';
      ctx.lineWidth = Math.max(1.6, this.cell * 0.045);
      ctx.stroke();
      ctx.fillStyle = dark ? '#f7f4ec' : '#1e2228';
      ctx.font = `700 ${Math.round(this.cell * 0.34)}px Georgia, serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(value), cx, cy + this.cell * 0.015);
      ctx.restore();
    });
  }

  private polyAffinityTile(material: 'etched' | 'pristine', shapeKey: ShapeKey, cell: number): void {
    const g = this.grid!;
    const cx = this.pad + ((cell % g.w) + 0.5) * this.cell;
    const cy = this.pad + (Math.floor(cell / g.w) + 0.5) * this.cell;
    const dark = material === 'etched';
    const cells = parseKey(shapeKey);
    const maxX = Math.max(...cells.map(c => c[0]));
    const maxY = Math.max(...cells.map(c => c[1]));
    const step = Math.min(this.cell * 0.16, (this.cell * 0.56) / Math.max(maxX + 1, maxY + 1));
    const pw = (maxX + 1) * step, ph = (maxY + 1) * step;
    const padX = Math.max(4, step * 0.65), padY = Math.max(4, step * 0.65);
    this.drawUpright(cx, cy, () => {
      const ctx = this.ctx;
      ctx.save();
      const bx = cx - pw / 2 - padX, by = cy - ph / 2 - padY;
      const bw = pw + padX * 2, bh = ph + padY * 2;
      const rad = Math.min(bw, bh) * 0.45;
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, bh, rad);
      ctx.fillStyle = dark ? '#2e3138' : '#f7f4ec';
      ctx.fill();
      ctx.strokeStyle = dark ? '#f5f0e6' : '#1e2228';
      ctx.lineWidth = Math.max(1.4, this.cell * 0.04);
      ctx.stroke();
      ctx.strokeStyle = dark ? '#f5f0e6' : '#2e3138';
      ctx.lineWidth = Math.max(1, step * 0.15);
      for (const [qx, qy] of cells) {
        const sx = cx - pw / 2 + qx * step + step * 0.08;
        const sy = cy - ph / 2 + qy * step + step * 0.08;
        ctx.strokeRect(sx, sy, step * 0.84, step * 0.84);
      }
      ctx.restore();
    });
  }

  /** Rotatable Palisade (fenceShape): 45°-rotated diamond with dashed open sides and centre dot, matching the original game. */
  private fenceDiamond(canonicalSides: number, cell: number): void {
    const g = this.grid!;
    const x = cell % g.w;
    const y = (cell - x) / g.w;
    const ctx = this.ctx;
    const s = this.cell;
    const cx = this.pad + (x + 0.5) * s;
    const cy = this.pad + (y + 0.5) * s;
    const r = s * 0.31;
    const flags = FENCE_DIAMOND_SIDES[canonicalSides] ?? FENCE_DIAMOND_SIDES[0];
    this.drawUpright(cx, cy, () => {
      const T: [number, number] = [cx, cy - r];
      const R: [number, number] = [cx + r, cy];
      const B: [number, number] = [cx, cy + r];
      const L: [number, number] = [cx - r, cy];
      const segs: readonly [readonly [number, number], readonly [number, number]][] = [
        [T, L], // NW
        [T, R], // NE
        [L, B], // SW
        [R, B], // SE
      ];
      ctx.save();
      // Dashed guide for open sides
      ctx.lineCap = 'butt';
      ctx.setLineDash([Math.max(2, s * 0.048), Math.max(2, s * 0.056)]);
      ctx.strokeStyle = palette.palisadeGuide;
      ctx.lineWidth = Math.max(1.1, s * 0.025);
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        if (flags[i]) continue;
        ctx.moveTo(segs[i][0][0], segs[i][0][1]);
        ctx.lineTo(segs[i][1][0], segs[i][1][1]);
      }
      ctx.stroke();
      // Solid borders with halo for present sides
      ctx.setLineDash([]);
      ctx.lineCap = 'round';
      ctx.strokeStyle = palette.inkHalo;
      ctx.lineWidth = Math.max(4, s * 0.095);
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        if (!flags[i]) continue;
        ctx.moveTo(segs[i][0][0], segs[i][0][1]);
        ctx.lineTo(segs[i][1][0], segs[i][1][1]);
      }
      ctx.stroke();
      ctx.strokeStyle = palette.ink;
      ctx.lineWidth = Math.max(2.3, s * 0.062);
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        if (!flags[i]) continue;
        ctx.moveTo(segs[i][0][0], segs[i][0][1]);
        ctx.lineTo(segs[i][1][0], segs[i][1][1]);
      }
      ctx.stroke();
      // Centre dot
      const dotR = Math.max(2.2, s * 0.072);
      ctx.fillStyle = palette.inkHalo;
      ctx.beginPath();
      ctx.arc(cx, cy, dotR + 1.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = palette.ink;
      ctx.beginPath();
      ctx.arc(cx, cy, dotR, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });
  }

  /** Fixed Palisade tile: an axis-aligned small square whose sides are drawn thick where the cell's sides are borders. */
  private palisadeTile(sides: number, cell: number, upright: boolean): void {
    const g = this.grid!;
    const x = cell % g.w;
    const y = (cell - x) / g.w;
    const ctx = this.ctx;
    const half = this.cell * 0.22;
    const cx = this.pad + (x + 0.5) * this.cell;
    const cy = this.pad + (y + 0.5) * this.cell;
    const drawGlyph = () => {
      ctx.save();
      ctx.lineCap = 'square';
      ctx.strokeStyle = palette.palisadeGuide;
      ctx.lineWidth = Math.max(1.1, this.cell * 0.024);
      ctx.strokeRect(cx - half, cy - half, half * 2, half * 2);
      const corners: [number, number][] = [[cx - half, cy - half], [cx + half, cy - half], [cx + half, cy + half], [cx - half, cy + half]];
      const traceSides = () => {
        ctx.beginPath();
        for (let dir = 0; dir < 4; dir++) {
          if (!((sides >> dir) & 1)) continue;
          const [ax, ay] = corners[dir];
          const [bx, by] = corners[(dir + 1) % 4];
          ctx.moveTo(ax, ay);
          ctx.lineTo(bx, by);
        }
      };
      ctx.strokeStyle = palette.inkHalo;
      ctx.lineWidth = Math.max(4.2, this.cell * 0.11);
      traceSides();
      ctx.stroke();
      ctx.strokeStyle = palette.ink;
      ctx.lineWidth = Math.max(2.5, this.cell * 0.07);
      traceSides();
      ctx.stroke();
      ctx.restore();
    };
    if (upright) this.drawUpright(cx, cy, drawGlyph);
    else drawGlyph();
  }

  private miniShape(key: ShapeKey, cell: number): void {
    const g = this.grid!;
    const x = cell % g.w;
    const y = (cell - x) / g.w;
    const pts = parseKey(key);
    let w = 0;
    let h = 0;
    for (const [px, py] of pts) {
      w = Math.max(w, px + 1);
      h = Math.max(h, py + 1);
    }
    const boardDim = Math.max(1, this.maxPolyDim, w, h);
    // Keep an identical tile unit across every polyomino on the board.
    const unit = Math.min(this.cell * 0.165, (this.cell * 0.78) / boardDim);
    const cx = this.pad + (x + 0.5) * this.cell;
    const cy = this.pad + (y + 0.5) * this.cell;
    const ox = cx - (w * unit) / 2;
    const oy = cy - (h * unit) / 2;
    this.drawUpright(cx, cy, () => {
      const ctx = this.ctx;
      ctx.save();
      ctx.lineWidth = Math.max(1, unit * 0.12);
      // Pass 1: draw halo for all tiles first so halos never paint over adjacent tile seams.
      ctx.fillStyle = palette.inkHalo;
      for (const [px, py] of pts) {
        const rx = ox + px * unit + 0.5;
        const ry = oy + py * unit + 0.5;
        const rw = unit - 1;
        ctx.fillRect(rx - 0.8, ry - 0.8, rw + 1.6, rw + 1.6);
      }
      // Pass 2: fill and border every tile cleanly.
      ctx.fillStyle = palette.polyFill;
      ctx.strokeStyle = palette.polyBorder;
      for (const [px, py] of pts) {
        const rx = ox + px * unit + 0.5;
        const ry = oy + py * unit + 0.5;
        const rw = unit - 1;
        ctx.fillRect(rx, ry, rw, rw);
        ctx.strokeRect(rx, ry, rw, rw);
      }
      ctx.restore();
    });
  }
}

/** Stroke an upright Gemini (♊) glyph inside a square of half-size `sq`. */
function drawGeminiGlyph(ctx: CanvasRenderingContext2D, mx: number, my: number, sq: number, color: string): void {
  const w = sq * 0.58;
  const h = sq * 0.56;
  const px = sq * 0.25;
  const arcBow = sq * 0.16;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1.3, sq * 0.19);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(mx - w, my - h);
  ctx.quadraticCurveTo(mx, my - h + arcBow, mx + w, my - h);
  ctx.moveTo(mx - w, my + h);
  ctx.quadraticCurveTo(mx, my + h - arcBow, mx + w, my + h);
  ctx.moveTo(mx - px, my - h + arcBow * 0.4);
  ctx.lineTo(mx - px, my + h - arcBow * 0.4);
  ctx.moveTo(mx + px, my - h + arcBow * 0.4);
  ctx.lineTo(mx + px, my + h - arcBow * 0.4);
  ctx.stroke();
}

/** Stroke a strictly upright, symmetric Delta (Δ) glyph inside a square of half-size `sq`. */
function drawDeltaGlyph(ctx: CanvasRenderingContext2D, mx: number, my: number, sq: number, color: string): void {
  const halfW = sq * 0.56;
  const topY = my - sq * 0.52;
  const botY = my + sq * 0.46;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1.3, sq * 0.19);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(mx, topY);
  ctx.lineTo(mx + halfW, botY);
  ctx.lineTo(mx - halfW, botY);
  ctx.closePath();
  ctx.stroke();
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/** Hatching used to mark rule violations: crimson with a light stripe so it reads on any glass. */
function makeHatch(ctx: CanvasRenderingContext2D, theme: string, dpr: number): CanvasPattern | null {
  const c = document.createElement('canvas');
  const size = 8;
  const px = Math.max(1, Math.round(size * dpr));
  const actualScale = px / size;
  c.width = px;
  c.height = px;
  const p = c.getContext('2d')!;
  p.setTransform(actualScale, 0, 0, actualScale, 0, 0);
  const line = (offset: number, style: string, width: number) => {
    p.strokeStyle = style;
    p.lineWidth = width;
    p.beginPath();
    p.moveTo(-2 + offset, size + 2 + offset);
    p.lineTo(size + 2 + offset, -2 + offset);
    p.moveTo(-2 + offset, 2 + offset);
    p.lineTo(2 + offset, -2 + offset);
    p.moveTo(size - 2 + offset, size + 2 + offset);
    p.lineTo(size + 2 + offset, size - 2 + offset);
    p.stroke();
  };
  const stripe = theme === 'dark' ? 'rgba(248,113,113,0.85)' : 'rgba(130,22,22,0.78)';
  const accent = theme === 'dark' ? 'rgba(15,23,42,0.6)' : 'rgba(255,255,255,0.55)';
  line(0, stripe, 2.2);
  line(1.6, accent, 0.85);
  const pat = ctx.createPattern(c, 'repeat');
  if (pat && 'setTransform' in pat) pat.setTransform(new DOMMatrix().scale(1 / actualScale));
  return pat;
}

function hexToRgb(h: string): [number, number, number] {
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}

/** Linear blend of two hex colours (t = 0 → a, t = 1 → b). */
function mix(a: string, b: string, t: number): string {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  return `rgb(${Math.round(r1 + (r2 - r1) * t)},${Math.round(g1 + (g2 - g1) * t)},${Math.round(b1 + (b2 - b1) * t)})`;
}

/** A richer version of a glass colour: more saturated and a touch darker. */
function deepen(hex: string): string {
  const [r, g, b] = hexToRgb(hex);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2 / 255;
  let h = 0;
  const d = (max - min) / 255;
  const sat = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (d !== 0) {
    if (max === r) h = (((g - b) / 255 / d) % 6 + 6) % 6;
    else if (max === g) h = (b - r) / 255 / d + 2;
    else h = (r - g) / 255 / d + 4;
  }
  const s2 = Math.min(1, sat * 1.25 + 0.1);
  const l2 = Math.max(0, l - 0.08);
  const c = (1 - Math.abs(2 * l2 - 1)) * s2;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = l2 - c / 2;
  const [r2, g2, b2] = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  const to = (v: number) => Math.max(0, Math.min(255, Math.round((v + m) * 255))).toString(16).padStart(2, '0');
  return `#${to(r2)}${to(g2)}${to(b2)}`;
}

/** Wall edges of a label array. */
export function wallsOf(g: Grid, labels: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(g.edges);
  for (let e = 0; e < g.edges; e++) out[e] = labels[g.edgeA[e]] !== labels[g.edgeB[e]] ? 1 : 0;
  return out;
}

/**
 * A solution as the player would have marked it: every region painted (with
 * neighbouring regions in different hues) and its borders drawn.
 */
export function solutionView(puzzle: Puzzle, labels: ArrayLike<number>): PlayerState {
  const ps = new PlayerState(puzzle);
  const g = ps.grid;
  const hue: number[] = [];
  for (let c = 0; c < g.cells; c++) {
    const l = labels[c];
    if (l < 0) continue;
    if (hue[l] === undefined) {
      // greedy colouring: avoid hues already given to any neighbouring region
      const used = new Set<number>();
      for (let d = 0; d < g.cells; d++) {
        if (labels[d] !== l) continue;
        for (const n of g.adj[d]) if (labels[n] !== l && labels[n] >= 0 && hue[labels[n]] !== undefined) used.add(hue[labels[n]]);
      }
      const pool = huePool(used);
      hue[l] = pool.length ? pool[l % pool.length] : l % HUES.length;
    }
    ps.paint[c] = l + 1;
    ps.hue[l + 1] = hue[l];
  }
  for (let e = 0; e < g.edges; e++) if (labels[g.edgeA[e]] !== labels[g.edgeB[e]]) ps.setEdge(e, WALL);
  return ps;
}

/** Small canvas drawing a shape, for the rules panel and goal strip. */
export function shapeIcon(
  key: ShapeKey,
  unit = 9,
  fill = '#374151',
  options?: { maxHeight?: number; horizontal?: boolean },
): HTMLCanvasElement {
  let pts = parseKey(key);
  let w = 0;
  let h = 0;
  for (const [x, y] of pts) {
    w = Math.max(w, x + 1);
    h = Math.max(h, y + 1);
  }
  if (options?.horizontal && h > w) {
    pts = pts.map(([x, y]) => [y, x] as [number, number]);
    [w, h] = [h, w];
  }
  const pad = 3;
  let drawUnit = unit;
  if (options?.maxHeight && h * drawUnit + pad * 2 > options.maxHeight) {
    drawUnit = Math.max(3, (options.maxHeight - pad * 2) / h);
  }
  const cssW = Math.ceil(w * drawUnit + pad * 2);
  const cssH = Math.ceil(h * drawUnit + pad * 2);
  const c = document.createElement('canvas');
  const dpr = window.devicePixelRatio || 1;
  c.width = Math.round(cssW * dpr);
  c.height = Math.round(cssH * dpr);
  c.style.width = `${cssW}px`;
  c.style.height = `${cssH}px`;
  const ctx = c.getContext('2d')!;
  ctx.setTransform(c.width / cssW, 0, 0, c.height / cssH, 0, 0);
  ctx.fillStyle = fill;
  const gap = Math.min(1, drawUnit * 0.16);
  for (const [x, y] of pts) ctx.fillRect(pad + x * drawUnit + gap / 2, pad + y * drawUnit + gap / 2, drawUnit - gap, drawUnit - gap);
  return c;
}

/** Small canvas drawing a Gemini (white square ♊) or Delta (black square Δ) edge badge. */
export function edgeBadgeIcon(kind: 'gemini' | 'delta', size = 14): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.className = 'rose-dot-icon';
  const dpr = window.devicePixelRatio || 1;
  c.width = Math.round(size * dpr);
  c.height = Math.round(size * dpr);
  c.style.width = `${size}px`;
  c.style.height = `${size}px`;
  const ctx = c.getContext('2d')!;
  ctx.setTransform(c.width / size, 0, 0, c.height / size, 0, 0);
  const pad = 1;
  const side = size - pad * 2;
  const mx = size / 2;
  const my = size / 2;
  const sq = side / 2;
  roundedRect(ctx, pad, pad, side, side, 2.5);
  if (kind === 'gemini') {
    ctx.fillStyle = '#fbf7ef';
    ctx.fill();
    ctx.strokeStyle = '#2b2420';
    ctx.lineWidth = 1.1;
    ctx.stroke();
    drawGeminiGlyph(ctx, mx, my, sq, '#191512');
  } else {
    ctx.fillStyle = '#1b1817';
    ctx.fill();
    ctx.strokeStyle = '#e7dfd1';
    ctx.lineWidth = 1.1;
    ctx.stroke();
    drawDeltaGlyph(ctx, mx, my, sq, '#fbf7ef');
  }
  return c;
}

export interface WalkthroughOverlay {
  focusCells: readonly number[];
  focusEdges: readonly {
    edge: number;
    role: 'wall' | 'join' | 'context' | 'assume-wall' | 'assume-join' | 'conflict';
  }[];
  focusVertices: readonly { x: number; y: number }[];
  conflictCells?: readonly number[];
  applied: boolean;
}

function makeHiDpiCanvas(w: number, h = w, cls = 'tip-clue-canvas'): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const c = document.createElement('canvas');
  c.className = cls;
  const dpr = window.devicePixelRatio || 1;
  c.width = Math.round(w * dpr);
  c.height = Math.round(h * dpr);
  c.style.width = `${w}px`;
  c.style.height = `${h}px`;
  const ctx = c.getContext('2d')!;
  ctx.setTransform(c.width / w, 0, 0, c.height / h, 0, 0);
  return { canvas: c, ctx };
}

/** Authentic Rose Window vector glyph (matches Board.roseTile). */
export function roseSymbolIcon(symbol: number, size = 24): HTMLCanvasElement {
  const { canvas, ctx } = makeHiDpiCanvas(size);
  const cx = size / 2;
  const cy = size / 2;
  const r = size * 0.34;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  if (symbol === 0) {
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
  } else if (symbol === 1) {
    ctx.moveTo(cx, cy - r * 1.02);
    ctx.lineTo(cx + r * 1.06, cy + r * 0.82);
    ctx.lineTo(cx - r * 1.06, cy + r * 0.82);
    ctx.closePath();
  } else if (symbol === 2) {
    const hr = r * 0.88;
    ctx.rect(cx - hr, cy - hr, hr * 2, hr * 2);
  } else if (symbol === 3) {
    const outer = r * 1.12;
    const inner = r * 0.48;
    for (let i = 0; i < 10; i++) {
      const rad = i % 2 === 0 ? outer : inner;
      const ang = -Math.PI / 2 + (i * Math.PI) / 5;
      const px = cx + Math.cos(ang) * rad;
      const py = cy + Math.sin(ang) * rad + r * 0.05;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  } else {
    const dr = r * 1.08;
    ctx.moveTo(cx, cy - dr);
    ctx.lineTo(cx + dr * 0.86, cy);
    ctx.lineTo(cx, cy + dr);
    ctx.lineTo(cx - dr * 0.86, cy);
    ctx.closePath();
  }
  ctx.strokeStyle = '#fbf7ef';
  ctx.lineWidth = Math.max(2.6, size * 0.14);
  ctx.stroke();
  ctx.strokeStyle = '#191512';
  ctx.lineWidth = Math.max(1.5, size * 0.075);
  ctx.stroke();
  return canvas;
}

/** Authentic Compass clue icon (diagonal X dividing N/E/S/W counts, matches Board.compassTile). */
export function compassIcon(up: number, right: number, down: number, left: number, size = 30): HTMLCanvasElement {
  const { canvas, ctx } = makeHiDpiCanvas(size);
  const cx = size / 2;
  const cy = size / 2;
  const arm = size * 0.3;
  const off = size * 0.28;
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(255,255,255,0.72)';
  ctx.lineWidth = Math.max(2.4, size * 0.09);
  ctx.beginPath();
  ctx.moveTo(cx - arm, cy - arm);
  ctx.lineTo(cx + arm, cy + arm);
  ctx.moveTo(cx + arm, cy - arm);
  ctx.lineTo(cx - arm, cy + arm);
  ctx.stroke();
  ctx.strokeStyle = '#191512';
  ctx.lineWidth = Math.max(1.3, size * 0.048);
  ctx.beginPath();
  ctx.moveTo(cx - arm, cy - arm);
  ctx.lineTo(cx + arm, cy + arm);
  ctx.moveTo(cx + arm, cy - arm);
  ctx.lineTo(cx - arm, cy + arm);
  ctx.stroke();

  if (up < 0 && right < 0 && down < 0 && left < 0) {
    ctx.fillStyle = '#191512';
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(1.8, size * 0.065), 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(255,255,255,0.8)';
    ctx.lineWidth = 2.2;
    ctx.fillStyle = '#191512';
    ctx.font = `700 ${Math.max(8, Math.round(size * 0.26))}px ${CLUE_FONT}`;
    const put = (val: number, px: number, py: number) => {
      if (val < 0) return;
      const t = String(val);
      ctx.strokeText(t, px, py);
      ctx.fillText(t, px, py);
    };
    put(up, cx, cy - off + 0.5);
    put(down, cx, cy + off + 0.5);
    put(left, cx - off, cy + 0.5);
    put(right, cx + off, cy + 0.5);
  }
  return canvas;
}

/** Authentic rotatable Fence Shape diamond clue (matches Board.fenceDiamond). */
export function fenceDiamondIcon(sides: number, size = 28): HTMLCanvasElement {
  const { canvas, ctx } = makeHiDpiCanvas(size);
  const cx = size / 2;
  const cy = size / 2;
  const r = size * 0.34;
  const flags = FENCE_DIAMOND_SIDES[canonicalFenceSides(sides)] ?? FENCE_DIAMOND_SIDES[0];
  const T: [number, number] = [cx, cy - r];
  const R: [number, number] = [cx + r, cy];
  const B: [number, number] = [cx, cy + r];
  const L: [number, number] = [cx - r, cy];
  const segs: readonly [readonly [number, number], readonly [number, number]][] = [[T, L], [T, R], [L, B], [R, B]];

  ctx.lineCap = 'butt';
  ctx.setLineDash([2, 2]);
  ctx.strokeStyle = 'rgba(70,55,45,0.45)';
  ctx.lineWidth = Math.max(1.0, size * 0.04);
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    if (flags[i]) continue;
    ctx.moveTo(segs[i][0][0], segs[i][0][1]);
    ctx.lineTo(segs[i][1][0], segs[i][1][1]);
  }
  ctx.stroke();

  ctx.setLineDash([]);
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#191512';
  ctx.lineWidth = Math.max(2.1, size * 0.085);
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    if (!flags[i]) continue;
    ctx.moveTo(segs[i][0][0], segs[i][0][1]);
    ctx.lineTo(segs[i][1][0], segs[i][1][1]);
  }
  ctx.stroke();

  ctx.fillStyle = '#191512';
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(1.8, size * 0.08), 0, Math.PI * 2);
  ctx.fill();
  return canvas;
}

/** Authentic fixed Palisade tile clue (matches Board.palisadeTile). */
export function palisadeIcon(sides: number, size = 26): HTMLCanvasElement {
  const { canvas, ctx } = makeHiDpiCanvas(size);
  const half = size * 0.28;
  const cx = size / 2;
  const cy = size / 2;
  ctx.lineCap = 'square';
  ctx.strokeStyle = 'rgba(70,55,45,0.45)';
  ctx.lineWidth = 1;
  ctx.strokeRect(cx - half, cy - half, half * 2, half * 2);
  const corners: [number, number][] = [
    [cx - half, cy - half],
    [cx + half, cy - half],
    [cx + half, cy + half],
    [cx - half, cy + half],
  ];
  ctx.strokeStyle = '#191512';
  ctx.lineWidth = Math.max(2.2, size * 0.095);
  ctx.beginPath();
  for (let dir = 0; dir < 4; dir++) {
    if (!((sides >> dir) & 1)) continue;
    const [ax, ay] = corners[dir];
    const [bx, by] = corners[(dir + 1) % 4];
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
  }
  ctx.stroke();
  return canvas;
}

/** Authentic Inequality border badge (white circle + chevron opening toward larger side). */
export function inequalityBadgeIcon(dir: 'left' | 'right' | 'up' | 'down', size = 16): HTMLCanvasElement {
  const { canvas, ctx } = makeHiDpiCanvas(size, size, 'tip-edge-canvas');
  const mx = size / 2;
  const my = size / 2;
  const r = size * 0.42;
  ctx.fillStyle = '#fbf7ef';
  ctx.strokeStyle = '#2b2420';
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.arc(mx, my, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.strokeStyle = '#191512';
  ctx.lineWidth = Math.max(1.4, r * 0.24);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const ha = r * 0.36;
  const hc = r * 0.44;
  ctx.beginPath();
  if (dir === 'left' || dir === 'right') {
    const toward = dir === 'left' ? -1 : 1;
    ctx.moveTo(mx + toward * ha, my - hc);
    ctx.lineTo(mx - toward * ha, my);
    ctx.lineTo(mx + toward * ha, my + hc);
  } else {
    const toward = dir === 'up' ? -1 : 1;
    ctx.moveTo(mx - hc, my + toward * ha);
    ctx.lineTo(mx, my - toward * ha);
    ctx.lineTo(mx + hc, my + toward * ha);
  }
  ctx.stroke();
  return canvas;
}

/** Authentic Difference border badge (white diamond + integer value). */
export function differenceBadgeIcon(value: number, size = 18): HTMLCanvasElement {
  const { canvas, ctx } = makeHiDpiCanvas(size, size, 'tip-edge-canvas');
  const mx = size / 2;
  const my = size / 2;
  const dr = size * 0.44;
  ctx.fillStyle = '#fbf7ef';
  ctx.strokeStyle = '#2b2420';
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.moveTo(mx, my - dr);
  ctx.lineTo(mx + dr, my);
  ctx.lineTo(mx, my + dr);
  ctx.lineTo(mx - dr, my);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  const text = String(value);
  ctx.fillStyle = '#191512';
  ctx.font = `700 ${Math.max(8, Math.round(dr * (text.length > 1 ? 0.82 : 1.08)))}px ${CLUE_FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, mx, my + dr * 0.06);
  return canvas;
}

/** Authentic Watchtower vertex badge (white circle + dice dots). */
export function watchtowerBadgeIcon(count: number, size = 22): HTMLCanvasElement {
  const { canvas, ctx } = makeHiDpiCanvas(size, size, 'tip-vertex-canvas');
  const cx = size / 2;
  const cy = size / 2;
  const r = size * 0.43;
  ctx.fillStyle = '#fbf7ef';
  ctx.strokeStyle = '#2b2420';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  const dots = WATCHTOWER_DOTS[count];
  ctx.fillStyle = '#191512';
  if (dots) {
    const dotR = Math.max(1.3, r * 0.19);
    for (const [dx, dy] of dots) {
      ctx.beginPath();
      ctx.arc(cx + dx * r, cy + dy * r, dotR, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    ctx.font = `700 ${Math.round(r * 1.35)}px ${CLUE_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(count), cx, cy + r * 0.06);
  }
  return canvas;
}

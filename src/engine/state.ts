import type { Grid } from './grid.ts';
import { otherCell } from './grid.ts';
import { regionKey, shapeSize, type ShapeKey } from './shape.ts';
import type { Labels } from './types.ts';

export const UNKNOWN = 0;
export const JOIN = 1;
export const WALL = 2;
export type EdgeValue = typeof UNKNOWN | typeof JOIN | typeof WALL;

/** Shared empty set sentinel for copy-on-write `Comp.notShapes` (avoids thousands of empty Set allocations during clone). */
const EMPTY_SHAPES: Set<ShapeKey> = new Set();

let nextStateOwnerId = 1;

/**
 * A component: a set of cells known to be in the same region (connected by
 * JOIN edges). Every cell starts as its own component. Components only ever
 * merge. Alongside the cells we keep monotone facts about the *final* region
 * this component will become:
 *
 *   lo..hi        bounds on its area
 *   shapes        finite set of allowed final shapes (null = unrestricted)
 *   notShapes     shapes it must not become
 *
 * Rules narrow these facts; the shared propagators (core.ts) turn them into
 * edge deductions. This is what lets e.g. Area Number + Gemini + Shape Bank
 * interact without the rules knowing about each other.
 */
export interface Comp {
  id: number;
  cells: number[];
  lo: number;
  hi: number;
  shapes: Set<ShapeKey> | null;
  notShapes: Set<ShapeKey>;
  /** Additional non-contiguous area restrictions, intersected with lo..hi. */
  areaMask?: bigint;
  /**
   * Cache of still-viable final-region placements (core.ts). Placements only
   * ever become invalid as the state is refined, so each round filters the
   * previous list. Treated as immutable: refining creates a new array.
   */
  plc?: readonly Placement[];
  /** True once CoreRule has verified this closed component's actual shape against its facts. */
  closedChecked?: boolean;
  /** Cached canonical shape key of `cells` (invalidated on merge). */
  shapeKey?: ShapeKey;
  /** Owner `State` id for copy-on-write cloning. */
  owner: number;
}

export interface Placement {
  readonly key: ShapeKey;
  readonly cells: readonly number[];
}

/**
 * Lightweight Map-compatible read view over `State.compIds` + `State.compById`,
 * avoiding Map allocations and hashing on every `State.clone()`.
 */
export interface CompMapView {
  readonly size: number;
  get(id: number): Comp | undefined;
  values(): IterableIterator<Comp>;
  [Symbol.iterator](): IterableIterator<[number, Comp]>;
}

// Share methods across the many short-lived hypothesis states.
class ComponentView implements CompMapView {
  readonly #state: State;
  constructor(state: State) { this.#state = state; }
  get size() { return this.#state.compIds.length; }
  get(id: number) { return this.#state.compById[id]; }
  *values(): IterableIterator<Comp> {
    const { compIds, compById } = this.#state;
    for (const id of compIds) {
      const c = compById[id];
      if (c) yield c;
    }
  }
  *[Symbol.iterator](): IterableIterator<[number, Comp]> {
    for (const c of this.values()) yield [c.id, c];
  }
}

// One scratch index per grid. Every edge write decreases unknownCount,
// including JOINs which change endpoint ownership. Clones never share a key.
const wallIndices = new WeakMap<Grid, Int32Array>();
export class State {
  /** Defined only during a class-restricted propagation pass. */
  declare skipOwnerClosureOnce?: boolean;
  declare proofCap?: 0 | 1 | 2;
  declare deadlineMs?: number;
  private wallIndex?: Int32Array;
  private indexedUnknown = -1;

  indexWalls(): void {
    const g = this.grid, n = g.cells;
    if (n > 512) return;
    let index = wallIndices.get(g);
    if (!index) wallIndices.set(g, index = new Int32Array(n * n + 1));
    // A new stamp is needed even when revisiting an older state after a trial.
    if (this.wallIndex === index && this.indexedUnknown === this.unknownCount && index[0] === this.wallStamp) return;
    if (index[0] === 0x7fffffff) { index = new Int32Array(n * n + 1); wallIndices.set(g, index); }
    const stamp = ++index[0];
    this.wallStamp = stamp;
    this.wallIndex = index;
    this.indexedUnknown = this.unknownCount;
    for (let e = 0; e < g.edges; e++) if (this.edge[e] === WALL) {
      const a = this.compOf[g.edgeA[e]], b = this.compOf[g.edgeB[e]];
      index[1 + a * n + b] = index[1 + b * n + a] = stamp;
    }
  }
  private wallStamp = 0;
  readonly grid: Grid;
  readonly ownerId: number;
  edge: Uint8Array;
  compOf: Int32Array;
  /** Strictly ascending active component IDs (matches original Map insertion order). */
  compIds: number[];
  /** Flat O(1) lookup mirror indexed by component id. */
  compById: (Comp | undefined)[];
  readonly comps: CompMapView;
  unknownCount: number;
  /** bumped whenever a component fact (bounds/shapes) is narrowed */
  version = 0;

  constructor(grid: Grid, init = true) {
    this.grid = grid;
    this.ownerId = nextStateOwnerId++;
    this.unknownCount = grid.edges;
    this.comps = new ComponentView(this);
    if (init) {
      this.edge = new Uint8Array(grid.edges);
      this.compOf = new Int32Array(grid.cells);
      this.compById = new Array<Comp | undefined>(grid.cells);
      this.compIds = [];
      for (let c = 0; c < grid.cells; c++) {
        this.compOf[c] = c;
        if (!grid.active[c]) continue;
        const comp: Comp = {
          id: c,
          cells: [c],
          lo: 1,
          hi: grid.cells,
          shapes: null,
          notShapes: EMPTY_SHAPES,
          owner: this.ownerId,
        };
        this.compIds.push(c);
        this.compById[c] = comp;
      }
    } else {
      // Filled immediately by clone(); avoids discarding freshly allocated arrays.
      this.edge = undefined as unknown as Uint8Array;
      this.compOf = undefined as unknown as Int32Array;
      this.compById = undefined as unknown as (Comp | undefined)[];
      this.compIds = undefined as unknown as number[];
    }
  }

  /** Ensure this State has its own mutable copy of component `c` (copy-on-write). */
  own(c: Comp): Comp {
    const cur = this.compById[c.id]!;
    if (cur.owner === this.ownerId) return cur;
    const copy: Comp = {
      id: cur.id,
      cells: cur.cells,
      lo: cur.lo,
      hi: cur.hi,
      shapes: cur.shapes,
      notShapes: cur.notShapes,
      areaMask: cur.areaMask,
      plc: cur.plc,
      closedChecked: cur.closedChecked,
      shapeKey: cur.shapeKey,
      owner: this.ownerId,
    };
    this.compById[cur.id] = copy;
    return copy;
  }

  clone(): State {
    const s = new State(this.grid, false);
    s.edge = this.edge.slice();
    s.compOf = this.compOf.slice();
    s.compIds = this.compIds.slice();
    s.compById = this.compById.slice();
    s.unknownCount = this.unknownCount;
    s.version = this.version;
    return s;
  }

  comp(cell: number): Comp {
    return this.compById[this.compOf[cell]]!;
  }

  isComplete(): boolean {
    return this.unknownCount === 0;
  }

  /** Unknown edges leaving the component. */
  openEdges(c: Comp): number[] {
    const out: number[] = [];
    const g = this.grid;
    for (const cell of c.cells) {
      const es = g.adjEdge[cell];
      for (let i = 0; i < es.length; i++) if (this.edge[es[i]] === UNKNOWN) out.push(es[i]);
    }
    return out;
  }

  /** Components adjacent across a WALL edge. */
  wallNeighbours(c: Comp): Comp[] {
    const seen = new Set<number>();
    const out: Comp[] = [];
    const g = this.grid;
    for (const cell of c.cells) {
      const es = g.adjEdge[cell];
      for (let i = 0; i < es.length; i++) {
        if (this.edge[es[i]] !== WALL) continue;
        const o = this.compOf[otherCell(g, es[i], cell)];
        if (o !== c.id && !seen.has(o)) {
          seen.add(o);
          out.push(this.comps.get(o)!);
        }
      }
    }
    return out;
  }

  isClosed(c: Comp): boolean {
    if (c.closedChecked) return true;
    const g = this.grid;
    for (const cell of c.cells) {
      const es = g.adjEdge[cell];
      for (let i = 0; i < es.length; i++) if (this.edge[es[i]] === UNKNOWN) return false;
    }
    return true;
  }

  shapeOf(c: Comp): ShapeKey {
    const cur = this.compById[c.id]!;
    if (cur.shapeKey !== undefined) return cur.shapeKey;
    const k = regionKey(this.grid.w, cur.cells);
    // Caching shapeKey is pure memoization (depends solely on immutable cur.cells),
    // so writing it even on a shared Comp is completely safe across clones.
    cur.shapeKey = k;
    return k;
  }

  /** Set `plc` cache on a component safely under copy-on-write. */
  setCompPlc(c: Comp, plc: readonly Placement[]): Comp {
    const cur = this.own(c);
    cur.plc = plc;
    return cur;
  }

  /** Mark closed component verified safely under copy-on-write. */
  setCompClosedChecked(c: Comp): Comp {
    const cur = this.own(c);
    cur.closedChecked = true;
    return cur;
  }

  // -- monotone fact narrowing ---------------------------------------------

  restrictAreas(c: Comp, allowed: bigint): boolean {
    const current = this.compById[c.id]!;
    const mask = allowed & (current.areaMask ?? allowed);
    if (!mask) return false;
    if (mask !== current.areaMask) {
      this.own(current).areaMask = mask;
      this.version++;
    }
    return this.narrow(c, (mask & -mask).toString(2).length - 1, mask.toString(2).length - 1);
  }

  /** Narrow area bounds. Returns false on contradiction. */
  narrow(c: Comp, lo: number, hi: number): boolean {
    let cur = this.compById[c.id]!;
    const needLo = lo > cur.lo;
    const needHi = hi < cur.hi;
    if (needLo || needHi) {
      cur = this.own(cur);
      if (needLo) {
        cur.lo = lo;
        this.version++;
      }
      if (needHi) {
        cur.hi = hi;
        this.version++;
      }
    }
    return cur.lo <= cur.hi && cur.cells.length <= cur.hi;
  }

  private narrowFromShapes(cur: Comp): boolean {
    const shapes = cur.shapes;
    if (!shapes || shapes.size === 0) return false;
    let lo = Infinity;
    let hi = 0;
    for (const k of shapes) {
      const n = shapeSize(k);
      if (n < lo) lo = n;
      if (n > hi) hi = n;
    }
    return this.narrow(cur, lo, hi);
  }

  restrictShapes(c: Comp, allowed: ReadonlySet<ShapeKey> | readonly ShapeKey[]): boolean {
    let cur = this.compById[c.id]!;
    const next = new Set<ShapeKey>();
    if (Array.isArray(allowed)) {
      for (let i = 0; i < allowed.length; i++) {
        const k = allowed[i];
        if (cur.notShapes.has(k)) continue;
        if (cur.shapes === null || cur.shapes.has(k)) next.add(k);
      }
    } else {
      allowed.forEach((k) => {
        if (cur.notShapes.has(k)) return;
        if (cur.shapes === null || cur.shapes.has(k)) next.add(k);
      });
    }
    if (cur.shapes !== null && next.size === cur.shapes.size) return cur.shapes.size > 0;
    cur = this.own(cur);
    cur.shapes = next;
    this.version++;
    if (next.size === 0) return false;
    return this.narrowFromShapes(cur);
  }

  excludeShape(c: Comp, k: ShapeKey): boolean {
    let cur = this.compById[c.id]!;
    if (!cur.notShapes.has(k)) {
      cur = this.own(cur);
      const nextNot = new Set(cur.notShapes);
      nextNot.add(k);
      cur.notShapes = nextNot;
      this.version++;
    }
    if (cur.shapes) {
      if (cur.shapes.has(k)) {
        cur = this.own(cur);
        const nextShapes = new Set(cur.shapes);
        nextShapes.delete(k);
        cur.shapes = nextShapes;
        this.version++;
        if (cur.shapes.size === 0) return false;
        return this.narrowFromShapes(cur);
      }
      return cur.shapes.size > 0;
    }
    return true;
  }

  // -- edge assignment -------------------------------------------------------

  /**
   * Set an edge. Returns false on contradiction (JOIN inside a WALL'd pair,
   * WALL inside one component, merge that violates facts).
   */
  setEdge(e: number, v: EdgeValue): boolean {
    const cur = this.edge[e];
    if (cur === v) return true;
    if (cur !== UNKNOWN) return false;
    const g = this.grid;
    const a = g.edgeA[e];
    const b = g.edgeB[e];
    const ca = this.compOf[a];
    const cb = this.compOf[b];
    if (v === WALL) {
      if (ca === cb) return false;
      this.edge[e] = WALL;
      this.unknownCount--;
      return true;
    }
    this.edge[e] = JOIN;
    this.unknownCount--;
    if (ca === cb) return true;
    return this.merge(this.compById[ca]!, this.compById[cb]!);
  }

  /** Would merging A and B immediately violate a generic fact? (rules add their own) */
  mergeConflict(A: Comp, B: Comp, knownOpenEdge = false): boolean {
    // Check O(1) area bounds before scanning edges for wallBetween.
    const lo = A.lo > B.lo ? A.lo : B.lo;
    const hi = A.hi < B.hi ? A.hi : B.hi;
    if (lo > hi) return true;
    if (A.cells.length + B.cells.length > hi) return true;
    if (A.areaMask !== undefined || B.areaMask !== undefined) {
      const min = Math.max(lo, A.cells.length + B.cells.length);
      const common = (A.areaMask ?? -1n) & (B.areaMask ?? -1n);
      if (!(common & ((1n << BigInt(hi + 1)) - (1n << BigInt(min))))) return true;
    }
    // Two 1-cell components joined by a known UNKNOWN edge share at most 1 edge on a grid,
    // so they cannot also have a WALL edge between them.
    if (!(knownOpenEdge && A.cells.length === 1 && B.cells.length === 1) && this.wallBetween(A, B)) return true;
    const sA = A.shapes;
    const sB = B.shapes;
    if (sA || sB) {
      // Common ShapeBank fast path: both share the same allowed shape set with no exclusions.
      if (sA && sA === sB && A.notShapes.size === 0 && B.notShapes.size === 0) return sA.size === 0;
      const small = sA && sB ? (sA.size <= sB.size ? sA : sB) : (sA ?? sB)!;
      const large = sA && sB ? (sA.size <= sB.size ? sB : sA) : null;
      let any = false;
      for (const k of small) {
        if (large && !large.has(k)) continue;
        if (A.notShapes.has(k) || B.notShapes.has(k)) continue;
        any = true;
        break;
      }
      if (!any) return true;
    }
    return false;
  }

  /** Is there a WALL edge directly between the two components? */
  wallBetween(A: Comp, B: Comp): boolean {
    if (this.indexedUnknown === this.unknownCount && this.wallIndex?.[0] === this.wallStamp) {
      return this.wallIndex[1 + A.id * this.grid.cells + B.id] === this.wallStamp;
    }
    if (A.cells.length < B.cells.length) [A, B] = [B, A];
    const g = this.grid;
    for (const cell of B.cells) {
      const es = g.adjEdge[cell];
      for (let i = 0; i < es.length; i++) {
        if (this.edge[es[i]] === WALL && this.compOf[otherCell(g, es[i], cell)] === A.id) return true;
      }
    }
    return false;
  }

  private merge(A: Comp, B: Comp): boolean {
    if (A.cells.length < B.cells.length) [A, B] = [B, A];
    const g = this.grid;
    if (this.wallBetween(A, B)) return false;
    A = this.own(A);
    // Merge facts.
    if (!this.narrow(A, B.lo, B.hi)) return false;
    if (B.areaMask !== undefined && !this.restrictAreas(A, B.areaMask)) return false;
    if (B.notShapes.size > 0) {
      let needCopy = false;
      for (const k of B.notShapes) {
        if (!A.notShapes.has(k)) { needCopy = true; break; }
      }
      if (needCopy) {
        const nextNot = new Set(A.notShapes);
        for (const k of B.notShapes) nextNot.add(k);
        A.notShapes = nextNot;
      }
    }
    if (B.shapes) {
      if (!this.restrictShapes(A, B.shapes)) return false;
    } else if (A.shapes && A.notShapes.size > 0) {
      let needFilter = false;
      for (const k of A.notShapes) {
        if (A.shapes.has(k)) { needFilter = true; break; }
      }
      if (needFilter) {
        const nextShapes = new Set(A.shapes);
        for (const k of A.notShapes) nextShapes.delete(k);
        A.shapes = nextShapes;
        if (A.shapes.size === 0) return false;
        if (!this.narrowFromShapes(A)) return false;
      }
    }
    for (let i = 0; i < B.cells.length; i++) this.compOf[B.cells[i]] = A.id;
    A.cells = A.cells.concat(B.cells);
    A.closedChecked = undefined;
    A.shapeKey = undefined;
    // Remove B.id from sorted compIds via binary search.
    const ids = this.compIds;
    let loIdx = 0;
    let hiIdx = ids.length - 1;
    while (loIdx <= hiIdx) {
      const mid = (loIdx + hiIdx) >> 1;
      const mv = ids[mid];
      if (mv === B.id) {
        ids.splice(mid, 1);
        break;
      }
      if (mv < B.id) loIdx = mid + 1;
      else hiIdx = mid - 1;
    }
    this.compById[B.id] = undefined;
    if (A.cells.length > A.hi) return false;
    // Every UNKNOWN edge now inside the component is a JOIN.
    for (const cell of B.cells) {
      const es = g.adjEdge[cell];
      for (let i = 0; i < es.length; i++) {
        const e = es[i];
        if (this.edge[e] === UNKNOWN && this.compOf[otherCell(g, e, cell)] === A.id) {
          this.edge[e] = JOIN;
          this.unknownCount--;
        }
      }
    }
    return true;
  }

  // -- output ---------------------------------------------------------------

  labels(): Labels {
    const out = new Int32Array(this.grid.cells);
    const map = new Map<number, number>();
    for (let c = 0; c < this.grid.cells; c++) {
      if (!this.grid.active[c]) {
        out[c] = -1;
        continue;
      }
      const id = this.compOf[c];
      let l = map.get(id);
      if (l === undefined) {
        l = map.size;
        map.set(id, l);
      }
      out[c] = l;
    }
    return out;
  }
}

/** Build a fully-determined state from a label array (used by verifiers/tests). */
export function stateFromLabels(grid: Grid, labels: Labels): State {
  const s = new State(grid);
  for (let e = 0; e < grid.edges; e++) {
    const v: EdgeValue = labels[grid.edgeA[e]] === labels[grid.edgeB[e]] ? JOIN : WALL;
    if (!s.setEdge(e, v)) throw new Error('labels are not a valid partition');
  }
  return s;
}

/** Regions of a label array as cell lists, in order of first appearance (holes = -1 skipped). */
export function regionsFromLabels(labels: Labels): number[][] {
  const map = new Map<number, number[]>();
  for (let c = 0; c < labels.length; c++) {
    if (labels[c] < 0) continue;
    let r = map.get(labels[c]);
    if (!r) {
      r = [];
      map.set(labels[c], r);
    }
    r.push(c);
  }
  return [...map.values()];
}

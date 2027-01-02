import type { InnerComplexity } from '../engine.ts';
import type { Grid } from '../grid.ts';
import type { ShapeKey } from '../shape.ts';
import type { Comp, EdgeValue, Placement, State } from '../state.ts';
import type { Labels } from '../types.ts';

/**
 * A single edge deduction produced by a propagator. `technique` names the
 * human reasoning step; `tier` is its difficulty (1 = trivial, 6 = needs a
 * hypothetical). The logical solver applies the cheapest available tier
 * first, so the recorded max tier reflects what a careful human would need.
 */
export interface Deduction {
  blockers?: { anchor: number; mask: string; blocker: number }[];
  failureRule?: string;
  source?: number;
  count?: number;
  vertex?: { x: number; y: number };
  diagonal?: [number, number];
  groups?: string[];
  rotations?: number;
  minimum?: number;
  symbol?: number;
  quota?: [number, number, number];
  areas?: [bigint, bigint];
  linkFailure?: string;
  links?: number[][];
  /** Summary for rating when explanation details are omitted. */
  inner?: number;
  innerCog?: InnerComplexity;
  linkDepth?: number;
  linkPasses?: number;
  nestedDepth?: number;
  cases?: number;
  tableMaxWidth?: number;
  tableSurvivors?: number;
  table?: { start: number; widths: number[]; samples?: number[][]; rejected?: number[]; blocked?: number; forced?: number[][]; failures?: number[]; survivors?: number };
  outline?: { anchor: number; count: number };
  areaCases?: { size: number; failure?: string; cell?: number; example?: number; value?: number }[];
  pivot?: number;
  edge: number;
  value: EdgeValue;
  technique: string;
  tier: number;
}

export interface MaterialBounds { eLo: number; eHi: number; pLo: number; pHi: number }
export interface Rule {
  materialBounds?(state: State, cells: readonly number[], lo: number, hi: number): MaterialBounds;
  glassMask?(): Uint8Array;
  isMatch?(): boolean;
  readonly kind: string;

  /** Apply initial facts (bounds, forced walls). Return false on contradiction. */
  init(state: State, out: Deduction[]): boolean;

  /**
   * Push edge deductions to `out`, and/or narrow component facts in place.
   * Return false on contradiction. Must not set edges directly.
   */
  propagate(state: State, out: Deduction[], failure?: { cell?: number }, small?: boolean): boolean;

  /** More expensive deductions after ordinary propagation reaches a fixed point. */
  refine?(state: State, out: Deduction[], small?: boolean): boolean;

  /** Would joining A and B (they touch across an UNKNOWN edge) break this rule? */
  mergeConflict?(state: State, A: Comp, B: Comp): boolean;

  /**
   * Would a region consisting of exactly `cells` (a candidate final region for
   * component `base`) break this rule? A cell c is inside iff inside[c] === stamp.
   * Only `existing` certifies immutable placement membership.
   * `key` is the canonical shape key of `cells` when already known by the caller.
   */
  placementConflict?(state: State, base: Comp, cells: readonly number[], inside: Int32Array, stamp: number, key?: ShapeKey, existing?: Placement): boolean;

  /** Final check of a complete partition. */
  check(grid: Grid, labels: Labels, regions: number[][]): boolean;

  /**
   * Areas any region of the puzzle may have, when the rule bounds them for
   * every region at once (Range, Shape Bank, Non-Boxy). The core propagator
   * intersects these to tell whether a pocket of cells can be filled by whole
   * regions (see `pocket-count`).
   */
  regionSizes?(): RegionSizes;
}

export interface RegionSizes {
  lo?: number;
  hi?: number;
  /** an explicit set of allowed areas (Shape Bank) */
  sizes?: number[];
}

// These symmetric hooks read only immutable membership, the grid, static
// clues and min(hi). In particular Boxy and marker graphs are stateful
// and must be evaluated again, as must State.mergeConflict itself.
const localHooks = new Set(['crossbridge', 'shapeBank', 'replicas', 'calipers', 'anchor', 'balloon', 'balance',
  'sectioned', 'submatch', 'areaAffinity', 'polyominoAffinity', 'etchedPrecision',
  'etchedRange', 'pristineRange', 'meticulous', 'rose', 'solitude', 'compass']);
type Pair = { aLo: number; bLo: number; cap: State["proofCap"]; skip?: boolean; a: number[]; b: number[]; hi: number; conflict: boolean };
export type ConflictList = Rule[] & { pairs?: Pair[] };
const byRules = new WeakMap<readonly Rule[], ConflictList>();
export function conflictList(rules: readonly Rule[]): ConflictList {
  let list = byRules.get(rules);
  if (!list) {
    list = rules.filter(r => r.mergeConflict);
    if (list.length && list.every(r => localHooks.has(r.kind))) list.pairs = [];
    byRules.set(rules, list);
  }
  return list;
}

export function hookConflict(state: State, a: Comp, b: Comp, rules: readonly Rule[]): boolean {
  const pairs = (rules as ConflictList).pairs;
  if (!pairs || state.grid.cells > 512) {
    for (let i = 0; i < rules.length; i++) if (rules[i].mergeConflict?.(state, a, b)) return true;
    return false;
  }
  if (!pairs.length) pairs.length = state.grid.cells * state.grid.cells;
  const first = a.id < b.id ? a : b, second = first === a ? b : a;
  const index = first.id * state.grid.cells + second.id;
  const prior = pairs[index], hi = Math.min(a.hi, b.hi);
  if (prior && prior.a === first.cells && prior.b === second.cells && prior.hi === hi &&
      prior.aLo === first.lo && prior.bLo === second.lo && prior.cap === state.proofCap && prior.skip === state.skipOwnerClosureOnce) return prior.conflict;
  let conflict = false;
  for (let i = 0; i < rules.length; i++) if (rules[i].mergeConflict!(state, a, b)) { conflict = true; break; }
  if (prior) {
    prior.a = first.cells;
    prior.b = second.cells;
    prior.hi = hi;
    prior.aLo = first.lo; prior.bLo = second.lo; prior.cap = state.proofCap; prior.skip = state.skipOwnerClosureOnce;
    prior.conflict = conflict;
  } else pairs[index] = { a: first.cells, b: second.cells, hi, conflict, aLo: first.lo, bLo: second.lo, cap: state.proofCap, skip: state.skipOwnerClosureOnce };
  return conflict;
}

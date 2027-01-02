import { INNER_CLASS, SKILL_WEIGHT, V4_INNER_CLASS, type Cap } from './skillWeights.ts';
import { branchScore, linkScore } from './difficultyFeatures.ts';
import { puzzleGrid, type Grid } from './grid.ts';
import { buildRules, type Deduction, type Rule } from './rules/index.ts';
import { State, UNKNOWN } from './state.ts';
import { regionOptions } from './rules/regionOptions.ts';
import { hasMatch, matchTemplates } from './rules/matchTemplate.ts';
import { ownerQuotas } from './rules/owners.ts';
import type { Labels, Puzzle } from './types.ts';

/** A puzzle compiled into grid + rule objects. */
export interface Engine {
  puzzle: Puzzle;
  grid: Grid;
  rules: Rule[];
}

export function createEngine(puzzle: Puzzle, cachedGrid?: Grid, skipValidate = false): Engine {
  const grid = cachedGrid ?? puzzleGrid(puzzle);
  if (!skipValidate) validate(puzzle, grid);
  return { puzzle, grid, rules: buildRules(puzzle, grid) };
}

function validate(p: Puzzle, g: Grid): void {
  const cellOk = (c: number) => Number.isInteger(c) && c >= 0 && c < g.cells && g.active[c] === 1;
  for (const w of p.walls ?? []) if (!cellOk(w.a) || !cellOk(w.b)) throw new Error('bad fixed wall');
  for (const cb of p.cornerBridges ?? []) if (!cellOk(cb.a) || !cellOk(cb.b)) throw new Error('bad corner bridge');
  for (const c of p.clues) {
    switch (c.type) {
      case 'areaNumber':
        if (!cellOk(c.cell) || c.value < 1) throw new Error('bad areaNumber clue');
        break;
      case 'polyomino':
        if (!cellOk(c.cell)) throw new Error('bad polyomino clue');
        break;
      case 'gemini':
      case 'delta':
      case 'inequality':
      case 'difference':
        if (!cellOk(c.edge.a) || !cellOk(c.edge.b)) throw new Error(`bad ${c.type} clue`);
        break;
      case 'rose':
        for (const s of c.symbols) if (!cellOk(s.cell)) throw new Error('bad rose clue');
        break;
      case 'fenceShape':
        if (!cellOk(c.cell) || !Number.isInteger(c.sides) || c.sides < 0 || c.sides > 15) throw new Error('bad fenceShape clue');
        break;
      case 'compass':
        if (!cellOk(c.cell) || ![c.up, c.down, c.left, c.right].every((n) => Number.isInteger(n) && n >= -1 && n <= g.cells)) throw new Error('bad compass clue');
        break;
      case 'palisade':
        if (!cellOk(c.cell) || !Number.isInteger(c.sides) || c.sides < 0 || c.sides > 15) throw new Error('bad palisade clue');
        break;
      case 'watchtower':
        if (!Number.isInteger(c.x) || !Number.isInteger(c.y) || c.x < 0 || c.y < 0 || c.x > g.w || c.y > g.h) throw new Error('bad watchtower clue');
        break;
      default:
        break;
    }
  }
}

/** One batch of same-tier deductions applied together. */
export interface Step {
  tier: number;
  techniques: Record<string, number>;
  edges: number;
}

export interface InnerComplexity {
  rawEdges: number;
  innerPeak: number;
  // Round and event counters are retained for diagnostics and lookahead only.
  cogRounds: number;
  cogEvents: number;
  cogDistinct: number;
  lightRounds: number;
  minCogRounds?: number;
  substantive?: string[];
  innerClass?: 0 | 1 | 2;
  minClass?: 0 | 1 | 2;
  globalSkills?: string[];
}

export function newInner(seed?: InnerComplexity): InnerComplexity {
  return seed ? {
    ...seed, substantive: seed.substantive?.slice(),
    innerClass: seed.innerClass ?? 0, globalSkills: seed.globalSkills?.slice(),
  }
    : { rawEdges: 0, innerClass: 0, innerPeak: 0, cogRounds: 0, cogEvents: 0, cogDistinct: 0, lightRounds: 0 };
}

export function combineInner(a: InnerComplexity, b: InnerComplexity): InnerComplexity {
  const aCls = a.innerClass ?? (a.cogRounds > 0 ? 1 : 0);
  const bCls = b.innerClass ?? (b.cogRounds > 0 ? 1 : 0);
  const minCogRounds = Math.min(a.cogRounds, b.cogRounds);
  const substantive = [...new Set([...(a.substantive ?? []), ...(b.substantive ?? [])])];
  return {
    innerClass: Math.max(aCls, bCls) as 0 | 1 | 2,
    minClass: Math.min(aCls, bCls) as 0 | 1 | 2,
    globalSkills: [...new Set([...(a.globalSkills ?? []), ...(b.globalSkills ?? [])])],
    rawEdges: a.rawEdges + b.rawEdges, innerPeak: Math.max(a.innerPeak, b.innerPeak),
    cogRounds: Math.max(a.cogRounds, b.cogRounds) + Number(minCogRounds > 0), minCogRounds,
    cogEvents: a.cogEvents + b.cogEvents, cogDistinct: substantive.length, substantive,
    lightRounds: a.lightRounds + b.lightRounds,
  };
}

export interface DifficultyTelemetry {
  bifCog?: InnerComplexity;
  bothCog?: InnerComplexity;
  choices?: { technique: string; edge: number; score: number }[][];
  strips?: { maxW: number; avgW: number; score: number }[];
  peakStrip?: { maxW: number; avgW: number; score: number };
  lookSubstantive?: boolean;
  linkDepth?: number;
  linkPasses?: number;
  byTechnique?: Record<string, { cases?: number; width?: number; depth?: number }>;
  direct?: [area: number, components: number];
  look?: [area: number, components: number];
  width: number;
  cases: number;
  caseBranches?: number;
  maxInner?: number;
  maxNestedDepth?: number;
  timedOut?: boolean;
}

/** Only record new marks accepted on the root proof. */
export function recordDifficulty(t: DifficultyTelemetry, d: Deduction): void {
  // Keep whole witnesses. Maxima from unrelated branches cannot jointly
  // qualify as a sustained multi-skill proof or a multi-pass chain.
  const k = d.technique, c = d.innerCog;
  if (k === 'lookahead' && c) t.lookSubstantive ||= c.cogRounds > 0 || c.innerPeak >= 0.60;
  if (c && (k === 'bifurcation' || k === 'both-ways')) {
    const field = k === 'bifurcation' ? 'bifCog' : 'bothCog';
    const prev = t[field];
    if (!prev || branchScore(k, c) > branchScore(k, prev)) t[field] = c;
  }
  if (d.linkDepth !== undefined && (t.linkDepth === undefined ||
      linkScore(d.linkDepth, d.linkPasses) > linkScore(t.linkDepth, t.linkPasses))) {
    t.linkDepth = d.linkDepth;
    t.linkPasses = d.linkPasses;
  }
  if (d.cases !== undefined || d.nestedDepth !== undefined || d.table || d.tableMaxWidth !== undefined) {
    const item = (t.byTechnique ??= {})[k] ??= {};
    item.cases = Math.max(item.cases ?? 0, d.cases ?? 0);
    item.width = Math.max(item.width ?? 0, d.tableMaxWidth ?? 0, ...(d.table?.widths ?? []));
    item.depth = Math.max(item.depth ?? 0, d.nestedDepth ?? 0);
  }
  if (d.inner !== undefined) t.maxInner = Math.max(t.maxInner ?? 0, d.inner);
  if (d.nestedDepth !== undefined) t.maxNestedDepth = Math.max(t.maxNestedDepth ?? 0, d.nestedDepth);
  if (d.cases !== undefined) t.caseBranches = Math.max(t.caseBranches ?? 0, d.cases);
  if (d.table) for (const width of d.table.widths) t.width = Math.max(t.width, width);
  t.width = Math.max(t.width, d.tableMaxWidth ?? 0);
  t.cases = Math.max(t.cases, d.cases ?? 0, d.outline?.count ?? 0, d.areaCases?.length ?? 0,
    d.table?.survivors ?? 0, d.tableSurvivors ?? 0,
    d.technique === 'bifurcation' || d.technique === 'both-ways' ? 2 : 0);
}

export interface PropagateOptions {
  maxClass?: Cap;
  explicitSmall?: boolean;
  deadlineMs?: number;
  accepted?: (d: Deduction) => void;
  innerRef?: InnerComplexity;
  telemetry?: DifficultyTelemetry;
  failure?: { rule?: string; cell?: number; technique?: string };
  /** Apply only the lowest available tier per round and record each round. */
  stepwise?: boolean;
  steps?: Step[];
  /** Optional integer edge-settlement counter + early-stop cap (used by bifurcate). */
  settledRef?: { count: number };
  maxEdges?: number;
  /** Use bounded small refinement & regionOptions budgets (fast search nodes). */
  small?: boolean;
}

/**
 * Initial state with all rules' starting facts applied and propagated.
 * null = contradiction. With `propagate: false` only the rules' init facts
 * are applied (used to compute hints relative to a player's own marks).
 */
export function initialState(engine: Engine, opts: PropagateOptions & { propagate?: boolean; initialMarks?: Deduction[] } = {}): State | null {
  const state = new State(engine.grid);
  const out: Deduction[] = [];
  for (const r of engine.rules) if (!r.init(state, out)) return null;
  if (opts.initialMarks) opts.initialMarks.push(...out);
  if (!apply(state, out, opts)) return null;
  if (opts.propagate === false) return state;
  return propagate(engine, state, opts) ? state : null;
}

export function apply(state: State, ds: Deduction[], opts: PropagateOptions, failure?: { technique?: string }): boolean {
  const len = ds.length;
  if (len === 0) return true;
  if (opts.accepted && len > 1) {
    // Prefer the cheapest duplicate from the same pre-round facts.
    const best = new Map<number, Deduction>();
    for (const d of ds) {
      const k = d.edge * 3 + d.value, prev = best.get(k);
      if (!prev || d.tier < prev.tier || (d.tier === prev.tier && SKILL_WEIGHT[d.technique] < SKILL_WEIGHT[prev.technique]))
        best.set(k, d);
    }
    if (best.size < len) return apply(state, [...best.values()], opts, failure);
  }
  let tier = Infinity;
  if (opts.stepwise) {
    for (let i = 0; i < len; i++) if (ds[i].tier < tier) tier = ds[i].tier;
  }
  const recordSteps = opts.steps !== undefined;
  const settledRef = opts.settledRef;
  const inner = opts.innerRef;
  let light = false;
  let round: Set<string> | undefined;
  let edges = 0;
  let maxTier = opts.stepwise ? tier : 0;
  let techniques: Record<string, number> | undefined;
  for (let i = 0; i < len; i++) {
    const d = ds[i];
    if (opts.stepwise && d.tier !== tier) continue;
    const cur = state.edge[d.edge];
    if (cur === d.value) continue;
    if (cur !== UNKNOWN || !state.setEdge(d.edge, d.value)) {
      if (failure) failure.technique = d.technique;
      return false;
    }
    opts.accepted?.(d);
    if (settledRef) settledRef.count++;
    if (inner) {
      inner.rawEdges++;
      const cls = INNER_CLASS[d.technique] ?? 0;
      inner.innerClass = Math.max(inner.innerClass ?? 0, cls) as 0 | 1 | 2;
      if (cls === 2) {
        const globals = inner.globalSkills ??= [];
        if (!globals.includes(d.technique)) globals.push(d.technique);
      }
      const w = SKILL_WEIGHT[d.technique] ?? 0.50;
      inner.innerPeak = Math.max(inner.innerPeak, w);
      if (w >= 0.60) {
        if (!round) {
          round = new Set();
          inner.cogRounds++;
          if (light) inner.lightRounds--;
        }
        if (!round.has(d.technique)) {
          round.add(d.technique);
          inner.cogEvents++;
          const names = inner.substantive ??= [];
          if (!names.includes(d.technique)) names.push(d.technique);
          inner.cogDistinct = names.length;
        }
      } else if (w >= 0.35 && !light && !round) {
        light = true;
        inner.lightRounds++;
      }
    }
    edges++;
    if (recordSteps) {
      if (opts.telemetry) recordDifficulty(opts.telemetry, d);
      techniques ??= {};
      techniques[d.technique] = (techniques[d.technique] ?? 0) + 1;
      if (!opts.stepwise && d.tier > maxTier) maxTier = d.tier;
    }
  }
  if (edges && recordSteps) opts.steps!.push({ tier: maxTier, techniques: techniques!, edges });
  return true;
}

/** Run another direct pass if only facts changed. Returns the first failing rule. */
export function directRound(engine: Engine, state: State, out: Deduction[], small = false, failure?: { cell?: number }, maxClass?: Cap, deadlineMs?: number): string | null {
  if (maxClass !== undefined) return cappedRound(engine, state, out, small, failure, maxClass, deadlineMs);
  const prevDeadline = state.deadlineMs;
  if (deadlineMs !== undefined) state.deadlineMs = deadlineMs;
  try {
    state.indexWalls();
    for (;;) {
      if (deadlineMs !== undefined && Date.now() >= deadlineMs) return null;
      const version = state.version;
      for (const r of engine.rules) {
        if (!r.propagate(state, out, failure, small)) return r.kind;
        if (failure) failure.cell = undefined;
      }
      if (out.length || state.isComplete()) return null;
      if (state.version !== version) continue;
      for (const r of engine.rules) {
        if (r.refine && !r.refine(state, out, small)) return r.kind;
        if (out.length || state.version !== version) break;
      }
      if (deadlineMs !== undefined && Date.now() >= deadlineMs) return null;
      if (!out.length && state.version === version && !ownerQuotas(state, engine.rules, out)) return 'solitude';
      if (!small && !out.length && state.version === version && hasMatch(state, engine.rules) && !matchTemplates(state, engine.rules)) return 'match';
      if (!out.length && state.version === version && !regionOptions(state, engine.rules, out, small, undefined, undefined, deadlineMs)) return 'core';
      if (out.length || state.version === version) return null;
    }
  } finally {
    state.deadlineMs = prevDeadline;
  }
}

function cappedRound(engine: Engine, state: State, out: Deduction[], small: boolean,
  failure: { cell?: number } | undefined, maxClass: Cap, deadlineMs?: number): string | null {
  const previous = state.proofCap, prevDeadline = state.deadlineMs;
  state.proofCap = maxClass;
  if (deadlineMs !== undefined) state.deadlineMs = deadlineMs;
  try {
    const result = runCappedRound(engine, state, out, small, failure, maxClass, deadlineMs);
    for (const d of out) if (!(V4_INNER_CLASS[d.technique] <= maxClass))
      throw Error('Unclassified or disabled direct producer: ' + d.technique);
    return result;
  } finally {
    state.proofCap = previous;
    state.deadlineMs = prevDeadline;
  }
}

// Lowest class of each propagator, including fact-only and rejecting
// producers. Mixed rules guard the more expensive parts internally.
const producerFloor = new Map<string, Cap>();
for (const kind of [
  'walls', 'forcedBridges', 'areaNumber', 'range', 'shapeBank', 'polyomino', 'gemini', 'delta',
  'sizeSeparation', 'boxy', 'nonBoxy', 'match', 'mismatch', 'mingle', 'palisade', 'inequality',
  'bricky', 'loopy', 'fenceShape', 'compass', 'replicas', 'calipers', 'anchor', 'balloon',
  'balance', 'sectioned', 'submatch', 'areaAffinity', 'polyominoAffinity', 'etchedPrecision',
  'etchedRange', 'pristineRange', 'meticulous', 'crossbridge', 'etchedBoxy', 'etchedNonBoxy',
  'pristineBoxy', 'pristineNonBoxy', 'core',
]) producerFloor.set(kind, 0);
for (const kind of ['difference', 'watchtower', 'twoRegion', 'rose', 'solitude']) producerFloor.set(kind, 1);
const refinementFloor: Record<string, Cap> = {
  difference: 1, match: 1, mismatch: 2, twoRegion: 2, rose: 2, solitude: 2,
};

function runCappedRound(engine: Engine, state: State, out: Deduction[], small: boolean,
  failure: { cell?: number } | undefined, maxClass: Cap, deadlineMs?: number): string | null {
  state.indexWalls();
  for (;;) {
    if (deadlineMs !== undefined && Date.now() >= deadlineMs) return null;
    const version = state.version;
    for (const r of engine.rules) {
      const floor = producerFloor.get(r.kind);
      if (floor === undefined) throw Error('Unclassified propagator: ' + r.kind);
      if (floor > maxClass) continue;
      if (!r.propagate(state, out, failure, small)) return r.kind;
      if (failure) failure.cell = undefined;
    }
    if (out.length || state.isComplete()) return null;
    if (state.version !== version) continue;
    for (const r of engine.rules) {
      if (r.refine) {
        const floor = refinementFloor[r.kind];
        if (floor === undefined) throw Error('Unclassified refinement: ' + r.kind);
        if (floor > maxClass) continue;
      }
      if (r.refine && !r.refine(state, out, small)) return r.kind;
      if (out.length || state.version !== version) break;
    }
    if (deadlineMs !== undefined && Date.now() >= deadlineMs) return null;
    if (!out.length && state.version === version && maxClass === 2 && !ownerQuotas(state, engine.rules, out)) return 'solitude';
    if (!small && !out.length && state.version === version && hasMatch(state, engine.rules) && maxClass === 2 && !matchTemplates(state, engine.rules)) return 'match';
    if (!out.length && state.version === version && maxClass !== 0 && !regionOptions(state, engine.rules, out, small, undefined, undefined, deadlineMs)) return 'core';
    if (out.length || state.version === version) return null;
  }
}

/** Run all propagators to a fixpoint. Returns false on contradiction. */
export function propagate(engine: Engine, state: State, opts: PropagateOptions = {}): boolean {
  const out: Deduction[] = [];
  const maxEdges = opts.maxEdges;
  const settledRef = opts.settledRef;
  const deadlineMs = opts.deadlineMs;
  for (;;) {
    if (deadlineMs !== undefined && Date.now() >= deadlineMs) return true;
    out.length = 0;
    const v0 = state.version;
    const u0 = state.unknownCount;
    const failed = directRound(engine, state, out, opts.explicitSmall ?? !!(opts.small || settledRef), opts.failure, opts.maxClass, deadlineMs);
    if (failed) {
      if (opts.failure) opts.failure.rule = opts.failure.technique ?? failed;
      return false;
    }
    if (out.length && !apply(state, out, opts)) return false;
    if (maxEdges !== undefined && settledRef && settledRef.count >= maxEdges) return true;
    // Fixpoint: no edge set and no fact narrowed this round.
    if (state.version === v0 && state.unknownCount === u0) return true;
  }
}

/** Check a complete partition against every rule. */
export function verify(engine: Engine, labels: Labels): boolean {
  const g = engine.grid;
  if (labels.length !== g.cells) return false;
  // Normalize arbitrary non-negative label IDs to dense 0..k-1 in scan order so
  // rule checks indexing `regions[norm[c]]` always match `regions` regardless of raw IDs.
  const norm = new Int32Array(g.cells);
  const map = new Map<number, number>();
  const regions: number[][] = [];
  for (let c = 0; c < g.cells; c++) {
    if ((labels[c] < 0) !== (g.active[c] === 0)) return false;
    if (labels[c] < 0) {
      norm[c] = -1;
      continue;
    }
    let id = map.get(labels[c]);
    if (id === undefined) {
      id = regions.length;
      map.set(labels[c], id);
      regions.push([]);
    }
    norm[c] = id;
    regions[id].push(c);
  }
  // connectivity of each region
  for (const r of regions) {
    const inR = new Set(r);
    const seen = new Set<number>([r[0]]);
    const stack = [r[0]];
    while (stack.length) {
      const c = stack.pop()!;
      for (const n of g.adj[c]) if (inR.has(n) && !seen.has(n)) { seen.add(n); stack.push(n); }
    }
    if (seen.size !== r.length) return false;
  }
  return engine.rules.every((rule) => rule.check(g, norm, regions));
}

import { conflictList, hookConflict } from './rule.ts';
import { runOwnerQuotas } from './owners.ts';
import { FixedWallsRule } from './walls.ts';
import { completeRegions } from './regionOptions.ts';
import { pairedOutlines } from './pairedOutlines.ts';
import { isRectangle } from './boxy.ts';
import type { Grid } from '../grid.ts';
import { edgeBetween, vertexCells } from '../grid.ts';
import { allPolyominoes, canonical, orientations, parseKey, regionKey, shapeSize, type Pt, type ShapeKey } from '../shape.ts';
import { JOIN, UNKNOWN, WALL, type Comp, type Placement, type State } from '../state.ts';
import type {
  AnchorClue,
  AreaNumberClue,
  AreaAffinityClue,
  BalanceClue,
  BalloonClue,
  CaliperAspect,
  CalipersClue,
  CrossbridgeClue,
  EtchedPrecisionClue,
  EtchedRangeClue,
  GeminiClue,
  DeltaClue,
  GlassMaterial,
  Labels,
  PolyominoAffinityClue,
  PristineRangeClue,
  ReplicasClue,
  SectionedClue,
  Side,
} from '../types.ts';
import type { Deduction, RegionSizes, Rule } from './rule.ts';

/** Build an etched mask (1 = etched, 0 = pristine) from puzzle.etched. */
export function buildEtchedMask(grid: Grid, etched?: readonly number[]): Uint8Array {
  const mask = new Uint8Array(grid.cells);
  if (etched) {
    for (const c of etched) {
      if (c >= 0 && c < grid.cells) mask[c] = 1;
    }
  }
  return mask;
}

/** Translation-only shape key (no rotation or reflection) for Replicas. */
export function translationKey(w: number, cells: readonly number[]): string {
  if (!cells.length) return '';
  let minX = Infinity, minY = Infinity;
  for (const c of cells) {
    const x = c % w, y = Math.floor(c / w);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
  }
  const pts: string[] = [];
  for (const c of cells) {
    const x = (c % w) - minX, y = Math.floor(c / w) - minY;
    pts.push(`${x},${y}`);
  }
  pts.sort();
  return pts.join(';');
}

/** True when `cell` touches the outer frame of `grid` on `side` (holes also count as boundaries). */
export function touchesFrameSide(grid: Grid, cell: number, side: Side): boolean {
  const x = cell % grid.w, y = Math.floor(cell / grid.w);
  switch (side) {
    case 'up': return y === 0 || !grid.active[cell - grid.w];
    case 'down': return y === grid.h - 1 || !grid.active[cell + grid.w];
    case 'left': return x === 0 || !grid.active[cell - 1];
    case 'right': return x === grid.w - 1 || !grid.active[cell + 1];
  }
}

/** Bounding-box height vs width aspect of a region. */
export function regionAspect(w: number, cells: readonly number[]): CaliperAspect {
  let minX = Infinity, maxX = -1, minY = Infinity, maxY = -1;
  for (const c of cells) {
    const x = c % w, y = Math.floor(c / w);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const bw = maxX - minX + 1, bh = maxY - minY + 1;
  return bh > bw ? 'tall' : bw > bh ? 'wide' : 'equal';
}

function glassBounds(eLo: number, eHi: number, pLo: number, pHi: number) {
  return { eLo, eHi, pLo, pHi };
}

export class DlcReachRule {
  protected conflicts: readonly Rule[] = [];

  setConflictRules(rules: readonly Rule[]): void {
    this.conflicts = conflictList(rules);
  }
}

function hasConflict(state: State, a: Comp, b: Comp, rules: readonly Rule[]): boolean {
  return state.mergeConflict(a, b) || hookConflict(state, a, b, rules);
}

// Borrowed until the next openEdges call. Do not nest open-edge scans.
function openEdges(state: State, comp: Comp): number[] {
  const g = state.grid, s = dlcScratchFor(g);
  const open = s.open;
  open.length = 0;
  if (++s.openStamp >= 0x3fffffff) { s.openSeen.fill(0); s.openStamp = 1; }
  for (const cell of comp.cells) for (const e of g.adjEdge[cell]) {
    if (state.edge[e] !== UNKNOWN || s.openSeen[e] === s.openStamp) continue;
    s.openSeen[e] = s.openStamp;
    open.push(e);
  }
  return open;
}

interface DlcScratch {
  open: number[];
  openSeen: Int32Array;
  openStamp: number;
  aspectSeen: Int32Array;
  aspectStamp: number;
  firstExit: Int32Array;
  conflictSeen: Int32Array;
  conflictStamp: number;
  via: Int32Array;
  islandSeen: Int32Array;
  otherSeen: Int32Array;
  sealedSeen: Int32Array;
  sealedKey: ShapeKey[];
  islandStamp: number;
  otherStamp: number;
  sealedStamp: number;
  secIn: Int32Array;
  secSeen: Int32Array;
  sectionQueue: Int32Array;
  secStamp: number;
  islands: Int32Array;
  matReach: Int32Array;
  matReachStamp: number;
  reachDist0: Int32Array;
  reachSeen0: Int32Array;
  reachStamp0: number;
  reachQ0: number[];
  reachDist1: Int32Array;
  reachSeen1: Int32Array;
  reachStamp1: number;
  reachQ1: number[];
  inA: Int32Array;
  inB: Int32Array;
  pairStamp: number;
  polyReach: Int32Array;
  polyStamp: number;
  hits: Int32Array;
  placed: number[];
  q: number[];
  order: Int32Array;
  low: Int32Array;
  members: Int32Array; memberStamp: number;
  dx: number[]; dy: number[]; x: Int32Array; y: Int32Array;
  pocket: Comp[];
  subset: Comp[];
  clique: Comp[];
  cuts: number[];
}

const dlcScratchCache = new WeakMap<Grid, DlcScratch>();

function dlcScratchFor(g: Grid): DlcScratch {
  let s = dlcScratchCache.get(g);
  if (!s) {
    s = {
      order: new Int32Array(g.cells), low: new Int32Array(g.cells), members: new Int32Array(g.cells), memberStamp: 0,
      dx: [], dy: [], x: Int32Array.from({ length: g.cells }, (_, c) => c % g.w),
      y: Int32Array.from({ length: g.cells }, (_, c) => Math.floor(c / g.w)),
      pocket: [], subset: [], clique: [], cuts: [],
      open: [], openSeen: new Int32Array(g.edges), openStamp: 0,
      conflictSeen: new Int32Array(g.cells), conflictStamp: 0,
      aspectSeen: new Int32Array(g.cells), aspectStamp: 0,
      firstExit: new Int32Array(g.cells), via: new Int32Array(g.edges),
      islandSeen: new Int32Array(g.cells), otherSeen: new Int32Array(g.cells),
      sealedSeen: new Int32Array(g.cells), sealedKey: [],
      islandStamp: 0, otherStamp: 0, sealedStamp: 0,
      secIn: new Int32Array(g.cells),
      secSeen: new Int32Array(g.cells),
      sectionQueue: new Int32Array(g.cells),
      secStamp: 0,
      islands: new Int32Array(g.cells),
      matReach: new Int32Array(g.cells),
      matReachStamp: 0,
      reachDist0: new Int32Array(g.cells),
      reachSeen0: new Int32Array(g.cells),
      reachStamp0: 0,
      reachQ0: [],
      reachDist1: new Int32Array(g.cells),
      reachSeen1: new Int32Array(g.cells),
      reachStamp1: 0,
      reachQ1: [],
      inA: new Int32Array(g.cells),
      inB: new Int32Array(g.cells),
      pairStamp: 0,
      polyReach: new Int32Array(g.cells),
      polyStamp: 0,
      hits: new Int32Array(g.cells),
      placed: [],
      q: [],
    };
    dlcScratchCache.set(g, s);
  }
  return s;
}

/** Split a region into orthogonally connected sections of the same glass material. */
export function materialSections(grid: Grid, cells: readonly number[], etched: Uint8Array): number[][] {
  const s = dlcScratchFor(grid);
  if (++s.secStamp >= 0x3fffffff) {
    s.secIn.fill(0);
    s.secSeen.fill(0);
    s.secStamp = 1;
  }
  const stamp = s.secStamp;
  const inSet = s.secIn;
  const seen = s.secSeen;
  for (let i = 0; i < cells.length; i++) inSet[cells[i]] = stamp;
  const sections: number[][] = [];
  for (let ci = 0; ci < cells.length; ci++) {
    const start = cells[ci];
    if (seen[start] === stamp) continue;
    const mat = etched[start];
    const sec: number[] = [start];
    seen[start] = stamp;
    for (let i = 0; i < sec.length; i++) {
      const a = sec[i];
      const nbs = grid.adj[a];
      for (let j = 0; j < nbs.length; j++) {
        const b = nbs[j];
        if (inSet[b] !== stamp || seen[b] === stamp || etched[b] !== mat) continue;
        seen[b] = stamp;
        sec.push(b);
      }
    }
    sections.push(sec);
  }
  return sections;
}

// Only component arrays have stable membership. Placement buffers are mutable
// and must continue to use materialSections directly.
const sectionCache = new WeakMap<readonly number[], { mask: Uint8Array; sections: number[][] }>();

function componentSections(g: Grid, cells: number[], mask: Uint8Array): number[][] {
  const cached = sectionCache.get(cells);
  if (cached?.mask === mask) return cached.sections;
  const sections = cells.length === 1 ? [cells] : materialSections(g, cells, mask);
  sectionCache.set(cells, { mask, sections });
  return sections;
}

// Only immutable component membership can be memoized. Reach queues and
// placement buffers are borrowed and must always use countMaterial directly.
const materialCounts = new WeakMap<Uint8Array, WeakMap<readonly number[], number>>();
function componentMaterial(cells: readonly number[], etched: Uint8Array, material: GlassMaterial): number {
  if (cells.length <= 3) return countMaterial(cells, etched, material);
  let counts = materialCounts.get(etched);
  if (!counts) materialCounts.set(etched, counts = new WeakMap());
  let e = counts.get(cells);
  if (e === undefined) counts.set(cells, e = countMaterial(cells, etched, 'etched'));
  return material === 'etched' ? e : cells.length - e;
}

function countMaterial(cells: readonly number[], etched: Uint8Array, material: GlassMaterial): number {
  const want = material === 'etched' ? 1 : 0;
  let n = 0;
  for (let i = 0; i < cells.length; i++) if (etched[cells[i]] === want) n++;
  return n;
}

/** Label connected components of active cells using non-WALL edges between cells of the same material. */
function computeMaterialIslands(state: Pick<State, 'grid' | 'edge'>, etched: Uint8Array): Int32Array {
  const g = state.grid;
  const s = dlcScratchFor(g);
  const island = s.islands;
  island.fill(-1);
  let nextId = 0;
  const q = s.q;
  for (let start = 0; start < g.cells; start++) {
    if (!g.active[start] || island[start] !== -1) continue;
    const id = nextId++;
    const mat = etched[start];
    island[start] = id;
    q.length = 0;
    q.push(start);
    for (let i = 0; i < q.length; i++) {
      const a = q[i];
      const nbs = g.adj[a];
      const es = g.adjEdge[a];
      for (let j = 0; j < nbs.length; j++) {
        if (state.edge[es[j]] === WALL) continue;
        const b = nbs[j];
        if (island[b] !== -1 || etched[b] !== mat) continue;
        island[b] = id;
        q.push(b);
      }
    }
  }
  return island;
}

/** True when a material section has zero non-WALL edges to same-material cells outside `compId`. */
function isSectionSealed(state: State, compId: number, sec: readonly number[], etched: Uint8Array): boolean {
  const g = state.grid;
  const mat = etched[sec[0]];
  for (let i = 0; i < sec.length; i++) {
    const a = sec[i];
    const nbs = g.adj[a];
    const es = g.adjEdge[a];
    for (let j = 0; j < nbs.length; j++) {
      if (state.edge[es[j]] === WALL) continue;
      const b = nbs[j];
      if (state.compOf[b] !== compId && etched[b] === mat) return false;
    }
  }
  return true;
}

/** Reachable cells of a single material starting from `sec` via non-WALL same-material edges. */
function sameMaterialReach(rules: readonly Rule[], state: State, comp: Comp, sec: readonly number[], etched: Uint8Array): { arr: Int32Array; stamp: number } {
  const g = state.grid;
  const s = dlcScratchFor(g);
  if (++s.matReachStamp >= 0x3fffffff) {
    s.matReach.fill(0);
    s.matReachStamp = 1;
  }
  const stamp = s.matReachStamp;
  const reach = s.matReach;
  if (++s.conflictStamp >= 0x3fffffff) { s.conflictSeen.fill(0); s.conflictStamp = 1; }
  const mark = s.conflictStamp;
  const mat = etched[sec[0]];
  const q = s.q;
  q.length = 0;
  for (let i = 0; i < sec.length; i++) {
    const c = sec[i];
    reach[c] = stamp;
    q.push(c);
  }
  for (let i = 0; i < q.length; i++) {
    const a = q[i];
    const nbs = g.adj[a];
    const es = g.adjEdge[a];
    for (let j = 0; j < nbs.length; j++) {
      if (state.edge[es[j]] === WALL) continue;
      const b = nbs[j];
      if (reach[b] === stamp || etched[b] !== mat) continue;
      const ob = state.comp(b);
      if (ob.id !== comp.id && s.conflictSeen[ob.id] !== mark) {
        if (s.conflictSeen[ob.id] === -mark || hasConflict(state, comp, ob, rules)) {
          s.conflictSeen[ob.id] = -mark;
          continue;
        }
        s.conflictSeen[ob.id] = mark;
      }
      reach[b] = stamp;
      q.push(b);
    }
  }
  return { arr: reach, stamp };
}

/** Every solution aligns a point with required[0]. Only zero or unanimous
 * support among all such placements decides a boundary edge. */
function placeShape(
  state: State, comp: Comp, required: readonly number[], boundary: readonly number[],
  reach: Int32Array, stamp: number, vars: readonly Pt[][], technique: string, out: Deduction[],
  material?: Uint8Array, template?: readonly number[],
): boolean {
  const g = state.grid;
  const { hits, placed } = dlcScratchFor(g);
  hits.fill(0);
  let count = 0;
  const ax = required[0] % g.w, ay = Math.floor(required[0] / g.w);
  for (const v of vars) {
    shifts: for (const [vx, vy] of v) {
      const ox = ax - vx, oy = ay - vy;
      placed.length = 0;
      for (let i = 0; i < v.length; i++) {
        const x = ox + v[i][0], y = oy + v[i][1];
        const cell = y * g.w + x;
        if (x < 0 || x >= g.w || reach[cell] !== stamp ||
            (template && material && material[cell] !== material[template[i]])) continue shifts;
        placed.push(cell);
      }
      for (let i = 1; i < required.length; i++) if (!placed.includes(required[i])) continue shifts;
      for (const a of placed) {
        for (const e of g.adjEdge[a]) {
          if (state.edge[e] === WALL && placed.includes(g.edgeA[e] === a ? g.edgeB[e] : g.edgeA[e])) continue shifts;
        }
      }
      count++;
      for (const cell of placed) hits[cell]++;
    }
  }
  if (!count) return false;
  for (const a of boundary) {
    for (let j = 0; j < g.adj[a].length; j++) {
      const edge = g.adjEdge[a][j], b = g.adj[a][j];
      if (state.edge[edge] !== UNKNOWN || state.compOf[b] === comp.id) continue;
      if (!template && material && material[b] !== material[required[0]]) continue;
      if (!hits[b]) out.push({ edge, value: WALL, technique, tier: 2 });
      else if (hits[b] === count && !g.extraEdges?.length) out.push({ edge, value: JOIN, technique, tier: 2 });
    }
  }
  return true;
}

// Snapshots own their storage. Restore every side channel consumed by
// alternate-exit tests, even if another rule borrowed the BFS scratch.
interface ReachSnapshot {
  cap?: State["proofCap"]; skip?: boolean;
  owner: number; version: number; unknown: number;
  cells: number[]; dist: Int32Array; exits: Int32Array;
}
const reachSnapshots = new WeakMap<readonly Rule[], ReachSnapshot[]>();

function reachableCells(rules: readonly Rule[], state: State, comp: Comp, blockedEdge = -1,
  material?: Uint8Array, want = 0, more = Infinity): { cells: number[]; dist: Int32Array } {
  const g = state.grid;
  const s = dlcScratchFor(g);
  const useAlt = blockedEdge >= 0;
  // All cells of an encountered component share a single merge decision.
  if (++s.conflictStamp >= 0x3fffffff) { s.conflictSeen.fill(0); s.conflictStamp = 1; }
  const mark = s.conflictStamp;
  let stamp: number;
  let seen: Int32Array;
  let dist: Int32Array;
  let q: number[];
  if (useAlt) {
    if (++s.reachStamp1 >= 0x3fffffff) {
      s.reachSeen1.fill(0);
      s.reachStamp1 = 1;
    }
    stamp = s.reachStamp1;
    seen = s.reachSeen1;
    dist = s.reachDist1;
    q = s.reachQ1;
  } else {
    if (++s.reachStamp0 >= 0x3fffffff) {
      s.reachSeen0.fill(0);
      s.reachStamp0 = 1;
    }
    stamp = s.reachStamp0;
    seen = s.reachSeen0;
    dist = s.reachDist0;
    q = s.reachQ0;
  }
  q.length = 0;
  let snapshot: ReachSnapshot | undefined;
  // Quota callers can stop at the first surplus witness. A prefix
  // never enters the full-reach cache or proves an exit mandatory.
  if (!useAlt && !material) {
    let entries = reachSnapshots.get(rules);
    if (!entries) reachSnapshots.set(rules, entries = []);
    if (entries[comp.id]?.dist.length !== g.cells) entries[comp.id] = { owner: -1, version: -1, unknown: -1,
      cells: [], dist: new Int32Array(g.cells), exits: new Int32Array(g.cells) };
    snapshot = entries[comp.id];
    if (snapshot.owner === state.ownerId && snapshot.version === state.version &&
        snapshot.unknown === state.unknownCount && snapshot.cap === state.proofCap && snapshot.skip === state.skipOwnerClosureOnce) {
      for (const c of snapshot.cells) {
        q.push(c);
        seen[c] = stamp;
        dist[c] = snapshot.dist[c];
        s.firstExit[c] = snapshot.exits[c];
      }
      return { cells: q, dist };
    }
  }
  for (let i = 0; i < comp.cells.length; i++) {
    const c = comp.cells[i];
    seen[c] = stamp;
    if (!useAlt) s.firstExit[c] = -1;
    dist[c] = 0;
    q.push(c);
  }
  const limit = comp.hi - comp.cells.length;
  for (let i = 0; i < q.length; i++) {
    const a = q[i];
    const da = dist[a];
    if (da >= limit) continue;
    const nbs = g.adj[a];
    const es = g.adjEdge[a];
    for (let j = 0; j < nbs.length; j++) {
      const e = es[j];
      if (e === blockedEdge || state.edge[e] === WALL) continue;
      const b = nbs[j];
      if (seen[b] === stamp) continue;
      const id = state.compOf[b];
      if (s.conflictSeen[id] === -mark) continue;
      if (s.conflictSeen[id] !== mark) {
        if (hasConflict(state, comp, state.compById[id]!, rules)) {
          s.conflictSeen[id] = -mark;
          continue;
        }
        s.conflictSeen[id] = mark;
      }
      seen[b] = stamp;
      if (!useAlt) s.firstExit[b] = da === 0 ? e : s.firstExit[a];
      dist[b] = da + 1;
      q.push(b);
      if (material && material[b] === want && --more === 0) return { cells: q, dist };
    }
  }
  if (snapshot) {
    snapshot.owner = state.ownerId;
    snapshot.cap = state.proofCap; snapshot.skip = state.skipOwnerClosureOnce;
    snapshot.version = state.version;
    snapshot.unknown = state.unknownCount;
    snapshot.cells.length = q.length;
    for (let i = 0; i < q.length; i++) {
      const c = snapshot.cells[i] = q[i];
      snapshot.dist[c] = dist[c];
      snapshot.exits[c] = s.firstExit[c];
    }
  }
  return { cells: q, dist };
}

function twoDirectExits(rules: readonly Rule[], state: State, comp: Comp, etched: Uint8Array, want: number): boolean {
  const g = state.grid;
  let found = false;
  for (const edge of openEdges(state, comp)) {
    const nb = state.compOf[g.edgeA[edge]] === comp.id ? g.edgeB[edge] : g.edgeA[edge];
    if (etched[nb] !== want || hasConflict(state, comp, state.comp(nb), rules)) continue;
    if (found) return true;
    found = true;
  }
  return false;
}

// A BFS tree path uses exactly one exit from the source component. Removing
// that exit preserves every target assigned to another subtree. Only a
// second search can prove that the remaining targets really are insufficient.
function forceMaterialExits(rules: readonly Rule[], state: State, comp: Comp, etched: Uint8Array,
  material: GlassMaterial, required: number, technique: string, out: Deduction[]): void {
  const s = dlcScratchFor(state.grid);
  const open = openEdges(state, comp);
  if (open.length > 10) return;
  const target = material === 'etched' ? 1 : 0;
  for (const e of open) s.via[e] = 0;
  let total = 0;
  for (const cell of s.reachQ0) {
    if (etched[cell] !== target) continue;
    total++;
    const exit = s.firstExit[cell];
    if (exit >= 0) s.via[exit]++;
  }
  for (const edge of open) {
    if (total - s.via[edge] >= required) continue;
    const remaining = reachableCells(rules, state, comp, edge);
    if (countMaterial(remaining.cells, etched, material) < required) {
      out.push({ edge, value: JOIN, technique, tier: 2 });
    }
  }
}

/** Open-open translation-shift intersection between separate replicas of the same symbol. */
function propagateReplicaPairs(
  rules: readonly Rule[],
  state: State,
  bySymbol: Map<number, number[]>,
  etched: Uint8Array | null,
  out: Deduction[],
): boolean {
  const g = state.grid;
  const w = g.w;
  const h = g.h;
  const hasExtra = !!(g.extraEdges?.length);
  const s = dlcScratchFor(g);
  const inA = s.inA;
  const inB = s.inB;
  const reachCache = new Map<number, number[]>();
  const getReach = (comp: Comp): number[] => {
    let r = reachCache.get(comp.id);
    if (!r) { r = reachableCells(rules, state, comp).cells.slice(); reachCache.set(comp.id, r); }
    return r;
  };

  for (const cells of bySymbol.values()) {
    if (cells.length < 2) continue;
    const seenIds = new Set<number>();
    const openComps: Comp[] = [];
    for (let i = 0; i < cells.length; i++) {
      const comp = state.comp(cells[i]);
      if (state.isClosed(comp) || seenIds.has(comp.id)) continue;
      seenIds.add(comp.id);
      openComps.push(comp);
    }
    if (openComps.length < 2) continue;
    for (let i = 0; i < openComps.length; i++) {
      for (let j = i + 1; j < openComps.length; j++) {
        let A = state.compById[openComps[i].id];
        let B = state.compById[openComps[j].id];
        if (!A || !B || A === B || state.isClosed(A) || state.isClosed(B)) continue;
        const rA = getReach(A);
        const rB = getReach(B);
        if ((rA.length > 64 || rB.length > 64) && A.cells.length === 1 && B.cells.length === 1 &&
            Math.min(A.hi, B.hi) > 12) continue;
        if (++s.pairStamp >= 0x3fffffff) {
          inA.fill(0);
          inB.fill(0);
          s.pairStamp = 1;
        }
        const ps = s.pairStamp;
        for (let k = 0; k < rA.length; k++) inA[rA[k]] = ps;
        for (let k = 0; k < rB.length; k++) inB[rB[k]] = ps;
        // Skip if A and B can still merge into one region.
        let canMerge = false;
        for (let k = 0; k < B.cells.length; k++) if (inA[B.cells[k]] === ps) { canMerge = true; break; }
        if (!canMerge) for (let k = 0; k < A.cells.length; k++) if (inB[A.cells[k]] === ps) { canMerge = true; break; }
        if (canMerge) continue;

        const lo = Math.max(A.lo, B.lo);
        const hi = Math.min(A.hi, B.hi, rA.length, rB.length);
        if (lo > hi) return false;
        if (!state.narrow(A, lo, hi) || !state.narrow(B, lo, hi)) return false;
        A = state.compById[A.id]!;
        B = state.compById[B.id]!;

        const a0 = A.cells[0];
        const a0x = a0 % w, a0y = (a0 - a0x) / w;
        const validDx = s.dx, validDy = s.dy;
        validDx.length = validDy.length = 0;
        let maxOv = 0;
        for (let k = 0; k < rB.length; k++) {
          const b0 = rB[k];
          if (etched && etched[a0] !== etched[b0]) continue;
          const b0x = b0 % w, b0y = (b0 - b0x) / w;
          const dx = b0x - a0x, dy = b0y - a0y;
          let ok = true;
          for (let ai = 0; ai < A.cells.length; ai++) {
            const c = A.cells[ai];
            const cx = s.x[c], cy = s.y[c];
            const nx = cx + dx, ny = cy + dy;
            if (nx < 0 || nx >= w || ny < 0 || ny >= h) { ok = false; break; }
            const nc = ny * w + nx;
            if (inB[nc] !== ps || (etched && etched[c] !== etched[nc])) { ok = false; break; }
          }
          if (!ok) continue;
          for (let bi = 0; bi < B.cells.length; bi++) {
            const c = B.cells[bi];
            const cx = s.x[c], cy = s.y[c];
            const nx = cx - dx, ny = cy - dy;
            if (nx < 0 || nx >= w || ny < 0 || ny >= h) { ok = false; break; }
            const nc = ny * w + nx;
            if (inA[nc] !== ps || (etched && etched[c] !== etched[nc])) { ok = false; break; }
          }
          if (!ok) continue;
          let ov = 0;
          for (let ai = 0; ai < rA.length; ai++) {
            const c = rA[ai];
            const cx = s.x[c], cy = s.y[c];
            const nx = cx + dx, ny = cy + dy;
            if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
            const nc = ny * w + nx;
            if (inB[nc] === ps && (!etched || etched[c] === etched[nc]) && ++ov >= hi) break;
          }
          if (ov < lo) continue;
          validDx.push(dx);
          validDy.push(dy);
          if (ov > maxOv) maxOv = ov;
        }
        if (validDx.length === 0) return false;
        if (maxOv < hi) {
          if (!state.narrow(A, lo, maxOv) || !state.narrow(B, lo, maxOv)) return false;
          A = state.compById[A.id]!;
          B = state.compById[B.id]!;
        }
        // Wall off exits from A that fail every valid shift.
        for (const e of openEdges(state, A)) {
          const nb = state.compOf[g.edgeA[e]] === A.id ? g.edgeB[e] : g.edgeA[e];
          const nx0 = nb % w, ny0 = (nb - nx0) / w;
          let anyShift = false;
          for (let si = 0; si < validDx.length; si++) {
            const tx = nx0 + validDx[si], ty = ny0 + validDy[si];
            if (tx >= 0 && tx < w && ty >= 0 && ty < h) {
              const tc = ty * w + tx;
              if (inB[tc] === ps && (!etched || etched[nb] === etched[tc])) { anyShift = true; break; }
            }
          }
          if (!anyShift) out.push({ edge: e, value: WALL, technique: 'replicas-shift', tier: 2 });
        }
        // Symmetric for B.
        for (const e of openEdges(state, B)) {
          const nb = state.compOf[g.edgeA[e]] === B.id ? g.edgeB[e] : g.edgeA[e];
          const nx0 = nb % w, ny0 = (nb - nx0) / w;
          let anyShift = false;
          for (let si = 0; si < validDx.length; si++) {
            const tx = nx0 - validDx[si], ty = ny0 - validDy[si];
            if (tx >= 0 && tx < w && ty >= 0 && ty < h) {
              const tc = ty * w + tx;
              if (inA[tc] === ps && (!etched || etched[nb] === etched[tc])) { anyShift = true; break; }
            }
          }
          if (!anyShift) out.push({ edge: e, value: WALL, technique: 'replicas-shift', tier: 2 });
        }
        // When shift is unique, force matching cells adjacent to A/B to JOIN.
        if (validDx.length === 1 && !hasExtra) {
          const dx = validDx[0], dy = validDy[0];
          for (let bi = 0; bi < B.cells.length; bi++) {
            const bc = B.cells[bi];
            const bx = bc % w, by = (bc - bx) / w;
            const ac = (by - dy) * w + (bx - dx);
            if (state.compOf[ac] === A.id) continue;
            const nbs = g.adj[ac], es = g.adjEdge[ac];
            for (let k = 0; k < nbs.length; k++) {
              if (state.compOf[nbs[k]] === A.id) {
                const e = es[k];
                if (state.edge[e] === WALL) return false;
                if (state.edge[e] === UNKNOWN) out.push({ edge: e, value: JOIN, technique: 'replicas-shift', tier: 2 });
              }
            }
          }
          for (let ai = 0; ai < A.cells.length; ai++) {
            const ac = A.cells[ai];
            const ax = ac % w, ay = (ac - ax) / w;
            const bc = (ay + dy) * w + (ax + dx);
            if (state.compOf[bc] === B.id) continue;
            const nbs = g.adj[bc], es = g.adjEdge[bc];
            for (let k = 0; k < nbs.length; k++) {
              if (state.compOf[nbs[k]] === B.id) {
                const e = es[k];
                if (state.edge[e] === WALL) return false;
                if (state.edge[e] === UNKNOWN) out.push({ edge: e, value: JOIN, technique: 'replicas-shift', tier: 2 });
              }
            }
          }
        }
      }
    }
  }
  return true;
}

class ReplicaKeys {
  readonly bySymbol = new Map<number, string>();
  private byKey = new Map<string, number>();

  add(symbol: number, key: string): boolean {
    const prev = this.bySymbol.get(symbol);
    if (prev !== undefined) return prev === key;
    if (this.byKey.has(key)) return false;
    this.bySymbol.set(symbol, key);
    this.byKey.set(key, symbol);
    return true;
  }
}

/** 1. Replicas (DLC): compare translated shapes across distinct regions. */
export class ReplicasRule extends DlcReachRule implements Rule {
  readonly kind = 'replicas';
  private clues: readonly ReplicasClue[];
  private symbolAt: (number | undefined)[] = [];
  private bySymbol = new Map<number, number[]>();
  private etched: Uint8Array | null;

  private readonly fuseTouching: boolean;

  constructor(clues: readonly ReplicasClue[], etched: Uint8Array | null = null, fuseTouching = false) {
    super();
    this.fuseTouching = fuseTouching;
    this.clues = clues;
    this.etched = etched;
    for (const c of clues) {
      this.symbolAt[c.cell] = c.symbol;
      const list = this.bySymbol.get(c.symbol);
      if (list) list.push(c.cell);
      else this.bySymbol.set(c.symbol, [c.cell]);
    }
  }

  // Only components and explicitly retained placements have stable membership.
  private componentKeys = new WeakMap<readonly number[], string>();
  private componentKey(w: number, comp: Comp | Placement): string {
    let value = this.componentKeys.get(comp.cells);
    if (value === undefined) {
      value = this.key(w, comp.cells);
      this.componentKeys.set(comp.cells, value);
    }
    return value;
  }

  private key(w: number, cells: readonly number[]): string {
    // Subtract the bounding box origin so row-major offsets cannot wrap.
    let x = w, row = Infinity;
    for (const c of cells) {
      const col = c % w;
      x = Math.min(x, col);
      row = Math.min(row, c - col);
    }
    const offsets = new Array<number>(cells.length);
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      offsets[i] = 2 * (c - row - x) + (this.etched?.[c] ?? 0);
    }
    return offsets.sort((a, b) => a - b).join(',');
  }

  init(state: State, out: Deduction[]): boolean {
    for (let i = 0; i < this.clues.length; i++) {
      const a = this.clues[i];
      for (let j = 0; j < i; j++) {
        const b = this.clues[j];
        const edge = edgeBetween(state.grid, a.cell, b.cell);
        if (edge < 0) continue;
        if (a.symbol !== b.symbol) out.push({ edge, value: WALL, technique: 'replicas-diff', tier: 1 });
        else if (this.fuseTouching) {
          // Translated copies have the same area and free shape, including
          // their material pattern under Meticulous. Neither may be adjacent.
          out.push({ edge, value: JOIN, technique: 'replicas-fuse', tier: 2 });
        }
      }
    }
    return true;
  }

  mergeConflict(_state: State, A: Comp, B: Comp): boolean {
    let symbol: number | undefined;
    for (let i = 0; i < 2; i++) {
      for (const cell of (i ? B : A).cells) {
        const next = this.symbolAt[cell];
        if (next === undefined) continue;
        if (symbol !== undefined && next !== symbol) return true;
        symbol = next;
      }
    }
    return false;
  }

  propagate(state: State, out: Deduction[], _failure?: { cell?: number }, small = false): boolean {
    const g = state.grid;
    // Distinct symbols need distinct translated outlines. On an
    // orthogonal grid there is one monomino, two dominoes and six
    // triominoes. Allow every material colouring and unlimited larger
    // shapes. Assigning the cheapest sizes to the other symbols bounds
    // the space left for any one copy, even if equal clues coalesce.
    if ((state.proofCap ?? 2) >= 2 && !g.extraEdges?.length && this.bySymbol.size >= 4) {
      const n = this.bySymbol.size - 1;
      const singles = Math.min(n, this.etched ? 2 : 1);
      const doubles = Math.min(n - singles, this.etched ? 8 : 2);
      const triples = Math.min(n - singles - doubles, this.etched ? 48 : 6);
      const cap = g.activeCount - (4 * n - 3 * singles - 2 * doubles - triples);
      for (const c of this.clues) if (!state.narrow(state.comp(c.cell), 1, cap)) return false;
    }
    if (state.proofCap === 2 && !state.skipOwnerClosureOnce) for (const cells of this.bySymbol.values()) {
      const copies: Comp[] = [];
      let lo = 1, hi = g.activeCount, mask: bigint | undefined;
      for (const c of cells) {
        const u = state.comp(c);
        lo = Math.max(lo,u.lo); hi = Math.min(hi,u.hi);
        if (u.areaMask !== undefined) mask = (mask ?? -1n) & u.areaMask;
        if (copies.every(a => a.id !== u.id && hasConflict(state,a,u,this.conflicts))) copies.push(u);
      }
      let otherMin = 0;
      for (const u of state.comps.values()) if (copies.every(a => a.id !== u.id && hasConflict(state,a,u,this.conflicts)))
        otherMin += u.cells.length;
      hi = Math.min(hi, Math.floor((g.activeCount-otherMin)/copies.length));
      for (const c of cells) if (!state.narrow(state.comp(c),lo,hi) ||
          (mask !== undefined && !state.restrictAreas(state.comp(c),mask))) return false;
    }
    const owners = new Map<number, number>();
    const keys = new ReplicaKeys();
    const templates = new Map<number, readonly number[]>();
    for (const { cell, symbol } of this.clues) {
      const comp = state.comp(cell);
      const owner = owners.get(comp.id);
      if (owner !== undefined && owner !== symbol) return false;
      owners.set(comp.id, symbol);
      if (!state.isClosed(comp)) continue;
      if (!keys.add(symbol, this.componentKey(g.w, comp))) return false;
      templates.set(symbol, comp.cells);
    }

    // Propagate exact size & shape-compatibility to open replicas sharing a closed symbol
    for (const [sym, cells] of this.bySymbol) {
      const template = templates.get(sym);
      const key = keys.bySymbol.get(sym);
      if (!template || key === undefined) continue;
      const sz = template.length;
      const shape = template.map((c): Pt => [c % g.w, Math.floor(c / g.w)]);
      for (const cell of cells) {
        const comp = state.comp(cell);
        if (state.isClosed(comp)) continue;
        if (state.proofCap === 0 && comp.cells.length !== sz) continue;
        if (!state.narrow(comp, sz, sz)) return false;
        if (comp.cells.length === sz) {
          if (this.componentKey(g.w, comp) !== key) return false;
          for (const e of openEdges(state, comp)) {
            out.push({ edge: e, value: WALL, technique: 'replicas-match', tier: 2 });
          }
        } else {
          const current = state.comp(cell);
          reachableCells(this.conflicts, state, current);
          const s = dlcScratchFor(g);
          if (!placeShape(state, current, current.cells, current.cells, s.reachSeen0, s.reachStamp0,
            [shape], 'replicas-place', out, this.etched ?? undefined, template)) return false;
        }
      }
    }

    if (state.proofCap === 0) return true;
    return (state.proofCap === 1 || propagateReplicaPairs(this.conflicts, state, this.bySymbol, this.etched, out)) &&
      (small || this.translationDomains(state, out));
  }

  private catalogRules: Rule[] = [this];
  override setConflictRules(rules: readonly Rule[]): void {
    super.setConflictRules(rules);
    this.catalogRules = [...rules];
  }

  private translations = new Map<number, { cells: number[]; key: string }[] | undefined>();
  private owner = -1;
  private version = -1;
  private unknown = -1;
  private effort = new Map<number,string>();

  // A stalled logical position can afford a broader catalog. It must
  // not inherit an undefined (cut-off) entry from the ordinary pass.
  retryTranslations(state: State, out: Deduction[], end: number): boolean {
    this.translations.clear();
    this.effort.clear();
    return this.translationDomains(state, out, end);
  }

  private translationDomains(state: State, out: Deduction[], end = Infinity): boolean {
    const g = state.grid;
    const deadline = Math.min(end, state.deadlineMs ?? Infinity);
    if (state.ownerId !== this.owner || state.version !== this.version || state.unknownCount !== this.unknown) {
      this.translations.clear();
      this.effort.clear();
      this.owner = state.ownerId;
      this.version = state.version;
      this.unknown = state.unknownCount;
    }
    const domains = new Map<number, Set<string>>();
    const groups = new Map<number, number[]>();
    for (const [symbol, cells] of this.bySymbol) {
      const ids = [...new Set(cells.map(c => state.compOf[c]))];
      const enhanced = state.proofCap === 2 && !state.skipOwnerClosureOnce;
      if (enhanced) ids.sort((a,b) => state.openEdges(state.compById[a]!).length - state.openEdges(state.compById[b]!).length);
      let common: Set<string> | undefined;
      for (const id of ids) {
        const comp = state.compById[id]!;
        const bounded = end !== Infinity, catalogCap = bounded ? 512 : 128;
        const visits = bounded ? 8000 : comp.hi - comp.cells.length > 8 && g.activeCount > 32 &&
          state.openEdges(comp).length > (enhanced ? 2 : 1) && !(enhanced && common && common.size <= 64) ? 32 : 512;
        if (Date.now() >= deadline) return true;
        const effort = [bounded, visits, catalogCap, state.proofCap, state.skipOwnerClosureOnce].join('/');
        if (!this.translations.has(id) || this.effort.get(id) !== effort) {
          let options = completeRegions(state, this.catalogRules, id, deadline, catalogCap, visits);
          if (!options && enhanced && visits === 32 && Date.now() < deadline) options = completeRegions(state, this.catalogRules, id, deadline, catalogCap, 512);
          if (Date.now() >= deadline) return true;
          this.effort.set(id, effort);
          this.translations.set(id, options?.map(cells => ({ cells, key: this.key(g.w, cells) })));
        }
        const list = this.translations.get(id);
        if (!list) { common = undefined; break; }
        const keys = new Set(list.map(p => p.key));
        if (!common) common = keys;
        else if (state.proofCap !== 1) for (const k of common) if (!keys.has(k)) common.delete(k);
        if (!common.size) return false;
      }
      if (common) { domains.set(symbol, common); groups.set(symbol, ids); }
    }
    // A placement can cover several equal clues. Intersect keys only,
    // never require separate copies or disjointness within a symbol.
    const fixed = state.proofCap === 1 ? [] : [...domains.values()].filter(d => d.size === 1);
    for (const one of fixed) {
      const key = one.values().next().value!;
      for (const other of domains.values()) if (other !== one && other.delete(key)) {
        if (!other.size) return false;
        if (other.size === 1) fixed.push(other);
      }
    }
    for (const [symbol, ids] of groups) for (const id of ids) {
      const hits = dlcScratchFor(g).hits.fill(0);
      let count = 0;
      for (const p of this.translations.get(id)!) if (state.proofCap === 1 || domains.get(symbol)!.has(p.key)) {
        count++;
        for (const x of p.cells) hits[x]++;
      }
      for (let a = 0; a < g.cells; a++) if (hits[a] === count) {
        for (let j = 0; j < g.adj[a].length; j++) {
          const edge = g.adjEdge[a][j], n = hits[g.adj[a][j]];
          if (state.edge[edge] || (n && (n !== count || g.extraEdges?.length))) continue;
          out.push({ edge, value: n ? JOIN : WALL, technique: state.proofCap === 2 && count < this.translations.get(id)!.length ? 'replicas-domain' : 'replicas-place', tier: 2 });
        }
      }
    }
    return true;
  }

  private closedClues: ReplicasClue[] = [];
  private closedOwner = -1;
  private closedUnknown = -1;

  placementConflict(state: State, _base: Comp, cells: readonly number[], inside: Int32Array, stamp: number,
    _key?: ShapeKey, existing?: Placement): boolean {
    let symbol: number | undefined;
    for (const cell of cells) {
      const next = this.symbolAt[cell];
      if (next === undefined) continue;
      if (symbol !== undefined && symbol !== next) return true;
      symbol = next;
    }
    if (symbol === undefined) return false;
    if (state.ownerId !== this.closedOwner || state.unknownCount !== this.closedUnknown) {
      this.closedOwner = state.ownerId;
      this.closedUnknown = state.unknownCount;
      this.closedClues = this.clues.filter(c => state.isClosed(state.comp(c.cell)));
    }
    let key: string | undefined;
    for (const other of this.closedClues) {
      if (inside[other.cell] === stamp) continue;
      const closed = state.comp(other.cell);
      if (closed.cells.length !== cells.length || (this.etched &&
          componentMaterial(closed.cells, this.etched, 'etched') !== countMaterial(cells, this.etched, 'etched'))) {
        if (symbol === other.symbol) return true;
        continue;
      }
      key ??= existing?.cells === cells ? this.componentKey(state.grid.w, existing) : this.key(state.grid.w, cells);
      if ((symbol === other.symbol) !== (key === this.componentKey(state.grid.w, state.comp(other.cell)))) return true;
    }
    return false;
  }

  check(grid: Grid, labels: Labels, regions: number[][]): boolean {
    const keys = new ReplicaKeys();
    for (const { cell, symbol } of this.clues) {
      const id = labels[cell];
      if (!regions[id] || !keys.add(symbol, this.key(grid.w, regions[id]))) return false;
    }
    return true;
  }
}

/** 2. Calipers (DLC): bounding-box height vs width (tall / wide / equal). */
export class CalipersRule extends DlcReachRule implements Rule {
  readonly kind = 'calipers';
  private clues: readonly CalipersClue[];
  private byCell: (CaliperAspect | undefined)[] = [];

  private globalAspect?: CaliperAspect;
  private bounds = new WeakMap<readonly number[], { minX: number; maxX: number; minY: number; maxY: number }>();

  componentAspect(comp: Comp): CaliperAspect | false | undefined {
    let aspect: CaliperAspect | undefined;
    for (const c of comp.cells) {
      const next = this.byCell[c];
      if (!next) continue;
      if (aspect && aspect !== next) return false;
      aspect = next;
    }
    return aspect;
  }

  // Reuse the consequences of both bbox scans only if no bounds changed.
  private lastBounds?: { cap: State["proofCap"]; skip?: boolean; ownerId: number; version: number; unknownCount: number; marks: Deduction[] };

  propagate(state: State, out: Deduction[]): boolean {
    const { ownerId, unknownCount } = state;
    if (this.lastBounds?.ownerId === ownerId && this.lastBounds.version === state.version &&
        this.lastBounds.unknownCount === unknownCount && this.lastBounds.cap === state.proofCap &&
        this.lastBounds.skip === state.skipOwnerClosureOnce) {
      out.push(...this.lastBounds.marks);
      return true;
    }
    const start = out.length, version = state.version;
    if (!this.scanBounds(state, out)) return false;
    if (version === state.version) this.lastBounds = { cap: state.proofCap, skip: state.skipOwnerClosureOnce, ownerId, version, unknownCount, marks: out.slice(start) };
    return true;
  }

  constructor(clues: readonly CalipersClue[]) {
    super();
    this.clues = clues;
    for (const c of clues) this.byCell[c.cell] = c.aspect;
  }

  init(state: State): boolean {
    const first = this.clues[0]?.aspect;
    if (this.byCell.filter(Boolean).length === state.grid.activeCount && this.clues.every(c => c.aspect === first)) {
      this.globalAspect = first;
    }
    for (const c of this.clues) {
      if (c.aspect !== 'equal') {
        if (!state.narrow(state.comp(c.cell), 2, state.grid.activeCount)) return false;
      }
    }
    return true;
  }

  mergeConflict(_state: State, A: Comp, B: Comp): boolean {
    if (this.globalAspect) return false;
    let aspect: CaliperAspect | undefined;
    for (let i = 0; i < 2; i++) for (const cell of (i ? B : A).cells) {
      const next = this.byCell[cell];
      if (!next) continue;
      if (aspect && next !== aspect) return true;
      aspect = next;
    }
    return false;
  }

  // In unrestricted islands every component sees the same bounding box.
  // Internal walls, shape restrictions and capacity caps invalidate sharing.
  private islandBounds(state: State) {
    const g = state.grid;
    const bounds = new Array<{ w: number; h: number; valid: boolean }>(g.cells);
    const q: number[] = [];
    for (const comp of state.comps.values()) {
      const start = comp.cells[0];
      if (bounds[start]) continue;
      const box = { w: 0, h: 0, valid: true };
      bounds[start] = box;
      q.length = 0;
      q.push(start);
      let x0 = g.w, y0 = g.h, x1 = 0, y1 = 0, cap = g.activeCount;
      for (let i = 0; i < q.length; i++) {
        const a = q[i], c = state.comp(a);
        cap = Math.min(cap, c.hi);
        if (c.shapes || c.areaMask !== undefined) box.valid = false;
        const x = a % g.w, y = Math.floor(a / g.w);
        x0 = Math.min(x0, x); x1 = Math.max(x1, x);
        y0 = Math.min(y0, y); y1 = Math.max(y1, y);
        for (let j = 0; j < g.adj[a].length; j++) {
          const b = g.adj[a][j];
          if (state.edge[g.adjEdge[a][j]] === WALL) {
            if (bounds[b] === box) box.valid = false;
          } else if (!bounds[b]) {
            bounds[b] = box;
            q.push(b);
          }
        }
      }
      box.valid &&= cap >= q.length;
      box.w = x1 - x0 + 1;
      box.h = y1 - y0 + 1;
    }
    return bounds;
  }

  private scanBounds(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    const scratch = dlcScratchFor(g);
    if (++scratch.aspectStamp >= 0x3fffffff) { scratch.aspectSeen.fill(0); scratch.aspectStamp = 1; }
    const { aspectSeen, aspectStamp } = scratch;
    const islands = this.globalAspect && this.conflicts.every(r => r === this)
      ? this.islandBounds(state) : undefined;
    for (const c of this.clues) {
      let comp = state.comp(c.cell);
      const aspect = c.aspect;
      const enhanced = state.proofCap === 2 && !state.skipOwnerClosureOnce;
      if (enhanced && aspect === 'equal' && !g.extraEdges?.length && comp.lo <= 2 && comp.hi >= 2) {
        if (!state.restrictAreas(comp, ((1n << BigInt(comp.hi+1))-1n) & ~4n)) return false;
        comp = state.comp(c.cell);
      }
      if (this.byCell[c.cell] !== aspect) return false;
      if (aspectSeen[comp.id] === aspectStamp) continue;
      aspectSeen[comp.id] = aspectStamp;
      if (!this.globalAspect) for (const cell of comp.cells) {
        const other = this.byCell[cell];
        if (other && other !== aspect) return false;
      }
      if (state.isClosed(comp)) {
        if (regionAspect(g.w, comp.cells) !== aspect) return false;
        continue;
      }
      // Local witnesses certify all bounds without scanning the island.
      // Opposite axial exits give span 3 and either alone gives span 2.
      // For equal, span 2 on both axes suffices for every planar exit.
      if (comp.cells.length === 1 && !g.extraEdges?.length && (enhanced ? comp.hi >= 4 : comp.hi >= 2)) {
        let horizontal = 0, vertical = 0;
        for (let i = 0; i < g.adj[c.cell].length; i++) {
          const nb = g.adj[c.cell][i];
          if (state.edge[g.adjEdge[c.cell][i]] || hasConflict(state, comp, state.comp(nb), this.conflicts)) continue;
          if (nb % g.w === c.cell % g.w) vertical++;
          else horizontal++;
        }
        if (aspect === 'equal' ? horizontal && vertical : aspect === 'tall' ? vertical >= 2 : horizontal >= 2) continue;
      }
      // Compute current bounding box and reachable bounding box
      let bounds = this.bounds.get(comp.cells);
      if (!bounds) {
        let minX = Infinity, maxX = -1, minY = Infinity, maxY = -1;
        for (const cell of comp.cells) {
          const x = cell % g.w, y = Math.floor(cell / g.w);
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
        this.bounds.set(comp.cells, bounds = { minX, maxX, minY, maxY });
      }
      const { minX, maxX, minY, maxY } = bounds;
      const curW = maxX - minX + 1, curH = maxY - minY + 1;
      const box = islands?.[c.cell];
      // If the current aspect already works, no exit can be mandatory.
      // Strict slack also rules out a wall on any one planar extension.
      if (!enhanced && box?.valid && !g.extraEdges?.length && (aspect === 'equal'
        ? curW === curH && box.w > curH && box.h > curW
        : aspect === 'tall' ? curH > curW && box.h > curW + 1
          : curW > curH && box.w > curH + 1)) continue;
      // An extension changes either span by at most one. When the
      // current aspect already fits, a short witness of enough room
      // excludes all possible marks without scanning the full island.
      if (!enhanced && !g.extraEdges?.length && (aspect === 'equal' ? curW === curH :
          aspect === 'tall' ? curH > curW : curW > curH)) {
        let width = curW, height = curH;
        for (const cell of comp.cells) for (let i = 0; i < g.adj[cell].length; i++) {
          const b = g.adj[cell][i];
          if (state.edge[g.adjEdge[cell][i]] || hasConflict(state, comp, state.comp(b), this.conflicts)) continue;
          const x = scratch.x[b], y = scratch.y[b];
          if (x < minX || x > maxX) width = curW + 1;
          if (y < minY || y > maxY) height = curH + 1;
        }
        if (aspect === 'equal' ? width > curH && height > curW :
            aspect === 'tall' ? height > curW + 1 : width > curH + 1) continue;
      }
      const { cells: reach } = reachableCells(this.conflicts, state, comp);
      let rMinX = minX, rMaxX = maxX, rMinY = minY, rMaxY = maxY;
      for (const cell of reach) {
        const x = cell % g.w, y = Math.floor(cell / g.w);
        if (x < rMinX) rMinX = x; if (x > rMaxX) rMaxX = x;
        if (y < rMinY) rMinY = y; if (y > rMaxY) rMaxY = y;
      }
      const maxH = rMaxY - rMinY + 1, maxW = rMaxX - rMinX + 1;

      if (enhanced) {
        const feasible = (w: number, h: number, n: number, hi: number, rw: number, rh: number) => {
          const reqW = aspect === 'equal' ? Math.max(w,h) : aspect === 'wide' ? Math.max(w,h+1) : w;
          const reqH = aspect === 'equal' ? Math.max(w,h) : aspect === 'tall' ? Math.max(h,w+1) : h;
          return reqW <= rw && reqH <= rh && (!!g.extraEdges?.length || reqW+reqH <= w+h+hi-n);
        };
        if (!feasible(curW,curH,comp.cells.length,comp.hi,maxW,maxH)) return false;
        const exits = scratch.firstExit, candidates = new Set<number>();
        for (const cell of reach) {
          const x = cell % g.w, y = Math.floor(cell/g.w);
          if (state.compOf[cell] !== comp.id && exits[cell] >= 0 && !state.edge[exits[cell]] &&
              (x === rMinX || x === rMaxX || y === rMinY || y === rMaxY)) candidates.add(exits[cell]);
        }
        for (const edge of state.openEdges(comp)) {
          const nb = state.comp(state.compOf[g.edgeA[edge]] === comp.id ? g.edgeB[edge] : g.edgeA[edge]);
          const xs = nb.cells.map(i => i % g.w), ys = nb.cells.map(i => Math.floor(i/g.w));
          const w = Math.max(maxX,...xs)-Math.min(minX,...xs)+1, h = Math.max(maxY,...ys)-Math.min(minY,...ys)+1;
          if (!feasible(w,h,comp.cells.length+nb.cells.length,Math.min(comp.hi,nb.hi),maxW,maxH))
            out.push({ edge, value: WALL, technique: 'calipers-span', tier: 3 });
        }
        for (const edge of candidates) {
          const cells = reachableCells(this.conflicts,state,comp,edge).cells;
          const x = cells.map(i => i % g.w), y = cells.map(i => Math.floor(i/g.w));
          if (!feasible(curW,curH,comp.cells.length,comp.hi,Math.max(...x)-Math.min(...x)+1,Math.max(...y)-Math.min(...y)+1))
            out.push({ edge, value: JOIN, technique: 'calipers-span', tier: 3 });
        }
      }
      if (!enhanced && aspect !== 'equal') {
        const tall = aspect === 'tall';
        const required = (tall ? curW : curH) + 1;
        if ((tall ? maxH : maxW) < required) return false;
        if ((tall ? curH : curW) < required) {
          // Paths to one pair of extremes certify the full span for every
          // other exit, even if there are multiple cells on either extreme.
          const exits = dlcScratchFor(g).firstExit;
          let low = -1, high = -1;
          for (const cell of reach) {
            const axis = tall ? Math.floor(cell / g.w) : cell % g.w;
            if (axis === (tall ? rMinY : rMinX)) low = exits[cell];
            if (axis === (tall ? rMaxY : rMaxX)) high = exits[cell];
          }
          for (const edge of openEdges(state, comp)) {
            if (edge !== low && edge !== high) continue;
            let min = Infinity, max = -1;
            for (const cell of reachableCells(this.conflicts, state, comp, edge).cells) {
              const axis = tall ? Math.floor(cell / g.w) : cell % g.w;
              min = Math.min(min, axis);
              max = Math.max(max, axis);
            }
            if (max - min + 1 < required) out.push({ edge, value: JOIN, technique: 'calipers-bounds', tier: 2 });
          }
        }
      }
      if (aspect === 'tall') {
        if (maxH <= curW) return false;
        const needH = curW + 1;
        if (!g.extraEdges?.length && curH < needH && !state.narrow(comp, Math.max(comp.lo, comp.cells.length + (needH - curH)), comp.hi)) return false;
        // If growing horizontally would force width >= maxH, wall that edge
        for (const e of openEdges(state, comp)) {
          const nb = state.compOf[g.edgeA[e]] === comp.id ? g.edgeB[e] : g.edgeA[e];
          const nx = nb % g.w;
          const nextW = Math.max(maxX, nx) - Math.min(minX, nx) + 1;
          if (nextW >= maxH) out.push({ edge: e, value: WALL, technique: 'calipers-bounds', tier: 2 });
        }
      } else if (aspect === 'wide') {
        if (maxW <= curH) return false;
        const needW = curH + 1;
        if (!g.extraEdges?.length && curW < needW && !state.narrow(comp, Math.max(comp.lo, comp.cells.length + (needW - curW)), comp.hi)) return false;
        for (const e of openEdges(state, comp)) {
          const nb = state.compOf[g.edgeA[e]] === comp.id ? g.edgeB[e] : g.edgeA[e];
          const ny = Math.floor(nb / g.w);
          const nextH = Math.max(maxY, ny) - Math.min(minY, ny) + 1;
          if (nextH >= maxW) out.push({ edge: e, value: WALL, technique: 'calipers-bounds', tier: 2 });
        }
      } else {
        // equal: need finalH === finalW
        if (curW > maxH || curH > maxW) return false;
        const diff = Math.abs(curW - curH);
        if (!g.extraEdges?.length && diff > 0 && !state.narrow(comp, Math.max(comp.lo, comp.cells.length + diff), comp.hi)) return false;
        for (const e of openEdges(state, comp)) {
          const nb = state.compOf[g.edgeA[e]] === comp.id ? g.edgeB[e] : g.edgeA[e];
          const nx = nb % g.w, ny = Math.floor(nb / g.w);
          const nextW = Math.max(maxX, nx) - Math.min(minX, nx) + 1;
          const nextH = Math.max(maxY, ny) - Math.min(minY, ny) + 1;
          if (nextW > maxH || nextH > maxW) out.push({ edge: e, value: WALL, technique: 'calipers-bounds', tier: 2 });
        }
      }
    }
    return true;
  }

  placementConflict(state: State, base: Comp, cells: readonly number[]): boolean {
    let actual: CaliperAspect | undefined;
    for (const cell of base.cells) {
      const a = this.byCell[cell];
      if (a && a !== (actual ??= regionAspect(state.grid.w, cells))) return true;
    }
    return false;
  }

  check(grid: Grid, labels: Labels, regions: number[][]): boolean {
    for (const c of this.clues) {
      if (regionAspect(grid.w, regions[labels[c.cell]]) !== c.aspect) return false;
    }
    return true;
  }
}

/** 3. Anchor (DLC): region must touch the outer frame on `side`. */
export class AnchorRule extends DlcReachRule implements Rule {
  readonly kind = 'anchor';
  private clues: readonly AnchorClue[];
  private byCell = new Map<number, Side[]>();
  private sidesAt: number[] = [];

  private balloon?: BalloonRule;
  private buffers?: { frames: Uint8Array; totals: number[]; missing: Side[]; q: number[]; counts: Int32Array; mask: Uint8Array; distances: Float64Array[]; tin: Int32Array; seen: Uint8Array };
  private frames = new WeakMap<readonly number[], number>();

  constructor(clues: readonly AnchorClue[], balloon?: BalloonRule) {
    super();
    this.balloon = balloon;
    this.clues = clues;
    for (const c of clues) {
      this.sidesAt[c.cell] |= c.side === 'up' ? 1 : c.side === 'down' ? 2 : c.side === 'left' ? 4 : 8;
      const list = this.byCell.get(c.cell);
      if (list) list.push(c.side);
      else this.byCell.set(c.cell, [c.side]);
    }
  }

  private masks = new WeakMap<readonly number[], number>();
  private sideMask(comp: Comp): number {
    if (comp.cells.length === 1) return this.sidesAt[comp.cells[0]] | 0;
    const cached = this.masks.get(comp.cells);
    if (cached !== undefined) return cached;
    let m = 0;
    const cells = comp.cells;
    for (let i = 0; i < cells.length; i++) {
      m |= this.sidesAt[cells[i]];
    }
    this.masks.set(cells, m);
    return m;
  }

  mergeConflict(_state: State, a: Comp, b: Comp): boolean {
    return !!this.balloon && !!((this.sideMask(a) & this.balloon.sideMask(b)) |
      (this.sideMask(b) & this.balloon.sideMask(a)));
  }

  init(): boolean {
    return true;
  }

  propagate(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    if (this.buffers?.mask.length !== g.cells) this.buffers = undefined;
    const buffers = this.buffers ??= {
      frames: Uint8Array.from({ length: g.cells }, (_, c) =>
        Number(touchesFrameSide(g, c, 'up')) | Number(touchesFrameSide(g, c, 'down')) * 2 |
        Number(touchesFrameSide(g, c, 'left')) * 4 | Number(touchesFrameSide(g, c, 'right')) * 8),
      totals: [], missing: [], q: [],
      counts: new Int32Array(g.cells * 4), mask: new Uint8Array(g.cells), tin: new Int32Array(g.cells), seen: new Uint8Array(g.cells),
      distances: Array.from({ length: 4 }, () => new Float64Array(g.cells)),
    };
    const seen = buffers.seen.fill(0);
    const sides: Side[] = ['up', 'down', 'left', 'right'];
    for (const clue of this.clues) {
      const comp = state.comp(clue.cell);
      if (seen[comp.id]) continue;
      seen[comp.id] = 1;
      let frame = this.frames.get(comp.cells);
      if (frame === undefined) {
        frame = 0;
        for (const c of comp.cells) frame |= buffers.frames[c];
        this.frames.set(comp.cells, frame);
      }
      const required = this.sideMask(comp) & ~frame;
      if (!required) continue;
      const { missing, totals, mask, frames } = buffers;
      missing.length = totals.length = 0;
      const { cells: reach, dist } = reachableCells(this.conflicts, state, comp);
      const s = dlcScratchFor(g);
      // Two frame cells reached through distinct first exits in the BFS
      // forest have edge-disjoint paths. No bridge can separate both.
      let needBridges = false;
      for (const c of reach) mask[c] = 0;
      for (let i = 0; i < 4; i++) if (required & (1 << i)) {
        let count = 0, first = -1, alternate = false;
        for (const c of reach) if (frames[c] & (1 << i)) {
          mask[c] |= 1 << missing.length;
          if (!count) first = s.firstExit[c];
          else if (s.firstExit[c] !== first) alternate = true;
          count++;
        }
        if (!count) return false;
        if (!alternate) needBridges = true;
        missing.push(sides[i]);
        totals.push(count);
      }

      // Contract the existing region to one free terminal. Side BFS counts
      // edges, so an exterior junction is paid for only on the root path.
      let extra = 0;
      if (missing.length > 1) {
        const distances = missing.map((_, i) => {
          const d = buffers.distances[i].fill(Infinity);
          const q = buffers.q;
          q.length = 0;
          for (const c of reach) if (mask[c] & (1 << i)) { q.push(c); d[c] = 0; }
          let contracted = false;
          for (let k = 0; k < q.length; k++) {
            const a = q[k];
            for (let j = 0; j < g.adj[a].length; j++) {
              const b = g.adj[a][j];
              if (state.edge[g.adjEdge[a][j]] === WALL || s.reachSeen0[b] !== s.reachStamp0 || isFinite(d[b])) continue;
              if (!contracted && state.compOf[b] === comp.id) {
                contracted = true;
                for (const x of comp.cells) { d[x] = d[a] + 1; q.push(x); }
              } else { d[b] = d[a] + 1; q.push(b); }
            }
          }
          return d;
        });
        for (let i = 1; i < distances.length; i++) for (let j = 0; j < i; j++) {
          let best = Infinity;
          for (const x of reach) best = Math.min(best, dist[x] + distances[i][x] + distances[j][x]);
          extra = Math.max(extra, best);
        }
      }
      for (let i = 0; i < missing.length; i++) {
        const side = missing[i];
        const minDist = dist[reach.find(x => mask[x] & (1 << i))!];
        extra = Math.max(extra, minDist);
        // A path to the side must leave C union O for a final time.
        // The suffix costs at least the smaller distance to the side
        // from either component, even when the rest of the path is free.
        if (!g.extraEdges?.length && minDist > 1 && comp.cells.length + minDist < comp.hi && comp.hi < g.activeCount) {
          const d = buffers.distances[i];
          if (missing.length === 1) {
            d.fill(Infinity);
            const q = buffers.q;
            q.length = 0;
            for (const c of reach) if (mask[c]) { q.push(c); d[c] = 0; }
            for (let k = 0; k < q.length; k++) {
              const a = q[k];
              for (let j = 0; j < g.adj[a].length; j++) {
                const b = g.adj[a][j];
                if (s.reachSeen0[b] !== s.reachStamp0 || state.edge[g.adjEdge[a][j]] === WALL || d[b] <= d[a] + 1) continue;
                d[b] = d[a] + 1;
                q.push(b);
              }
            }
          }
          for (const edge of openEdges(state, comp)) {
            const o = state.comp(state.compOf[g.edgeA[edge]] === comp.id ? g.edgeB[edge] : g.edgeA[edge]);
            const hi = Math.min(comp.hi, o.hi), n = comp.cells.length + o.cells.length;
            if (n + minDist <= hi) continue;
            let more = minDist;
            for (const x of o.cells) if (s.reachSeen0[x] === s.reachStamp0) more = Math.min(more, d[x]);
            if (n + more > hi) out.push({ edge, value: WALL, technique: 'anchor-distance', tier: 2 });
          }
        }
        if (comp.cells.length + minDist === comp.hi) {
          // No spare cells: every addition must lie on a shortest path. Walk
          // the BFS layers backwards from all nearest frame cells.
          const s = dlcScratchFor(g);
          const good = s.hits;
          good.fill(0);
          for (let i = reach.length - 1; i >= comp.cells.length; i--) {
            const a = reach[i];
            if (dist[a] === minDist && touchesFrameSide(g, a, side)) good[a] = 1;
            if (!good[a]) continue;
            for (let j = 0; j < g.adj[a].length; j++) {
              const b = g.adj[a][j];
              if (s.reachSeen0[b] === s.reachStamp0 && dist[b] === dist[a] - 1 &&
                  state.edge[g.adjEdge[a][j]] !== WALL) good[b] = 1;
            }
          }
          for (const edge of openEdges(state, comp)) {
            const b = state.compOf[g.edgeA[edge]] === comp.id ? g.edgeB[edge] : g.edgeA[edge];
            if (!good[b]) out.push({ edge, value: WALL, technique: 'anchor-distance', tier: 2 });
          }
        }
      }
      if (!state.narrow(comp, comp.cells.length + extra, comp.hi)) return false;

      if (state.proofCap === 0 || !needBridges) continue;
      // If all side witnesses use the same first exit, test it once
      // more without that edge under the actual area cap.
      if (missing.length === 1 && !g.extraEdges?.length && comp.hi < g.activeCount) {
        const first = s.firstExit[reach.find(x => mask[x])!];
        if (first >= 0 && !reachableCells(this.conflicts, state, comp, first).cells.some(x => frames[x] & required)) {
          out.push({ edge: first, value: JOIN, technique: 'anchor-reach', tier: 2 });
        }
      }
      // Low links on the component multigraph. Skip only the incoming
      // edge, since a parallel edge is an alternative route.
      const tin = buffers.tin.fill(0);
      let time = 0;
      const counts = buffers.counts;
      function visit(id: number, parent: number): number {
        const offset = id * 4;
        for (let i = 0; i < totals.length; i++) counts[offset + i] = 0;
        let low = tin[id] = ++time;
        for (const a of state.compById[id]!.cells) {
          if (s.reachSeen0[a] !== s.reachStamp0) continue;
          for (let i = 0; i < totals.length; i++) if (mask[a] & (1 << i)) counts[offset + i]++;
          for (let j = 0; j < g.adj[a].length; j++) {
            const e = g.adjEdge[a][j], b = g.adj[a][j], next = state.compOf[b];
            if (e === parent || state.edge[e] || s.reachSeen0[b] !== s.reachStamp0) continue;
            if (tin[next]) { low = Math.min(low, tin[next]); continue; }
            const back = visit(next, e);
            let all = false;
            for (let i = 0; i < totals.length; i++) {
              const n = counts[next * 4 + i];
              counts[offset + i] += n;
              if (n === totals[i]) all = true;
            }
            if (back > tin[id] && all) {
              out.push({ edge: e, value: JOIN, technique: 'anchor-reach', tier: 2 });
            }
            low = Math.min(low, back);
          }
        }
        return low;
      }
      visit(comp.id, -1);
    }
    return true;
  }

  placementConflict(state: State, base: Comp, cells: readonly number[]): boolean {
    for (const c of base.cells) {
      const sides = this.byCell.get(c);
      if (!sides) continue;
      for (const s of sides) {
        if (!cells.some(cell => touchesFrameSide(state.grid, cell, s))) return true;
      }
    }
    return false;
  }

  check(grid: Grid, labels: Labels, regions: number[][]): boolean {
    for (const c of this.clues) {
      if (!regions[labels[c.cell]].some(cell => touchesFrameSide(grid, cell, c.side))) return false;
    }
    return true;
  }
}

/** 4. Balloon (DLC): region cannot touch the outer frame on `side`. */
export class BalloonRule implements Rule {
  readonly kind = 'balloon';
  private clues: readonly BalloonClue[];
  private sidesAt: number[] = [];

  constructor(clues: readonly BalloonClue[]) {
    this.clues = clues;
    for (const c of clues) {
      this.sidesAt[c.cell] |= c.side === 'up' ? 1 : c.side === 'down' ? 2 : c.side === 'left' ? 4 : 8;
    }
  }

  sideMask(comp: Comp): number {
    let m = 0;
    const cells = comp.cells;
    for (let i = 0; i < cells.length; i++) {
      m |= this.sidesAt[cells[i]];
    }
    return m;
  }

  private static maskConflict(g: Grid, mask: number, cells: readonly number[]): boolean {
    if (mask === 0) return false;
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      if ((mask & 1) && touchesFrameSide(g, c, 'up')) return true;
      if ((mask & 2) && touchesFrameSide(g, c, 'down')) return true;
      if ((mask & 4) && touchesFrameSide(g, c, 'left')) return true;
      if ((mask & 8) && touchesFrameSide(g, c, 'right')) return true;
    }
    return false;
  }

  init(state: State): boolean {
    for (const c of this.clues) {
      if (touchesFrameSide(state.grid, c.cell, c.side)) return false;
    }
    return true;
  }

  mergeConflict(state: State, A: Comp, B: Comp): boolean {
    const g = state.grid;
    return BalloonRule.maskConflict(g, this.sideMask(A), B.cells) ||
      BalloonRule.maskConflict(g, this.sideMask(B), A.cells);
  }

  propagate(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    for (const c of this.clues) {
      const comp = state.comp(c.cell);
      if (comp.cells.some(cell => touchesFrameSide(g, cell, c.side))) return false;
      for (const e of openEdges(state, comp)) {
        const nb = state.compOf[g.edgeA[e]] === comp.id ? g.edgeB[e] : g.edgeA[e];
        const other = state.comp(nb);
        if (other.cells.some(cell => touchesFrameSide(g, cell, c.side))) {
          out.push({ edge: e, value: WALL, technique: 'balloon-edge', tier: 1 });
        }
      }
    }
    return true;
  }

  placementConflict(state: State, base: Comp, cells: readonly number[]): boolean {
    return BalloonRule.maskConflict(state.grid, this.sideMask(base), cells);
  }

  check(grid: Grid, labels: Labels, regions: number[][]): boolean {
    for (const c of this.clues) {
      if (regions[labels[c.cell]].some(cell => touchesFrameSide(grid, cell, c.side))) return false;
    }
    return true;
  }
}

/** 5. Balance (DLC): compares etched vs pristine cell counts in its region. */
export class BalanceRule extends DlcReachRule implements Rule {
  glassMask() { return this.etched; }
  materialBounds(_state: State, cells: readonly number[], lo: number, hi: number) {
    let eLo = 0, eHi = hi, pLo = 0, pHi = hi;
    for (const c of cells) {
      const lean = this.byCell[c];
      if (!lean) continue;
      if (lean === 'equal') {
        eLo = pLo = Math.max(eLo, pLo, Math.ceil(lo/2));
        eHi = pHi = Math.min(eHi, pHi, Math.floor(hi/2));
      } else if (lean === 'etched') {
        eLo = Math.max(eLo, Math.floor(lo/2)+1); pHi = Math.min(pHi, Math.floor((hi-1)/2));
      } else {
        pLo = Math.max(pLo, Math.floor(lo/2)+1); eHi = Math.min(eHi, Math.floor((hi-1)/2));
      }
    }
    return glassBounds(eLo, eHi, pLo, pHi);
  }

  readonly kind = 'balance';
  private clues: readonly BalanceClue[];
  private etched: Uint8Array;
  private byCell: (BalanceClue['lean'] | undefined)[] = [];

  constructor(clues: readonly BalanceClue[], etched: Uint8Array) {
    super();
    this.clues = clues;
    this.etched = etched;
    for (const c of clues) this.byCell[c.cell] = c.lean;
  }

  private leanMask(comp: Comp): number {
    let m = 0;
    const cells = comp.cells;
    for (let i = 0; i < cells.length; i++) {
      const l = this.byCell[cells[i]];
      if (l === 'equal') m |= 1;
      else if (l === 'etched') m |= 2;
      else if (l === 'pristine') m |= 4;
    }
    return m;
  }

  init(state: State): boolean {
    for (const c of this.clues) {
      if (c.lean === 'equal' && !state.narrow(state.comp(c.cell), 2, state.grid.activeCount)) return false;
    }
    return true;
  }

  mergeConflict(_state: State, A: Comp, B: Comp): boolean {
    const both = this.leanMask(A) | this.leanMask(B);
    if (!both) return false;
    if (both & (both - 1)) return true;
    const n = A.cells.length + B.cells.length, hi = Math.min(A.hi, B.hi);
    if (2 * n + 1 <= hi) return false;
    const e = componentMaterial(A.cells, this.etched, 'etched') + componentMaterial(B.cells, this.etched, 'etched');
    // At least one more cell of the favoured material than the other.
    return (both === 1 ? 2 * Math.max(e, n - e) : 2 * (both === 2 ? n - e : e) + 1) > hi;
  }

  propagate(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    const done = new Set<number>();
    for (const c of this.clues) {
      const comp = state.comp(c.cell);
      const key = comp.id * 3 + (c.lean === 'equal' ? 0 : c.lean === 'etched' ? 1 : 2);
      if (done.has(key)) continue;
      done.add(key);
      const eCount = componentMaterial(comp.cells, this.etched, 'etched');
      const pCount = comp.cells.length - eCount;
      if (state.isClosed(comp)) {
        if (c.lean === 'equal' && eCount !== pCount) return false;
        if (c.lean === 'etched' && eCount <= pCount) return false;
        if (c.lean === 'pristine' && pCount <= eCount) return false;
        continue;
      }
      if (state.proofCap === 0) continue;
      const { cells: reach } = reachableCells(this.conflicts, state, comp);
      const room = comp.hi - comp.cells.length;
      const reachableEtched = countMaterial(reach, this.etched, 'etched');
      const maxE = Math.min(reachableEtched, eCount + room);
      const maxP = Math.min(reach.length - reachableEtched, pCount + room);
      if (state.proofCap === 2 && !state.skipOwnerClosureOnce) {
        for (const edge of openEdges(state, comp)) {
          const nb = state.comp(state.compOf[g.edgeA[edge]] === comp.id ? g.edgeB[edge] : g.edgeA[edge]);
          const e = componentMaterial(nb.cells, this.etched, 'etched'), p = nb.cells.length - e;
          if (c.lean === 'equal' ? eCount + e > maxP || pCount + p > maxE :
              c.lean === 'etched' ? pCount + p >= maxE : eCount + e >= maxP)
            out.push({ edge, value: WALL, technique: 'balance-count', tier: 3 });
        }
      }
      if (c.lean === 'equal') {
        if (state.proofCap === 2 && !state.skipOwnerClosureOnce) {
          let mask = 0n;
          for (let i = 2; i <= comp.hi; i += 2) mask |= 1n << BigInt(i);
          if (!state.restrictAreas(comp, mask)) return false;
        }
        if (eCount > maxP || pCount > maxE) return false;
        const lo = Math.max((comp.lo + 1) & ~1, 2 * Math.max(eCount, pCount));
        const hi = Math.min(comp.hi & ~1, 2 * Math.min(maxE, maxP));
        if (!state.narrow(comp, lo, hi)) return false;
        if (eCount === maxP) {
          for (const e of openEdges(state, comp)) {
            const nb = state.compOf[g.edgeA[e]] === comp.id ? g.edgeB[e] : g.edgeA[e];
            if (state.comp(nb).cells.some((x) => this.etched[x] === 1)) {
              out.push({ edge: e, value: WALL, technique: 'balance-count', tier: 2 });
            }
          }
        }
        if (pCount === maxE) {
          for (const e of openEdges(state, comp)) {
            const nb = state.compOf[g.edgeA[e]] === comp.id ? g.edgeB[e] : g.edgeA[e];
            if (state.comp(nb).cells.some((x) => this.etched[x] === 0)) {
              out.push({ edge: e, value: WALL, technique: 'balance-count', tier: 2 });
            }
          }
        }
        if (pCount < lo / 2) forceMaterialExits(this.conflicts, state, comp, this.etched, 'pristine', lo / 2, 'balance-reach', out);
        if (eCount < lo / 2) forceMaterialExits(this.conflicts, state, comp, this.etched, 'etched', lo / 2, 'balance-reach', out);
      } else {
        const etched = c.lean === 'etched';
        const other = etched ? pCount : eCount;
        const max = etched ? maxE : maxP;
        const required = Math.max(other + 1, Math.floor(comp.lo / 2) + 1);
        if (max < required || !state.narrow(comp, other + required, 2 * max - 1)) return false;
        if (other === max - 1) {
          for (const edge of openEdges(state, comp)) {
            const nb = state.compOf[g.edgeA[edge]] === comp.id ? g.edgeB[edge] : g.edgeA[edge];
            if (state.comp(nb).cells.some(x => this.etched[x] !== Number(etched))) {
              out.push({ edge, value: WALL, technique: 'balance-count', tier: 2 });
            }
          }
        }
        if ((etched ? eCount : pCount) < required) {
          forceMaterialExits(this.conflicts, state, comp, this.etched, c.lean, required, 'balance-reach', out);
        }
      }
    }
    return true;
  }

  placementConflict(_state: State, base: Comp, cells: readonly number[]): boolean {
    const eCount = countMaterial(cells, this.etched, 'etched');
    const pCount = cells.length - eCount;
    for (const c of base.cells) {
      const lean = this.byCell[c];
      if (!lean) continue;
      if (lean === 'equal' && eCount !== pCount) return true;
      if (lean === 'etched' && eCount <= pCount) return true;
      if (lean === 'pristine' && pCount <= eCount) return true;
    }
    return false;
  }

  check(_grid: Grid, labels: Labels, regions: number[][]): boolean {
    for (const c of this.clues) {
      const reg = regions[labels[c.cell]];
      const eCount = countMaterial(reg, this.etched, 'etched');
      const pCount = reg.length - eCount;
      if (c.lean === 'equal' && eCount !== pCount) return false;
      if (c.lean === 'etched' && eCount <= pCount) return false;
      if (c.lean === 'pristine' && pCount <= eCount) return false;
    }
    return true;
  }
}

/** A material island can split into several final sections. Instead count
 * possible material changes on a growth tree rooted at comp. Each new section
 * needs a distinct crossing edge. Ignore merge conflicts for a cheap upper
 * bound and stop as soon as enough crossings are available. */
function canReachTransitions(state: State, comp: Comp, etched: Uint8Array, blocked: number, need: number): boolean {
  const g = state.grid, s = dlcScratchFor(g);
  if (++s.matReachStamp >= 0x3fffffff) {
    s.matReach.fill(0);
    s.matReachStamp = 1;
  }
  const seen = s.matReach, stamp = s.matReachStamp, q = s.q;
  q.length = 0;
  for (const cell of comp.cells) {
    seen[cell] = stamp;
    q.push(cell);
  }
  for (let i = 0; i < q.length; i++) {
    const a = q[i];
    for (let j = 0; j < g.adj[a].length; j++) {
      const e = g.adjEdge[a][j], b = g.adj[a][j];
      if (e === blocked || state.edge[e] === WALL || state.compOf[b] === comp.id) continue;
      const exit = i < comp.cells.length ? e : s.firstExit[a];
      if (etched[a] !== etched[b] && (i < comp.cells.length || a < b)) {
        // A transition is witnessed by the path to a followed by (a,b).
        if (blocked < 0) s.via[exit]++;
        if (--need === 0) return true;
      }
      if (seen[b] === stamp) continue;
      if (blocked < 0) s.firstExit[b] = exit;
      seen[b] = stamp;
      q.push(b);
    }
  }
  return false;
}

// DFS subtrees are contiguous in preorder. Skip only the incoming edge:
// two components can have multiple independent connections.
function materialPockets(state: State, etched: Uint8Array, out: Deduction[], technique: string,
  valid: (parts: Comp[], n: number, e: number, whole: boolean) => boolean): boolean {
  const g = state.grid;
  const { order, low, pocket, cuts, subset } = dlcScratchFor(g);
  order.fill(0);
  let time = 0;
  for (const root of state.comps.values()) {
    if (order[root.id]) continue;
    pocket.length = cuts.length = 0;
    let n = 0, e = 0;
    function visit(part: Comp, incoming: number) {
      const id = part.id;
      order[id] = low[id] = ++time;
      pocket.push(part);
      n += part.cells.length;
      e += componentMaterial(part.cells, etched, 'etched');
      for (const c of part.cells) for (let j = 0; j < g.adj[c].length; j++) {
        const edge = g.adjEdge[c][j];
        if (edge === incoming || state.edge[edge] !== UNKNOWN) continue;
        const next = state.compOf[g.adj[c][j]];
        if (order[next]) low[id] = Math.min(low[id], order[next]);
        else {
          const start = pocket.length, beforeN = n, beforeE = e;
          visit(state.compById[next]!, edge);
          low[id] = Math.min(low[id], low[next]);
          if (low[next] > order[id]) cuts.push(edge, start, pocket.length, n - beforeN, e - beforeE);
        }
      }
    }
    visit(root, -1);
    if (!valid(pocket, n, e, true)) return false;
    for (let i = 0; i < cuts.length; i += 5) {
      const edge = cuts[i], start = cuts[i+1], end = cuts[i+2], size = cuts[i+3], count = cuts[i+4];
      subset.length = 0;
      for (let j = start; j < end; j++) subset.push(pocket[j]);
      let ok = valid(subset, size, count, false);
      if (ok) {
        subset.length = 0;
        for (let j = 0; j < pocket.length; j++) if (j < start || j >= end) subset.push(pocket[j]);
        ok = valid(subset, n - size, e - count, false);
      }
      if (!ok)
        out.push({ edge, value: JOIN, technique, tier: 2 });
    }
  }
  return true;
}

export function materialContacts(grid: Grid, etched: Uint8Array): number[] {
  const edges: number[] = [];
  for (let e = 0; e < grid.edges; e++) {
    if (etched[grid.edgeA[e]] !== etched[grid.edgeB[e]]) edges.push(e);
  }
  return edges;
}

function sectionBudget(state: State, parts: Comp[], n: number, k: number, contacts: number[], rules: readonly Rule[], out?: Deduction[]) {
  const g = state.grid, { members, clique } = dlcScratchFor(g);
  const scratch = dlcScratchFor(g);
  if (++scratch.memberStamp >= 0x7fffffff) { members.fill(0); scratch.memberStamp = 1; }
  const stamp = scratch.memberStamp;
  let available = 0, hi = 1;
  for (const part of parts) {
    hi = Math.max(hi, part.hi);
    members[part.id] = stamp;
  }
  for (const edge of contacts) if (state.edge[edge] !== WALL &&
      members[state.compOf[g.edgeA[edge]]] === stamp && members[state.compOf[g.edgeB[edge]]] === stamp) available++;
  const limit = Math.floor(available / (k - 1));
  const minRegions = Math.ceil(n / hi);
  if (minRegions > limit) return false;
  if (limit > parts.length) return true;
  clique.length = 0;
  for (const part of parts) if (clique.every(c => hasConflict(state, c, part, rules))) {
    clique.push(part);
    if (clique.length > limit) return false;
  }
  // Only an actual pocket is closed to the outside. A hypothetical
  // bridge cut may fail the budget but must never emit internal marks.
  if (out && available === (k - 1) * Math.max(minRegions, clique.length)) {
    for (const edge of contacts) if (!state.edge[edge] && members[state.compOf[g.edgeA[edge]]] === stamp &&
        members[state.compOf[g.edgeB[edge]]] === stamp) {
      out.push({ edge, value: JOIN, technique: 'sectioned-budget', tier: 3 });
    }
  }
  return true;
}

// One bit per possible etched count, indexed by total area divided by k.
function sectionTotals(parts: Comp[], n: number, e: number, k: number, floor: number): boolean {
  const units = n / k;
  let min = Infinity, max = 0;
  for (const part of parts) {
    min = Math.min(min, Math.max(floor, Math.floor((part.lo + k - 1) / k)));
    max = Math.max(max, Math.floor(part.hi / k));
  }
  if (min === 1 && max >= units) return true;
  const dp = Array<bigint>(units + 1).fill(0n);
  dp[0] = 1n;
  for (let i = 0; i < units; i++) if (dp[i]) {
    for (let size = min; size <= max && i + size <= units; size++)
      for (let m = 1; m < k; m++) dp[i + size] |= dp[i] << BigInt(m * size);
  }
  return !!(dp[units] & (1n << BigInt(e)));
}

/** 6. Sectioned (DLC): every region has exactly `count` connected material sections. */
export class SectionedRule extends DlcReachRule implements Rule {
  readonly kind = 'sectioned';
  private etched: Uint8Array;
  private count: number;
  private tightContacts = false;
  private allRules: readonly Rule[] = [];
  private staticIslands!: Int32Array;
  private seen!: Int32Array;
  private mark = 0;
  private contacts!: number[];
  private singletonOwners: number[] = [];
  get hasSingletonOwners(): boolean { return this.singletonOwners.length > 0; }
  private tree?: { contacts: Uint16Array; sections: Int32Array; first: Int32Array; multiple: Uint8Array };
  private grid?: Grid;

  override setConflictRules(rules: readonly Rule[]): void {
    super.setConflictRules(rules);
    this.allRules = rules;
    this.grid = undefined;
  }

  // Grid and preset walls are only supplied after construction.
  private prepare(grid: Grid) {
    if (this.grid === grid) return;
    this.grid = grid;
    this.tree = undefined;
    const edge = new Uint8Array(grid.edges);
    for (const rule of this.allRules) if (rule instanceof FixedWallsRule)
      for (const e of rule.edges) edge[e] = WALL;
    this.staticIslands = computeMaterialIslands({ grid, edge }, this.etched).slice();
    this.seen = new Int32Array(grid.cells);
    this.contacts = materialContacts(grid, this.etched);
    this.singletonOwners = [];
    if (this.count === 2) for (let c = 0; c < grid.cells; c++) if (grid.active[c] && this.etched[c]) {
      if (grid.adj[c].some(b => this.etched[b])) { this.singletonOwners.length = 0; break; }
      this.singletonOwners.push(c);
    }
  }

  mergeConflict(state: State, a: Comp, b: Comp): boolean {
    if (a.cells.length + b.cells.length < this.count) return false;
    this.prepare(state.grid);
    if (++this.mark >= 0x7fffffff) { this.seen.fill(0); this.mark = 1; }
    let e = 0, p = 0;
    for (let i = 0; i < 2; i++) for (const c of (i ? b : a).cells) {
      const id = this.staticIslands[c];
      if (this.seen[id] === this.mark) continue;
      this.seen[id] = this.mark;
      if (this.etched[c]) e++; else p++;
      if (e + p > this.count) return true;
    }
    return e + p + Number((e >= 2 && !p) || (p >= 2 && !e)) > this.count;
  }

  private balances: readonly BalanceClue[];
  private minE: number;
  private minP: number;

  constructor(clues: readonly SectionedClue[], etched: Uint8Array, balances: readonly BalanceClue[] = [],
    etchedNonBoxy = false, pristineNonBoxy = false) {
    super();
    this.balances = balances;
    this.minE = etchedNonBoxy ? 3 : 1;
    this.minP = pristineNonBoxy ? 3 : 1;
    this.etched = etched;
    this.count = clues[0].count;
  }

  regionSizes(): RegionSizes {
    return { lo: this.count };
  }

  init(state: State, out: Deduction[]): boolean {
    this.prepare(state.grid);
    this.tightContacts = false;
    if (this.count > 1) {
      const g = state.grid;
      const contacts = this.contacts;
      // Contract each monochromatic section. A connected graph on k
      // vertices requires at least k-1 edges. A single region is impossible
      // when the entire board has a different number of sections.
      if (contacts.length <= 2 * (this.count - 1)) {
        const all = Array.from(g.active.keys()).filter(i => g.active[i]);
        if (materialSections(g, all, this.etched).length !== this.count) {
          if (contacts.length < 2 * (this.count - 1)) return false;
          this.tightContacts = true;
          for (const edge of contacts) out.push({ edge, value: JOIN, technique: 'sectioned-budget', tier: 3 });
        }
      }
    }
    // Two sections imply both materials. A planar non-rectangle needs a bend.
    if (this.count === 2 && !state.grid.extraEdges?.length && this.minE + this.minP > 2) {
      const e = this.minE, p = this.minP;
      for (const comp of state.comps.values()) if (!state.narrow(comp, e + p, comp.hi)) return false;
      for (const c of this.balances) {
        const lo = c.lean === 'equal' ? 2 * Math.max(e, p)
          : c.lean === 'etched' ? p + Math.max(e, p + 1) : e + Math.max(p, e + 1);
        if (!state.narrow(state.comp(c.cell), lo, state.grid.activeCount)) return false;
      }
    }
    for (const comp of state.comps.values()) {
      if (!state.narrow(comp, Math.max(comp.lo, this.count), comp.hi)) return false;
    }
    if (this.count === 1) {
      const g = state.grid;
      for (let e = 0; e < g.edges; e++) {
        if (this.etched[g.edgeA[e]] !== this.etched[g.edgeB[e]]) {
          out.push({ edge: e, value: WALL, technique: 'sectioned-single', tier: 1 });
        }
      }
    }
    return true;
  }

  propagate(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    this.prepare(g);
    if ((state.proofCap ?? 2) >= 2 && this.singletonOwners.length) {
      if (this.singletonOwners.length === g.activeCount) return false;
      const owners: Comp[] = [];
      if (++this.mark >= 0x7fffffff) { this.seen.fill(0); this.mark = 1; }
      for (const c of this.singletonOwners) {
        const owner = state.comp(c);
        if (this.seen[owner.id] === this.mark) return false;
        this.seen[owner.id] = this.mark;
        owners.push(owner);
      }
      if (!runOwnerQuotas(state, this.allRules, owners, state.proofCap === undefined ? 'sectioned' : 'owner-quota', out)) return false;
    }
    if (state.proofCap !== 0 && this.tightContacts && !this.checkContactTrees(state, out)) return false;
    if (this.count > 1) for (let edge = 0; edge < g.edges; edge++) {
      if (state.edge[edge] !== UNKNOWN) continue;
      const a = g.edgeA[edge], b = g.edgeB[edge];
      if (this.etched[a] === this.etched[b] && Math.min(state.comp(a).hi, state.comp(b).hi) === this.count) {
        out.push({ edge, value: WALL, technique: 'sectioned-singles', tier: 2 });
      }
    }
    if (state.proofCap !== 0 && this.count > 1 && !materialPockets(state, this.etched, out, 'sectioned-reach',
      (parts, n, _, whole) => sectionBudget(state, parts, n, this.count, this.contacts, this.conflicts, whole ? out : undefined))) return false;

    if (this.count === 1) {
      for (let e = 0; e < g.edges; e++) {
        if (state.edge[e] !== UNKNOWN) continue;
        if (this.etched[g.edgeA[e]] !== this.etched[g.edgeB[e]]) {
          out.push({ edge: e, value: WALL, technique: 'sectioned-single', tier: 1 });
        }
      }
    }
    const scratch = dlcScratchFor(g);
    let islands: Int32Array | undefined;
    for (const comp of state.comps.values()) {
      const secs = componentSections(g, comp.cells, this.etched);
      if (state.isClosed(comp)) {
        if (secs.length !== this.count) return false;
        continue;
      }
      let sealedCount = 0;
      let unsealed = 0;
      if (++scratch.islandStamp >= 0x3fffffff) { scratch.islandSeen.fill(0); scratch.islandStamp = 1; }
      for (let i = 0; i < secs.length; i++) {
        const sec = secs[i];
        if (isSectionSealed(state, comp.id, sec, this.etched)) {
          sealedCount++;
        } else {
          islands ??= computeMaterialIslands(state, this.etched);
          const id = islands[sec[0]];
          if (scratch.islandSeen[id] !== scratch.islandStamp) {
            scratch.islandSeen[id] = scratch.islandStamp;
            unsealed++;
          }
        }
      }
      const open = openEdges(state, comp);
      if (secs.length < this.count) {
        if (state.proofCap === 0) continue;
        const need = this.count - secs.length;
        if (comp.hi - comp.cells.length < need) return false;
        if (open.length === 1) {
          out.push({ edge: open[0], value: JOIN, technique: 'sectioned-reach', tier: 2 });
        } else if (open.length <= (need <= 2 ? 14 : 10)) {
          // Two sets of 'need' direct contacts, differing by one edge,
          // suffice to witness the quota after any single edge deletion.
          let direct = 0;
          for (const edge of open) if (this.etched[g.edgeA[edge]] !== this.etched[g.edgeB[edge]]) direct++;
          if (direct <= need) {
            for (const edge of open) scratch.via[edge] = 0;
            if (!canReachTransitions(state, comp, this.etched, -1, need)) return false;
            for (const edge of open) {
              if (!scratch.via[edge]) continue;
              if (!canReachTransitions(state, comp, this.etched, edge, need)) {
                out.push({ edge, value: JOIN, technique: 'sectioned-reach', tier: 2 });
              }
            }
          }
        }
      }
      const lb = sealedCount + unsealed;
      if (lb > this.count) return false;
      if (sealedCount === this.count) {
        for (const e of open) {
          out.push({ edge: e, value: WALL, technique: 'sectioned-sealed-full', tier: 2 });
        }
        continue;
      }
      if (lb === this.count) {
        for (const e of open) {
          const nb = state.compOf[g.edgeA[e]] === comp.id ? g.edgeB[e] : g.edgeA[e];
          const other = state.comp(nb);
          let bad = false;
          for (let j = 0; j < other.cells.length; j++) {
            const isl = islands![other.cells[j]];
            if (scratch.islandSeen[isl] !== scratch.islandStamp) { bad = true; break; }
          }
          if (bad) {
            out.push({ edge: e, value: WALL, technique: 'sectioned-full', tier: 2 });
          }
        }
      } else {
        // Also prune single neighbor whose cells push lb over count
        for (const e of open) {
          const nb = state.compOf[g.edgeA[e]] === comp.id ? g.edgeB[e] : g.edgeA[e];
          const other = state.comp(nb);
          if (other.cells.length === 1) continue;
          if (lb + other.cells.length <= this.count) continue;
          islands ??= computeMaterialIslands(state, this.etched);
          let added = 0;
          if (++scratch.otherStamp >= 0x3fffffff) { scratch.otherSeen.fill(0); scratch.otherStamp = 1; }
          for (let j = 0; j < other.cells.length; j++) {
            const isl = islands[other.cells[j]];
            if (scratch.islandSeen[isl] !== scratch.islandStamp && scratch.otherSeen[isl] !== scratch.otherStamp) {
              scratch.otherSeen[isl] = scratch.otherStamp;
              added++;
            }
          }
          if (lb + added > this.count) {
            out.push({ edge: e, value: WALL, technique: 'sectioned-full', tier: 2 });
          }
        }
      }
    }
    return true;
  }

  checkContactTrees(state: State, out: Deduction[], edges = this.contacts): boolean {
    // Every available transition is internal. The final
    // section graphs must be trees. A cycle in a partial graph cannot
    // disappear by identifying vertices without retaining parallel edges.
    const g = state.grid;
    const { contacts, sections, first, multiple } = this.tree ??= {
      contacts: new Uint16Array(g.cells), sections: new Int32Array(g.cells),
      first: new Int32Array(g.cells), multiple: new Uint8Array(g.cells),
    };
    contacts.fill(0);
    for (const e of edges) {
      if (state.edge[e] !== JOIN) return state.edge[e] !== WALL;
      contacts[state.compOf[g.edgeA[e]]]++;
    }
    for (const c of state.comps.values()) {
      const parts = componentSections(g, c.cells, this.etched);
      if (contacts[c.id] >= this.count || parts.length !== contacts[c.id] + 1) return false;
      for (const part of parts) for (const x of part) sections[x] = part[0];
    }
    // All open edges are monochromatic. Joining two trees must identify
    // exactly one section pair, however many grid edges touch that pair.
    first.fill(-1);
    for (const a of state.comps.values()) {
      for (const x of a.cells) for (let i = 0; i < g.adj[x].length; i++) {
        const edge = g.adjEdge[x][i], y = g.adj[x][i], b = state.compOf[y];
        if (state.edge[edge] || b <= a.id) continue;
        const pair = sections[x] * g.cells + sections[y];
        if (first[b] === -1) {
          first[b] = pair;
          multiple[b] = Number(contacts[a.id] + contacts[b] >= this.count);
        } else if (first[b] !== pair) multiple[b] = 1;
      }
      for (const x of a.cells) for (let i = 0; i < g.adj[x].length; i++) {
        const edge = g.adjEdge[x][i], b = state.compOf[g.adj[x][i]];
        if (state.edge[edge] || b <= a.id) continue;
        if (multiple[b]) out.push({ edge, value: WALL, technique: 'sectioned-cycle', tier: 3 });
        first[b] = -1;
      }
    }
    return true;
  }

  placementConflict(state: State, _base: Comp, cells: readonly number[]): boolean {
    // Only the number of sections matters here. Reject the first
    // excess section, reusing the grid's stamped membership buffers.
    const g = state.grid, s = dlcScratchFor(g);
    if (++s.secStamp >= 0x3fffffff) {
      s.secIn.fill(0);
      s.secSeen.fill(0);
      s.secStamp = 1;
    }
    const stamp = s.secStamp;
    for (const c of cells) s.secIn[c] = stamp;
    let count = 0;
    for (const seed of cells) {
      if (s.secSeen[seed] === stamp) continue;
      if (++count > this.count) return true;
      s.secSeen[seed] = stamp;
      let n = 1;
      s.sectionQueue[0] = seed;
      for (let i = 0; i < n; i++) {
        for (const b of g.adj[s.sectionQueue[i]]) {
          if (s.secIn[b] !== stamp || s.secSeen[b] === stamp || this.etched[seed] !== this.etched[b]) continue;
          s.secSeen[b] = stamp;
          s.sectionQueue[n++] = b;
        }
      }
    }
    return count !== this.count;
  }

  check(grid: Grid, _labels: Labels, regions: number[][]): boolean {
    return regions.every(reg => materialSections(grid, reg, this.etched).length === this.count);
  }
}

/** 7. Submatch (DLC): within each region, all material sections share the same shape. */
export class SubmatchRule extends DlcReachRule implements Rule {
  glassMask() { return this.etched; }
  materialBounds(_state: State, cells: readonly number[], lo: number, hi: number) {
    return this.sectionCount === 2 ? glassBounds(Math.ceil(lo/2), Math.floor(hi/2), Math.ceil(lo/2), Math.floor(hi/2)) : glassBounds(0, hi, 0, hi);
  }

  readonly kind = 'submatch';
  private etched: Uint8Array;

  // Grow connected regions on the actual graph. Maximal material sections
  // may coalesce during growth. Compare their independent dihedral keys
  // only after the entire disjoint placement is known.
  private joint(state: State, comp: Comp, out: Deduction[]): boolean {
    const options = completeRegions(state, [], comp.id, state.deadlineMs ?? Infinity, 256, 1024);
    if (!options) return true;
    const g = state.grid;
    const hits = new Uint16Array(g.cells);
    let count = 0;
    for (const cells of options) {
      const parts = materialSections(g, cells, this.etched);
      if (this.sectionCount && parts.length !== this.sectionCount) continue;
      const key = regionKey(g.w, parts[0]);
      if (parts.some((part, i) => i && regionKey(g.w, part) !== key)) continue;
      count++;
      for (const c of cells) hits[c]++;
    }
    if (!count) return false;
    for (let a = 0; a < g.cells; a++) if (hits[a] === count) {
      for (let j = 0; j < g.adj[a].length; j++) {
        const edge = g.adjEdge[a][j], n = hits[g.adj[a][j]];
        if (state.edge[edge] || (n && (n !== count || g.extraEdges?.length))) continue;
        out.push({ edge, value: n ? JOIN : WALL, technique: 'submatch-place', tier: 2 });
      }
    }
    return true;
  }

  private readonly placementSeen: Int32Array;
  private placementStamp = 0;
  private readonly sectionQueue: Int32Array;
  private sectionCount: number;
  private varsCache = new Map<ShapeKey, Pt[][]>();
  private multiples = 0n;

  private nonBoxySections: boolean;

  constructor(etched: Uint8Array, sectionCount = 0, nonBoxySections = false) {
    super();
    this.placementSeen = new Int32Array(etched.length);
    this.sectionQueue = new Int32Array(etched.length);
    this.nonBoxySections = nonBoxySections;
    this.sectionCount = sectionCount;
    if (sectionCount > 1) {
      for (let n = sectionCount; n <= 64; n += sectionCount) this.multiples |= 1n << BigInt(n);
    }
    this.etched = etched;
  }

  init(state: State): boolean {
    if (this.sectionCount !== 2) return true;
    let total = 0;
    for (const c of state.comps.values()) total += componentMaterial(c.cells, this.etched, 'etched');
    return 2 * total === state.grid.activeCount;
  }

  mergeConflict(_state: State, a: Comp, b: Comp): boolean {
    if (this.sectionCount !== 2) return false;
    const half = Math.floor(Math.min(a.hi, b.hi) / 2);
    const e = componentMaterial(a.cells, this.etched, 'etched') + componentMaterial(b.cells, this.etched, 'etched');
    return Math.max(e, a.cells.length + b.cells.length - e) > half;
  }

  propagate(state: State, out: Deduction[], _failure?: { cell?: number }, small = false): boolean {
    const g = state.grid;
    const k = this.sectionCount;
    if (state.proofCap !== 0 && k > 1 && !materialPockets(state, this.etched, out, 'sectioned-reach', (parts, n, e, whole) => {
      if (n % k || e < n / k || n - e < n / k || (k === 2 && e !== n - e)) return false;
      return !whole || sectionTotals(parts, n, e, k, this.nonBoxySections ? (g.extraEdges?.length ? 2 : 3) : 1);
    })) return false;

    const scratch = dlcScratchFor(g);
    if (++scratch.sealedStamp >= 0x3fffffff) { scratch.sealedSeen.fill(0); scratch.sealedStamp = 1; }
    const { sealedSeen, sealedKey, sealedStamp } = scratch;
    const varsCache = this.varsCache;
    const getVars = (key: ShapeKey) => {
      let v = varsCache.get(key);
      if (!v) { v = orientations(parseKey(key)); varsCache.set(key, v); }
      return v;
    };
    for (const comp of state.comps.values()) {
      const secs = componentSections(g, comp.cells, this.etched);
      const count = this.sectionCount;
      if (count === 2) {
        const e = componentMaterial(comp.cells, this.etched, 'etched'), p = comp.cells.length - e;
        const half = Math.floor(comp.hi / 2);
        if (!state.narrow(comp, 2 * Math.max(e, p), comp.hi)) return false;
        if (e === half || p === half) for (const edge of openEdges(state, comp)) {
          const nb = state.compOf[g.edgeA[edge]] === comp.id ? g.edgeB[edge] : g.edgeA[edge];
          if ((this.etched[nb] ? e : p) === half) out.push({ edge, value: WALL, technique: 'submatch-full', tier: 2 });
        }
      }
      if (count > 1) {
        const lo = Math.ceil(comp.lo / count) * count;
        const hi = Math.floor(comp.hi / count) * count;
        if (!state.narrow(comp, lo, hi)) return false;
        if (hi <= 64 && !state.restrictAreas(comp, this.multiples)) return false;
        for (const sec of secs) if (sec.length > hi / count) return false;
      }
      if (state.isClosed(comp)) {
        if (count && secs.length !== count) return false;
        if (secs.length <= 1) continue;
        const first = regionKey(g.w, secs[0]);
        for (let i = 1; i < secs.length; i++) {
          if (regionKey(g.w, secs[i]) !== first) return false;
        }
        continue;
      }
      let targetKey: ShapeKey | null = null;
      let targetSize = 0;
      const unsealed: number[][] = [];
      for (let i = 0; i < secs.length; i++) {
        const sec = secs[i];
        if (isSectionSealed(state, comp.id, sec, this.etched)) {
          const k = regionKey(g.w, sec);
          if (targetKey === null) { targetKey = k; targetSize = sec.length; }
          else if (targetKey !== k) return false;
        } else {
          unsealed.push(sec);
        }
      }
      if (targetKey === null) {
        if (state.proofCap !== 0 && !small && unsealed.length >= 2 && comp.hi <= 12 && !this.joint(state, comp, out)) return false;
        continue;
      }
      if (count && !state.narrow(comp, count * targetSize, count * targetSize)) return false;
      sealedSeen[comp.id] = sealedStamp;
      sealedKey[comp.id] = targetKey;
      for (let i = 0; i < unsealed.length; i++) {
        const sec = unsealed[i];
        if (sec.length > targetSize) return false;
        if (sec.length === targetSize) {
          if (regionKey(g.w, sec) !== targetKey) return false;
          const mat = this.etched[sec[0]];
          for (let si = 0; si < sec.length; si++) {
            const a = sec[si];
            const nbs = g.adj[a];
            const es = g.adjEdge[a];
            for (let j = 0; j < nbs.length; j++) {
              const e = es[j];
              if (state.edge[e] !== UNKNOWN) continue;
              const b = nbs[j];
              if (state.compOf[b] !== comp.id && this.etched[b] === mat) {
                out.push({ edge: e, value: WALL, technique: 'submatch-full', tier: 2 });
              }
            }
          }
        } else if (state.proofCap !== 0 && targetSize <= 12) {
          const reach = sameMaterialReach(this.conflicts, state, comp, sec, this.etched);
          if (!placeShape(state, comp, sec, sec, reach.arr, reach.stamp, getVars(targetKey), 'submatch-place', out, this.etched)) return false;
        }
      }
    }
    for (const cid of state.compIds) {
      if (sealedSeen[cid] !== sealedStamp) continue;
      for (const e of openEdges(state, state.compById[cid]!)) {
        const other = state.compOf[g.edgeA[e]] === cid ? state.compOf[g.edgeB[e]] : state.compOf[g.edgeA[e]];
        if (other > cid && sealedSeen[other] === sealedStamp && sealedKey[other] !== sealedKey[cid]) {
          out.push({ edge: e, value: WALL, technique: 'submatch-diff', tier: 2 });
        }
      }
    }
    return true;
  }

  placementConflict(state: State, _base: Comp, cells: readonly number[], inside: Int32Array, stamp: number): boolean {
    const seen = this.placementSeen, queue = this.sectionQueue, g = state.grid;
    // Positive stamps identify the first section, negative stamps the rest.
    if (++this.placementStamp >= 0x7fffffff) {
      seen.fill(0);
      this.placementStamp = 1;
    }
    const visit = this.placementStamp;
    let size = 0, end = 0;
    for (let i = 0; i < cells.length; i++) {
      const start = cells[i];
      if (Math.abs(seen[start]) === visit) continue;
      const begin = end, tag = begin ? -visit : visit;
      queue[end++] = start;
      seen[start] = tag;
      for (let j = begin; j < end; j++) {
        const adj = g.adj[queue[j]];
        for (let k = 0; k < adj.length; k++) {
          const b = adj[k];
          if (inside[b] !== stamp || Math.abs(seen[b]) === visit || this.etched[b] !== this.etched[start]) continue;
          seen[b] = tag;
          queue[end++] = b;
          if (begin && end - begin > size) return true;
        }
      }
      if (!begin) size = end;
      else if (end - begin !== size) return true;
    }
    if (end === size || size === 1) return false;

    // Compare free polyominoes directly. Each isometry must map the
    // topmost, then leftmost transformed point to the first such point.
    const w = g.w;
    let anchor = queue[0];
    for (let i = 1; i < size; i++) anchor = Math.min(anchor, queue[i]);
    for (let base = size; base < end; base += size) {
      let equal = false;
      for (let t = 0; t < 8 && !equal; t++) {
        let left = Infinity, top = Infinity;
        for (let i = base; i < base + size; i++) {
          const x = queue[i] % w, y = Math.floor(queue[i] / w);
          const u = (t & 1 ? y : x) * (t & 2 ? -1 : 1);
          const v = (t & 1 ? x : y) * (t & 4 ? -1 : 1);
          if (v < top || (v === top && u < left)) { left = u; top = v; }
        }
        equal = true;
        for (let i = base; i < base + size; i++) {
          const x = queue[i] % w, y = Math.floor(queue[i] / w);
          const dx = (t & 1 ? y : x) * (t & 2 ? -1 : 1) - left;
          const dy = (t & 1 ? x : y) * (t & 4 ? -1 : 1) - top;
          if (anchor % w + dx < 0 || anchor % w + dx >= w || seen[anchor + dy * w + dx] !== visit) {
            equal = false;
            break;
          }
        }
      }
      if (!equal) return true;
    }
    return false;
  }

  check(grid: Grid, _labels: Labels, regions: number[][]): boolean {
    for (const reg of regions) {
      const secs = materialSections(grid, reg, this.etched);
      if (secs.length <= 1) continue;
      const first = regionKey(grid.w, secs[0]);
      for (let i = 1; i < secs.length; i++) {
        if (regionKey(grid.w, secs[i]) !== first) return false;
      }
    }
    return true;
  }
}

/** 8. Area Affinity (DLC): counts all cells of `material` inside the region. */
export class AreaAffinityRule extends DlcReachRule implements Rule {
  glassMask() { return this.etched; }
  materialBounds(_state: State, cells: readonly number[], lo: number, hi: number) {
    let eLo = 0, eHi = hi, pLo = 0, pHi = hi;
    for (const c of cells) for (const entry of this.byCell.get(c) ?? []) {
      const n = entry.value;
      if (entry.material === 'etched') {
        eLo = Math.max(eLo, n); eHi = Math.min(eHi, n);
      } else {
        pLo = Math.max(pLo, n); pHi = Math.min(pHi, n);
      }
    }
    return glassBounds(eLo, eHi, pLo, pHi);
  }

  readonly kind = 'areaAffinity';
  private clues: readonly AreaAffinityClue[];
  private etched: Uint8Array;
  private hasClue: Uint8Array;
  private facts = new WeakMap<readonly number[], { etched: number; e: number; p: number }>();
  private byCell = new Map<number, AreaAffinityClue[]>();

  constructor(clues: readonly AreaAffinityClue[], etched: Uint8Array) {
    super();
    this.clues = clues;
    this.etched = etched;
    this.hasClue = new Uint8Array(etched.length);
    for (const c of clues) this.hasClue[c.cell] = 1;
    for (const c of clues) {
      const list = this.byCell.get(c.cell);
      if (list) list.push(c);
      else this.byCell.set(c.cell, [c]);
    }
  }

  init(state: State): boolean {
    for (const c of this.clues) {
      if (!state.narrow(state.comp(c.cell), Math.max(1, c.value), state.grid.activeCount)) return false;
    }
    return true;
  }

  // Counts and clue requirements depend only on immutable membership.
  private materialFacts(cells: readonly number[]) {
    let facts = this.facts.get(cells);
    if (facts) return facts;
    let etched = 0, e = -1, p = -1;
    for (const cell of cells) {
      etched += this.etched[cell];
      if (!this.hasClue[cell]) continue;
      for (const clue of this.byCell.get(cell)!) {
        if (clue.material === 'etched') e = clue.value;
        else p = clue.value;
      }
    }
    facts = { etched, e, p };
    this.facts.set(cells, facts);
    return facts;
  }

  mergeConflict(_state: State, A: Comp, B: Comp): boolean {
    if (_state.proofCap === 2 && !_state.skipOwnerClosureOnce) {
      const lo = Math.max(A.lo, B.lo), hi = Math.min(A.hi, B.hi);
      const b = this.materialBounds(_state, [...A.cells, ...B.cells], lo, hi);
      if (b.eLo > b.eHi || b.pLo > b.pHi || b.eHi + b.pHi < lo || b.eLo + b.pLo > hi) return true;
    }
    if (A.cells.length === 1 && B.cells.length === 1 && !this.hasClue[A.cells[0]] && !this.hasClue[B.cells[0]]) return false;
    const a = this.materialFacts(A.cells), b = this.materialFacts(B.cells);
    if (a.e < 0 && b.e < 0 && a.p < 0 && b.p < 0) return false;
    if (a.e >= 0 && b.e >= 0 && a.e !== b.e || a.p >= 0 && b.p >= 0 && a.p !== b.p) return true;
    const e = Math.max(a.e, b.e), p = Math.max(a.p, b.p);
    const etched = a.etched + b.etched;
    const pristine = A.cells.length + B.cells.length - etched;
    if (e >= 0 && etched > e || p >= 0 && pristine > p) return true;
    return Math.max(etched, e) + Math.max(pristine, p) > Math.min(A.hi, B.hi);
  }

  // Closed regions already consume their own supply. Each member of the
  // open clique requires a distinct final region, even for equal targets.
  private budget(state: State, out: Deduction[], material: GlassMaterial): boolean {
    const key = material === 'etched' ? 'e' : 'p';
    const clique: Comp[] = [];
    let demand = 0;
    for (const clue of this.clues) {
      if (clue.material !== material || !clue.value) continue;
      const c = state.comp(clue.cell);
      if (state.isClosed(c) || clique.includes(c)) continue;
      if (clique.every(k => this.materialFacts(k.cells)[key] !== clue.value ||
          hasConflict(state, k, c, this.conflicts))) {
        clique.push(c);
        demand += clue.value;
      }
    }
    if (!demand) return true;
    const amount = (c: Comp) => componentMaterial(c.cells, this.etched, material);
    const open: Comp[] = [];
    let supply = 0;
    for (const c of state.comps.values()) {
      const n = amount(c);
      if (!n || state.isClosed(c)) continue;
      supply += n;
      if (supply > demand && (state.proofCap !== 2 || state.skipOwnerClosureOnce)) return true;
      if (!clique.includes(c)) open.push(c);
    }
    if (supply < demand) return false;
    const g = state.grid;
    next: for (const u of open) {
      if (amount(u) <= supply - demand) continue;
      let sole: Comp | undefined;
      for (const k of clique) {
        if (amount(k) + amount(u) > this.materialFacts(k.cells)[key] || hasConflict(state, k, u, this.conflicts)) continue;
        if (sole) continue next;
        sole = k;
      }
      if (!sole || !state.narrow(u, u.lo, sole.hi)) return false;
      for (const edge of openEdges(state, u)) {
        const other = state.comp(state.compOf[g.edgeA[edge]] === u.id ? g.edgeB[edge] : g.edgeA[edge]);
        if (other.id !== sole.id && hasConflict(state, sole, other, this.conflicts)) {
          out.push({ edge, value: WALL, technique: 'affinity-reach', tier: 2 });
        }
      }
    }
    return true;
  }

  propagate(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    for (const c of this.clues) {
      const comp = state.comp(c.cell);
      const wantEtched = c.material === 'etched' ? 1 : 0;
      const facts = this.materialFacts(comp.cells);
      const cur = wantEtched ? facts.etched : comp.cells.length - facts.etched;
      if (cur > c.value) return false;
      if (state.isClosed(comp)) {
        if (cur !== c.value) return false;
        continue;
      }
      if (cur === c.value) {
        // Material saturated: wall off any adjacent component containing this material
        for (const e of openEdges(state, comp)) {
          const nb = state.compOf[g.edgeA[e]] === comp.id ? g.edgeB[e] : g.edgeA[e];
          const other = state.comp(nb);
          if (other.cells.some(x => this.etched[x] === wantEtched)) {
            out.push({ edge: e, value: WALL, technique: 'affinity-full', tier: 1 });
          }
        }
        continue;
      }
      if (state.proofCap === 0) continue;
      const { cells: reach } = reachableCells(this.conflicts, state, comp, -1, this.etched, wantEtched, c.value - cur + 1);
      const maxM = countMaterial(reach, this.etched, c.material);
      if (maxM < c.value) return false;
      if (!state.narrow(comp, Math.max(comp.lo, comp.cells.length + (c.value - cur)), comp.hi)) return false;
      if (maxM === c.value) {
        forceMaterialExits(this.conflicts, state, comp, this.etched, c.material, c.value, 'affinity-reach', out);
      }
    }
    return state.proofCap === 0 || this.budget(state, out, 'etched') && this.budget(state, out, 'pristine');
  }

  placementConflict(_state: State, base: Comp, cells: readonly number[]): boolean {
    for (const cell of base.cells) {
      const list = this.byCell.get(cell);
      if (!list) continue;
      for (const c of list) {
        if (countMaterial(cells, this.etched, c.material) !== c.value) return true;
      }
    }
    return false;
  }

  check(_grid: Grid, labels: Labels, regions: number[][]): boolean {
    for (const c of this.clues) {
      if (countMaterial(regions[labels[c.cell]], this.etched, c.material) !== c.value) return false;
    }
    return true;
  }
}

/** Extract canonical keys of connected components (4-connected) inside a point or cell list. */
function componentShapeKeys(pts: readonly Pt[]): ShapeKey[] {
  if (pts.length <= 1) return pts.length ? [canonical(pts)] : [];
  const map = new Map<string, Pt>();
  for (const p of pts) map.set(`${p[0]},${p[1]}`, p);
  const seen = new Set<string>();
  const keys: ShapeKey[] = [];
  for (const p of pts) {
    const sk = `${p[0]},${p[1]}`;
    if (seen.has(sk)) continue;
    seen.add(sk);
    const comp: Pt[] = [p];
    for (let i = 0; i < comp.length; i++) {
      const [x, y] = comp[i];
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nk = `${x + dx},${y + dy}`;
        if (!seen.has(nk)) {
          const np = map.get(nk);
          if (np) { seen.add(nk); comp.push(np); }
        }
      }
    }
    keys.push(canonical(comp));
  }
  keys.sort();
  return keys;
}

function multisetEq(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** 9. Polyomino Affinity (DLC): shape of the `material` cells inside the region. */
export class PolyominoAffinityRule extends DlcReachRule implements Rule {
  glassMask() { return this.etched; }
  materialBounds(_state: State, cells: readonly number[], lo: number, hi: number) {
    let eLo = 0, eHi = hi, pLo = 0, pHi = hi;
    for (const c of cells) for (const entry of this.byCell.get(c) ?? []) {
      const n = entry.size;
      if (entry.clue.material === 'etched') {
        eLo = Math.max(eLo, n); eHi = Math.min(eHi, n);
      } else {
        pLo = Math.max(pLo, n); pHi = Math.min(pHi, n);
      }
    }
    return glassBounds(eLo, eHi, pLo, pHi);
  }

  readonly kind = 'polyominoAffinity';
  private clues: readonly PolyominoAffinityClue[];
  private etched: Uint8Array;
  private hasClue: Uint8Array;
  private incompatible = false;
  private byCell = new Map<number, { sig: string; parts: string; clue: PolyominoAffinityClue; key: ShapeKey; size: number; vars: Pt[][]; separate: boolean; compKeys: ShapeKey[] }[]>();

  constructor(clues: readonly PolyominoAffinityClue[], etched: Uint8Array) {
    super();
    this.clues = clues;
    this.etched = etched;
    this.hasClue = new Uint8Array(etched.length);
    for (const c of clues) this.hasClue[c.cell] = 1;
    for (const clue of clues) {
      const cells = parseKey(clue.shape);
      const key = canonical(cells);
      const size = shapeSize(clue.shape);
      const vars = orientations(cells);
      const separate = !!clue.separate;
      const compKeys = componentShapeKeys(cells);
      const parts = compKeys.join('|');
      const sig = separate ? 'S:' + parts : 'C:' + key;
      const entry = { clue, key, size, vars, separate, sig, parts, compKeys };
      const list = this.byCell.get(clue.cell);
      if (list?.some(x => x.clue.material === clue.material &&
          (x.separate === separate ? x.sig !== sig : x.parts !== parts))) this.incompatible = true;
      if (list) list.push(entry);
      else this.byCell.set(clue.cell, [entry]);
    }
  }

  private matchesShape(w: number, mc: readonly number[], entry: { key: ShapeKey; size: number; vars: Pt[][]; separate: boolean; compKeys: ShapeKey[] }): boolean {
    if (mc.length !== entry.size) return false;
    if (!entry.separate) return regionKey(w, mc) === entry.key;
    const pts: Pt[] = mc.map((c) => [c % w, Math.floor(c / w)]);
    return multisetEq(componentShapeKeys(pts), entry.compKeys);
  }

  private matCells(cells: readonly number[], mat: GlassMaterial): number[] {
    const want = mat === 'etched' ? 1 : 0;
    return cells.filter(c => this.etched[c] === want);
  }

  init(state: State): boolean {
    if (this.incompatible) return false;
    for (const c of this.clues) {
      if (!state.narrow(state.comp(c.cell), Math.max(1, shapeSize(c.shape)), state.grid.activeCount)) return false;
    }
    return true;
  }

  mergeConflict(_state: State, A: Comp, B: Comp): boolean {
    if (_state.proofCap === 2 && !_state.skipOwnerClosureOnce) {
      const lo = Math.max(A.lo, B.lo), hi = Math.min(A.hi, B.hi);
      const b = this.materialBounds(_state, [...A.cells, ...B.cells], lo, hi);
      if (b.eLo > b.eHi || b.pLo > b.pHi || b.eHi + b.pHi < lo || b.eLo + b.pLo > hi) return true;
    }
    if (A.cells.length === 1 && B.cells.length === 1 && !this.hasClue[A.cells[0]] && !this.hasClue[B.cells[0]]) return false;
    const bad = (holder: Comp, other: Comp) => {
      for (const cell of holder.cells) {
        if (!this.hasClue[cell]) continue;
        const list = this.byCell.get(cell);
        if (!list) continue;
        for (const e of list) {
          // A fixed layout may also satisfy a separate clue with the same pieces.
          if (holder === A) for (const b of other.cells) {
            if (!this.hasClue[b]) continue;
            for (const x of this.byCell.get(b)!) if (x.clue.material === e.clue.material &&
                (x.separate === e.separate ? x.sig !== e.sig : x.parts !== e.parts)) return true;
          }
          if (componentMaterial(holder.cells, this.etched, e.clue.material) + componentMaterial(other.cells, this.etched, e.clue.material) > e.size) {
            return true;
          }
        }
      }
      return false;
    };
    return bad(A, B) || bad(B, A);
  }

  propagate(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    for (const c of this.clues) {
      const entry = this.byCell.get(c.cell)!.find(x => x.clue === c)!;
      const comp = state.comp(c.cell);
      const wantEtched = c.material === 'etched' ? 1 : 0;
      const mc = this.matCells(comp.cells, c.material);
      if (mc.length > entry.size) return false;
      if (state.isClosed(comp)) {
        if (!this.matchesShape(g.w, mc, entry)) return false;
        continue;
      }
      if (mc.length === entry.size) {
        if (!this.matchesShape(g.w, mc, entry)) return false;
        for (const e of openEdges(state, comp)) {
          const nb = state.compOf[g.edgeA[e]] === comp.id ? g.edgeB[e] : g.edgeA[e];
          if (state.comp(nb).cells.some(x => this.etched[x] === wantEtched)) {
            out.push({ edge: e, value: WALL, technique: 'poly-affinity-full', tier: 1 });
          }
        }
        continue;
      }
      if (state.proofCap === 0) continue;
      if (!state.narrow(comp, Math.max(comp.lo, comp.cells.length + (entry.size - mc.length)), comp.hi)) return false;
      // Verify at least one valid placement of shape covers `mc` within reachable cells (exact mode only)
      if ((mc.length > 0 || entry.size <= 6) && !entry.separate) {
        const { cells: reach, dist } = !mc.length && entry.size <= 6
          ? reachableCells(this.conflicts, state, comp, -1, this.etched, wantEtched, 33)
          : reachableCells(this.conflicts, state, comp);
        const s = dlcScratchFor(g);
        if (++s.polyStamp >= 0x3fffffff) {
          s.polyReach.fill(0);
          s.polyStamp = 1;
        }
        const ps = s.polyStamp;
        const reachSet = s.polyReach;
        let reachMat = 0;
        for (let i = 0; i < reach.length; i++) {
          const rc = reach[i];
          if (this.etched[rc] === wantEtched) {
            reachSet[rc] = ps;
            reachMat++;
          }
        }
        if (reachMat < entry.size) return false;
        if (!mc.length) {
          if (reachMat > 32) continue;
          // Anchor each orientation by its first point. Ignore constraints that
          // can only remove placements, so common cells remain mandatory.
          let count = 0, nearest = Infinity;
          let common: number[] = [];
          scan: for (const a of reach) {
            if (reachSet[a] !== ps) continue;
            variants: for (const shape of entry.vars) {
              const dx = a % g.w - shape[0][0], dy = Math.floor(a / g.w) - shape[0][1];
              const cells: number[] = [];
              for (const [x, y] of shape) {
                const cell = (y + dy) * g.w + x + dx;
                if (x + dx < 0 || x + dx >= g.w || reachSet[cell] !== ps) continue variants;
                cells.push(cell);
              }
              if (++count > 64) break scan;
              for (const cell of cells) nearest = Math.min(nearest, dist[cell]);
              common = count === 1 ? cells : common.filter(cell => cells.includes(cell));
            }
          }
          if (!count) return false;
          if (count > 64) continue;
          let needed = Math.max(nearest, common.length);
          const exits = new Set<number>();
          for (const cell of common) {
            needed = Math.max(needed, dist[cell]);
            exits.add(s.firstExit[cell]);
          }
          if (!state.narrow(comp, comp.cells.length + needed, comp.hi)) return false;
          // Only a witness path's first exit can be indispensable.
          for (const edge of exits) {
            const alt = reachableCells(this.conflicts, state, comp, edge).cells;
            if (common.some(cell => !alt.includes(cell))) out.push({ edge, value: JOIN, technique: 'poly-affinity-place', tier: 2 });
          }
          continue;
        }
        if (!placeShape(state, comp, mc, comp.cells, reachSet, ps, entry.vars, 'poly-affinity-place', out, this.etched)) return false;
      } else if (mc.length > 0 && entry.separate) {
        const { cells: reach } = reachableCells(this.conflicts, state, comp);
        let reachMat = 0;
        for (const rc of reach) if (this.etched[rc] === wantEtched) reachMat++;
        if (reachMat < entry.size) return false;
      }
    }
    return true;
  }

  placementConflict(state: State, base: Comp, cells: readonly number[]): boolean {
    for (const cell of base.cells) {
      const list = this.byCell.get(cell);
      if (!list) continue;
      for (const e of list) {
        const mc = this.matCells(cells, e.clue.material);
        if (!this.matchesShape(state.grid.w, mc, e)) return true;
      }
    }
    return false;
  }

  check(grid: Grid, labels: Labels, regions: number[][]): boolean {
    for (const c of this.clues) {
      const entry = this.byCell.get(c.cell)!.find(x => x.clue === c)!;
      const mc = this.matCells(regions[labels[c.cell]], c.material);
      if (!this.matchesShape(grid.w, mc, entry)) return false;
    }
    return true;
  }
}

/** Translation-only key including each cell's etched bit (for Meticulous + Replicas). */
export function meticulousTranslationKey(w: number, cells: readonly number[], etched: Uint8Array): string {
  if (!cells.length) return '';
  let minX = Infinity, minY = Infinity;
  for (const c of cells) {
    const x = c % w, y = Math.floor(c / w);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
  }
  const pts: string[] = [];
  for (const c of cells) {
    const x = (c % w) - minX, y = Math.floor(c / w) - minY;
    pts.push(`${x},${y}:${etched[c] ? 1 : 0}`);
  }
  pts.sort();
  return pts.join(';');
}

/** 10. Etched Precision / Quota (DLC): every region has exactly `count` etched cells. */
export class EtchedPrecisionRule extends DlcReachRule implements Rule {
  glassMask() { return this.etched; }
  materialBounds(_state: State, cells: readonly number[], lo: number, hi: number) {
    return glassBounds(this.count, this.count, 0, hi);
  }

  readonly kind = 'etchedPrecision';
  private count: number;
  private etched: Uint8Array;

  private readonly balances: readonly BalanceClue[];

  private readonly numbers: readonly AreaNumberClue[];
  constructor(clues: readonly EtchedPrecisionClue[], etched: Uint8Array, balances: readonly BalanceClue[] = [],
    numbers: readonly AreaNumberClue[] = []) {
    super();
    this.count = clues[0].count;
    this.etched = etched;
    this.balances = balances;
    this.numbers = numbers;
  }

  regionSizes(): RegionSizes {
    return this.count >= 1 ? { lo: this.count } : {};
  }

  init(state: State, out: Deduction[] = []): boolean {
    if (this.count < 1) return true;
    // With exactly q etched cells, the three moons imply area = 2q,
    // area < 2q, or area > 2q respectively.
    const tie = 2 * this.count;
    for (const c of this.balances) {
      const lo = c.lean === 'etched' ? this.count : c.lean === 'equal' ? tie : tie + 1;
      const hi = c.lean === 'pristine' ? state.grid.activeCount : c.lean === 'equal' ? tie : tie - 1;
      if (!state.narrow(state.comp(c.cell), lo, hi)) return false;
    }
    let total = 0;
    for (const comp of state.comps.values()) {
      total += componentMaterial(comp.cells, this.etched, 'etched');
      if (!state.narrow(comp, Math.max(comp.lo, this.count), comp.hi)) return false;
    }
    if (total === 0 || total % this.count) return false;
    if (!this.numbers.length) return true;
    const sizes = new Set(this.numbers.map(c => c.value));
    const spare = total / this.count - sizes.size;
    if (spare < 0) return false;
    const remaining = state.grid.activeCount - [...sizes].reduce((sum, n) => sum + n, 0);
    if (remaining < spare * this.count) return false;
    // Distinct numbers cannot share. If the spare regions have exactly
    // the quota's area, each must consist entirely of etched cells.
    if (spare && sizes.size === this.numbers.length && remaining === spare * this.count) {
      const g = state.grid, seen = new Set(this.numbers.map(c => c.cell));
      // init() collects marks before the engine applies them. Include
      // the fixed walls already emitted by the earlier rules.
      const blocked = new Set(out.filter(d => d.value === WALL).map(d => d.edge));
      const wall = (edge: number) => state.edge[edge] === WALL || blocked.has(edge);
      const islands: number[][] = [];
      let capacity = 0;
      for (let c = 0; c < g.cells; c++) {
        if (seen.has(c) || !g.active[c] || !this.etched[c]) continue;
        const island = [c];
        seen.add(c);
        for (const a of island) for (let j = 0; j < g.adj[a].length; j++) {
          const b = g.adj[a][j];
          if (seen.has(b) || !this.etched[b] || wall(g.adjEdge[a][j])) continue;
          seen.add(b);
          island.push(b);
        }
        capacity += Math.floor(island.length / this.count);
        if (island.length === this.count) islands.push(island);
      }
      if (capacity < spare) return false;
      if (capacity === spare) for (const island of islands) {
        const members = new Set(island);
        for (const c of island) for (let j = 0; j < g.adj[c].length; j++) {
          const b = g.adj[c][j];
          if (members.has(b) && c > b) continue;
          if (wall(g.adjEdge[c][j])) {
            if (members.has(b)) return false;
            continue;
          }
          out.push({ edge: g.adjEdge[c][j], value: members.has(b) ? JOIN : WALL,
            technique: 'quota-island', tier: 3 });
        }
      }
    }
    return true;
  }

  mergeConflict(_state: State, A: Comp, B: Comp): boolean {
    return componentMaterial(A.cells, this.etched, 'etched') + componentMaterial(B.cells, this.etched, 'etched') > this.count;
  }

  propagate(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    const q = this.count;
    if (state.proofCap !== 0 && q > 0 && !materialPockets(state, this.etched, out, 'etched-quota-reach', (parts, n, e, whole) => {
      if (state.proofCap === 2 && !state.skipOwnerClosureOnce && n > e / q * Math.max(...parts.map(p => p.hi))) return false;
      if (!e || e % q) return false;
      if (!whole || e !== q) return true;
      const ids = new Set(parts.map(c => c.id));
      for (const part of parts) {
        for (const other of parts) if (other.id < part.id && hasConflict(state, part, other, this.conflicts)) return false;
        for (const c of part.cells) for (const edge of g.adjEdge[c]) {
          if (g.edgeA[edge] !== c || !ids.has(state.compOf[g.edgeB[edge]])) continue;
          if (state.edge[edge] === WALL) return false;
          if (!state.edge[edge]) out.push({ edge, value: JOIN, technique: 'etched-quota-reach', tier: 2 });
        }
      }
      return true;
    })) return false;

    for (const comp of state.comps.values()) {
      const ec = componentMaterial(comp.cells, this.etched, 'etched');
      if (ec > this.count) return false;
      if (state.isClosed(comp)) {
        if (ec !== this.count) return false;
        continue;
      }
      if (ec === this.count) {
        for (const e of openEdges(state, comp)) {
          const nb = state.compOf[g.edgeA[e]] === comp.id ? g.edgeB[e] : g.edgeA[e];
          if (state.comp(nb).cells.some((x) => this.etched[x] === 1)) {
            out.push({ edge: e, value: WALL, technique: 'etched-quota-full', tier: 1 });
          }
        }
        continue;
      }
      if (state.proofCap === 0) continue;
      if (this.count === 1 && ec === 0 && twoDirectExits(this.conflicts, state, comp, this.etched, 1)) {
        if (!state.narrow(comp, comp.cells.length + 1, comp.hi)) return false;
        continue;
      }
      const { cells: reach } = reachableCells(this.conflicts, state, comp, -1, this.etched, 1, this.count - ec + 1);
      const maxE = countMaterial(reach, this.etched, 'etched');
      if (maxE < this.count) return false;
      if (!state.narrow(comp, Math.max(comp.lo, comp.cells.length + (this.count - ec)), comp.hi)) return false;
      if (maxE === this.count) {
        forceMaterialExits(this.conflicts, state, comp, this.etched, 'etched', this.count, 'etched-quota-reach', out);
      }
    }
    return true;
  }

  placementConflict(_state: State, _base: Comp, cells: readonly number[]): boolean {
    const ec = countMaterial(cells, this.etched, 'etched');
    return ec !== this.count;
  }

  check(_grid: Grid, _labels: Labels, regions: number[][]): boolean {
    return regions.every((reg) => {
      const ec = countMaterial(reg, this.etched, 'etched');
      return ec === this.count;
    });
  }
}

/** Canonical key under all 8 symmetries (rotations + reflections), preserving each cell's etched bit. */
export function meticulousFreeKey(w: number, cells: readonly number[], etched: Uint8Array): string {
  const pts = cells.map((c) => [c % w, Math.floor(c / w), etched[c] ? 1 : 0] as const);
  let best = '';
  for (let rot = 0; rot < 4; rot++) {
    for (let flip = 0; flip < 2; flip++) {
      let minX = Infinity, minY = Infinity;
      const t = pts.map(([x, y, e]) => {
        let tx = flip ? -x : x;
        let ty = y;
        for (let r = 0; r < rot; r++) {
          const nx = -ty;
          ty = tx;
          tx = nx;
        }
        if (tx < minX) minX = tx;
        if (ty < minY) minY = ty;
        return [tx, ty, e] as const;
      });
      const norm = t
        .map(([x, y, e]) => [x - minX, y - minY, e] as const)
        .sort((a, b) => a[1] - b[1] || a[0] - b[0]);
      const key = norm.map(([x, y, e]) => `${x},${y}:${e}`).join(';');
      if (!best || key < best) best = key;
    }
  }
  return best;
}

export interface MeticulousOptions {
  sizeSeparation?: boolean;
  mismatch?: boolean;
  match?: boolean;
  mingle?: boolean;
  gemini?: readonly GeminiClue[];
  delta?: readonly DeltaClue[];
}

/** 10b. Material Range (DLC): every region has min ≤ count(material) ≤ max. */
export class MaterialRangeRule extends DlcReachRule implements Rule {
  glassMask() { return this.etched; }
  materialBounds(_state: State, cells: readonly number[], lo: number, hi: number) {
    return this.want ? glassBounds(this.min, this.max, 0, hi) : glassBounds(0, hi, this.min, this.max);
  }

  readonly kind: 'etchedRange' | 'pristineRange';
  private material: GlassMaterial;
  private want: 0 | 1;
  readonly min: number;
  readonly max: number;
  private etched: Uint8Array;

  constructor(
    kind: 'etchedRange' | 'pristineRange',
    clues: readonly (EtchedRangeClue | PristineRangeClue)[],
    etched: Uint8Array,
    grid: Grid,
  ) {
    super();
    this.kind = kind;
    this.material = kind === 'etchedRange' ? 'etched' : 'pristine';
    this.want = this.material === 'etched' ? 1 : 0;
    this.etched = etched;
    let lo = 0;
    let hi = grid.activeCount;
    for (const c of clues) {
      if (c.min !== undefined && c.min > lo) lo = c.min;
      if (c.max !== undefined && c.max < hi) hi = c.max;
    }
    this.min = lo;
    this.max = hi;
  }

  regionSizes(): RegionSizes {
    return this.min >= 1 ? { lo: this.min } : {};
  }

  init(state: State): boolean {
    if (this.min > this.max) return false;
    if (this.min < 1) return true;
    let total = 0;
    for (const comp of state.comps.values()) {
      total += componentMaterial(comp.cells, this.etched, this.material);
      if (!state.narrow(comp, Math.max(comp.lo, this.min), comp.hi)) return false;
    }
    return total >= this.min;
  }

  mergeConflict(_state: State, A: Comp, B: Comp): boolean {
    return componentMaterial(A.cells, this.etched, this.material) + componentMaterial(B.cells, this.etched, this.material) > this.max;
  }

  propagate(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    if (state.proofCap === 2 && !state.skipOwnerClosureOnce && !materialPockets(state, this.etched, out,
      'material-budget', (parts, n, e) => {
        const m = this.want ? e : n - e;
        const lower = Math.ceil(n / Math.max(...parts.map(p => p.hi)));
        const upper = Math.floor(n / Math.min(...parts.map(p => p.lo)));
        return Math.max(lower, this.max ? Math.ceil(m / this.max) : m ? Infinity : 0) <=
          Math.min(upper, this.min ? Math.floor(m / this.min) : Infinity);
      })) return false;
    for (const comp of state.comps.values()) {
      const mc = componentMaterial(comp.cells, this.etched, this.material);
      if (mc > this.max) return false;
      if (state.isClosed(comp)) {
        if (mc < this.min) return false;
        continue;
      }
      if (mc === this.max) {
        for (const e of openEdges(state, comp)) {
          const nb = state.compOf[g.edgeA[e]] === comp.id ? g.edgeB[e] : g.edgeA[e];
          if (state.comp(nb).cells.some((x) => this.etched[x] === this.want)) {
            out.push({ edge: e, value: WALL, technique: 'etched-quota-full', tier: 1 });
          }
        }
        if (mc >= this.min) continue;
      }
      if (mc < this.min) {
        if (state.proofCap === 0) continue;
        if (this.min === 1 && mc === 0 && twoDirectExits(this.conflicts, state, comp, this.etched, this.material === 'etched' ? 1 : 0)) {
          if (!state.narrow(comp, comp.cells.length + 1, comp.hi)) return false;
          continue;
        }
        const { cells: reach } = reachableCells(this.conflicts, state, comp, -1, this.etched, this.want, this.min - mc + 1);
        const maxM = countMaterial(reach, this.etched, this.material);
        if (maxM < this.min) return false;
        if (!state.narrow(comp, Math.max(comp.lo, comp.cells.length + (this.min - mc)), comp.hi)) return false;
        if (maxM === this.min) {
          forceMaterialExits(this.conflicts, state, comp, this.etched, this.material, this.min, 'etched-quota-reach', out);
        }
      }
    }
    return true;
  }

  placementConflict(_state: State, _base: Comp, cells: readonly number[]): boolean {
    const mc = countMaterial(cells, this.etched, this.material);
    return mc < this.min || mc > this.max;
  }

  check(_grid: Grid, _labels: Labels, regions: number[][]): boolean {
    return regions.every((reg) => {
      const mc = countMaterial(reg, this.etched, this.material);
      return mc >= this.min && mc <= this.max;
    });
  }
}

/** 11. Meticulous (DLC): shape equality also requires matching etched cells.
 *  Checks any replica / match / mismatch / mingle / gemini / delta clues present. */
export class MeticulousRule extends DlcReachRule implements Rule {
  readonly kind = 'meticulous';
  private etched: Uint8Array;
  override setConflictRules(rules: readonly Rule[]): void {
    super.setConflictRules(rules);
    this.hooks = rules.filter(r => r.placementConflict);
    this.replicas?.setConflictRules(rules);
  }

  private hooks: readonly Rule[] = [this];
  private edgesAtCell = new Map<number, { partner: number; same: boolean }[]>();
  private replicas: ReplicasRule | null;
  private mismatch: boolean;
  // State.merge replaces the cell array, including on copy-on-write branches.
  private etchedCounts = new WeakMap<readonly number[], number>();
  private freeKeys = new WeakMap<readonly number[], string>();
  private match: boolean;
  private mingle: boolean;
  private gemini: readonly GeminiClue[];
  private delta: readonly DeltaClue[];

  constructor(
    etched: Uint8Array,
    replicas: readonly ReplicasClue[],
    opts: MeticulousOptions = {},
  ) {
    super();
    this.etched = etched;
    this.replicas = replicas.length ? new ReplicasRule(replicas, etched, opts.mingle || opts.sizeSeparation) : null;
    this.mismatch = !!opts.mismatch;
    this.match = !!opts.match;
    this.mingle = !!opts.mingle;
    this.gemini = opts.gemini ?? [];
    this.delta = opts.delta ?? [];
    for (const { edge: { a, b }, type } of [...this.gemini, ...this.delta]) {
      for (const [c, partner] of [[a, b], [b, a]]) {
        const list = this.edgesAtCell.get(c) ?? [];
        list.push({ partner, same: type === 'gemini' });
        this.edgesAtCell.set(c, list);
      }
    }
  }

  get localPlacement(): boolean {
    return !this.edgesAtCell.size && !this.match;
  }

  // Closure depends only on edge writes. Keep IDs, since narrowing can
  // replace a component without touching its edges.
  private closedOwner = -1;
  private closedUnknown = -1;
  private closedIds: number[] = [];

  private closed(state: State): number[] {
    if (this.closedOwner !== state.ownerId || this.closedUnknown !== state.unknownCount) {
      this.closedOwner = state.ownerId;
      this.closedUnknown = state.unknownCount;
      this.closedIds = state.compIds.filter(id => state.isClosed(state.compById[id]!));
    }
    return this.closedIds;
  }

  private totalEtched = 0;

  isMatch(): boolean { return this.match; }

  private exceeds(size: number, etched: number, hi: number, total: number): boolean {
    return etched * total > hi * this.totalEtched ||
      (size - etched) * total > hi * (total - this.totalEtched);
  }

  private matchBounds(state: State, out: Deduction[]): boolean {
    const g = state.grid, total = g.activeCount;
    const gcd = (a: number, b: number) => {
      while (b) [a, b] = [b, a % b];
      return a;
    };
    let area = total, etched = this.totalEtched, pristine = total - etched;
    let lo = 1, hi = total, allowed = -1n;
    const seen = new Uint8Array(g.cells);
    const q: number[] = [];
    for (const c of state.comps.values()) {
      lo = Math.max(lo, c.lo, c.cells.length);
      hi = Math.min(hi, c.hi);
      if (c.areaMask !== undefined) allowed &= c.areaMask;
      const start = c.cells[0];
      if (seen[start]) continue;
      seen[start] = 1;
      q.length = 0;
      q.push(start);
      let n = 0;
      for (let i = 0; i < q.length; i++) {
        const a = q[i];
        n += this.etched[a];
        for (let j = 0; j < g.adj[a].length; j++) {
          const b = g.adj[a][j];
          if (seen[b] || state.edge[g.adjEdge[a][j]] === WALL) continue;
          seen[b] = 1;
          q.push(b);
        }
      }
      area = gcd(area, q.length);
      etched = gcd(etched, n);
      pristine = gcd(pristine, q.length - n);
    }
    let min = Infinity, max = 0, mask = 0n;
    for (let a = lo; a <= hi; a++) {
      if (area % a || !(allowed & (1n << BigInt(a)))) continue;
      const e = a * this.totalEtched / total, p = a - e;
      if (!Number.isInteger(e) || (e && etched % e) || (p && pristine % p)) continue;
      min = Math.min(min, a);
      max = a;
      if (a <= 64) mask |= 1n << BigInt(a);
    }
    if (!max) return false;
    for (const c of state.comps.values()) {
      if (this.exceeds(c.cells.length, componentMaterial(c.cells, this.etched, 'etched'), max, total) ||
          !state.narrow(c, min, max) || (max <= 64 && !state.restrictAreas(c, mask))) return false;
    }
    for (let edge = 0; edge < g.edges; edge++) {
      if (state.edge[edge]) continue;
      const a = state.comp(g.edgeA[edge]), b = state.comp(g.edgeB[edge]);
      if (this.mergeConflict(state, a, b)) out.push({ edge, value: WALL, technique: 'merge-conflict', tier: 2 });
    }
    return true;
  }

  mergeConflict(state: State, A: Comp, B: Comp): boolean {
    if (this.match && this.exceeds(A.cells.length + B.cells.length,
        componentMaterial(A.cells, this.etched, 'etched') + componentMaterial(B.cells, this.etched, 'etched'),
        Math.min(A.hi, B.hi), state.grid.activeCount)) return true;
    return this.replicas?.mergeConflict(state, A, B) ?? false;
  }

  init(state: State, out: Deduction[]): boolean {
    if (this.match) {
      this.totalEtched = 0;
      for (const c of state.comps.values()) this.totalEtched += componentMaterial(c.cells, this.etched, 'etched');
    }
    if (this.replicas && !this.replicas.init(state, out)) return false;
    const g = state.grid;
    for (const c of this.gemini) {
      const idx = g.adj[c.edge.a].indexOf(c.edge.b);
      if (idx >= 0) out.push({ edge: g.adjEdge[c.edge.a][idx], value: WALL, technique: 'marker-wall', tier: 1 });
    }
    for (const c of this.delta) {
      const idx = g.adj[c.edge.a].indexOf(c.edge.b);
      if (idx >= 0) out.push({ edge: g.adjEdge[c.edge.a][idx], value: WALL, technique: 'marker-wall', tier: 1 });
    }
    return true;
  }

  placementConflict(state: State, base: Comp, cells: readonly number[], inside: Int32Array, stamp: number,
    knownKey?: ShapeKey, existing?: Placement): boolean {
    if (this.replicas?.placementConflict(state, base, cells, inside, stamp, knownKey, existing)) return true;
    const g = state.grid;
    let key: string | undefined, ec: number | undefined;
    const etched = () => ec ??= countMaterial(cells, this.etched, 'etched');
    const equal = (other: Comp) => {
      if (cells.length !== other.cells.length) return false;
      let count = this.etchedCounts.get(other.cells);
      if (count === undefined) {
        count = componentMaterial(other.cells, this.etched, 'etched');
        this.etchedCounts.set(other.cells, count);
      }
      if (etched() !== count) return false;
      let k = this.freeKeys.get(other.cells);
      if (k === undefined) {
        k = meticulousFreeKey(g.w, other.cells, this.etched);
        this.freeKeys.set(other.cells, k);
      }
      return (key ??= meticulousFreeKey(g.w, cells, this.etched)) === k;
    };
    if (this.match && etched() * g.activeCount !== cells.length * this.totalEtched) return true;
    if (this.mismatch || this.match || this.mingle) for (const id of this.closed(state)) {
      const other = state.compById[id]!;
      if (other.id === base.id || inside[other.cells[0]] === stamp) continue;
      if (cells.length !== other.cells.length) {
        if (this.match) return true;
        continue;
      }
      if (equal(other)) {
        if (this.mismatch || (this.mingle && other.cells.some(c => g.adj[c].some(d => inside[d] === stamp)))) return true;
      } else if (this.match) return true;
    }
    if (this.edgesAtCell.size) for (const c of cells) for (const { partner, same } of this.edgesAtCell.get(c) ?? []) {
      if (inside[partner] === stamp) return true;
      const other = state.comp(partner);
      if (state.isClosed(other)) {
        if (equal(other) !== same) return true;
      } else if (same) {
        const n = componentMaterial(other.cells, this.etched, 'etched');
        if (cells.length < other.lo || cells.length > other.hi || etched() < n ||
            cells.length - etched() < other.cells.length - n) return true;
      }
    }
    return false;
  }

  etchedMask(): Uint8Array { return this.etched; }

  private pairMarks(state: State, a: number, b: number, out: Deduction[]): boolean {
    const g = state.grid;
    if (g.activeCount > 64) return true;
    // A forced bridge at a marker pins the image of another cell, often
    // making even a large area range cheap to enumerate.
    const bridged = g.extraEdges?.some(([x, y]) => x === a || x === b || y === a || y === b);
    if (!bridged && Math.min(state.comp(a).hi, state.comp(b).hi) > 6) return true;
    const pairs = pairedOutlines(state, a, b, Math.min(state.deadlineMs ?? Infinity, Date.now() + (bridged ? 100 : 10)), this.etched);
    if (!pairs) return true;
    const inside = new Int32Array(g.cells);
    let stamp = 0, common: Uint8Array | undefined;
    for (const pair of pairs) {
      const marks = new Uint8Array(g.edges);
      if (!pair.every((cells, i) => {
        stamp++;
        for (const c of cells) inside[c] = stamp;
        if (this.hooks.some(r => r.placementConflict!(state, state.comp(i ? b : a), cells, inside, stamp))) return false;
        for (const c of cells) for (let j = 0; j < g.adj[c].length; j++)
          marks[g.adjEdge[c][j]] = inside[g.adj[c][j]] === stamp ? JOIN : WALL;
        return true;
      })) continue;
      if (!common) common = marks;
      else for (let e = 0; e < g.edges; e++) if (common[e] !== marks[e]) common[e] = UNKNOWN;
    }
    if (!common) return false;
    for (let edge = 0; edge < g.edges; edge++) if (common[edge] && !state.edge[edge])
      out.push({ edge, value: common[edge] as 1 | 2, technique: 'region-cases', tier: 6, cases: pairs.length });
    return true;
  }

  propagate(state: State, out: Deduction[], failure?: { cell?: number }, small = false): boolean {
    if (!this.replicas && !this.mismatch && !this.match && !this.mingle && !this.gemini.length && !this.delta.length) return true;
    const g = state.grid;

    if (this.match && !this.matchBounds(state, out)) return false;
    if (this.replicas && !this.replicas.propagate(state, out, failure, small)) return false;

    if (this.mismatch || this.match || this.mingle || this.gemini.length || this.delta.length) {
      const getFreeKey = (comp: { id: number; cells: number[] }): string => {
        let k = this.freeKeys.get(comp.cells);
        if (k === undefined) {
          k = meticulousFreeKey(g.w, comp.cells, this.etched);
          this.freeKeys.set(comp.cells, k);
        }
        return k;
      };

      for (const c of this.gemini) {
        let ca = state.comp(c.edge.a), cb = state.comp(c.edge.b);
        if (ca.id === cb.id) return false;
        const lo = Math.max(ca.lo, cb.lo);
        const hi = Math.min(ca.hi, cb.hi, Math.floor(g.activeCount / 2));
        if (!state.narrow(ca, lo, hi) || !state.narrow(cb, lo, hi)) return false;
        ca = state.comp(c.edge.a);
        cb = state.comp(c.edge.b);
        if (state.proofCap === 2 && !state.skipOwnerClosureOnce) {
          const mask = (ca.areaMask ?? -1n) & (cb.areaMask ?? -1n);
          if (mask !== -1n && (!state.restrictAreas(ca,mask) || !state.restrictAreas(cb,mask))) return false;
          if (ca.shapes && !state.restrictShapes(cb,ca.shapes) || cb.shapes && !state.restrictShapes(ca,cb.shapes)) return false;
          const e = Math.max(componentMaterial(ca.cells,this.etched,'etched'),componentMaterial(cb.cells,this.etched,'etched'));
          const p = Math.max(componentMaterial(ca.cells,this.etched,'pristine'),componentMaterial(cb.cells,this.etched,'pristine'));
          if (!state.narrow(ca,e+p,hi) || !state.narrow(cb,e+p,hi)) return false;
          ca = state.comp(c.edge.a); cb = state.comp(c.edge.b);
        }
        if (state.proofCap === undefined && (!state.isClosed(ca) || !state.isClosed(cb)) && !this.pairMarks(state, c.edge.a, c.edge.b, out)) return false;
        if (state.isClosed(ca) && state.isClosed(cb)) {
          if (getFreeKey(ca) !== getFreeKey(cb)) return false;
        } else if (state.isClosed(ca)) {
          const ec = componentMaterial(ca.cells, this.etched, 'etched');
          if (componentMaterial(cb.cells, this.etched, 'etched') > ec) return false;
          if (!state.narrow(cb, ca.cells.length, ca.cells.length)) return false;
          cb = state.comp(c.edge.b);
          if (cb.cells.length === ca.cells.length && getFreeKey(cb) !== getFreeKey(ca)) return false;
        } else if (state.isClosed(cb)) {
          const ec = componentMaterial(cb.cells, this.etched, 'etched');
          if (componentMaterial(ca.cells, this.etched, 'etched') > ec) return false;
          if (!state.narrow(ca, cb.cells.length, cb.cells.length)) return false;
          ca = state.comp(c.edge.a);
          if (ca.cells.length === cb.cells.length && getFreeKey(ca) !== getFreeKey(cb)) return false;
        }
      }
      for (const c of this.delta) {
        const ca = state.comp(c.edge.a), cb = state.comp(c.edge.b);
        if (ca.id === cb.id) return false;
        if (state.isClosed(ca) && state.isClosed(cb)) {
          if (getFreeKey(ca) === getFreeKey(cb)) return false;
        }
      }

      const seen = this.mismatch ? new Set<string>() : null;
      let matchKey: string | null = null;
      const closedComps = this.mingle ? new Set<number>() : undefined;

      if (this.mismatch || this.match || this.mingle) {
        for (const id of state.compIds) {
          const comp = state.compById[id]!;
          if (!state.isClosed(comp)) continue;
          closedComps?.add(id);
          const k = getFreeKey(comp);
          if (seen) {
            if (seen.has(k)) return false;
            seen.add(k);
          }
          if (this.match) {
            if (matchKey === null) matchKey = k;
            else if (matchKey !== k) return false;
          }
        }
      }

      if (seen && state.proofCap === 2 && !state.skipOwnerClosureOnce && !g.extraEdges?.length) {
        const n = state.compById[state.compIds[0]]?.lo;
        if (n && n <= 4 && state.compIds.every(i => state.compById[i]!.lo === n && state.compById[i]!.hi === n)) {
          const keys = new Set<string>();
          for (const shape of allPolyominoes(n)) {
            const cells = parseKey(shape).map(([x,y]) => y*8+x);
            for (let bits=0; bits<1<<n; bits++) {
              const mask = new Uint8Array(64);
              cells.forEach((c,j) => mask[c] = bits >> j & 1);
              keys.add(meticulousFreeKey(8,cells,mask));
            }
          }
          for (const key of seen) keys.delete(key);
          const need = g.activeCount/n-seen.size;
          if (need > keys.size) return false;
          if (need === keys.size && need) {
            const holders = new Map<string, Map<string,number[]>>();
            let complete = true;
            for (const i of state.compIds) {
              const u = state.compById[i]!;
              if (state.isClosed(u)) continue;
              const options = completeRegions(state,[...this.hooks],i,state.deadlineMs ?? Infinity,256,2000);
              if (!options) { complete = false; break; }
              const shapes = new Set<ShapeKey>();
              for (const cells of options) {
                const key = meticulousFreeKey(g.w,cells,this.etched);
                if (!keys.has(key)) continue;
                shapes.add(regionKey(g.w,cells));
                if (!holders.has(key)) holders.set(key,new Map());
                holders.get(key)!.set([...cells].sort((a,b)=>a-b).join(),cells);
              }
              if (!state.restrictShapes(u,shapes)) return false;
            }
            if (complete) {
              if (holders.size < need) return false;
              for (const list of holders.values()) if (list.size === 1) {
                const cells = list.values().next().value!;
                for (const c of cells) for (let j=0;j<g.adj[c].length;j++) {
                  const edge = g.adjEdge[c][j];
                  if (!state.edge[edge]) out.push({edge,value:cells.includes(g.adj[c][j]) ? JOIN : WALL,
                    technique:'mismatch-census', tier:3, count:need});
                }
              }
            }
          }
        }
      }
      if (seen?.size) {
        for (const id of state.compIds) {
          const comp = state.compById[id]!;
          const room = comp.hi - comp.cells.length;
          if (room > 1 || state.isClosed(comp)) continue;
          if (!room) {
            if (seen.has(getFreeKey(comp))) return false;
            continue;
          }
          for (const edge of openEdges(state, comp)) {
            const nb = state.compOf[g.edgeA[edge]] === id ? g.edgeB[edge] : g.edgeA[edge];
            if (state.comp(nb).cells.length !== 1) continue;
            if (seen.has(meticulousFreeKey(g.w, [...comp.cells, nb], this.etched))) {
              out.push({ edge, value: WALL, technique: 'meticulous-duplicate', tier: 2 });
            }
          }
        }
      }

      if (closedComps) {
        for (let e = 0; e < g.edges; e++) {
          if (state.edge[e] !== WALL) continue;
          const ca = state.comp(g.edgeA[e]);
          const cb = state.comp(g.edgeB[e]);
          if (ca.id === cb.id) continue;
          if (!closedComps.has(ca.id) || !closedComps.has(cb.id)) continue;
          if (getFreeKey(ca) === getFreeKey(cb)) return false;
        }
      }
    }

    return true;
  }

  check(grid: Grid, labels: Labels, regions: number[][]): boolean {
    if (!this.replicas && !this.mismatch && !this.match && !this.mingle && !this.gemini.length && !this.delta.length) return true;

    if (this.replicas && !this.replicas.check(grid, labels, regions)) return false;

    if (this.mismatch || this.match || this.mingle || this.gemini.length || this.delta.length) {
      const keys = regions.map((cells) => meticulousFreeKey(grid.w, cells, this.etched));
      for (const c of this.gemini) {
        const la = labels[c.edge.a], lb = labels[c.edge.b];
        if (la === lb || keys[la] !== keys[lb]) return false;
      }
      for (const c of this.delta) {
        const la = labels[c.edge.a], lb = labels[c.edge.b];
        if (la === lb || keys[la] === keys[lb]) return false;
      }
      if (this.mismatch) {
        const seen = new Set<string>();
        for (const k of keys) {
          if (seen.has(k)) return false;
          seen.add(k);
        }
      }
      if (this.match) {
        for (let i = 1; i < keys.length; i++) {
          if (keys[i] !== keys[0]) return false;
        }
      }
      if (this.mingle) {
        for (let e = 0; e < grid.edges; e++) {
          const la = labels[grid.edgeA[e]];
          const lb = labels[grid.edgeB[e]];
          if (la !== lb && keys[la] === keys[lb]) return false;
        }
      }
    }

    return true;
  }
}

/** Solid glass channels also occur independently of crossbridge clues. */
export class ForcedBridgesRule implements Rule {
  readonly kind = 'forcedBridges';

  init(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    for (const [a, b] of g.extraEdges ?? []) {
      out.push({ edge: edgeBetween(g, a, b), value: JOIN, technique: 'bridge-join', tier: 1 });
    }
    return true;
  }

  propagate(state: State): boolean {
    const g = state.grid;
    return g.extraEdges?.every(([a, b]) => state.edge[edgeBetween(g, a, b)] !== WALL) ?? true;
  }

  check(grid: Grid, labels: Labels): boolean {
    return grid.extraEdges?.every(([a, b]) => labels[a] === labels[b]) ?? true;
  }
}

/** 12. Crossbridge (DLC): connects diagonally opposite cells across vertex (x, y)
 *  without merging crossing paths through the corner. */
export class CrossbridgeRule implements Rule {
  readonly kind = 'crossbridge';
  private clues: readonly CrossbridgeClue[];

  private excluded?: number[][];

  constructor(clues: readonly CrossbridgeClue[], grid?: Grid) {
    this.clues = clues;
    if (grid) this.excluded = this.index(grid);
  }

  private index(grid: Grid): number[][] {
    const excluded: number[][] = [];
    for (const clue of this.clues) {
      const cells = this.bridgeCells(grid, clue);
      if (!cells) continue;
      const [a, b, x, y] = cells;
      for (const c of [a, b]) (excluded[c] ??= []).push(x, y);
      for (const c of [x, y]) (excluded[c] ??= []).push(a, b);
    }
    return excluded;
  }

  private bridgeCells(grid: Grid, c: CrossbridgeClue): [number, number, number, number] | null {
    const q = vertexCells(grid, c.x, c.y);
    if (q.some((x) => x < 0)) return null;
    // q = [TL, TR, BL, BR]
    return c.pair === 'main' ? [q[0], q[3], q[1], q[2]] : [q[1], q[2], q[0], q[3]];
  }

  init(): boolean {
    return true;
  }

  mergeConflict(state: State, A: Comp, B: Comp): boolean {
    const excluded = this.excluded ??= this.index(state.grid);
    if (A.cells.length > B.cells.length) [A, B] = [B, A];
    for (const cell of A.cells) {
      const list = excluded[cell];
      if (list) for (const other of list) if (state.compOf[other] === B.id) return true;
    }
    return false;
  }

  propagate(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    for (const c of this.clues) {
      const cells = this.bridgeCells(g, c);
      if (!cells) return false;
      const [b1, b2, x1, x2] = cells;
      const cb1 = state.comp(b1), cb2 = state.comp(b2);
      const cx1 = state.comp(x1), cx2 = state.comp(x2);
      if (cb1 === cx1 || cb1 === cx2 || cb2 === cx1 || cb2 === cx2) return false;
      for (const e of [
        g.adjEdge[b1][g.adj[b1].indexOf(x1)],
        g.adjEdge[b1][g.adj[b1].indexOf(x2)],
        g.adjEdge[b2][g.adj[b2].indexOf(x1)],
        g.adjEdge[b2][g.adj[b2].indexOf(x2)],
      ]) {
        if (e !== undefined && e >= 0 && state.edge[e] === UNKNOWN) {
          out.push({ edge: e, value: WALL, technique: 'crossbridge-split', tier: 1 });
        }
      }
    }
    return true;
  }

  check(grid: Grid, labels: Labels): boolean {
    for (const c of this.clues) {
      const cells = this.bridgeCells(grid, c);
      if (!cells) return false;
      const [b1, b2, x1, x2] = cells;
      if (labels[b1] === labels[x1] || labels[b1] === labels[x2] ||
          labels[b2] === labels[x1] || labels[b2] === labels[x2]) return false;
    }
    return true;
  }
}

/** Helper: propagate material-section Boxy constraint for either etched (1) or pristine (0). */
function propagateMaterialBoxy(rules: readonly Rule[], state: State, etched: Uint8Array, want: 0 | 1, out: Deduction[]): boolean {
  const g = state.grid;
  const hasExtra = !!(g.extraEdges?.length);
  for (const comp of state.comps.values()) {
    // In a purely orthogonal component of one or two cells, each
    // material section is already a singleton or a domino.
    if (!hasExtra && comp.cells.length <= 2) continue;
    const secs = componentSections(g, comp.cells, etched);
    if (state.isClosed(comp)) {
      for (let i = 0; i < secs.length; i++) {
        if (etched[secs[i][0]] === want && !isRectangle(g.w, secs[i])) return false;
      }
      continue;
    }
    for (let i = 0; i < secs.length; i++) {
      const sec = secs[i];
      if (etched[sec[0]] !== want) continue;
      if (isRectangle(g.w, sec)) continue;
      if (isSectionSealed(state, comp.id, sec, etched)) return false;
      if (hasExtra) continue;
      let x0 = Infinity, x1 = -1, y0 = Infinity, y1 = -1;
      for (let j = 0; j < sec.length; j++) {
        const c = sec[j];
        const x = c % g.w, y = (c - x) / g.w;
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const c = y * g.w + x;
          if (!g.active[c] || etched[c] !== want) return false;
          const oc = state.comp(c);
          if (oc.id !== comp.id && hasConflict(state, comp, oc, rules)) return false;
          const nbs = g.adj[c];
          const es = g.adjEdge[c];
          for (let j = 0; j < nbs.length; j++) {
            const o = nbs[j];
            const ox = o % g.w, oy = (o - ox) / g.w;
            if (ox < x0 || ox > x1 || oy < y0 || oy > y1 || o < c) continue;
            const e = es[j];
            const v = state.edge[e];
            if (v === WALL) return false;
            if (v === UNKNOWN) out.push({ edge: e, value: JOIN, technique: 'mat-boxy-fill', tier: 1 });
          }
        }
      }
    }
  }
  return true;
}

/** Helper: propagate material-section Non-Boxy constraint for either etched (1) or pristine (0). */
function propagateMaterialNonBoxy(state: State, etched: Uint8Array, want: 0 | 1, out: Deduction[]): boolean {
  const g = state.grid;
  for (const comp of state.comps.values()) {
    const secs = componentSections(g, comp.cells, etched);
    if (state.isClosed(comp)) {
      for (let i = 0; i < secs.length; i++) {
        if (etched[secs[i][0]] === want && isRectangle(g.w, secs[i])) return false;
      }
      continue;
    }
    for (let i = 0; i < secs.length; i++) {
      const sec = secs[i];
      if (etched[sec[0]] !== want || !isRectangle(g.w, sec)) continue;
      let exitEdge = -1;
      let exits = 0;
      for (let j = 0; j < sec.length; j++) {
        const a = sec[j];
        const nbs = g.adj[a];
        const es = g.adjEdge[a];
        for (let k = 0; k < nbs.length; k++) {
          const e = es[k];
          if (state.edge[e] === WALL) continue;
          const b = nbs[k];
          if (state.compOf[b] !== comp.id && etched[b] === want) {
            exits++;
            exitEdge = e;
            if (exits > 1) break;
          }
        }
        if (exits > 1) break;
      }
      if (exits === 0) return false;
      if (exits === 1 && state.edge[exitEdge] === UNKNOWN) {
        out.push({ edge: exitEdge, value: JOIN, technique: 'mat-nonboxy-exit', tier: 2 });
      }
    }
  }
  return true;
}

/** 13. Etched Boxy (DLC): every connected etched section must be a filled rectangle. */
export class EtchedBoxyRule extends DlcReachRule implements Rule {
  readonly kind = 'etchedBoxy';
  private etched: Uint8Array;

  constructor(etched: Uint8Array) {
    super();
    this.etched = etched;
  }

  init(): boolean {
    return true;
  }

  propagate(state: State, out: Deduction[]): boolean {
    return propagateMaterialBoxy(this.conflicts, state, this.etched, 1, out);
  }

  placementConflict(state: State, _base: Comp, cells: readonly number[]): boolean {
    for (const sec of materialSections(state.grid, cells, this.etched)) {
      if (this.etched[sec[0]] === 1 && !isRectangle(state.grid.w, sec)) return true;
    }
    return false;
  }

  check(grid: Grid, _labels: Labels, regions: number[][]): boolean {
    for (const reg of regions) {
      for (const sec of materialSections(grid, reg, this.etched)) {
        if (this.etched[sec[0]] === 1 && !isRectangle(grid.w, sec)) return false;
      }
    }
    return true;
  }
}

/** 14. Etched Non-Boxy (DLC): no connected etched section may be a rectangle. */
export class EtchedNonBoxyRule implements Rule {
  readonly kind = 'etchedNonBoxy';
  private etched: Uint8Array;

  constructor(etched: Uint8Array) {
    this.etched = etched;
  }

  init(): boolean {
    return true;
  }

  propagate(state: State, out: Deduction[]): boolean {
    return propagateMaterialNonBoxy(state, this.etched, 1, out);
  }

  placementConflict(state: State, _base: Comp, cells: readonly number[]): boolean {
    for (const sec of materialSections(state.grid, cells, this.etched)) {
      if (this.etched[sec[0]] === 1 && isRectangle(state.grid.w, sec)) return true;
    }
    return false;
  }

  check(grid: Grid, _labels: Labels, regions: number[][]): boolean {
    for (const reg of regions) {
      for (const sec of materialSections(grid, reg, this.etched)) {
        if (this.etched[sec[0]] === 1 && isRectangle(grid.w, sec)) return false;
      }
    }
    return true;
  }
}

/** 15. Pristine Boxy (DLC): every connected pristine section must be a filled rectangle. */
export class PristineBoxyRule extends DlcReachRule implements Rule {
  readonly kind = 'pristineBoxy';
  private etched: Uint8Array;

  constructor(etched: Uint8Array) {
    super();
    this.etched = etched;
  }

  init(): boolean {
    return true;
  }

  propagate(state: State, out: Deduction[]): boolean {
    return propagateMaterialBoxy(this.conflicts, state, this.etched, 0, out);
  }

  placementConflict(state: State, _base: Comp, cells: readonly number[]): boolean {
    for (const sec of materialSections(state.grid, cells, this.etched)) {
      if (this.etched[sec[0]] === 0 && !isRectangle(state.grid.w, sec)) return true;
    }
    return false;
  }

  check(grid: Grid, _labels: Labels, regions: number[][]): boolean {
    for (const reg of regions) {
      for (const sec of materialSections(grid, reg, this.etched)) {
        if (this.etched[sec[0]] === 0 && !isRectangle(grid.w, sec)) return false;
      }
    }
    return true;
  }
}

/** 16. Pristine Non-Boxy (DLC): no connected pristine section may be a rectangle. */
export class PristineNonBoxyRule implements Rule {
  readonly kind = 'pristineNonBoxy';
  private etched: Uint8Array;

  constructor(etched: Uint8Array) {
    this.etched = etched;
  }

  init(): boolean {
    return true;
  }

  propagate(state: State, out: Deduction[]): boolean {
    return propagateMaterialNonBoxy(state, this.etched, 0, out);
  }

  placementConflict(state: State, _base: Comp, cells: readonly number[]): boolean {
    for (const sec of materialSections(state.grid, cells, this.etched)) {
      if (this.etched[sec[0]] === 0 && isRectangle(state.grid.w, sec)) return true;
    }
    return false;
  }

  check(grid: Grid, _labels: Labels, regions: number[][]): boolean {
    for (const reg of regions) {
      for (const sec of materialSections(grid, reg, this.etched)) {
        if (this.etched[sec[0]] === 0 && isRectangle(grid.w, sec)) return false;
      }
    }
    return true;
  }
}

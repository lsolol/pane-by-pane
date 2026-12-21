import { isRectangle } from './boxy.ts';
import type { Grid } from '../grid.ts';
import { vertexCells } from '../grid.ts';
import { canonical, orientations, parseKey, regionKey, shapeSize, type Pt, type ShapeKey } from '../shape.ts';
import { JOIN, UNKNOWN, WALL, type Comp, type State } from '../state.ts';
import type {
  AnchorClue,
  AreaAffinityClue,
  BalanceClue,
  BalloonClue,
  CaliperAspect,
  CalipersClue,
  CrossbridgeClue,
  EtchedPrecisionClue,
  GlassMaterial,
  Labels,
  PolyominoAffinityClue,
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

/** Split a region into orthogonally connected sections of the same glass material. */
export function materialSections(grid: Grid, cells: readonly number[], etched: Uint8Array): number[][] {
  const inSet = new Uint8Array(grid.cells);
  for (const c of cells) inSet[c] = 1;
  const seen = new Uint8Array(grid.cells);
  const sections: number[][] = [];
  for (const start of cells) {
    if (seen[start]) continue;
    const mat = etched[start];
    const sec: number[] = [start];
    seen[start] = 1;
    for (let i = 0; i < sec.length; i++) {
      const a = sec[i];
      for (const b of grid.adj[a]) {
        if (!inSet[b] || seen[b] || etched[b] !== mat) continue;
        seen[b] = 1;
        sec.push(b);
      }
    }
    sections.push(sec);
  }
  return sections;
}

function countMaterial(cells: readonly number[], etched: Uint8Array, material: GlassMaterial): number {
  const want = material === 'etched' ? 1 : 0;
  let n = 0;
  for (const c of cells) if (etched[c] === want) n++;
  return n;
}

function reachableCells(state: State, comp: Comp, blockedEdge = -1): { cells: number[]; dist: Int32Array } {
  const g = state.grid;
  const dist = new Int32Array(g.cells).fill(-1);
  const q: number[] = [];
  for (const c of comp.cells) {
    dist[c] = 0;
    q.push(c);
  }
  const limit = comp.hi - comp.cells.length;
  for (let i = 0; i < q.length; i++) {
    const a = q[i];
    if (dist[a] >= limit) continue;
    for (let j = 0; j < g.adj[a].length; j++) {
      const e = g.adjEdge[a][j];
      if (e === blockedEdge || state.edge[e] === WALL) continue;
      const b = g.adj[a][j];
      if (dist[b] !== -1) continue;
      const ob = state.comp(b);
      if (ob !== comp && state.mergeConflict(comp, ob)) continue;
      dist[b] = dist[a] + 1;
      q.push(b);
    }
  }
  return { cells: q, dist };
}

/** 1. Replicas (DLC): same symbol = same shape & orientation; different symbols must differ. */
export class ReplicasRule implements Rule {
  readonly kind = 'replicas';
  private clues: readonly ReplicasClue[];
  private byCell = new Map<number, number>();
  private bySymbol = new Map<number, number[]>();

  constructor(clues: readonly ReplicasClue[]) {
    this.clues = clues;
    for (const c of clues) {
      this.byCell.set(c.cell, c.symbol);
      const list = this.bySymbol.get(c.symbol);
      if (list) list.push(c.cell);
      else this.bySymbol.set(c.symbol, [c.cell]);
    }
  }

  private symbolsOf(comp: Comp): Set<number> {
    const s = new Set<number>();
    for (const c of comp.cells) {
      const sym = this.byCell.get(c);
      if (sym !== undefined) s.add(sym);
    }
    return s;
  }

  init(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    for (let e = 0; e < g.edges; e++) {
      const sa = this.byCell.get(g.edgeA[e]);
      const sb = this.byCell.get(g.edgeB[e]);
      if (sa !== undefined && sb !== undefined && sa !== sb) {
        out.push({ edge: e, value: WALL, technique: 'replicas-diff', tier: 1 });
      }
    }
    return true;
  }

  mergeConflict(_state: State, A: Comp, B: Comp): boolean {
    const sa = this.symbolsOf(A);
    if (!sa.size) return false;
    const sb = this.symbolsOf(B);
    if (!sb.size) return false;
    for (const x of sa) {
      for (const y of sb) {
        if (x !== y) return true;
      }
    }
    return false;
  }

  propagate(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    const closedKey = new Map<number, string>();
    const closedSize = new Map<number, number>();
    const keyToSym = new Map<string, number>();

    for (const [sym, cells] of this.bySymbol) {
      for (const cell of cells) {
        const comp = state.comp(cell);
        if (!state.isClosed(comp)) continue;
        const key = translationKey(g.w, comp.cells);
        const prev = closedKey.get(sym);
        if (prev !== undefined && prev !== key) return false;
        const owner = keyToSym.get(key);
        if (owner !== undefined && owner !== sym) return false;
        closedKey.set(sym, key);
        closedSize.set(sym, comp.cells.length);
        keyToSym.set(key, sym);
      }
    }

    // Propagate exact size & shape-compatibility to open replicas sharing a closed symbol
    for (const [sym, cells] of this.bySymbol) {
      const sz = closedSize.get(sym);
      const key = closedKey.get(sym);
      if (sz === undefined || key === undefined) continue;
      for (const cell of cells) {
        const comp = state.comp(cell);
        if (state.isClosed(comp)) continue;
        if (!state.narrow(comp, sz, sz)) return false;
        if (comp.cells.length === sz) {
          if (translationKey(g.w, comp.cells) !== key) return false;
          for (const e of state.openEdges(comp)) {
            out.push({ edge: e, value: WALL, technique: 'replicas-match', tier: 2 });
          }
        }
      }
    }

    // Keep different replica symbols separated across unknown edges
    for (let e = 0; e < g.edges; e++) {
      if (state.edge[e] !== UNKNOWN) continue;
      const ca = state.comp(g.edgeA[e]), cb = state.comp(g.edgeB[e]);
      if (ca === cb) continue;
      if (this.mergeConflict(state, ca, cb)) {
        out.push({ edge: e, value: WALL, technique: 'replicas-diff', tier: 1 });
      }
    }
    return true;
  }

  placementConflict(state: State, base: Comp, cells: readonly number[], _inside: Int32Array, _stamp: number): boolean {
    const syms = this.symbolsOf(base);
    if (!syms.size) return false;
    const sym = syms.values().next().value!;
    const key = translationKey(state.grid.w, cells);
    for (const [otherSym, otherCells] of this.bySymbol) {
      for (const oc of otherCells) {
        const ocomp = state.comp(oc);
        if (ocomp === base || !state.isClosed(ocomp)) continue;
        const ok = translationKey(state.grid.w, ocomp.cells);
        if (otherSym === sym && ok !== key) return true;
        if (otherSym !== sym && ok === key) return true;
      }
    }
    return false;
  }

  check(grid: Grid, labels: Labels, regions: number[][]): boolean {
    const symKey = new Map<number, string>();
    const keySym = new Map<string, number>();
    for (const c of this.clues) {
      const lbl = labels[c.cell];
      const reg = regions[lbl];
      if (!reg) return false;
      const key = translationKey(grid.w, reg);
      const prev = symKey.get(c.symbol);
      if (prev !== undefined && prev !== key) return false;
      const owner = keySym.get(key);
      if (owner !== undefined && owner !== c.symbol) return false;
      symKey.set(c.symbol, key);
      keySym.set(key, c.symbol);
    }
    return true;
  }
}

/** 2. Calipers (DLC): bounding-box height vs width (tall / wide / equal). */
export class CalipersRule implements Rule {
  readonly kind = 'calipers';
  private clues: readonly CalipersClue[];
  private byCell = new Map<number, CaliperAspect>();

  constructor(clues: readonly CalipersClue[]) {
    this.clues = clues;
    for (const c of clues) this.byCell.set(c.cell, c.aspect);
  }

  private aspectsOf(comp: Comp): Set<CaliperAspect> {
    const s = new Set<CaliperAspect>();
    for (const c of comp.cells) {
      const a = this.byCell.get(c);
      if (a) s.add(a);
    }
    return s;
  }

  init(state: State): boolean {
    for (const c of this.clues) {
      if (c.aspect !== 'equal') {
        if (!state.narrow(state.comp(c.cell), 2, state.grid.activeCount)) return false;
      }
    }
    return true;
  }

  mergeConflict(_state: State, A: Comp, B: Comp): boolean {
    const aa = this.aspectsOf(A), ab = this.aspectsOf(B);
    for (const x of aa) for (const y of ab) if (x !== y) return true;
    return false;
  }

  propagate(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    const done = new Set<number>();
    for (const c of this.clues) {
      const comp = state.comp(c.cell);
      if (done.has(comp.id)) continue;
      done.add(comp.id);
      const aspects = this.aspectsOf(comp);
      if (aspects.size > 1) return false;
      const aspect = c.aspect;
      if (state.isClosed(comp)) {
        if (regionAspect(g.w, comp.cells) !== aspect) return false;
        continue;
      }
      // Compute current bounding box and reachable bounding box
      let minX = Infinity, maxX = -1, minY = Infinity, maxY = -1;
      for (const cell of comp.cells) {
        const x = cell % g.w, y = Math.floor(cell / g.w);
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
      const curW = maxX - minX + 1, curH = maxY - minY + 1;
      const { cells: reach } = reachableCells(state, comp);
      let rMinX = minX, rMaxX = maxX, rMinY = minY, rMaxY = maxY;
      for (const cell of reach) {
        const x = cell % g.w, y = Math.floor(cell / g.w);
        if (x < rMinX) rMinX = x; if (x > rMaxX) rMaxX = x;
        if (y < rMinY) rMinY = y; if (y > rMaxY) rMaxY = y;
      }
      const maxH = rMaxY - rMinY + 1, maxW = rMaxX - rMinX + 1;

      if (aspect === 'tall') {
        if (maxH <= curW) return false;
        const needH = curW + 1;
        if (curH < needH && !state.narrow(comp, Math.max(comp.lo, comp.cells.length + (needH - curH)), comp.hi)) return false;
        // If growing horizontally would force width >= maxH, wall that edge
        for (const e of state.openEdges(comp)) {
          const nb = state.compOf[g.edgeA[e]] === comp.id ? g.edgeB[e] : g.edgeA[e];
          const nx = nb % g.w;
          const nextW = Math.max(maxX, nx) - Math.min(minX, nx) + 1;
          if (nextW >= maxH) out.push({ edge: e, value: WALL, technique: 'calipers-bounds', tier: 2 });
        }
        // Forced vertical extension when height <= curW and only one edge reaches a new row
        if (curH <= curW) {
          const rowExits = state.openEdges(comp).filter(e => {
            const a = g.edgeA[e], b = g.edgeB[e];
            const nb = state.compOf[a] === comp.id ? b : a;
            const ny = Math.floor(nb / g.w);
            return ny < minY || ny > maxY;
          });
          if (!rowExits.length) return false;
          if (rowExits.length === 1) out.push({ edge: rowExits[0], value: JOIN, technique: 'calipers-bounds', tier: 2 });
        }
      } else if (aspect === 'wide') {
        if (maxW <= curH) return false;
        const needW = curH + 1;
        if (curW < needW && !state.narrow(comp, Math.max(comp.lo, comp.cells.length + (needW - curW)), comp.hi)) return false;
        for (const e of state.openEdges(comp)) {
          const nb = state.compOf[g.edgeA[e]] === comp.id ? g.edgeB[e] : g.edgeA[e];
          const ny = Math.floor(nb / g.w);
          const nextH = Math.max(maxY, ny) - Math.min(minY, ny) + 1;
          if (nextH >= maxW) out.push({ edge: e, value: WALL, technique: 'calipers-bounds', tier: 2 });
        }
        if (curW <= curH) {
          const colExits = state.openEdges(comp).filter(e => {
            const a = g.edgeA[e], b = g.edgeB[e];
            const nb = state.compOf[a] === comp.id ? b : a;
            const nx = nb % g.w;
            return nx < minX || nx > maxX;
          });
          if (!colExits.length) return false;
          if (colExits.length === 1) out.push({ edge: colExits[0], value: JOIN, technique: 'calipers-bounds', tier: 2 });
        }
      } else {
        // equal: need finalH === finalW
        if (curW > maxH || curH > maxW) return false;
        const diff = Math.abs(curW - curH);
        if (diff > 0 && !state.narrow(comp, Math.max(comp.lo, comp.cells.length + diff), comp.hi)) return false;
        for (const e of state.openEdges(comp)) {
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
    const aspects = this.aspectsOf(base);
    if (!aspects.size) return false;
    const actual = regionAspect(state.grid.w, cells);
    for (const a of aspects) if (a !== actual) return true;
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
export class AnchorRule implements Rule {
  readonly kind = 'anchor';
  private clues: readonly AnchorClue[];
  private byCell = new Map<number, Side[]>();

  constructor(clues: readonly AnchorClue[]) {
    this.clues = clues;
    for (const c of clues) {
      const list = this.byCell.get(c.cell);
      if (list) list.push(c.side);
      else this.byCell.set(c.cell, [c.side]);
    }
  }

  init(): boolean {
    return true;
  }

  propagate(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    const seen = new Set<string>();
    for (const c of this.clues) {
      const comp = state.comp(c.cell);
      const key = `${comp.id}:${c.side}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (comp.cells.some(cell => touchesFrameSide(g, cell, c.side))) continue;
      if (state.isClosed(comp)) return false;

      const { cells: reach, dist } = reachableCells(state, comp);
      let minDist = Infinity;
      for (const rc of reach) {
        if (touchesFrameSide(g, rc, c.side) && dist[rc] < minDist) minDist = dist[rc];
      }
      if (!Number.isFinite(minDist)) return false;
      if (!state.narrow(comp, Math.max(comp.lo, comp.cells.length + minDist), comp.hi)) return false;

      // Forced reach bridge: if blocking an open edge cuts off all target frame cells, JOIN it
      const open = state.openEdges(comp);
      if (open.length <= 6) {
        for (const e of open) {
          if (state.edge[e] !== UNKNOWN) continue;
          const r2 = reachableCells(state, comp, e);
          if (!r2.cells.some(rc => touchesFrameSide(g, rc, c.side))) {
            out.push({ edge: e, value: JOIN, technique: 'anchor-reach', tier: 2 });
          }
        }
      }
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
  private byCell = new Map<number, Side[]>();

  constructor(clues: readonly BalloonClue[]) {
    this.clues = clues;
    for (const c of clues) {
      const list = this.byCell.get(c.cell);
      if (list) list.push(c.side);
      else this.byCell.set(c.cell, [c.side]);
    }
  }

  private sidesOf(comp: Comp): Set<Side> {
    const s = new Set<Side>();
    for (const c of comp.cells) {
      const list = this.byCell.get(c);
      if (list) for (const side of list) s.add(side);
    }
    return s;
  }

  init(state: State): boolean {
    for (const c of this.clues) {
      if (touchesFrameSide(state.grid, c.cell, c.side)) return false;
    }
    return true;
  }

  mergeConflict(state: State, A: Comp, B: Comp): boolean {
    const g = state.grid;
    for (const side of this.sidesOf(A)) {
      if (B.cells.some(cell => touchesFrameSide(g, cell, side))) return true;
    }
    for (const side of this.sidesOf(B)) {
      if (A.cells.some(cell => touchesFrameSide(g, cell, side))) return true;
    }
    return false;
  }

  propagate(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    for (const c of this.clues) {
      const comp = state.comp(c.cell);
      if (comp.cells.some(cell => touchesFrameSide(g, cell, c.side))) return false;
      for (const e of state.openEdges(comp)) {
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
    for (const side of this.sidesOf(base)) {
      if (cells.some(cell => touchesFrameSide(state.grid, cell, side))) return true;
    }
    return false;
  }

  check(grid: Grid, labels: Labels, regions: number[][]): boolean {
    for (const c of this.clues) {
      if (regions[labels[c.cell]].some(cell => touchesFrameSide(grid, cell, c.side))) return false;
    }
    return true;
  }
}

/** 5. Balance (DLC): compares etched vs pristine cell counts in its region. */
export class BalanceRule implements Rule {
  readonly kind = 'balance';
  private clues: readonly BalanceClue[];
  private etched: Uint8Array;
  private byCell = new Map<number, BalanceClue['lean']>();

  constructor(clues: readonly BalanceClue[], etched: Uint8Array) {
    this.clues = clues;
    this.etched = etched;
    for (const c of clues) this.byCell.set(c.cell, c.lean);
  }

  init(state: State): boolean {
    for (const c of this.clues) {
      if (c.lean === 'equal' && !state.narrow(state.comp(c.cell), 2, state.grid.activeCount)) return false;
    }
    return true;
  }

  propagate(state: State, out: Deduction[]): boolean {
    const done = new Set<string>();
    for (const c of this.clues) {
      const comp = state.comp(c.cell);
      const key = `${comp.id}:${c.lean}`;
      if (done.has(key)) continue;
      done.add(key);
      const eCount = countMaterial(comp.cells, this.etched, 'etched');
      const pCount = comp.cells.length - eCount;
      if (state.isClosed(comp)) {
        if (c.lean === 'equal' && eCount !== pCount) return false;
        if (c.lean === 'etched' && eCount <= pCount) return false;
        if (c.lean === 'pristine' && pCount <= eCount) return false;
        continue;
      }
      const { cells: reach } = reachableCells(state, comp);
      const maxE = countMaterial(reach, this.etched, 'etched');
      const maxP = reach.length - maxE;
      if (c.lean === 'equal') {
        if (eCount > maxP || pCount > maxE) return false;
        const lo = Math.max(comp.lo, 2 * Math.max(eCount, pCount));
        const hi = Math.min(comp.hi, 2 * Math.min(maxE, maxP));
        if (!state.narrow(comp, lo, hi)) return false;
        // If current etched equals max reachable pristine, no more etched can join
        if (eCount === maxP) {
          for (const e of state.openEdges(comp)) {
            const nb = state.compOf[state.grid.edgeA[e]] === comp.id ? state.grid.edgeB[e] : state.grid.edgeA[e];
            if (this.etched[nb]) out.push({ edge: e, value: WALL, technique: 'balance-count', tier: 2 });
          }
        }
        if (pCount === maxE) {
          for (const e of state.openEdges(comp)) {
            const nb = state.compOf[state.grid.edgeA[e]] === comp.id ? state.grid.edgeB[e] : state.grid.edgeA[e];
            if (!this.etched[nb]) out.push({ edge: e, value: WALL, technique: 'balance-count', tier: 2 });
          }
        }
      } else if (c.lean === 'etched') {
        if (maxE <= pCount) return false;
        if (!state.narrow(comp, Math.max(comp.lo, 2 * pCount + 1), comp.hi)) return false;
      } else {
        if (maxP <= eCount) return false;
        if (!state.narrow(comp, Math.max(comp.lo, 2 * eCount + 1), comp.hi)) return false;
      }
    }
    return true;
  }

  placementConflict(_state: State, base: Comp, cells: readonly number[]): boolean {
    const eCount = countMaterial(cells, this.etched, 'etched');
    const pCount = cells.length - eCount;
    for (const c of base.cells) {
      const lean = this.byCell.get(c);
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

/** 6. Sectioned (DLC): every region has exactly `count` connected material sections. */
export class SectionedRule implements Rule {
  readonly kind = 'sectioned';
  private etched: Uint8Array;
  private count: number;

  constructor(clues: readonly SectionedClue[], etched: Uint8Array) {
    this.etched = etched;
    this.count = clues[0].count;
  }

  regionSizes(): RegionSizes {
    return { lo: this.count };
  }

  init(state: State, out: Deduction[]): boolean {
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
    if (this.count === 1) {
      for (let e = 0; e < g.edges; e++) {
        if (state.edge[e] !== UNKNOWN) continue;
        if (this.etched[g.edgeA[e]] !== this.etched[g.edgeB[e]]) {
          out.push({ edge: e, value: WALL, technique: 'sectioned-single', tier: 1 });
        }
      }
    }
    for (const comp of state.comps.values()) {
      if (state.isClosed(comp)) {
        if (materialSections(g, comp.cells, this.etched).length !== this.count) return false;
      }
    }
    return true;
  }

  placementConflict(state: State, _base: Comp, cells: readonly number[]): boolean {
    return materialSections(state.grid, cells, this.etched).length !== this.count;
  }

  check(grid: Grid, _labels: Labels, regions: number[][]): boolean {
    return regions.every(reg => materialSections(grid, reg, this.etched).length === this.count);
  }
}

/** 7. Submatch (DLC): within each region, all material sections share the same shape. */
export class SubmatchRule implements Rule {
  readonly kind = 'submatch';
  private etched: Uint8Array;

  constructor(etched: Uint8Array) {
    this.etched = etched;
  }

  init(): boolean {
    return true;
  }

  propagate(state: State): boolean {
    const g = state.grid;
    for (const comp of state.comps.values()) {
      if (!state.isClosed(comp)) continue;
      const secs = materialSections(g, comp.cells, this.etched);
      if (secs.length <= 1) continue;
      const first = regionKey(g.w, secs[0]);
      for (let i = 1; i < secs.length; i++) {
        if (regionKey(g.w, secs[i]) !== first) return false;
      }
    }
    return true;
  }

  placementConflict(state: State, _base: Comp, cells: readonly number[]): boolean {
    const secs = materialSections(state.grid, cells, this.etched);
    if (secs.length <= 1) return false;
    const first = regionKey(state.grid.w, secs[0]);
    for (let i = 1; i < secs.length; i++) {
      if (regionKey(state.grid.w, secs[i]) !== first) return true;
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
export class AreaAffinityRule implements Rule {
  readonly kind = 'areaAffinity';
  private clues: readonly AreaAffinityClue[];
  private etched: Uint8Array;
  private byCell = new Map<number, AreaAffinityClue[]>();

  constructor(clues: readonly AreaAffinityClue[], etched: Uint8Array) {
    this.clues = clues;
    this.etched = etched;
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

  mergeConflict(_state: State, A: Comp, B: Comp): boolean {
    const checkComp = (holder: Comp, other: Comp) => {
      for (const cell of holder.cells) {
        const list = this.byCell.get(cell);
        if (!list) continue;
        for (const c of list) {
          if (countMaterial(holder.cells, this.etched, c.material) + countMaterial(other.cells, this.etched, c.material) > c.value) {
            return true;
          }
        }
      }
      return false;
    };
    return checkComp(A, B) || checkComp(B, A);
  }

  propagate(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    for (const c of this.clues) {
      const comp = state.comp(c.cell);
      const wantEtched = c.material === 'etched' ? 1 : 0;
      const cur = countMaterial(comp.cells, this.etched, c.material);
      if (cur > c.value) return false;
      if (state.isClosed(comp)) {
        if (cur !== c.value) return false;
        continue;
      }
      if (cur === c.value) {
        // Material saturated: wall off any adjacent component containing this material
        for (const e of state.openEdges(comp)) {
          const nb = state.compOf[g.edgeA[e]] === comp.id ? g.edgeB[e] : g.edgeA[e];
          const other = state.comp(nb);
          if (other.cells.some(x => this.etched[x] === wantEtched)) {
            out.push({ edge: e, value: WALL, technique: 'affinity-full', tier: 1 });
          }
        }
        continue;
      }
      const { cells: reach } = reachableCells(state, comp);
      const maxM = countMaterial(reach, this.etched, c.material);
      if (maxM < c.value) return false;
      if (!state.narrow(comp, Math.max(comp.lo, comp.cells.length + (c.value - cur)), comp.hi)) return false;
      if (maxM === c.value) {
        const open = state.openEdges(comp);
        if (open.length <= 6) {
          for (const e of open) {
            if (state.edge[e] !== UNKNOWN) continue;
            const r2 = reachableCells(state, comp, e);
            if (countMaterial(r2.cells, this.etched, c.material) < c.value) {
              out.push({ edge: e, value: JOIN, technique: 'affinity-reach', tier: 2 });
            }
          }
        }
      }
    }
    return true;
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

/** 9. Polyomino Affinity (DLC): shape of the `material` cells inside the region. */
export class PolyominoAffinityRule implements Rule {
  readonly kind = 'polyominoAffinity';
  private clues: readonly PolyominoAffinityClue[];
  private etched: Uint8Array;
  private byCell = new Map<number, { clue: PolyominoAffinityClue; key: ShapeKey; size: number; vars: Pt[][] }[]>();

  constructor(clues: readonly PolyominoAffinityClue[], etched: Uint8Array) {
    this.clues = clues;
    this.etched = etched;
    for (const clue of clues) {
      const cells = parseKey(clue.shape);
      const key = canonical(cells);
      const size = shapeSize(clue.shape);
      const vars = orientations(cells);
      const entry = { clue, key, size, vars };
      const list = this.byCell.get(clue.cell);
      if (list) list.push(entry);
      else this.byCell.set(clue.cell, [entry]);
    }
  }

  private matCells(cells: readonly number[], mat: GlassMaterial): number[] {
    const want = mat === 'etched' ? 1 : 0;
    return cells.filter(c => this.etched[c] === want);
  }

  init(state: State): boolean {
    for (const c of this.clues) {
      if (!state.narrow(state.comp(c.cell), Math.max(1, shapeSize(c.shape)), state.grid.activeCount)) return false;
    }
    return true;
  }

  mergeConflict(_state: State, A: Comp, B: Comp): boolean {
    const bad = (holder: Comp, other: Comp) => {
      for (const cell of holder.cells) {
        const list = this.byCell.get(cell);
        if (!list) continue;
        for (const e of list) {
          if (countMaterial(holder.cells, this.etched, e.clue.material) + countMaterial(other.cells, this.etched, e.clue.material) > e.size) {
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
        if (mc.length !== entry.size || regionKey(g.w, mc) !== entry.key) return false;
        continue;
      }
      if (mc.length === entry.size) {
        if (regionKey(g.w, mc) !== entry.key) return false;
        for (const e of state.openEdges(comp)) {
          const nb = state.compOf[g.edgeA[e]] === comp.id ? g.edgeB[e] : g.edgeA[e];
          if (state.comp(nb).cells.some(x => this.etched[x] === wantEtched)) {
            out.push({ edge: e, value: WALL, technique: 'poly-affinity-full', tier: 1 });
          }
        }
        continue;
      }
      if (!state.narrow(comp, Math.max(comp.lo, comp.cells.length + (entry.size - mc.length)), comp.hi)) return false;
      // Verify at least one valid placement of shape covers `mc` within reachable cells
      if (mc.length > 0) {
        const { cells: reach } = reachableCells(state, comp);
        const reachSet = new Uint8Array(g.cells);
        for (const rc of reach) if (this.etched[rc] === wantEtched) reachSet[rc] = 1;
        let ok = false;
        for (const v of entry.vars) {
          for (const [vx, vy] of v) {
            const ox = (mc[0] % g.w) - vx, oy = Math.floor(mc[0] / g.w) - vy;
            let fits = true;
            for (const [px, py] of v) {
              const x = ox + px, y = oy + py;
              if (x < 0 || x >= g.w || y < 0 || y >= g.h || !reachSet[y * g.w + x]) { fits = false; break; }
            }
            if (!fits) continue;
            let coversAll = true;
            for (const m of mc) {
              const mx = m % g.w - ox, my = Math.floor(m / g.w) - oy;
              if (!v.some(([px, py]) => px === mx && py === my)) { coversAll = false; break; }
            }
            if (coversAll) { ok = true; break; }
          }
          if (ok) break;
        }
        if (!ok) return false;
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
        if (mc.length !== e.size || regionKey(state.grid.w, mc) !== e.key) return true;
      }
    }
    return false;
  }

  check(grid: Grid, labels: Labels, regions: number[][]): boolean {
    for (const c of this.clues) {
      const entry = this.byCell.get(c.cell)!.find(x => x.clue === c)!;
      const mc = this.matCells(regions[labels[c.cell]], c.material);
      if (mc.length !== entry.size || regionKey(grid.w, mc) !== entry.key) return false;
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
export class EtchedPrecisionRule implements Rule {
  readonly kind = 'etchedPrecision';
  private count: number;
  private etched: Uint8Array;

  constructor(clues: readonly EtchedPrecisionClue[], etched: Uint8Array) {
    this.count = clues[0].count;
    this.etched = etched;
  }

  regionSizes(): RegionSizes {
    return { lo: this.count };
  }

  init(state: State): boolean {
    if (this.count > 0 && state.grid.activeCount > 0) {
      const totalEtched = countMaterial(
        Array.from({ length: state.grid.cells }, (_, i) => i).filter((c) => state.grid.active[c]),
        this.etched,
        'etched',
      );
      if (totalEtched % this.count !== 0) return false;
    }
    for (const comp of state.comps.values()) {
      if (!state.narrow(comp, Math.max(comp.lo, this.count), comp.hi)) return false;
    }
    return true;
  }

  mergeConflict(_state: State, A: Comp, B: Comp): boolean {
    return countMaterial(A.cells, this.etched, 'etched') + countMaterial(B.cells, this.etched, 'etched') > this.count;
  }

  propagate(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    for (const comp of state.comps.values()) {
      const ec = countMaterial(comp.cells, this.etched, 'etched');
      if (ec > this.count) return false;
      if (state.isClosed(comp)) {
        if (ec !== this.count) return false;
        continue;
      }
      if (ec === this.count) {
        for (const e of state.openEdges(comp)) {
          const nb = state.compOf[g.edgeA[e]] === comp.id ? g.edgeB[e] : g.edgeA[e];
          if (state.comp(nb).cells.some((x) => this.etched[x] === 1)) {
            out.push({ edge: e, value: WALL, technique: 'etched-quota-full', tier: 1 });
          }
        }
        continue;
      }
      const { cells: reach } = reachableCells(state, comp);
      const maxE = countMaterial(reach, this.etched, 'etched');
      if (maxE < this.count) return false;
      if (!state.narrow(comp, Math.max(comp.lo, comp.cells.length + (this.count - ec)), comp.hi)) return false;
      if (maxE === this.count) {
        const open = state.openEdges(comp);
        if (open.length <= 6) {
          for (const e of open) {
            if (state.edge[e] !== UNKNOWN) continue;
            const r2 = reachableCells(state, comp, e);
            if (countMaterial(r2.cells, this.etched, 'etched') < this.count) {
              out.push({ edge: e, value: JOIN, technique: 'etched-quota-reach', tier: 2 });
            }
          }
        }
      }
    }
    return true;
  }

  placementConflict(_state: State, _base: Comp, cells: readonly number[]): boolean {
    return countMaterial(cells, this.etched, 'etched') !== this.count;
  }

  check(_grid: Grid, _labels: Labels, regions: number[][]): boolean {
    return regions.every((reg) => countMaterial(reg, this.etched, 'etched') === this.count);
  }
}

/** 11. Meticulous (DLC): shape equality also requires matching etched cells.
 *  Checks any replica / match / mismatch / gemini / delta / mingle clues present. */
export class MeticulousRule implements Rule {
  readonly kind = 'meticulous';
  private etched: Uint8Array;
  private replicas: readonly ReplicasClue[];

  constructor(etched: Uint8Array, replicas: readonly ReplicasClue[]) {
    this.etched = etched;
    this.replicas = replicas;
  }

  init(): boolean {
    return true;
  }

  propagate(state: State): boolean {
    if (!this.replicas.length) return true;
    const g = state.grid;
    const symKey = new Map<number, string>();
    for (const c of this.replicas) {
      const comp = state.comp(c.cell);
      if (!state.isClosed(comp)) continue;
      const k = meticulousTranslationKey(g.w, comp.cells, this.etched);
      const prev = symKey.get(c.symbol);
      if (prev !== undefined && prev !== k) return false;
      symKey.set(c.symbol, k);
    }
    return true;
  }

  check(grid: Grid, labels: Labels, regions: number[][]): boolean {
    if (!this.replicas.length) return true;
    const symKey = new Map<number, string>();
    for (const c of this.replicas) {
      const k = meticulousTranslationKey(grid.w, regions[labels[c.cell]], this.etched);
      const prev = symKey.get(c.symbol);
      if (prev !== undefined && prev !== k) return false;
      symKey.set(c.symbol, k);
    }
    return true;
  }
}

/** 12. Crossbridge (DLC): connects diagonally opposite cells across vertex (x, y)
 *  without merging crossing paths through the corner. */
export class CrossbridgeRule implements Rule {
  readonly kind = 'crossbridge';
  private clues: readonly CrossbridgeClue[];

  constructor(clues: readonly CrossbridgeClue[]) {
    this.clues = clues;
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

/** 13. Etched Boxy (DLC): every connected etched section must be a filled rectangle. */
export class EtchedBoxyRule implements Rule {
  readonly kind = 'etchedBoxy';
  private etched: Uint8Array;

  constructor(etched: Uint8Array) {
    this.etched = etched;
  }

  init(): boolean {
    return true;
  }

  propagate(state: State): boolean {
    const g = state.grid;
    for (const comp of state.comps.values()) {
      if (!state.isClosed(comp)) continue;
      for (const sec of materialSections(g, comp.cells, this.etched)) {
        if (this.etched[sec[0]] === 1 && !isRectangle(g.w, sec)) return false;
      }
    }
    return true;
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

  propagate(state: State): boolean {
    const g = state.grid;
    for (const comp of state.comps.values()) {
      if (!state.isClosed(comp)) continue;
      for (const sec of materialSections(g, comp.cells, this.etched)) {
        if (this.etched[sec[0]] === 1 && isRectangle(g.w, sec)) return false;
      }
    }
    return true;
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

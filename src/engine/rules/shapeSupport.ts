import type { Grid } from '../grid.ts';
import { keyOrientations, shapeSize, type ShapeKey } from '../shape.ts';
import { JOIN, UNKNOWN, WALL, type Comp, type State } from '../state.ts';
import type { Deduction } from './rule.ts';

interface Tile {
  bit: bigint;
  cells: readonly number[];
  key: ShapeKey;
  conflicts: bigint;
}

/**
 * Each active cell needs one tile. For Match the remaining tiles must have
 * the same outline, for Mismatch they must use different outlines. Remove a
 * placement only when another required cell (or shape) has no support.
 * This is pairwise consistency, with no recursive choice of a tiling.
 */
export function shapeSupport(state: State, out: Deduction[], match: boolean): boolean {
  const g = state.grid;
  if (g.activeCount > (match ? 196 : 128)) return true;
  const columns = Array<bigint>(g.cells).fill(0n);
  const byShape = new Map<ShapeKey, bigint>();
  const tiles: Tile[] = [];
  const add = (cells: readonly number[], key: ShapeKey) => {
    const bit = 1n << BigInt(tiles.length);
    for (const c of cells) columns[c] |= bit;
    byShape.set(key, (byShape.get(key) ?? 0n) | bit);
    tiles.push({ bit, cells, key, conflicts: 0n });
  };
  for (const comp of state.comps.values()) {
    if (state.isClosed(comp)) {
      add(comp.cells, state.shapeOf(comp));
      continue;
    }
    if (!comp.plc || !comp.shapes) return true;
    for (const p of comp.plc) {
      // A legal final placement occurs in every component it covers. Take
      // it once, from the lowest component id, after the core placement pass.
      if (p.cells.some(c => state.compOf[c] < comp.id || !state.comp(c).shapes?.has(p.key))) continue;
      if (tiles.length >= 1500) return true;
      add(p.cells, p.key);
    }
  }
  const required: bigint[] = [];
  for (let c = 0; c < g.cells; c++) if (g.active[c]) required.push(columns[c]);
  if (!match) {
    let capacity = 0;
    for (const key of byShape.keys()) capacity += shapeSize(key);
    if (capacity < g.activeCount) return false;
    if (capacity === g.activeCount) required.push(...byShape.values());
  }
  const all = (1n << BigInt(tiles.length)) - 1n;
  for (const t of tiles) {
    const same = byShape.get(t.key)!;
    let conflicts = match ? all ^ same : same;
    for (const c of t.cells) conflicts |= columns[c];
    t.conflicts = conflicts & ~t.bit;
  }
  let live = all;
  // A surviving superset is safe even when the pass limit is reached.
  for (let round = 0; round < 8; round++) {
    const before = live;
    for (const t of tiles) {
      if (!(live & t.bit)) continue;
      const compatible = live & ~t.conflicts;
      for (const col of required) {
        if (!(compatible & col)) {
          live &= ~t.bit;
          break;
        }
      }
    }
    if (live === before) break;
  }
  if (required.some(col => !(col & live))) return false;
  const technique = match ? 'match-cover' : 'mismatch-cover';
  for (let e = 0; e < g.edges; e++) {
    if (state.edge[e] !== UNKNOWN) continue;
    const a = columns[g.edgeA[e]] & live, b = columns[g.edgeB[e]] & live;
    if (!(a & b)) out.push({ edge: e, value: WALL, technique, tier: 3 });
    else if (!(a & ~b) || !(b & ~a)) out.push({ edge: e, value: JOIN, technique, tier: 3 });
  }
  // Feed unsupported shapes back into the usual placement and inventory checks.
  if (live !== all) for (const comp of state.comps.values()) {
    const choices = columns[comp.cells[0]] & live;
    for (const k of comp.shapes!) {
      if (!(choices & (byShape.get(k) ?? 0n)) && !state.excludeShape(comp, k)) return false;
    }
  }
  return true;
}

/** A Hall set must consist of distinct final regions, not merely distinct components. */
export function reserveShapes(state: State, separate: (a: Comp, b: Comp) => boolean): boolean {
  const candidates = [...state.comps.values()].filter(c => c.shapes && c.shapes.size >= 2 && c.shapes.size <= 4);
  if (candidates.length < 3) return true;
  const group: Comp[] = [];
  let budget = 500;
  function extend(start: number, keys: Set<string>): boolean {
    for (let i = start; i < candidates.length && --budget >= 0; i++) {
      const c = candidates[i];
      const union = new Set(keys);
      for (const k of c.shapes!) union.add(k);
      if (union.size > 4 || !group.every(other => separate(c, other))) continue;
      group.push(c);
      if (union.size < group.length) return false;
      if (group.length >= 3 && union.size === group.length) {
        for (const other of state.comps.values()) {
          if (group.includes(other) || !group.every(m => separate(other, m))) continue;
          for (const k of union) {
            if ((!other.shapes || other.shapes.has(k)) && !state.excludeShape(other, k)) return false;
          }
        }
      } else if (group.length < 4 && !extend(i + 1, union)) return false;
      group.pop();
    }
    return true;
  }
  return extend(0, new Set());
}

interface Mapping { to: Int32Array; from: Int32Array; orientation: number }

/** Every copy contains the largest known connected feature. If the feature
 * and another component together exceed the common area, they must overlap
 * in that component's final copy. No enumeration of large polyominoes. */
export function featureSupport(state: State, out: Deduction[], area: number): boolean {
  const g = state.grid;
  if (g.cells > 128) return true;
  let feature: Comp | undefined;
  for (const c of state.comps.values()) {
    if (!feature || c.cells.length > feature.cells.length) feature = c;
  }
  if (!feature || feature.cells.length * 2 <= area) return true;
  const variants = keyOrientations(state.shapeOf(feature));
  let budget = 12000;
  for (const base of state.comps.values()) {
    if (base === feature || base.cells.length + feature.cells.length <= area) continue;
    let common: Set<number> | undefined;
    for (const points of variants) {
      if (common?.size === 1) break;
      for (let y = 0; y < g.h; y++) {
        placement: for (let x = 0; x < g.w; x++) {
          if (--budget < 0) return true;
          const ids = new Set<number>();
          let size = 0;
          for (const [dx, dy] of points) {
            if (x + dx >= g.w || y + dy >= g.h) continue placement;
            const cell = (y + dy) * g.w + x + dx;
            if (!g.active[cell]) continue placement;
            const c = state.comp(cell);
            if (ids.has(c.id)) continue;
            size += c.cells.length;
            if (size > area) continue placement;
            for (const id of ids) if (state.wallBetween(c, state.compById[id]!)) continue placement;
            ids.add(c.id);
          }
          if (!ids.has(base.id)) continue;
          if (!common) common = ids;
          else for (const id of common) if (!ids.has(id)) common.delete(id);
        }
      }
    }
    if (!common) return false;
    for (const e of state.openEdges(base)) {
      if (common.has(state.compOf[g.edgeA[e]]) && common.has(state.compOf[g.edgeB[e]])) {
        out.push({ edge: e, value: JOIN, technique: state.proofCap === undefined ? 'match-cover' : 'match-feature', tier: 3 });
      }
    }
  }
  return true;
}

const mappings = new WeakMap<Grid, Mapping[]>();

// Name the region containing the first cell A. Every congruence A -> B
// maps that cell to some other active cell in one of eight orientations.
function twinMappings(g: Grid): Mapping[] {
  const cached = mappings.get(g);
  if (cached) return cached;
  const result: Mapping[] = [];
  const start = g.active.indexOf(1);
  for (let dest = start + 1; dest < g.cells; dest++) {
    if (!g.active[dest]) continue;
    orientation: for (let o = 0; o < 8; o++) {
      const to = new Int32Array(g.cells).fill(-1);
      const from = new Int32Array(g.cells).fill(-1);
      let overlap = 0;
      for (let c = start; c < g.cells; c++) {
        if (!g.active[c]) continue;
        const dx = c % g.w - start % g.w;
        const dy = Math.floor(c / g.w) - Math.floor(start / g.w);
        const x = dest % g.w + (o & 1 ? -1 : 1) * (o & 4 ? dy : dx);
        const y = Math.floor(dest / g.w) + (o & 2 ? -1 : 1) * (o & 4 ? dx : dy);
        if (x < 0 || x >= g.w || y < 0 || y >= g.h) continue;
        const t = y * g.w + x;
        if (!g.active[t]) continue;
        if (c === t) continue orientation;
        to[c] = t;
        from[t] = c;
        overlap++;
      }
      if (overlap * 2 < g.activeCount) continue;
      for (let c = start; c < g.cells; c++) {
        if (g.active[c] && to[c] < 0 && from[c] < 0) continue orientation;
      }
      result.push({ to, from, orientation: o });
    }
  }
  mappings.set(g, result);
  return result;
}

/** x belongs to A iff T(x) belongs to B. Missing images fix colors.
 * Propagate these relations together with known walls/joins, including
 * disconnected pairs whose absolute colors are still interchangeable. */
export interface TwinTrace {
  candidates: number;
  survivors: number;
  to?: Int32Array;
  from?: Int32Array;
  orientation?: number;
}

export function twinSupport(state: State, out: Deduction[], trace?: TwinTrace, opposite?: number[],
  refine?: (root: Int32Array, color: Int8Array) => boolean): boolean {
  const g = state.grid;
  if (g.cells > 256) return true;
  const possible = new Uint8Array(g.edges);
  const color = new Int8Array(g.cells);
  const root = new Int32Array(g.cells);
  const queue: number[] = [];
  let survivors = 0;
  const paint = (c: number, value: number, group: number) => {
    if (color[c]) return color[c] === value;
    color[c] = value;
    root[c] = group;
    queue.push(c);
    return true;
  };
  const maps = twinMappings(g);
  if (trace) trace.candidates = maps.length;
  mapping: for (const { to, from, orientation } of maps) {
    color.fill(0);
    queue.length = 0;
    paint(g.active.indexOf(1), 1, -1);
    for (let c = 0; c < g.cells; c++) {
      if (!g.active[c]) continue;
      if (to[c] < 0 && !paint(c, -1, -1)) continue mapping;
      if (from[c] < 0 && !paint(c, 1, -1)) continue mapping;
    }
    let head = 0;
    for (let seed = -1; seed < g.cells; seed++) {
      if (seed >= 0) {
        if (!g.active[seed] || color[seed]) continue;
        paint(seed, 1, seed);
      }
      while (head < queue.length) {
        const c = queue[head++];
        if (opposite && (c === opposite[0] || c === opposite[1]) &&
            !paint(c === opposite[0] ? opposite[1] : opposite[0], -color[c], seed)) continue mapping;
        if (to[c] >= 0 && !paint(to[c], -color[c], seed)) continue mapping;
        if (from[c] >= 0 && !paint(from[c], -color[c], seed)) continue mapping;
        for (let j = 0; j < g.adj[c].length; j++) {
          const v = state.edge[g.adjEdge[c][j]];
          if (v && !paint(g.adj[c][j], v === JOIN ? color[c] : -color[c], seed)) continue mapping;
        }
      }
    }
    if (refine && !refine(root, color)) continue;
    survivors++;
    if (trace) Object.assign(trace, { survivors, to, from, orientation });
    for (let e = 0; e < g.edges; e++) {
      const a = g.edgeA[e], b = g.edgeB[e];
      possible[e] |= root[a] !== root[b] ? JOIN | WALL : color[a] === color[b] ? JOIN : WALL;
    }
  }
  if (!survivors) return false;
  for (let e = 0; e < g.edges; e++) {
    const value = possible[e];
    if (!state.edge[e] && (value === JOIN || value === WALL)) out.push({ edge: e, value, technique: 'match-twins', tier: 3 });
  }
  return true;
}

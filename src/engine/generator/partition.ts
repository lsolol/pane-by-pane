import { activeCells, makeGrid, type Grid } from '../grid.ts';
import type { Rng } from '../random.ts';
import { allPolyominoes, canonical, isRectangleKey, keyOrientations, regionKey, type Pt, type ShapeKey } from '../shape.ts';
import { BANK_CATALOG, BANK_SIZE_WEIGHTS } from './bankCatalog.ts';
import { isConnected } from './mask.ts';
import type { Labels } from '../types.ts';

/**
 * Solution-first generation step ①: produce a random partition of the grid
 * into connected regions. Two strategies:
 *
 *   growPartition   regions of random size in [min,max], grown cell by cell
 *   tilePartition   regions drawn from a fixed shape bank (backtracking tiler)
 */
export interface PartitionOptions {
  deadlineMs?: number;
  turnBias?: boolean;
  minSize: number;
  maxSize: number;
  /** reject partitions where two bordering regions have equal area */
  sizeSeparation?: boolean;
  /** reject partitions where two bordering regions have the same shape (Mingle) */
  distinctNeighbours?: boolean;
  /** Non-Boxy: no region may be a rectangle (regions are regrown a few times, then the partition is rejected) */
  noRectangles?: boolean;
  /** Mismatch: every region a different shape */
  distinctShapes?: boolean;
  /** Bricky: no vertex where four regions meet */
  noCross?: boolean;
  /**
   * Rose-only puzzles: a region may have at most this many tips (cells whose
   * removal leaves it connected), one per symbol. Regions that come out with
   * more are regrown from their seed a few times before the partition is
   * rejected.
   */
  maxTips?: number;
}

/**
 * Cells of a region whose removal leaves it connected (non-articulation points:
 * a path's two ends, a T's three tips), found in O(|region|) via Tarjan's DFS.
 */
export function findTips(g: Grid, region: readonly number[]): number[] {
  const n = region.length;
  if (n <= 2) return region.slice();
  const idxOf = new Map<number, number>();
  for (let i = 0; i < n; i++) idxOf.set(region[i], i);
  const disc = new Int32Array(n);
  const low = new Int32Array(n);
  const isArtic = new Uint8Array(n);
  let timer = 0;

  const dfs = (u: number, parent: number) => {
    disc[u] = low[u] = ++timer;
    let children = 0;
    const adj = g.adj[region[u]];
    for (let i = 0; i < adj.length; i++) {
      const v = idxOf.get(adj[i]);
      if (v === undefined || v === parent) continue;
      if (disc[v] === 0) {
        children++;
        dfs(v, u);
        if (low[v] < low[u]) low[u] = low[v];
        if (parent !== -1 && low[v] >= disc[u]) isArtic[u] = 1;
      } else if (disc[v] < low[u]) {
        low[u] = disc[v];
      }
    }
    if (parent === -1 && children > 1) isArtic[u] = 1;
  };

  dfs(0, -1);
  const tips: number[] = [];
  for (let i = 0; i < n; i++) if (!isArtic[i]) tips.push(region[i]);
  return tips;
}

/** Cells of a region whose removal leaves it connected (a path's ends, a T's three tips). */
export function tipCount(g: Grid, region: readonly number[]): number {
  if (region.length <= 2) return region.length;
  return findTips(g, region).length;
}

export function growPartition(g: Grid, rng: Rng, opt: PartitionOptions, attempts = 200): Labels | null {
  for (let a = 0; a < attempts; a++) {
    if (opt.deadlineMs !== undefined && Date.now() >= opt.deadlineMs) break;
    const labels = growOnce(g, rng, opt);
    if (labels && acceptable(g, labels, opt)) return labels;
  }
  return null;
}

function growOnce(g: Grid, rng: Rng, opt: PartitionOptions): Labels | null {
  const labels = new Int32Array(g.cells).fill(-1);
  const sizes: number[] = [];
  const keys: ShapeKey[] = [];
  const regionCells: number[][] = [];
  const order = rng.shuffle(activeCells(g));

  /** Mingle: does the finished region's shape repeat in a bordering finished region? Mismatch: anywhere? */
  const clashes = (cells: number[], id: number): boolean => {
    const key = regionKey(g.w, cells);
    keys[id] = key;
    if (opt.distinctShapes) for (let o = 0; o < id; o++) if (sizes[o] > 0 && keys[o] === key) return true;
    for (let i = 0; i < cells.length; i++) {
      const nbs = g.adj[cells[i]];
      for (let j = 0; j < nbs.length; j++) {
        const nl = labels[nbs[j]];
        if (nl >= 0 && nl !== id && keys[nl] === key) return true;
      }
    }
    return false;
  };

  const maxRegrow = opt.distinctNeighbours || opt.distinctShapes ? 12 : 6;
  const frontier: number[] = [];

  for (let oi = 0; oi < order.length; oi++) {
    const seed = order[oi];
    if (labels[seed] >= 0) continue;
    const id = sizes.length;
    let target = rng.range(opt.minSize, opt.maxSize);
    if (opt.sizeSeparation) {
      const taken = new Set<number>();
      for (const n of g.adj[seed]) if (labels[n] >= 0) taken.add(sizes[labels[n]]);
      const options: number[] = [];
      for (let n = opt.minSize; n <= opt.maxSize; n++) if (!taken.has(n)) options.push(n);
      if (options.length) target = rng.pick(options);
    }
    let cells: number[] = [];
    let okShape = false;
    for (let regrow = 0; regrow <= maxRegrow; regrow++) {
      cells = [seed];
      labels[seed] = id;
      frontier.length = 0;
      const seedNbs = g.adj[seed];
      for (let i = 0; i < seedNbs.length; i++) {
        const n = seedNbs[i];
        if (labels[n] < 0) frontier.push(n);
      }
      while (cells.length < target && frontier.length > 0) {
        let fi = rng.int(frontier.length);
        if (opt.turnBias && cells.length >= 2 && rng.chance(0.65)) {
          const last = cells[cells.length - 1];
          const stride = Math.abs(last - cells[cells.length - 2]);
          for (let t = 0; t < frontier.length; t++) {
            const i = (fi + t) % frontier.length;
            const step = Math.abs(frontier[i] - last);
            if (labels[frontier[i]] < 0 && (step === 1 || step === g.w) &&
                step !== stride && g.adj[last].includes(frontier[i])) { fi = i; break; }
          }
        }
        const pick = frontier[fi];
        frontier[fi] = frontier[frontier.length - 1];
        frontier.pop();
        if (labels[pick] >= 0) continue;
        labels[pick] = id;
        cells.push(pick);
        const pNbs = g.adj[pick];
        for (let i = 0; i < pNbs.length; i++) {
          const n = pNbs[i];
          if (labels[n] < 0) frontier.push(n);
        }
      }
      const badShape =
        (opt.maxTips !== undefined && tipCount(g, cells) > opt.maxTips) ||
        (opt.noRectangles === true && cells.length >= opt.minSize && isRect(g.w, cells)) ||
        ((opt.distinctNeighbours === true || opt.distinctShapes === true) && cells.length >= opt.minSize && clashes(cells, id));
      if (!badShape) {
        okShape = true;
        break;
      }
      if (regrow < maxRegrow) {
        for (let i = 0; i < cells.length; i++) labels[cells[i]] = -1;
      }
    }
    if (!okShape) return null;
    sizes.push(cells.length);
    regionCells.push(cells);
    if ((opt.distinctNeighbours || opt.distinctShapes) && keys[id] === undefined) {
      keys[id] = regionKey(g.w, cells);
    }
  }

  // Regions that came out too small: merge into a bordering region if that
  // keeps it within maxSize and preserves active constraints; otherwise fail.
  for (let id = 0; id < sizes.length; id++) {
    if (sizes[id] === 0 || sizes[id] >= opt.minSize) continue;
    const cells = regionCells[id];
    const candidates = new Set<number>();
    for (let i = 0; i < cells.length; i++) {
      const nbs = g.adj[cells[i]];
      for (let j = 0; j < nbs.length; j++) {
        const nl = labels[nbs[j]];
        if (nl !== id) candidates.add(nl);
      }
    }
    const ok = [...candidates].filter((o) => sizes[o] + sizes[id] <= opt.maxSize);
    if (ok.length === 0) return null;

    const validTargets = ok.filter((o) => {
      const merged = [...regionCells[o], ...cells];
      if (opt.noRectangles && isRect(g.w, merged)) return false;
      if (opt.maxTips !== undefined && tipCount(g, merged) > opt.maxTips) return false;
      if (opt.sizeSeparation) {
        const newSize = merged.length;
        for (let i = 0; i < merged.length; i++) {
          const nbs = g.adj[merged[i]];
          for (let j = 0; j < nbs.length; j++) {
            const nl = labels[nbs[j]];
            if (nl >= 0 && nl !== o && nl !== id && sizes[nl] === newSize) return false;
          }
        }
      }
      if (opt.distinctNeighbours || opt.distinctShapes) {
        const key = regionKey(g.w, merged);
        if (opt.distinctShapes) {
          for (let k = 0; k < sizes.length; k++) {
            if (k !== o && k !== id && sizes[k] > 0 && keys[k] === key) return false;
          }
        } else {
          for (let i = 0; i < merged.length; i++) {
            const nbs = g.adj[merged[i]];
            for (let j = 0; j < nbs.length; j++) {
              const nl = labels[nbs[j]];
              if (nl >= 0 && nl !== o && nl !== id && keys[nl] === key) return false;
            }
          }
        }
      }
      return true;
    });

    if (validTargets.length === 0) return null;
    const into = rng.pick(validTargets);
    for (let i = 0; i < cells.length; i++) {
      labels[cells[i]] = into;
      regionCells[into].push(cells[i]);
    }
    sizes[into] += sizes[id];
    sizes[id] = 0;
    regionCells[id] = [];
    if (opt.distinctNeighbours || opt.distinctShapes) {
      keys[into] = regionKey(g.w, regionCells[into]);
    }
  }
  return relabel(labels);
}

/** Renumber labels 0..k-1 in order of first appearance (-1 stays -1). */
export function relabel(labels: Labels): Labels {
  const map = new Map<number, number>();
  const out = new Int32Array(labels.length);
  for (let c = 0; c < labels.length; c++) {
    if (labels[c] < 0) {
      out[c] = -1;
      continue;
    }
    let l = map.get(labels[c]);
    if (l === undefined) {
      l = map.size;
      map.set(labels[c], l);
    }
    out[c] = l;
  }
  return out;
}

/** Regions as cell lists, indexed by label (labels must be dense 0..k-1; use relabel). */
export function regionsOf(labels: Labels): number[][] {
  const out: number[][] = [];
  for (let c = 0; c < labels.length; c++) if (labels[c] >= 0) (out[labels[c]] ??= []).push(c);
  for (let i = 0; i < out.length; i++) out[i] ??= [];
  return out;
}

/** Pairs of region ids that share at least one border edge. */
export function adjacentRegions(g: Grid, labels: Labels): Map<string, number[]> {
  const pairs = new Map<string, number[]>();
  for (let e = 0; e < g.edges; e++) {
    const a = labels[g.edgeA[e]];
    const b = labels[g.edgeB[e]];
    if (a === b) continue;
    const key = a < b ? `${a}-${b}` : `${b}-${a}`;
    (pairs.get(key) ?? pairs.set(key, []).get(key)!).push(e);
  }
  return pairs;
}

/** Is the cell set a full rectangle? */
function isRect(w: number, cells: readonly number[]): boolean {
  let x0 = Infinity;
  let x1 = -1;
  let y0 = Infinity;
  let y1 = -1;
  for (const c of cells) {
    const x = c % w;
    const y = (c - x) / w;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return (x1 - x0 + 1) * (y1 - y0 + 1) === cells.length;
}

/** Every rectangle shape with an area in [lo, hi] (as canonical keys), for Boxy tilings. */
export function rectangleBank(lo: number, hi: number): ShapeKey[] {
  const out: ShapeKey[] = [];
  for (let w = 1; w <= hi; w++) {
    for (let h = w; w * h <= hi; h++) {
      if (w * h < lo) continue;
      const pts: Pt[] = [];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) pts.push([x, y]);
      out.push(canonical(pts));
    }
  }
  return out;
}

function acceptable(g: Grid, labels: Labels, opt: PartitionOptions): boolean {
  const regions = regionsOf(labels);
  if (regions.some((r) => r.length < opt.minSize || r.length > opt.maxSize)) return false;
  if (opt.maxTips !== undefined && regions.some((r) => tipCount(g, r) > opt.maxTips!)) return false;
  if (opt.noRectangles && regions.some((r) => isRect(g.w, r))) return false;
  if (opt.distinctShapes) {
    const keys = regions.map((r) => regionKey(g.w, r));
    if (new Set(keys).size !== keys.length) return false;
  }
  if (opt.noCross && hasCross(g, labels)) return false;
  if (opt.sizeSeparation || opt.distinctNeighbours) {
    const keys = opt.distinctNeighbours ? regions.map((r) => regionKey(g.w, r)) : null;
    for (let e = 0; e < g.edges; e++) {
      const a = labels[g.edgeA[e]];
      const b = labels[g.edgeB[e]];
      if (a === b || a < 0 || b < 0) continue;
      if (opt.sizeSeparation && regions[a].length === regions[b].length) return false;
      if (keys && keys[a] === keys[b]) return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Twin pairs for hard marker-only puzzles.

export interface PairPartitionOptions {
  maxRegions?: number;
  /** number of congruent pairs to place (all of them, unless `minPairs` allows fewer on a crowded board) */
  pairs: number;
  translated?: boolean;
  minPairs?: number;
  /** cell count of the paired shapes */
  sizeLo: number;
  sizeHi: number;
  /** cell count of the regions filling the rest of the board */
  restLo: number;
  restHi: number;
  /** further options for growing the rest (size separation, no rectangles, …) */
  rest?: Partial<PartitionOptions>;
}

/**
 * A partition built around pairs of congruent regions that border each other,
 * with the rest of the board cut into small regions.
 */
export function cornerPair(g: Grid, rng: Rng, deadlineMs?: number): Labels | null {
  // Two congruent tips next to a single longer pane. Gemini can fix
  // the second tip from the first, then Delta rules out splitting the
  // longer pane into two more tips. The rest grows independently.
  const x = rng.chance(0.5) ? 0 : g.w - 1, y = rng.chance(0.5) ? 0 : g.h - 1;
  const a = y * g.w + x;
  const [dx, dy] = rng.shuffle([x === 0 ? 1 : -1, y === 0 ? g.w : -g.w]);
  const corner = [a, a + dx, a + dy, a + dx + dy];
  if (!corner.every(c => g.active[c])) return null;
  const rest = makeGrid(g.w, g.h, [...g.holes, ...corner]);
  const labels = growPartition(rest, rng, { minSize: 2, maxSize: 6, sizeSeparation: true, deadlineMs }, 500);
  if (!labels) return null;
  let id = Math.max(...labels) + 1;
  for (const c of corner.slice(0, 2)) labels[c] = id++;
  for (const c of corner.slice(2)) labels[c] = id;
  return relabel(labels);
}

export function pairPartition(g: Grid, rng: Rng, opt: PairPartitionOptions, attempts = 60): Labels | null {
  const minPairs = Math.max(1, Math.min(opt.pairs, opt.minPairs ?? opt.pairs));
  const noRect = opt.rest?.noRectangles === true;
  const noCross = opt.rest?.noCross === true;
  const pickPairShape = (): ShapeKey | null => {
    const lo = noRect ? Math.max(3, opt.sizeLo) : opt.sizeLo;
    const hi = Math.max(lo, opt.sizeHi);
    for (let t = 0; t < 30; t++) {
      const key = randomShape(rng.range(lo, hi), rng);
      if (!noRect || !isRectangleKey(key)) return key;
    }
    return null;
  };
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (opt.rest?.deadlineMs !== undefined && Date.now() >= opt.rest.deadlineMs) break;
    const labels = new Int32Array(g.cells).fill(-1);
    const free = g.active.slice();
    let id = 0;
    let placed = 0;
    for (let p = 0; p < opt.pairs; p++) {
      const key = pickPairShape();
      if (!key) continue;
      const orients = keyOrientations(key);
      const orientation = rng.pick(orients);
      const a = placeShape(g, free, orientation, rng, null);
      if (!a) continue;
      for (const c of a) free[c] = 0;
      const b = placeShape(g, free, opt.translated ? orientation : rng.pick(orients), rng, a);
      if (!b) {
        for (const c of a) free[c] = 1;
        continue;
      }
      for (const c of b) free[c] = 0;
      for (const c of a) labels[c] = id;
      for (const c of b) labels[c] = id + 1;
      if (noCross && hasCrossOnPartial(g, labels)) {
        for (const c of a) { free[c] = 1; labels[c] = -1; }
        for (const c of b) { free[c] = 1; labels[c] = -1; }
        continue;
      }
      id += 2;
      placed++;
    }
    if (placed < minPairs) continue;
    const holes: number[] = [];
    for (let c = 0; c < g.cells; c++) if (!free[c]) holes.push(c);
    if (holes.length === g.cells) {
      const out = relabel(labels);
      if ((!opt.maxRegions || id <= opt.maxRegions) && (!noCross || !hasCross(g, out))) return out;
      continue;
    }
    const rest = growPartition(makeGrid(g.w, g.h, holes), rng, { ...opt.rest, minSize: opt.restLo, maxSize: opt.restHi }, 50);
    if (!rest) continue;
    for (let c = 0; c < g.cells; c++) if (rest[c] >= 0) labels[c] = id + rest[c];
    const out = relabel(labels);
    if (opt.maxRegions && Math.max(...out) >= opt.maxRegions) continue;
    if (noCross && hasCross(g, out)) continue;
    if (opt.rest && !acceptable(g, out, { minSize: Math.min(opt.sizeLo, opt.restLo), maxSize: Math.max(opt.sizeHi, opt.restHi), noRectangles: opt.rest.noRectangles, noCross: opt.rest.noCross, maxTips: opt.rest.maxTips })) continue;
    return out;
  }
  return null;
}

/** Check if any 2x2 fully-labeled block already forms a 4-wall cross. */
function hasCrossOnPartial(g: Grid, labels: Labels): boolean {
  for (let y = 1; y < g.h; y++) {
    for (let x = 1; x < g.w; x++) {
      const nw = (y - 1) * g.w + x - 1;
      const ne = nw + 1;
      const sw = nw + g.w;
      const se = sw + 1;
      const a = labels[nw];
      if (a < 0) continue;
      const b = labels[ne];
      if (b < 0 || b === a) continue;
      const d = labels[sw];
      if (d < 0 || d === a) continue;
      const e = labels[se];
      if (e >= 0 && e !== b && e !== d) return true;
    }
  }
  return false;
}

/** Random placement of an oriented shape on free cells; with `touching`, it must border one of those cells. */
function placeShape(g: Grid, free: Uint8Array, shape: readonly Pt[], rng: Rng, touching: readonly number[] | null, tries = 400): number[] | null {
  const touch = touching ? new Set(touching) : null;
  for (let t = 0; t < tries; t++) {
    const x0 = rng.int(g.w);
    const y0 = rng.int(g.h);
    const cells: number[] = [];
    for (const [dx, dy] of shape) {
      const x = x0 + dx;
      const y = y0 + dy;
      if (x < 0 || x >= g.w || y < 0 || y >= g.h || !free[y * g.w + x]) break;
      cells.push(y * g.w + x);
    }
    if (cells.length !== shape.length) continue;
    if (touch && !cells.some((c) => g.adj[c].some((n) => touch.has(n)))) continue;
    return cells;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Tiling with a shape bank.

/** Random free polyomino of a given size, by growth. */
export function randomShape(size: number, rng: Rng): ShapeKey {
  const pts: Pt[] = [[0, 0]];
  const has = new Set(['0,0']);
  while (pts.length < size) {
    const [x, y] = rng.pick(pts);
    const [dx, dy] = rng.pick([
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const);
    const k = `${x + dx},${y + dy}`;
    if (has.has(k)) continue;
    has.add(k);
    pts.push([x + dx, y + dy]);
  }
  return canonical(pts);
}

export interface BankOptions {
  /** number of shapes; default: drawn from the original game's distribution (1–3) */
  count?: number;
  /** optional size filter; default: the whole catalogue (1..17 cells) */
  minSize?: number;
  maxSize?: number;
  /** shapes to exclude (e.g. when drawing decoys) */
  exclude?: readonly ShapeKey[];
  /** keep only rectangles (Boxy) or only non-rectangles (Non-Boxy) */
  rectangles?: boolean;
}

/**
 * A bank drawn from the catalogue of shapes the original game uses, weighted
 * by how often each appears there. Falls back to rectangleBank or random shapes
 * if the catalogue has too few shapes in the size range.
 */
export function catalogBank(rng: Rng, opt: BankOptions): ShapeKey[] {
  const count = opt.count ?? weightedPick(rng, BANK_SIZE_WEIGHTS.filter(([n]) => n <= 3).map(([n, w]) => [n, n === 1 ? Math.round(w / 4) : w] as const));
  const lo = opt.minSize ?? 1;
  const hi = opt.maxSize ?? Infinity;
  const pool = BANK_CATALOG.filter((s) => s.size >= lo && s.size <= hi && !opt.exclude?.includes(s.key) && (opt.rectangles === undefined || isRectangleKey(s.key) === opt.rectangles));
  const out: ShapeKey[] = [];
  while (out.length < count && pool.length) {
    const total = pool.reduce((a, s) => a + s.weight, 0);
    let r = rng.next() * total;
    let i = 0;
    for (; i < pool.length - 1; i++) {
      r -= pool[i].weight;
      if (r < 0) break;
    }
    out.push(pool[i].key);
    pool.splice(i, 1);
  }
  if (out.length < count) {
    const capHi = Number.isFinite(hi) ? hi : Math.max(lo, 6);
    if (opt.rectangles === true) {
      const rects = rng.shuffle(rectangleBank(lo, capHi).filter((k) => !out.includes(k) && !opt.exclude?.includes(k)));
      for (const k of rects) {
        if (out.length >= count) break;
        out.push(k);
      }
    } else if (lo <= capHi) {
      const fallback = randomBank(count - out.length + 8, lo, Math.min(capHi, Math.max(lo, 8)), rng);
      for (const k of fallback) {
        if (out.length >= count) break;
        if (!out.includes(k) && !opt.exclude?.includes(k) && (opt.rectangles === undefined || isRectangleKey(k) === opt.rectangles)) out.push(k);
      }
    }
  }
  return out;
}

function weightedPick(rng: Rng, entries: readonly (readonly [number, number])[]): number {
  const total = entries.reduce((a, [, w]) => a + w, 0);
  let r = rng.next() * total;
  for (const [v, w] of entries) {
    r -= w;
    if (r < 0) return v;
  }
  return entries[entries.length - 1][0];
}

/** A bank of `count` distinct random (grown) shapes with sizes in [min,max]. */
export function randomBank(count: number, minSize: number, maxSize: number, rng: Rng): ShapeKey[] {
  const out = new Set<ShapeKey>();
  let guard = 0;
  while (out.size < count && guard++ < 1000) out.add(randomShape(rng.range(minSize, maxSize), rng));
  return [...out];
}

/**
 * Check whether any 2x2 vertex incident to cell `c` has 4 walls
 * (`nw !== ne && ne !== se && se !== sw && sw !== nw`), matching BrickyRule.
 */
function hasBrickyCrossAt(g: Grid, labels: Int32Array, c: number): boolean {
  const cx = c % g.w;
  const cy = (c - cx) / g.w;
  for (let dy = -1; dy <= 0; dy++) {
    const y = cy + dy;
    if (y < 0 || y + 1 >= g.h) continue;
    for (let dx = -1; dx <= 0; dx++) {
      const x = cx + dx;
      if (x < 0 || x + 1 >= g.w) continue;
      const nw = labels[y * g.w + x];
      if (nw < 0) continue;
      const ne = labels[y * g.w + x + 1];
      if (ne < 0 || ne === nw) continue;
      const sw = labels[(y + 1) * g.w + x];
      if (sw < 0 || sw === nw) continue;
      const se = labels[(y + 1) * g.w + x + 1];
      if (se >= 0 && se !== ne && se !== sw) return true;
    }
  }
  return false;
}

/**
 * Tile the grid using only shapes from the bank (each may be reused). Fills the
 * first empty cell in scan order with a random viable placement, backtracking.
 */
export function tilePartition(g: Grid, bank: ShapeKey[], rng: Rng, opt: Partial<PartitionOptions> = {}, nodeLimit = 20000): Labels | null {
  const labels = new Int32Array(g.cells).fill(-1);
  for (let c = 0; c < g.cells; c++) if (!g.active[c]) labels[c] = -2; // hole: never fillable
  // Placements anchored so that the shape's first (scan-order) cell is the anchor.
  const options: { key: ShapeKey; offsets: [number, number][] }[] = [];
  for (const key of bank) {
    for (const orient of keyOrientations(key)) {
      const [ox, oy] = orient[0];
      options.push({ key, offsets: orient.map(([x, y]) => [x - ox, y - oy]) });
    }
  }
  if (options.length === 0) return null;
  let nodes = 0;
  let nextId = 0;
  const sizeOf: number[] = [];
  const keyOf: ShapeKey[] = [];
  const usedKeys = opt.distinctShapes ? new Set<ShapeKey>() : null;
  let minTileLen = Infinity;
  let maxTileLen = 0;
  for (let i = 0; i < options.length; i++) {
    const l = options[i].offsets.length;
    if (l < minTileLen) minTileLen = l;
    if (l > maxTileLen) maxTileLen = l;
  }
  const scratchCells = new Int32Array(maxTileLen);
  const pocketSeen = new Int32Array(g.cells);
  let pocketStamp = 0;
  const pocketStack: number[] = [];

  /** Fast dead-pocket check: returns true if any empty neighbour sits in an isolated pocket < minTileLen. */
  const createsDeadPocket = (len: number): boolean => {
    if (minTileLen <= 1) return false;
    for (let i = 0; i < len; i++) {
      const nbs = g.adj[scratchCells[i]];
      for (let ni = 0; ni < nbs.length; ni++) {
        const start = nbs[ni];
        if (labels[start] !== -1) continue;
        const st = ++pocketStamp;
        pocketStack.length = 0;
        pocketStack.push(start);
        pocketSeen[start] = st;
        let count = 0;
        while (pocketStack.length > 0 && count < minTileLen) {
          const cur = pocketStack.pop()!;
          count++;
          const cNbs = g.adj[cur];
          for (let k = 0; k < cNbs.length; k++) {
            const nn = cNbs[k];
            if (labels[nn] === -1 && pocketSeen[nn] !== st) {
              pocketSeen[nn] = st;
              pocketStack.push(nn);
            }
          }
        }
        if (count < minTileLen) return true;
      }
    }
    return false;
  };

  // Pre-allocate index shuffle buffers per recursion depth to avoid `options.slice()` allocations.
  const optCount = options.length;
  const depthOrder: Int32Array[] = [];
  const getOrder = (depth: number): Int32Array => {
    let arr = depthOrder[depth];
    if (!arr) {
      arr = new Int32Array(optCount);
      for (let i = 0; i < optCount; i++) arr[i] = i;
      depthOrder[depth] = arr;
    }
    for (let i = optCount - 1; i > 0; i--) {
      const j = rng.int(i + 1);
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  };

  const rec = (startCell: number, depth: number): boolean => {
    if (++nodes > nodeLimit) return false;
    if ((nodes & 63) === 0 && opt.deadlineMs !== undefined && Date.now() >= opt.deadlineMs) {
      nodes = nodeLimit + 1;
      return false;
    }
    let first = -1;
    for (let c = startCell; c < g.cells; c++) if (labels[c] === -1) { first = c; break; }
    if (first < 0) return true;
    const fx = first % g.w;
    const fy = (first - fx) / g.w;
    const order = getOrder(depth);
    for (let oi = 0; oi < optCount; oi++) {
      const o = options[order[oi]];
      if (usedKeys && usedKeys.has(o.key)) continue;
      const offs = o.offsets;
      const len = offs.length;
      let ok = true;
      for (let i = 0; i < len; i++) {
        const x = fx + offs[i][0];
        const y = fy + offs[i][1];
        if (x < 0 || x >= g.w || y < 0 || y >= g.h) { ok = false; break; }
        const c = y * g.w + x;
        if (labels[c] !== -1) { ok = false; break; }
        scratchCells[i] = c;
      }
      if (!ok) continue;
      if (opt.sizeSeparation || opt.distinctNeighbours) {
        const key = o.key;
        for (let i = 0; i < len; i++) {
          const nbs = g.adj[scratchCells[i]];
          for (let ni = 0; ni < nbs.length; ni++) {
            const l = labels[nbs[ni]];
            if (l < 0) continue;
            if (opt.sizeSeparation && sizeOf[l] === len) { ok = false; break; }
            if (opt.distinctNeighbours && keyOf[l] === key) { ok = false; break; }
          }
          if (!ok) break;
        }
        if (!ok) continue;
      }
      const id = nextId++;
      sizeOf[id] = len;
      if (opt.distinctNeighbours) keyOf[id] = o.key;
      if (usedKeys) usedKeys.add(o.key);
      for (let i = 0; i < len; i++) labels[scratchCells[i]] = id;
      if (opt.noCross) {
        for (let i = 0; i < len; i++) {
          if (hasBrickyCrossAt(g, labels, scratchCells[i])) { ok = false; break; }
        }
      }
      if (ok && createsDeadPocket(len)) ok = false;
      if (ok && rec(first + 1, depth + 1)) return true;
      for (let i = 0; i < len; i++) labels[(fy + offs[i][1]) * g.w + (fx + offs[i][0])] = -1;
      if (usedKeys) usedKeys.delete(o.key);
      nextId--;
      if (nodes > nodeLimit) return false;
    }
    return false;
  };
  if (!rec(0, 0)) return null;
  for (let c = 0; c < g.cells; c++) if (labels[c] === -2) labels[c] = -1;
  const out = relabel(labels);
  const full: PartitionOptions = { minSize: 1, maxSize: g.cells, ...opt };
  return acceptable(g, out, full) ? out : null;
}

/**
 * Tile the board with the bank, turning the cells no placement covers into
 * holes (at most `holeBudget` of them), then keep the result only if the
 * board is still connected.
 */
export function tileWithHoles(
  g: Grid,
  bank: ShapeKey[],
  rng: Rng,
  holeBudget: number,
  nodeLimit = 40000,
  opt: { distinctNeighbours?: boolean; noCross?: boolean; deadlineMs?: number } = {},
): { labels: Labels; holes: number[] } | null {
  const labels = new Int32Array(g.cells).fill(-1);
  for (let c = 0; c < g.cells; c++) if (!g.active[c]) labels[c] = -2;
  const options: { key: ShapeKey; offsets: [number, number][] }[] = [];
  for (const key of bank) {
    for (const orient of keyOrientations(key)) {
      const [ox, oy] = orient[0];
      options.push({ key, offsets: orient.map(([x, y]) => [x - ox, y - oy]) });
    }
  }
  if (options.length === 0) return null;
  let nodes = 0;
  let nextId = 0;
  let holesUsed = 0;
  const keyOf: ShapeKey[] = [];
  const maxTileLen = options.reduce((m, o) => Math.max(m, o.offsets.length), 0);
  const scratchCells = new Int32Array(maxTileLen);
  const optCount = options.length;
  const depthOrder: Int32Array[] = [];
  const getOrder = (depth: number): Int32Array => {
    let arr = depthOrder[depth];
    if (!arr) {
      arr = new Int32Array(optCount);
      for (let i = 0; i < optCount; i++) arr[i] = i;
      depthOrder[depth] = arr;
    }
    for (let i = optCount - 1; i > 0; i--) {
      const j = rng.int(i + 1);
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  };

  const rec = (startCell: number, depth: number): boolean => {
    if (++nodes > nodeLimit) return false;
    if ((nodes & 63) === 0 && opt.deadlineMs !== undefined && Date.now() >= opt.deadlineMs) {
      nodes = nodeLimit + 1;
      return false;
    }
    let first = -1;
    for (let c = startCell; c < g.cells; c++) if (labels[c] === -1) { first = c; break; }
    if (first < 0) return true;
    const fx = first % g.w;
    const fy = (first - fx) / g.w;
    const order = getOrder(depth);
    for (let oi = 0; oi < optCount; oi++) {
      const o = options[order[oi]];
      const offs = o.offsets;
      const len = offs.length;
      let ok = true;
      for (let i = 0; i < len; i++) {
        const x = fx + offs[i][0];
        const y = fy + offs[i][1];
        if (x < 0 || x >= g.w || y < 0 || y >= g.h) { ok = false; break; }
        const c = y * g.w + x;
        if (labels[c] !== -1) { ok = false; break; }
        scratchCells[i] = c;
      }
      if (!ok) continue;
      if (opt.distinctNeighbours) {
        const key = o.key;
        for (let i = 0; i < len; i++) {
          const nbs = g.adj[scratchCells[i]];
          for (let ni = 0; ni < nbs.length; ni++) {
            const l = labels[nbs[ni]];
            if (l >= 0 && keyOf[l] === key) { ok = false; break; }
          }
          if (!ok) break;
        }
        if (!ok) continue;
        keyOf[nextId] = key;
      }
      const id = nextId++;
      for (let i = 0; i < len; i++) labels[scratchCells[i]] = id;
      if (opt.noCross) {
        for (let i = 0; i < len; i++) {
          if (hasBrickyCrossAt(g, labels, scratchCells[i])) { ok = false; break; }
        }
      }
      if (ok && rec(first + 1, depth + 1)) return true;
      for (let i = 0; i < len; i++) labels[(fy + offs[i][1]) * g.w + (fx + offs[i][0])] = -1;
      nextId--;
      if (nodes > nodeLimit) return false;
    }
    // no placement covers this cell: leave it out of the board
    if (holesUsed < holeBudget) {
      holesUsed++;
      labels[first] = -2;
      if (rec(first + 1, depth + 1)) return true;
      labels[first] = -1;
      holesUsed--;
    }
    return false;
  };
  if (!rec(0, 0)) return null;
  const active = new Uint8Array(g.cells);
  const holes: number[] = [];
  for (let c = 0; c < g.cells; c++) {
    if (labels[c] === -2) {
      labels[c] = -1;
      holes.push(c);
    } else active[c] = 1;
  }
  if (!isConnected(g.w, g.h, active)) return null;
  return { labels: relabel(labels), holes };
}

function shapeSizeOf(key: ShapeKey): number {
  return key.split(';').length;
}

/**
 * A partition into regions of exactly `n` cells.
 */
export function exactPartition(g: Grid, n: number, rng: Rng, opt: Partial<PartitionOptions> = {}): Labels | null {
  if (g.activeCount % n !== 0) return null;
  if (n <= 7) {
    const shapes = rng.shuffle(allPolyominoes(n).slice());
    for (let t = 0; t < 4; t++) {
      const labels = tilePartition(g, shapes, rng, { ...opt, minSize: n, maxSize: n }, 60000);
      if (labels) return labels;
    }
    return null;
  }
  return growPartition(g, rng, { ...opt, minSize: n, maxSize: n }, 400);
}

/** Does some vertex have four borders around it? */
export function hasCross(g: Grid, labels: Labels): boolean {
  for (let y = 1; y < g.h; y++) {
    for (let x = 1; x < g.w; x++) {
      const nw = (y - 1) * g.w + x - 1;
      const ne = nw + 1;
      const sw = nw + g.w;
      const se = sw + 1;
      if (!g.active[nw] || !g.active[ne] || !g.active[sw] || !g.active[se]) continue;
      if (labels[nw] !== labels[ne] && labels[ne] !== labels[se] && labels[se] !== labels[sw] && labels[sw] !== labels[nw]) return true;
    }
  }
  return false;
}

/** A binary colouring changes an even number of times around each
 * interior vertex. A uniform rim closes the loops along the frame.
 * Four-way contacts allow nested regions without a single huge sea. */
export function loopMosaic(g: Grid, rng: Rng): Labels {
  const colour = new Uint8Array(g.cells);
  for (let y = 1; y < g.h - 1; y++) for (let x = 1; x < g.w - 1; x++) {
    colour[y * g.w + x] = ((x + y) % 2) ^ Number(rng.chance(0.10));
  }
  const labels = new Int32Array(g.cells).fill(-1);
  let id = 0;
  for (let i = 0; i < g.cells; i++) {
    if (labels[i] >= 0) continue;
    labels[i] = id;
    const queue = [i];
    for (const c of queue) for (const n of g.adj[c]) {
      if (labels[n] < 0 && colour[n] === colour[c]) {
        labels[n] = id;
        queue.push(n);
      }
    }
    id++;
  }
  return labels;
}

export interface LoopyPartitionOptions {
  maxRegions?: number;
  deadlineMs?: number;
  minSize: number;
  maxSize: number;
  islands?: number;
  noCross?: boolean;
  noRectangles?: boolean;
  sizeSeparation?: boolean;
  distinctNeighbours?: boolean;
  distinctShapes?: boolean;
}

/**
 * A Loopy partition: borders form closed loops that never touch the frame,
 * so every region is an island in a sea. Islands are grown from cells that
 * keep a one-cell margin to the frame and to each other; when `noCross` is set
 * (Bricky), diagonal neighbours are also blocked so islands never meet at a
 * corner. What is left, connected through the margins, is the outer region.
 */
export function loopyPartition(g: Grid, rng: Rng, opt: LoopyPartitionOptions, attempts = 100): Labels | null {
  const inner = (c: number): boolean => {
    const x = c % g.w;
    const y = (c - x) / g.w;
    if (x === 0 || y === 0 || x === g.w - 1 || y === g.h - 1) return false;
    for (const n of [c - 1, c + 1, c - g.w, c + g.w]) if (!g.active[n]) return false;
    return true;
  };
  const innerCells = activeCells(g).filter(inner);
  const allActive = activeCells(g);
  for (let a = 0; a < attempts; a++) {
    if (opt.deadlineMs !== undefined && Date.now() >= opt.deadlineMs) break;
    const labels = new Int32Array(g.cells).fill(-1);
    const blocked = new Uint8Array(g.cells); // cells an island may not take (margins)
    const usedIslandKeys = opt.distinctShapes ? new Set<ShapeKey>() : null;
    let id = 1;
    // islands over roughly half the board; the rest is the sea between them
    const want = opt.islands ?? Math.max(1, Math.round(((0.7 + rng.next() * 0.7) * g.activeCount) / (opt.minSize + opt.maxSize)));
    const seeds = rng.shuffle(innerCells.slice());
    let placed = 0;
    for (const seed of seeds) {
      if (placed >= want) break;
      if (labels[seed] >= 0 || blocked[seed]) continue;
      const target = rng.range(opt.minSize, opt.maxSize);
      let cells: number[] = [];
      let accepted = false;
      const tries = opt.noRectangles || opt.distinctShapes ? 6 : 1;
      for (let t = 0; t < tries; t++) {
        cells = [seed];
        labels[seed] = id;
        while (cells.length < target) {
          const frontier: number[] = [];
          for (const c of cells) for (const n of g.adj[c]) if (labels[n] < 0 && !blocked[n] && inner(n)) frontier.push(n);
          if (!frontier.length) break;
          const pick = rng.pick(frontier);
          labels[pick] = id;
          cells.push(pick);
        }
        const okLen = cells.length >= opt.minSize;
        const okRect = !opt.noRectangles || !isRect(g.w, cells);
        const key = usedIslandKeys && okLen && okRect ? regionKey(g.w, cells) : null;
        const okShape = !usedIslandKeys || (key !== null && !usedIslandKeys.has(key));
        if (okLen && okRect && okShape) {
          if (usedIslandKeys && key) usedIslandKeys.add(key);
          accepted = true;
          break;
        }
        for (const c of cells) labels[c] = -1;
      }
      if (!accepted) continue;
      // margin: the edge-neighbours (and diagonals when Bricky/noCross) of the island stay outer
      for (const c of cells) {
        for (const n of g.adj[c]) if (labels[n] < 0) blocked[n] = 1;
        if (opt.noCross) {
          const cx = c % g.w;
          const cy = (c - cx) / g.w;
          for (let dy = -1; dy <= 1; dy += 2) {
            const ny = cy + dy;
            if (ny < 0 || ny >= g.h) continue;
            for (let dx = -1; dx <= 1; dx += 2) {
              const nx = cx + dx;
              if (nx < 0 || nx >= g.w) continue;
              const d = ny * g.w + nx;
              if (labels[d] < 0) blocked[d] = 1;
            }
          }
        }
      }
      id++;
      placed++;
    }
    if (placed === 0) continue;
    for (let c = 0; c < g.cells; c++) if (g.active[c] && labels[c] < 0) labels[c] = 0;
    // the outer region must be connected (an island ring could cut it)
    const outer = allActive.filter((c) => labels[c] === 0);
    if (!outer.length || (opt.maxRegions && (placed < 3 || placed+1 > opt.maxRegions || outer.length > Math.floor(.65*g.activeCount)))) continue;
    const seen = new Set<number>([outer[0]]);
    const stack = [outer[0]];
    while (stack.length) {
      const c = stack.pop()!;
      for (const n of g.adj[c]) if (labels[n] === 0 && !seen.has(n)) { seen.add(n); stack.push(n); }
    }
    if (seen.size !== outer.length) continue;
    const out = relabel(labels);
    if (
      (opt.noCross || opt.noRectangles || opt.sizeSeparation || opt.distinctNeighbours || opt.distinctShapes) &&
      !acceptable(g, out, {
        minSize: 1,
        maxSize: g.cells,
        noCross: opt.noCross,
        noRectangles: opt.noRectangles,
        sizeSeparation: opt.sizeSeparation,
        distinctNeighbours: opt.distinctNeighbours,
        distinctShapes: opt.distinctShapes,
      })
    ) {
      continue;
    }
    return out;
  }
  return null;
}

/**
 * A Mismatch partition that the borders alone pin: every polyomino of up to
 * `k` cells is used exactly once, so no region of up to 2k+1 cells can be cut
 * in two (one piece would repeat a small shape), and the rest of the board is
 * grown into distinct larger shapes of at most 2k+1 cells.
 */
export function mismatchPartition(g: Grid, rng: Rng, opt: { rectangles?: boolean; deadlineMs?: number } = {}, attempts = 60): Labels | null {
  const k = opt.rectangles ? (g.activeCount >= 60 ? 6 : 4) : g.activeCount >= 90 ? 4 : 3;
  const small: ShapeKey[] = [];
  for (let n = 1; n <= k; n++) small.push(...(opt.rectangles ? allPolyominoes(n).filter(isRectangleKey) : allPolyominoes(n)));
  const restLo = k + 1;
  const restHi = 2 * k + 1;
  for (let a = 0; a < attempts; a++) {
    if (opt.deadlineMs !== undefined && Date.now() >= opt.deadlineMs) break;
    const labels = new Int32Array(g.cells).fill(-1);
    const free = g.active.slice();
    let id = 0;
    let ok = true;
    const order = rng.shuffle(small.slice()).sort((a, b) => shapeSizeOf(b) - shapeSizeOf(a));
    for (const key of order) {
      let cells: number[] | null = null;
      for (const orient of rng.shuffle(keyOrientations(key).slice())) {
        cells = placeShape(g, free, orient, rng, null, 200);
        if (cells) break;
      }
      if (!cells) { ok = false; break; }
      for (const c of cells) { free[c] = 0; labels[c] = id; }
      id++;
    }
    if (!ok) continue;
    const holes: number[] = [];
    for (let c = 0; c < g.cells; c++) if (!free[c]) holes.push(c);
    if (holes.length === g.cells) return relabel(labels);
    const restGrid = makeGrid(g.w, g.h, holes);
    if (restGrid.activeCount < restLo) continue;
    const rest = opt.rectangles
      ? tilePartition(restGrid, rectangleBank(restLo, restHi), rng, { distinctShapes: true, deadlineMs: opt.deadlineMs }, 5000)
      : growPartition(restGrid, rng, { minSize: restLo, maxSize: restHi, distinctShapes: true, deadlineMs: opt.deadlineMs }, 40);
    if (!rest) continue;
    for (let c = 0; c < g.cells; c++) if (rest[c] >= 0) labels[c] = id + rest[c];
    const out = relabel(labels);
    const keys = regionsOf(out).map((r) => regionKey(g.w, r));
    if (new Set(keys).size !== keys.length) continue;
    return out;
  }
  return null;
}

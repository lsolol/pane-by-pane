import type { Rng } from '../random.ts';

/**
 * Random "nice" irregular boards: a rectangle with some cells removed.
 *
 * Niceness rules (so boards look designed, not random):
 *   - symmetric under left-right and/or top-bottom mirroring
 *   - the active cells stay connected
 *   - no dead ends: every active cell keeps at least 2 active neighbours
 *   - cells are only removed from the outside in (notches, cut corners),
 *     plus optionally one symmetric interior hole
 *   - finally a few asymmetric tweaks (a cell punched out or restored) so
 *     boards are not all mirror images — the original game's boards mostly
 *     are not perfectly symmetric
 */
export type Symmetry = 'lr' | 'tb' | 'both';

export interface MaskOptions {
  /** fraction of cells to remove (default: random in 0.08..0.22) */
  ratio?: number;
  /** Leave a larger connected interior for advanced deductions. */
  light?: boolean;
  /** which symmetry to enforce (default: random) */
  symmetry?: Symmetry;
  /** allow one interior hole (default true) */
  interiorHole?: boolean;
  /** asymmetric tweaks applied after the symmetric base (default: random 0..3) */
  asymmetry?: number;
}

// Reusable BFS/DFS stamp buffer to avoid allocating Uint8Array(cells) on every isNice/isConnected check.
let stampBuf = new Int32Array(0);
let stampCur = 0;
const dfsStack: number[] = [];

function nextStamp(cells: number): number {
  if (stampBuf.length < cells) {
    stampBuf = new Int32Array(cells);
    stampCur = 0;
  }
  if (stampCur >= 0x7fffffff) {
    stampBuf.fill(0);
    stampCur = 0;
  }
  return ++stampCur;
}

/** O(1) degree check for a single active cell. */
function degreeAtLeast2(w: number, cells: number, active: Uint8Array, c: number): boolean {
  const x = c % w;
  let n = 0;
  if (x > 0 && active[c - 1]) n++;
  if (x < w - 1 && active[c + 1]) n++;
  if (c >= w && active[c - w]) n++;
  if (c + w < cells && active[c + w]) n++;
  return n >= 2;
}

/**
 * Fast incremental niceness check after removing `removedCells` from an already-nice `active` grid.
 * Checks only affected neighbours' degrees in O(1) before running connectivity DFS.
 */
function isNiceAfterRemoval(w: number, h: number, active: Uint8Array, removedCells: readonly number[]): boolean {
  const cells = w * h;
  for (let i = 0; i < removedCells.length; i++) {
    const c = removedCells[i];
    const x = c % w;
    if (x > 0 && active[c - 1] && !degreeAtLeast2(w, cells, active, c - 1)) return false;
    if (x < w - 1 && active[c + 1] && !degreeAtLeast2(w, cells, active, c + 1)) return false;
    if (c >= w && active[c - w] && !degreeAtLeast2(w, cells, active, c - w)) return false;
    if (c + w < cells && active[c + w] && !degreeAtLeast2(w, cells, active, c + w)) return false;
  }
  return isConnected(w, h, active);
}

/** Returns the list of hole cells (indices `y*w+x`). */
export function randomMask(w: number, h: number, rng: Rng, opt: MaskOptions = {}): number[] {
  const ratio = opt.ratio ?? (opt.light ? 0.03 + rng.next() * 0.05 : 0.08 + rng.next() * 0.14);
  const symmetry: Symmetry = opt.symmetry ?? rng.pick<Symmetry>(['lr', 'tb', 'both', 'both']);
  const cells = w * h;
  const active = new Uint8Array(cells).fill(1);
  const target = Math.round(cells * ratio);
  let removed = 0;

  const idx = (x: number, y: number) => y * w + x;
  const orbit = (c: number): number[] => {
    const x = c % w;
    const y = (c - x) / w;
    const set = new Set<number>([c]);
    if (symmetry === 'lr' || symmetry === 'both') set.add(idx(w - 1 - x, y));
    if (symmetry === 'tb' || symmetry === 'both') set.add(idx(x, h - 1 - y));
    if (symmetry === 'both') set.add(idx(w - 1 - x, h - 1 - y));
    return [...set];
  };
  const outsideSides = (c: number): number => {
    const x = c % w;
    let n = 0;
    if (x === 0 || !active[c - 1]) n++;
    if (x === w - 1 || !active[c + 1]) n++;
    if (c < w || !active[c - w]) n++;
    if (c + w >= cells || !active[c + w]) n++;
    return n;
  };
  const hasActiveNeighbour = (c: number): boolean => {
    const x = c % w;
    return (
      (x > 0 && active[c - 1] === 1) ||
      (x < w - 1 && active[c + 1] === 1) ||
      (c >= w && active[c - w] === 1) ||
      (c + w < cells && active[c + w] === 1)
    );
  };

  const tryRemove = (c: number): boolean => {
    const orb = orbit(c);
    if (orb.some((o) => !active[o])) return false;
    if (removed + orb.length > target + 1) return false;
    for (const o of orb) active[o] = 0;
    if (isNiceAfterRemoval(w, h, active, orb)) {
      removed += orb.length;
      return true;
    }
    for (const o of orb) active[o] = 1;
    return false;
  };

  // Optional interior hole first (it needs room).
  if ((opt.interiorHole ?? true) && cells >= 30 && rng.chance(0.5)) {
    const interior: number[] = [];
    for (let c = 0; c < cells; c++) {
      const x = c % w;
      const y = (c - x) / w;
      if (x > 0 && y > 0 && x < w - 1 && y < h - 1 && outsideSides(c) === 0) interior.push(c);
    }
    for (let t = 0; t < 10 && interior.length; t++) if (tryRemove(rng.pick(interior))) break;
  }

  // Erode from the outside, preferring corner-like cells.
  const candidates: number[] = [];
  for (let t = 0; t < 200 && removed < target; t++) {
    candidates.length = 0;
    for (let c = 0; c < cells; c++) {
      if (!active[c]) continue;
      const sides = outsideSides(c);
      if (sides === 0) continue;
      candidates.push(c);
      if (sides >= 2) candidates.push(c, c); // weight corners ×3
    }
    if (!candidates.length) break;
    tryRemove(rng.pick(candidates));
  }

  // Asymmetric tweaks: punch a single cell (edge or interior) or restore a
  // removed cell, keeping the board nice. Each tweak breaks the mirror symmetry
  // locally, which is what makes boards look designed rather than stamped.
  const tweaks = opt.asymmetry ?? rng.int(4);
  const single = [0];
  for (let t = 0, done = 0; t < 40 && done < tweaks; t++) {
    if (rng.chance(0.5)) {
      const c = rng.int(cells);
      if (!active[c] || removed >= cells * 0.35) continue;
      active[c] = 0;
      single[0] = c;
      if (isNiceAfterRemoval(w, h, active, single)) {
        removed++;
        done++;
      } else active[c] = 1;
    } else {
      const c = rng.int(cells);
      if (active[c] || !hasActiveNeighbour(c)) continue;
      active[c] = 1;
      if (degreeAtLeast2(w, cells, active, c)) {
        removed--;
        done++;
      } else active[c] = 0;
    }
  }

  const holes: number[] = [];
  for (let c = 0; c < cells; c++) if (!active[c]) holes.push(c);
  return holes;
}

/** Connected, and every active cell has at least two active neighbours. */
export function isNice(w: number, h: number, active: Uint8Array): boolean {
  const cells = w * h;
  let start = -1;
  let count = 0;
  for (let c = 0; c < cells; c++) {
    if (!active[c]) continue;
    count++;
    if (start < 0) start = c;
    if (!degreeAtLeast2(w, cells, active, c)) return false;
  }
  if (count === 0) return false;
  const st = nextStamp(cells);
  const seen = stampBuf;
  dfsStack.length = 0;
  dfsStack.push(start);
  seen[start] = st;
  let reached = 0;
  while (dfsStack.length) {
    const c = dfsStack.pop()!;
    reached++;
    const x = c % w;
    if (x > 0) {
      const n = c - 1;
      if (active[n] && seen[n] !== st) { seen[n] = st; dfsStack.push(n); }
    }
    if (x < w - 1) {
      const n = c + 1;
      if (active[n] && seen[n] !== st) { seen[n] = st; dfsStack.push(n); }
    }
    if (c >= w) {
      const n = c - w;
      if (active[n] && seen[n] !== st) { seen[n] = st; dfsStack.push(n); }
    }
    if (c + w < cells) {
      const n = c + w;
      if (active[n] && seen[n] !== st) { seen[n] = st; dfsStack.push(n); }
    }
  }
  return reached === count;
}

/**
 * Punch a few more cells out of a board until its active cell count is a
 * multiple of `unit` (every region of a Precision N board has N cells, so the
 * board must have a multiple of N; likewise a bank whose shapes' sizes share a
 * common factor). Cells go from the outside in, keeping the board nice; the
 * original's Precision boards are cut to size this way (a 60-cell 10x6 for
 * 4s, an 85-cell 11x11 outline for 5s). Returns null when no nice board of
 * the right count is found.
 */
export function punchToMultiple(w: number, h: number, holes: readonly number[], unit: number, rng: Rng): number[] | null {
  const cells = w * h;
  const active = new Uint8Array(cells).fill(1);
  for (const c of holes) active[c] = 0;
  let count = 0;
  for (let c = 0; c < cells; c++) count += active[c];
  if (unit <= 1 || count % unit === 0) return [...holes];
  const sides = (c: number): number => {
    const x = c % w;
    let n = 0;
    if (x === 0 || !active[c - 1]) n++;
    if (x === w - 1 || !active[c + 1]) n++;
    if (c < w || !active[c - w]) n++;
    if (c + w >= cells || !active[c + w]) n++;
    return n;
  };
  const candidates: number[] = [];
  const single = [0];
  for (let t = 0; t < 400 && count % unit !== 0; t++) {
    candidates.length = 0;
    for (let c = 0; c < cells; c++) {
      if (!active[c]) continue;
      const s = sides(c);
      if (s === 0) continue;
      candidates.push(c);
      if (s >= 2) candidates.push(c, c);
    }
    if (!candidates.length) break;
    const c = rng.pick(candidates);
    active[c] = 0;
    single[0] = c;
    if (isNiceAfterRemoval(w, h, active, single)) count--;
    else active[c] = 1;
  }
  if (count % unit !== 0) return null;
  const out: number[] = [];
  for (let c = 0; c < cells; c++) if (!active[c]) out.push(c);
  return out;
}

/** The active cells form one connected piece (no niceness requirement). */
export function isConnected(w: number, h: number, active: Uint8Array): boolean {
  const cells = w * h;
  let start = -1;
  let count = 0;
  for (let c = 0; c < cells; c++) if (active[c]) { count++; if (start < 0) start = c; }
  if (count === 0) return false;
  const st = nextStamp(cells);
  const seen = stampBuf;
  dfsStack.length = 0;
  dfsStack.push(start);
  seen[start] = st;
  let reached = 0;
  while (dfsStack.length) {
    const c = dfsStack.pop()!;
    reached++;
    const x = c % w;
    if (x > 0) {
      const n = c - 1;
      if (active[n] && seen[n] !== st) { seen[n] = st; dfsStack.push(n); }
    }
    if (x < w - 1) {
      const n = c + 1;
      if (active[n] && seen[n] !== st) { seen[n] = st; dfsStack.push(n); }
    }
    if (c >= w) {
      const n = c - w;
      if (active[n] && seen[n] !== st) { seen[n] = st; dfsStack.push(n); }
    }
    if (c + w < cells) {
      const n = c + w;
      if (active[n] && seen[n] !== st) { seen[n] = st; dfsStack.push(n); }
    }
  }
  return reached === count;
}

/**
 * Punch cells out from the outside in until at most `maxCells` remain (and a
 * multiple of `unit`), keeping the board nice. Mismatch with Precision N
 * cannot use more regions than there are polyominoes of N cells (five of
 * four, twelve of five), so the board has to be that small.
 */
export function punchToAtMost(w: number, h: number, holes: readonly number[], maxCells: number, unit: number, rng: Rng): number[] | null {
  const cells = w * h;
  const active = new Uint8Array(cells).fill(1);
  for (const c of holes) active[c] = 0;
  let count = 0;
  for (let c = 0; c < cells; c++) count += active[c];
  const target = Math.floor(Math.min(count, maxCells) / unit) * unit;
  if (target < unit) return null;
  const sides = (c: number): number => {
    const x = c % w;
    let n = 0;
    if (x === 0 || !active[c - 1]) n++;
    if (x === w - 1 || !active[c + 1]) n++;
    if (c < w || !active[c - w]) n++;
    if (c + w >= cells || !active[c + w]) n++;
    return n;
  };
  const candidates: number[] = [];
  const single = [0];
  for (let t = 0; t < 2000 && count > target; t++) {
    candidates.length = 0;
    for (let c = 0; c < cells; c++) {
      if (!active[c]) continue;
      const s = sides(c);
      if (s === 0) continue;
      candidates.push(c);
      if (s >= 2) candidates.push(c, c);
    }
    if (!candidates.length) break;
    const c = rng.pick(candidates);
    active[c] = 0;
    single[0] = c;
    if (isNiceAfterRemoval(w, h, active, single)) count--;
    else active[c] = 1;
  }
  if (count !== target) return null;
  const out: number[] = [];
  for (let c = 0; c < cells; c++) if (!active[c]) out.push(c);
  return out;
}

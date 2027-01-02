import type { CalipersRule } from './dlc.ts';
import type { Grid } from '../grid.ts';
import { otherCell } from '../grid.ts';
import { allPolyominoes, canonical, isRectangleKey, type Pt, type ShapeKey } from '../shape.ts';
import { JOIN, UNKNOWN, WALL, type Comp, type State } from '../state.ts';
import type { Labels } from '../types.ts';
import type { Deduction, RegionSizes, Rule } from './rule.ts';

const NON_RECT_3: ShapeKey[] = allPolyominoes(3).filter((k) => !isRectangleKey(k));
const NON_RECT_4: ShapeKey[] = allPolyominoes(4).filter((k) => !isRectangleKey(k));

const rectShapeCache = new Map<string, ShapeKey[]>();
function rectKeysInRange(lo: number, hi: number, maxW: number, maxH: number): ShapeKey[] {
  const smallLim = Math.min(maxW, maxH);
  const largeLim = Math.max(maxW, maxH);
  const key = `${lo}:${hi}:${smallLim}:${largeLim}`;
  let hit = rectShapeCache.get(key);
  if (hit) return hit;
  hit = [];
  for (let w = 1; w <= smallLim; w++) {
    for (let h = w; h <= largeLim; h++) {
      const area = w * h;
      if (area > hi) break;
      if (area < lo) continue;
      const pts: Pt[] = [];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) pts.push([x, y]);
      hit.push(canonical(pts));
    }
  }
  rectShapeCache.set(key, hit);
  return hit;
}

/** Bounding box of a cell set. */
function bbox(w: number, cells: readonly number[]): { x0: number; x1: number; y0: number; y1: number } {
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
  return { x0, x1, y0, y1 };
}

export function isRectangle(w: number, cells: readonly number[]): boolean {
  const b = bbox(w, cells);
  return (b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1) === cells.length;
}

/**
 * Cap on the rectangles enumerated for one component per round. A cell with
 * a loose upper bound could be part of hundreds of rectangles and the
 * enumeration would say nothing; a numbered or nearly full component has a
 * handful, and those are the telling ones.
 */
interface BoxyScratch {
  inter: Int32Array;
  seenStamp: Int32Array;
  stamp: number;
}
const boxyScratchCache = new WeakMap<Grid, BoxyScratch>();
function boxyScratchFor(g: Grid): BoxyScratch {
  let s = boxyScratchCache.get(g);
  if (!s) {
    s = { inter: new Int32Array(g.cells), seenStamp: new Int32Array(g.cells), stamp: 0 };
    boxyScratchCache.set(g, s);
  }
  return s;
}

const MAX_RECTS = 60;

/**
 * Boxy: every region is a rectangle. A component's bounding box is part of
 * its final region, so every cell in the box joins (tier 1, `boxy-fill`);
 * the rectangles that could still be the final region are enumerated like
 * shape placements: cells in all of them join, cells in none are walled off.
 */
export class BoxyRule implements Rule {
  readonly kind = 'boxy';
  calipers?: CalipersRule;
  private readonly ownerCells: number[] | null;
  private readonly hasShapeRule: boolean;
  private conflictRules: Rule[] = [];

  constructor(ownerCells: number[] | null = null, hasShapeRule = false) {
    this.ownerCells = ownerCells && ownerCells.length >= 2 ? ownerCells : null;
    this.hasShapeRule = hasShapeRule;
  }

  setConflictRules(rules: Rule[]): void {
    this.conflictRules = rules.filter((r) => r.mergeConflict !== undefined && r !== this);
  }

  private hasConflict(state: State, A: Comp, B: Comp): boolean {
    if (state.mergeConflict(A, B)) return true;
    for (let i = 0; i < this.conflictRules.length; i++) {
      if (this.conflictRules[i].mergeConflict!(state, A, B)) return true;
    }
    return false;
  }

  init(state: State): boolean {
    for (const comp of state.comps.values()) if (!this.dropNonRect(state, comp)) return false;
    return true;
  }

  private dropNonRect(state: State, comp: Comp): boolean {
    if (!comp.shapes) return true;
    let hasBad = false;
    for (const k of comp.shapes) {
      if (!isRectangleKey(k)) { hasBad = true; break; }
    }
    if (!hasBad) return true;
    for (const k of [...comp.shapes]) if (!isRectangleKey(k) && !state.excludeShape(comp, k)) return false;
    return true;
  }

  regionSizes(): RegionSizes {
    return {};
  }

  propagate(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    for (const rawComp of state.comps.values()) {
      if (!this.dropNonRect(state, rawComp)) return false;
      let comp = state.compById[rawComp.id]!;
      if (comp.shapes === null && ((comp.lo === comp.hi && comp.lo <= 12) || (this.hasShapeRule && comp.hi <= 10))) {
        const rects = rectKeysInRange(comp.lo, comp.hi, g.w, g.h).filter((k) => !comp.notShapes.has(k));
        if (!state.restrictShapes(comp, rects)) return false;
        comp = state.compById[comp.id]!;
      }
      const b = bbox(g.w, comp.cells);
      const area = (b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1);
      if (!state.narrow(comp, area, comp.hi)) return false;
      comp = state.compById[comp.id]!;
      if (area > comp.cells.length) {
        // fill the box
        for (let y = b.y0; y <= b.y1; y++) {
          for (let x = b.x0; x <= b.x1; x++) {
            const c = y * g.w + x;
            if (!g.active[c]) return false;
            const oc = state.comp(c);
            if (oc !== comp && state.mergeConflict(comp, oc)) return false;
            const es = g.adjEdge[c];
            for (let i = 0; i < es.length; i++) {
              const o = g.adj[c][i];
              const ox = o % g.w;
              const oy = (o - ox) / g.w;
              if (ox < b.x0 || ox > b.x1 || oy < b.y0 || oy > b.y1 || o < c) continue;
              const v = state.edge[es[i]];
              if (v === WALL) return false;
              if (v === UNKNOWN) out.push({ edge: es[i], value: JOIN, technique: 'boxy-fill', tier: 1 });
            }
          }
        }
        continue; // the box joins first; growth is judged next round
      }
      if (state.isClosed(comp) || comp.cells.length === comp.hi) continue;
      if (state.proofCap !== 0 && !this.rectangles(state, comp, b, out)) return false;
    }
    if ((state.proofCap ?? 2) >= 2 && !this.uniqueOwner(state, out)) return false;
    return true;
  }

  /** Collect all valid bounding rectangles for `comp` if within MAX_RECTS; null if > MAX_RECTS. */
  ownerRectangles(state: State, cell: number): number[][] | undefined {
    const comp = state.comp(cell);
    const rects = this.collectRects(state, comp, bbox(state.grid.w, comp.cells), 8000);
    return rects?.map(({x0,x1,y0,y1}) => {
      const cells: number[] = [];
      for (let y=y0;y<=y1;y++) for (let x=x0;x<=x1;x++) cells.push(y*state.grid.w+x);
      return cells;
    });
  }

  private collectRects(
    state: State,
    comp: Comp,
    b: ReturnType<typeof bbox>,
    limit = MAX_RECTS,
  ): { x0: number; x1: number; y0: number; y1: number }[] | null {
    const g = state.grid;
    const h = b.y1 - b.y0 + 1;
    const w = b.x1 - b.x0 + 1;
    const aspect = this.calipers?.componentAspect(comp);
    if (aspect === false) return [];
    const fits = (x: number, y: number) => !aspect || aspect === (x === y ? 'equal' : x > y ? 'wide' : 'tall');
    if (state.isClosed(comp) || comp.cells.length === comp.hi) {
      if (!fits(w, h) || w * h !== comp.cells.length || w * h < comp.lo || w * h > comp.hi) return [];
      return [b];
    }
    const spans = (len: number, lo0: number, hi0: number, size: number) =>
      Math.max(0, Math.min(lo0, size - len) - Math.max(0, hi0 - len + 1) + 1);
    let combos = 0;
    for (let rw = w; rw <= g.w && combos <= limit; rw++) {
      const cx = spans(rw, b.x0, b.x1, g.w);
      if (!cx) continue;
      for (let rh = h; rh <= g.h; rh++) {
        const area = rw * rh;
        if (area > comp.hi) break;
        if (area < comp.lo) continue;
        if (!fits(rw, rh)) continue;
        combos += cx * spans(rh, b.y0, b.y1, g.h);
      }
    }
    if (combos > limit) return null;
    const rects: { x0: number; x1: number; y0: number; y1: number }[] = [];
    this.resetConflicts(g.cells);
    for (let x0 = b.x0; x0 >= 0; x0--) {
      for (let x1 = b.x1; x1 < g.w; x1++) {
        const rw = x1 - x0 + 1;
        if (rw * h > comp.hi) break;
        for (let y0 = b.y0; y0 >= 0; y0--) {
          for (let y1 = b.y1; y1 < g.h; y1++) {
            const area = rw * (y1 - y0 + 1);
            if (area > comp.hi) break;
            if (area < comp.lo) continue;
            if (!fits(rw, y1 - y0 + 1)) continue;
            if (!this.rectOk(state, comp, x0, x1, y0, y1)) continue;
            rects.push({ x0, x1, y0, y1 });
          }
        }
      }
    }
    return rects;
  }

  /**
   * boxy-unique-owner (tier 3): when a complete pairwise-conflicting set of
   * owner components accounts for every region on the board, every active cell
   * must be covered by at least one owner's valid rectangles, and a cell covered
   * by only one owner forces that owner's rectangles to contain it.
   */
  private uniqueOwner(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    const owners: Comp[] = [];
    const seenOwner = new Set<number>();
    if (this.ownerCells) {
      for (const c of this.ownerCells) {
        const comp = state.comp(c);
        if (!seenOwner.has(comp.id)) {
          seenOwner.add(comp.id);
          owners.push(comp);
        }
      }
    } else {
      let sum = 0;
      const exact: Comp[] = [];
      for (const comp of state.comps.values()) {
        if (comp.lo === comp.hi && comp.lo >= 2) {
          exact.push(comp);
          sum += comp.lo;
        }
      }
      if (sum !== g.activeCount || exact.length < 2) return true;
      let pairwise = true;
      for (let i = 0; i < exact.length && pairwise; i++) {
        for (let j = i + 1; j < exact.length; j++) {
          if (!this.hasConflict(state, exact[i], exact[j])) { pairwise = false; break; }
        }
      }
      if (!pairwise) return true;
      owners.push(...exact);
    }
    if (owners.length < 2) return true;
    for (let i = 0; i < owners.length; i++) {
      for (let j = i + 1; j < owners.length; j++) {
        if (!this.hasConflict(state, owners[i], owners[j])) return true;
      }
    }
    const ownerRects: { x0: number; x1: number; y0: number; y1: number }[][] = [];
    const coverCount = new Int32Array(g.cells);
    const soleOwner = new Int32Array(g.cells).fill(-1);
    const scratch = boxyScratchFor(g);
    for (let oi = 0; oi < owners.length; oi++) {
      const comp = owners[oi];
      const rects = this.collectRects(state, comp, bbox(g.w, comp.cells));
      if (rects === null) return true; // incomplete enumeration: abort safely
      if (rects.length === 0) return false;
      ownerRects.push(rects);
      if (scratch.stamp >= 0x7fffffff) { scratch.seenStamp.fill(0); scratch.stamp = 0; }
      const st = ++scratch.stamp;
      for (let ri = 0; ri < rects.length; ri++) {
        const r = rects[ri];
        for (let y = r.y0; y <= r.y1; y++) {
          for (let x = r.x0; x <= r.x1; x++) {
            const c = y * g.w + x;
            if (scratch.seenStamp[c] !== st) {
              scratch.seenStamp[c] = st;
              coverCount[c]++;
              soleOwner[c] = oi;
            }
          }
        }
      }
    }

    const forcedForOwner: number[][] = Array.from({ length: owners.length }, () => []);
    for (let c = 0; c < g.cells; c++) {
      if (!g.active[c]) continue;
      if (coverCount[c] === 0) return false;
      if (coverCount[c] === 1) {
        const oi = soleOwner[c];
        if (state.compOf[c] !== owners[oi].id) forcedForOwner[oi].push(c);
      }
    }

    for (let e = 0; e < g.edges; e++) {
      if (state.edge[e] !== UNKNOWN) continue;
      const a = g.edgeA[e];
      const b = g.edgeB[e];
      if (coverCount[a] === 1 && coverCount[b] === 1 && soleOwner[a] !== soleOwner[b]) {
        out.push({ edge: e, value: WALL, technique: 'boxy-unique-owner', tier: 3 });
      }
    }

    for (let oi = 0; oi < owners.length; oi++) {
      const forced = forcedForOwner[oi];
      if (forced.length === 0) continue;
      const comp = owners[oi];
      const filtered = ownerRects[oi].filter((r) => {
        for (const fc of forced) {
          const fx = fc % g.w;
          const fy = (fc - fx) / g.w;
          if (fx < r.x0 || fx > r.x1 || fy < r.y0 || fy > r.y1) return false;
        }
        return true;
      });
      if (filtered.length === 0) return false;
      if (scratch.stamp >= 0x7fffffff) { scratch.seenStamp.fill(0); scratch.stamp = 0; }
      const st = ++scratch.stamp;
      const count = filtered.length;
      for (const r of filtered) {
        for (let y = r.y0; y <= r.y1; y++) {
          for (let x = r.x0; x <= r.x1; x++) {
            const c = y * g.w + x;
            if (scratch.seenStamp[c] !== st) {
              scratch.seenStamp[c] = st;
              scratch.inter[c] = 1;
            } else {
              scratch.inter[c]++;
            }
          }
        }
      }
      for (const c of comp.cells) {
        const es = g.adjEdge[c];
        for (let i = 0; i < es.length; i++) {
          const e = es[i];
          if (state.edge[e] !== UNKNOWN) continue;
          const o = g.adj[c][i];
          if (scratch.seenStamp[o] !== st) out.push({ edge: e, value: WALL, technique: 'boxy-unique-owner', tier: 3 });
          else if (scratch.inter[o] === count) out.push({ edge: e, value: JOIN, technique: 'boxy-unique-owner', tier: 3 });
        }
      }
      const r0 = filtered[0];
      for (let y = r0.y0; y <= r0.y1; y++) {
        for (let x = r0.x0; x <= r0.x1; x++) {
          const c = y * g.w + x;
          if (scratch.seenStamp[c] !== st || scratch.inter[c] !== count) continue;
          const es = g.adjEdge[c];
          for (let i = 0; i < es.length; i++) {
            const e = es[i];
            if (state.edge[e] !== UNKNOWN) continue;
            const o = g.adj[c][i];
            if (scratch.seenStamp[o] === st && scratch.inter[o] === count) {
              out.push({ edge: e, value: JOIN, technique: 'boxy-unique-owner', tier: 3 });
            }
          }
        }
      }
    }
    return true;
  }

  /** Enumerate the rectangles that could be the final region of a rectangular component. */
  private rectangles(state: State, comp: Comp, b: ReturnType<typeof bbox>, out: Deduction[]): boolean {
    const g = state.grid;
    const h = b.y1 - b.y0 + 1;
    const w = b.x1 - b.x0 + 1;
    const aspect = this.calipers?.componentAspect(comp);
    if (aspect === false) return false;
    const fits = (x: number, y: number) => !aspect || aspect === (x === y ? 'equal' : x > y ? 'wide' : 'tall');
    // count the rectangles containing the box with an area in [lo, hi] before enumerating them
    const spans = (len: number, lo0: number, hi0: number, size: number) => Math.max(0, Math.min(lo0, size - len) - Math.max(0, hi0 - len + 1) + 1);
    let combos = 0;
    for (let rw = w; rw <= g.w && combos <= MAX_RECTS; rw++) {
      const cx = spans(rw, b.x0, b.x1, g.w);
      if (!cx) continue;
      for (let rh = h; rh <= g.h; rh++) {
        const area = rw * rh;
        if (area > comp.hi) break;
        if (area < comp.lo) continue;
        if (!fits(rw, rh)) continue;
        combos += cx * spans(rh, b.y0, b.y1, g.h);
      }
    }
    if (combos > MAX_RECTS) return true;
    const scratch = boxyScratchFor(g);
    if (scratch.stamp >= 0x7fffffff) {
      scratch.seenStamp.fill(0);
      scratch.stamp = 0;
    }
    const stamp = ++scratch.stamp;
    const inter = scratch.inter;
    const seen = scratch.seenStamp;
    let count = 0;
    this.resetConflicts(g.cells);
    for (let x0 = b.x0; x0 >= 0; x0--) {
      for (let x1 = b.x1; x1 < g.w; x1++) {
        const rw = x1 - x0 + 1;
        if (rw * h > comp.hi) break;
        for (let y0 = b.y0; y0 >= 0; y0--) {
          for (let y1 = b.y1; y1 < g.h; y1++) {
            const area = rw * (y1 - y0 + 1);
            if (area > comp.hi) break;
            if (area < comp.lo) continue;
            if (!fits(rw, y1 - y0 + 1)) continue;
            if (!this.rectOk(state, comp, x0, x1, y0, y1)) continue;
            count++;
            for (let y = y0; y <= y1; y++) {
              for (let x = x0; x <= x1; x++) {
                const c = y * g.w + x;
                if (seen[c] !== stamp) {
                  seen[c] = stamp;
                  inter[c] = 1;
                } else {
                  inter[c]++;
                }
              }
            }
          }
        }
      }
    }
    if (count === 0) return false;
    for (const c of comp.cells) {
      const es = g.adjEdge[c];
      for (let i = 0; i < es.length; i++) {
        if (state.edge[es[i]] !== UNKNOWN) continue;
        const o = g.adj[c][i];
        if (seen[o] !== stamp) out.push({ edge: es[i], value: WALL, technique: 'shape-place', tier: 3, source: comp.cells[0], count });
        else if (inter[o] === count) out.push({ edge: es[i], value: JOIN, technique: 'shape-place', tier: 3, source: comp.cells[0], count });
      }
    }
    return true;
  }

  private conflicts = new Int8Array(0);

  // One enumeration has a fixed base and reads an unchanged state.
  private resetConflicts(size: number): void {
    if (this.conflicts.length < size) this.conflicts = new Int8Array(size);
    else this.conflicts.fill(0);
  }

  /** Could this rectangle be the final region of `comp`? */
  private rectOk(state: State, comp: Comp, x0: number, x1: number, y0: number, y1: number): boolean {
    const g = state.grid;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const c = y * g.w + x;
        if (!g.active[c]) return false;
        const oc = state.comp(c);
        if (oc !== comp) {
          if (!this.conflicts[oc.id]) this.conflicts[oc.id] = this.hasConflict(state, comp, oc) ? -1 : 1;
          if (this.conflicts[oc.id] < 0) return false;
        }
        // Every component is JOIN-connected. Any omitted member
        // requires a JOIN crossing the perimeter, checked below.
        // no wall inside, no join across the boundary
        const es = g.adjEdge[c];
        for (let i = 0; i < es.length; i++) {
          if (state.edge[es[i]] === UNKNOWN) continue;
          const o = g.adj[c][i];
          const ox = o % g.w;
          const oy = (o - ox) / g.w;
          const inside = ox >= x0 && ox <= x1 && oy >= y0 && oy <= y1;
          const v = state.edge[es[i]];
          if (inside ? v === WALL : v === JOIN) return false;
        }
      }
    }
    return true;
  }

  mergeConflict(state: State, A: Comp, B: Comp): boolean {
    const g = state.grid;
    const a = bbox(g.w, A.cells);
    const b = bbox(g.w, B.cells);
    const x0 = Math.min(a.x0, b.x0);
    const x1 = Math.max(a.x1, b.x1);
    const y0 = Math.min(a.y0, b.y0);
    const y1 = Math.max(a.y1, b.y1);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > Math.min(A.hi, B.hi)) return true;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const c = y * g.w + x;
        if (!g.active[c]) return true;
        const es = g.adjEdge[c];
        for (let i = 0; i < es.length; i++) {
          const o = g.adj[c][i];
          if (o < c) continue;
          const ox = o % g.w;
          const oy = (o - ox) / g.w;
          if (ox >= x0 && ox <= x1 && oy >= y0 && oy <= y1 && state.edge[es[i]] === WALL) return true;
        }
      }
    }
    return false;
  }

  placementConflict(state: State, _base: Comp, cells: readonly number[]): boolean {
    return !isRectangle(state.grid.w, cells);
  }

  check(g: Grid, _labels: Labels, regions: number[][]): boolean {
    return regions.every((r) => isRectangle(g.w, r));
  }
}

/**
 * Non-Boxy: no region is a rectangle. Every region has at least three cells
 * (a single cell and a domino are rectangles); a component that is a
 * rectangle has to grow, so it cannot be closed, full, or out of exits.
 */
export class NonBoxyRule implements Rule {
  readonly kind = 'nonBoxy';
  private minArea: number;

  constructor(hasExtraEdges = false) {
    this.minArea = hasExtraEdges ? 2 : 3;
  }

  init(state: State): boolean {
    const lo = state.grid.extraEdges?.length ? 2 : this.minArea;
    for (const comp of state.comps.values()) {
      if (!state.narrow(comp, lo, comp.hi)) return false;
      if (!this.dropRect(state, comp)) return false;
    }
    return true;
  }

  private dropRect(state: State, comp: Comp): boolean {
    if (!comp.shapes) return true;
    let hasBad = false;
    for (const k of comp.shapes) {
      if (isRectangleKey(k)) { hasBad = true; break; }
    }
    if (!hasBad) return true;
    for (const k of [...comp.shapes]) if (isRectangleKey(k) && !state.excludeShape(comp, k)) return false;
    return true;
  }

  regionSizes(): RegionSizes {
    return { lo: this.minArea };
  }

  propagate(state: State, out: Deduction[], failure?: { cell?: number }): boolean {
    const g = state.grid;
    for (const rawComp of state.comps.values()) {
      if (failure) failure.cell = rawComp.cells[0];
      if (!this.dropRect(state, rawComp)) return false;
      let comp = state.compById[rawComp.id]!;
      // Pin non-rectangle shape sets for small bounded components (size <= 4) so shape-place applies.
      if (!g.extraEdges?.length && comp.shapes === null && comp.hi <= 4) {
        if (comp.lo > comp.hi) return false;
        const allowed: ShapeKey[] = [];
        if (comp.lo <= 3 && comp.hi >= 3) {
          for (const k of NON_RECT_3) if (!comp.notShapes.has(k)) allowed.push(k);
        }
        if (comp.lo <= 4 && comp.hi >= 4) {
          for (const k of NON_RECT_4) if (!comp.notShapes.has(k)) allowed.push(k);
        }
        if (!state.restrictShapes(comp, allowed)) return false;
        comp = state.compById[comp.id]!;
      }
      if (!isRectangle(g.w, comp.cells)) continue;
      // a rectangle must grow: at least one more cell
      if (!state.narrow(comp, comp.cells.length + 1, comp.hi)) return false;
      comp = state.compById[comp.id]!;
      let exits = 0;
      let last = -1;
      for (const e of state.openEdges(comp)) {
        const c = state.compOf[g.edgeA[e]] === comp.id ? g.edgeA[e] : g.edgeB[e];
        const oc = state.comp(otherCell(g, e, c));
        if (state.mergeConflict(comp, oc)) continue;
        exits++;
        last = e;
      }
      if (exits === 0) return false;
      if (exits === 1) out.push({ edge: last, value: JOIN, technique: 'forced-exit', tier: 2, source: comp.cells[0] });
    }
    if (failure) failure.cell = undefined;
    return state.proofCap === 0 || this.checkCavity(state, out);
  }

  /**
   * nonboxy-cavity (tier 2): a non-wall connected pocket of 3..5 cells whose
   * shape is already a rectangle is impossible (even split into <=2 parts,
   * at least one piece has size 1 or 2, which is a rectangle). Any unknown
   * bridge cutting off a 3..5-cell rectangular pocket must be JOIN.
   */
  private checkCavity(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    if (g.extraEdges?.length) return true;
    const disc = new Int32Array(g.cells).fill(-1);
    const low = new Int32Array(g.cells);
    const sub = new Int32Array(g.cells);
    const dfsOrder = new Int32Array(g.cells);
    const stackU = new Int32Array(g.cells);
    const stackI = new Int32Array(g.cells);
    const stackPE = new Int32Array(g.cells);
    const bridges: [number, number][] = [];
    const inSub = new Uint8Array(g.cells);
    let time = 0;

    for (let root = 0; root < g.cells; root++) {
      if (!g.active[root] || disc[root] >= 0) continue;
      const rootTime = time;
      let sp = 1;
      stackU[0] = root;
      stackI[0] = 0;
      stackPE[0] = -1;
      dfsOrder[time] = root;
      disc[root] = low[root] = time++;
      sub[root] = 1;
      bridges.length = 0;

      while (sp > 0) {
        const top = sp - 1;
        const u = stackU[top];
        const es = g.adjEdge[u];
        const ei = stackI[top];
        if (ei < es.length) {
          stackI[top] = ei + 1;
          const e = es[ei];
          if (e === stackPE[top] || state.edge[e] === WALL) continue;
          const v = otherCell(g, e, u);
          if (disc[v] < 0) {
            dfsOrder[time] = v;
            disc[v] = low[v] = time++;
            sub[v] = 1;
            stackU[sp] = v;
            stackI[sp] = 0;
            stackPE[sp] = e;
            sp++;
          } else if (disc[v] < low[u]) {
            low[u] = disc[v];
          }
          continue;
        }
        sp--;
        if (sp === 0) break;
        const p = stackU[sp - 1];
        if (low[u] < low[p]) low[p] = low[u];
        sub[p] += sub[u];
        if (low[u] > disc[p]) bridges.push([stackPE[top], u]);
      }

      const total = sub[root];
      if (total <= 5) {
        const compCells: number[] = [];
        for (let k = rootTime; k < rootTime + total; k++) compCells.push(dfsOrder[k]);
        if (isRectangle(g.w, compCells)) return false;
      }

      for (let bi = 0; bi < bridges.length; bi++) {
        const [e, u] = bridges[bi];
        if (state.edge[e] !== UNKNOWN) continue;
        const s1 = sub[u];
        const s2 = total - s1;
        if (s1 >= 3 && s1 <= 5) {
          const side1: number[] = [];
          for (let k = disc[u]; k < disc[u] + s1; k++) side1.push(dfsOrder[k]);
          if (isRectangle(g.w, side1)) {
            out.push({ edge: e, value: JOIN, technique: 'nonboxy-cavity', tier: 2 });
            continue;
          }
        }
        if (s2 >= 3 && s2 <= 5) {
          for (let k = disc[u]; k < disc[u] + s1; k++) inSub[dfsOrder[k]] = 1;
          const side2: number[] = [];
          for (let k = rootTime; k < rootTime + total; k++) {
            const c = dfsOrder[k];
            if (!inSub[c]) side2.push(c);
          }
          for (let k = disc[u]; k < disc[u] + s1; k++) inSub[dfsOrder[k]] = 0;
          if (isRectangle(g.w, side2)) {
            out.push({ edge: e, value: JOIN, technique: 'nonboxy-cavity', tier: 2 });
          }
        }
      }
    }
    return true;
  }

  placementConflict(state: State, _base: Comp, cells: readonly number[]): boolean {
    return isRectangle(state.grid.w, cells);
  }

  check(g: Grid, _labels: Labels, regions: number[][]): boolean {
    return regions.every((r) => !isRectangle(g.w, r));
  }
}

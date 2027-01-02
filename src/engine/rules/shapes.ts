import type { Grid } from '../grid.ts';
import { edgeBetween } from '../grid.ts';
import { allPolyominoes, canonicalKey, isRectangleKey, parseKey, regionKey, shapeSize, type ShapeKey } from '../shape.ts';
import { WALL, type Comp, type State } from '../state.ts';
import type { DeltaClue, GeminiClue, Labels, PolyominoClue, ShapeBankClue } from '../types.ts';
import { JOIN, UNKNOWN } from '../state.ts';
import type { Deduction, RegionSizes, Rule } from './rule.ts';
import { featureSupport, reserveShapes, shapeSupport, twinSupport } from './shapeSupport.ts';

/** Shape Bank: every region's free-polyomino shape is in the bank. */
export class ShapeBankRule implements Rule {
  readonly kind = 'shapeBank';
  readonly bank: Set<ShapeKey>;
  private readonly allowedBoxes: [number, number][];
  private readonly maxMaxDim: number;
  private readonly maxMinDim: number;
  private readonly maxStraightRun: number;
  private readonly forbids2x2: boolean;

  constructor(clues: ShapeBankClue[]) {
    // Several bank clues intersect.
    let bank: Set<ShapeKey> | null = null;
    for (const c of clues) {
      const s = new Set<ShapeKey>(c.shapes.map(canonicalKey));
      if (bank === null) {
        bank = s;
      } else {
        const prev: Set<ShapeKey> = bank;
        bank = new Set<ShapeKey>([...prev].filter((k) => s.has(k)));
      }
    }
    this.bank = bank ?? new Set<ShapeKey>();

    let maxMaxDim = 0;
    let maxMinDim = 0;
    let maxStraightRun = 0;
    let has2x2 = false;
    const boxSeen = new Set<string>();
    const boxes: [number, number][] = [];

    for (const k of this.bank) {
      const pts = parseKey(k);
      let maxX = 0;
      let maxY = 0;
      const ptSet = new Set<string>();
      for (const [x, y] of pts) {
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        ptSet.add(`${x},${y}`);
      }
      const bw = Math.min(maxX + 1, maxY + 1);
      const bh = Math.max(maxX + 1, maxY + 1);
      if (bw > maxMinDim) maxMinDim = bw;
      if (bh > maxMaxDim) maxMaxDim = bh;
      const bkey = `${bw}x${bh}`;
      if (!boxSeen.has(bkey)) {
        boxSeen.add(bkey);
        boxes.push([bw, bh]);
      }

      for (const [x, y] of pts) {
        if (
          !has2x2 &&
          ptSet.has(`${x + 1},${y}`) &&
          ptSet.has(`${x},${y + 1}`) &&
          ptSet.has(`${x + 1},${y + 1}`)
        ) {
          has2x2 = true;
        }
        if (!ptSet.has(`${x - 1},${y}`)) {
          let run = 1;
          while (ptSet.has(`${x + run},${y}`)) run++;
          if (run > maxStraightRun) maxStraightRun = run;
        }
        if (!ptSet.has(`${x},${y - 1}`)) {
          let run = 1;
          while (ptSet.has(`${x},${y + run}`)) run++;
          if (run > maxStraightRun) maxStraightRun = run;
        }
      }
    }
    this.allowedBoxes = boxes;
    this.maxMaxDim = maxMaxDim;
    this.maxMinDim = maxMinDim;
    this.maxStraightRun = maxStraightRun;
    this.forbids2x2 = this.bank.size > 0 && !has2x2;
  }

  init(state: State): boolean {
    for (const comp of state.comps.values()) if (!state.restrictShapes(comp, this.bank)) return false;
    return true;
  }

  mergeConflict(state: State, A: Comp, B: Comp): boolean {
    if (this.bank.size === 0) return false;
    const w = state.grid.w;
    let minX = Infinity;
    let maxX = -1;
    let minY = Infinity;
    let maxY = -1;
    const scan = (cells: number[]) => {
      for (let i = 0; i < cells.length; i++) {
        const c = cells[i];
        const x = c % w;
        const y = (c - x) / w;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    };
    scan(A.cells);
    scan(B.cells);
    const sx = maxX - minX + 1;
    const sy = maxY - minY + 1;
    const uMin = sx < sy ? sx : sy;
    const uMax = sx > sy ? sx : sy;
    if (uMax > this.maxMaxDim || uMin > this.maxMinDim) return true;
    for (let i = 0; i < this.allowedBoxes.length; i++) {
      const [bw, bh] = this.allowedBoxes[i];
      if (uMin <= bw && uMax <= bh) return false;
    }
    return true;
  }

  propagate(state: State, out: Deduction[]): boolean {
    if (this.bank.size === 0) return true;
    const g = state.grid;
    const w = g.w;
    const h = g.h;
    const active = g.active;
    const compOf = state.compOf;

    // 1. Common geometry: if no bank shape contains a 2x2 solid block, any 3-in-2x2 forces walls to the 4th corner.
    if (this.forbids2x2) {
      for (let y = 0; y < h - 1; y++) {
        for (let x = 0; x < w - 1; x++) {
          const c00 = y * w + x;
          const c10 = c00 + 1;
          const c01 = c00 + w;
          const c11 = c01 + 1;
          if (!active[c00] || !active[c10] || !active[c01] || !active[c11]) continue;
          const id0 = compOf[c00];
          const id1 = compOf[c10];
          const id2 = compOf[c01];
          const id3 = compOf[c11];
          if (id0 === id1 && id1 === id2 && id2 === id3) return false;
          let target = -1;
          let n1 = -1;
          let n2 = -1;
          if (id0 === id1 && id1 === id2) { target = c11; n1 = c10; n2 = c01; }
          else if (id0 === id1 && id1 === id3) { target = c01; n1 = c00; n2 = c11; }
          else if (id0 === id2 && id2 === id3) { target = c10; n1 = c00; n2 = c11; }
          else if (id1 === id2 && id2 === id3) { target = c00; n1 = c10; n2 = c01; }
          if (target >= 0) {
            const e1 = edgeBetween(g, target, n1);
            const e2 = edgeBetween(g, target, n2);
            if (e1 >= 0 && state.edge[e1] === UNKNOWN) {
              out.push({ edge: e1, value: WALL, technique: 'shape-bank-geom', tier: 2 });
            }
            if (e2 >= 0 && state.edge[e2] === UNKNOWN) {
              out.push({ edge: e2, value: WALL, technique: 'shape-bank-geom', tier: 2 });
            }
          }
        }
      }
    }

    // 2. Common geometry: cap end-caps of any straight run of length `maxStraightRun`.
    const maxRun = this.maxStraightRun;
    if (maxRun >= 1 && maxRun <= 6) {
      for (const comp of state.comps.values()) {
        if (comp.cells.length < maxRun) continue;
        const cells = comp.cells;
        const cid = comp.id;
        for (let i = 0; i < cells.length; i++) {
          const c = cells[i];
          const x = c % w;
          const y = (c - x) / w;
          // Horizontal run ending at or starting at x..x+maxRun-1
          if (x + maxRun <= w) {
            let runOk = true;
            for (let k = 1; k < maxRun; k++) {
              if (!active[c + k] || compOf[c + k] !== cid) { runOk = false; break; }
            }
            if (runOk) {
              if (x > 0 && active[c - 1]) {
                const el = edgeBetween(g, c - 1, c);
                if (el >= 0 && state.edge[el] === UNKNOWN) {
                  out.push({ edge: el, value: WALL, technique: 'shape-bank-geom', tier: 2 });
                }
              }
              if (x + maxRun < w && active[c + maxRun]) {
                const er = edgeBetween(g, c + maxRun - 1, c + maxRun);
                if (er >= 0 && state.edge[er] === UNKNOWN) {
                  out.push({ edge: er, value: WALL, technique: 'shape-bank-geom', tier: 2 });
                }
              }
            }
          }
          // Vertical run y..y+maxRun-1
          if (y + maxRun <= h) {
            let runOk = true;
            for (let k = 1; k < maxRun; k++) {
              if (!active[c + k * w] || compOf[c + k * w] !== cid) { runOk = false; break; }
            }
            if (runOk) {
              if (y > 0 && active[c - w]) {
                const eu = edgeBetween(g, c - w, c);
                if (eu >= 0 && state.edge[eu] === UNKNOWN) {
                  out.push({ edge: eu, value: WALL, technique: 'shape-bank-geom', tier: 2 });
                }
              }
              if (y + maxRun < h && active[c + maxRun * w]) {
                const ed = edgeBetween(g, c + (maxRun - 1) * w, c + maxRun * w);
                if (ed >= 0 && state.edge[ed] === UNKNOWN) {
                  out.push({ edge: ed, value: WALL, technique: 'shape-bank-geom', tier: 2 });
                }
              }
            }
          }
        }
      }
    }
    return true;
  }

  regionSizes(): RegionSizes {
    return { sizes: [...new Set([...this.bank].map(shapeSize))] };
  }

  check(g: Grid, _labels: Labels, regions: number[][]): boolean {
    return regions.every((r) => this.bank.has(regionKey(g.w, r)));
  }
}

/** Polyomino: the region containing the clue cell has exactly the given shape. */
export class PolyominoRule implements Rule {
  readonly kind = 'polyomino';
  private clues: PolyominoClue[];
  constructor(clues: PolyominoClue[]) {
    this.clues = clues.map((c) => ({ ...c, shape: canonicalKey(c.shape) }));
  }

  init(state: State): boolean {
    for (const c of this.clues) if (!state.restrictShapes(state.comp(c.cell), [c.shape])) return false;
    return true;
  }

  propagate(): boolean {
    return true;
  }

  check(g: Grid, labels: Labels, regions: number[][]): boolean {
    return this.clues.every((c) => regionKey(g.w, regions[labels[c.cell]]) === c.shape);
  }
}

/**
 * Gemini (same shape) and Delta (different shape) markers on an edge. The
 * marked edge is always a border. Facts flow between the two sides:
 *   Gemini: bounds and shape candidates are shared (intersected).
 *   Delta:  once one side is pinned to a single shape, the other excludes it.
 */
export class PairShapeRule implements Rule {
  readonly kind: 'gemini' | 'delta';
  private edges: number[];
  /** Optional delta marker edges passed to Gemini for transitive `A ~ B != C` conflict detection. */
  private deltaEdges: number[] = [];
  /** Marked edges incident to each cell (for O(|cells|) placementConflict). */
  private edgesAtCell: number[][];

  constructor(kind: 'gemini' | 'delta', clues: (GeminiClue | DeltaClue)[], grid: Grid, deltaClues?: DeltaClue[]) {
    this.kind = kind;
    this.edges = clues.map((c) => {
      const e = edgeBetween(grid, c.edge.a, c.edge.b);
      if (e < 0) throw new Error(`${kind} clue on non-adjacent cells ${c.edge.a},${c.edge.b}`);
      return e;
    });
    if (kind === 'gemini' && deltaClues?.length) {
      this.deltaEdges = deltaClues.map((c) => edgeBetween(grid, c.edge.a, c.edge.b)).filter((e) => e >= 0);
    }
    this.edgesAtCell = Array.from({ length: grid.cells }, () => []);
    for (const e of this.edges) {
      this.edgesAtCell[grid.edgeA[e]].push(e);
      this.edgesAtCell[grid.edgeB[e]].push(e);
    }
  }

  init(_state: State, out: Deduction[]): boolean {
    for (const e of this.edges) out.push({ edge: e, value: WALL, technique: 'marker-wall', tier: 1 });
    return true;
  }

  mergeConflict(state: State, A: Comp, B: Comp): boolean {
    const g = state.grid;
    const compOf = state.compOf;
    const edges = this.edges;
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      const ca = compOf[g.edgeA[e]];
      const cb = compOf[g.edgeB[e]];
      if ((ca === A.id && cb === B.id) || (ca === B.id && cb === A.id)) return true;
    }
    if (this.kind === 'gemini' && this.deltaEdges.length > 0) {
      const gemAdj = new Map<number, number[]>();
      const addG = (u: number, v: number) => {
        let arr = gemAdj.get(u);
        if (!arr) { arr = []; gemAdj.set(u, arr); }
        arr.push(v);
      };
      for (let i = 0; i < edges.length; i++) {
        const ca = compOf[g.edgeA[edges[i]]];
        const cb = compOf[g.edgeB[edges[i]]];
        addG(ca, cb);
        addG(cb, ca);
      }
      const reachGemini = (start: number): Set<number> => {
        const seen = new Set<number>([start]);
        const stack = [start];
        while (stack.length) {
          const cur = stack.pop()!;
          for (const nb of gemAdj.get(cur) ?? []) {
            if (!seen.has(nb)) { seen.add(nb); stack.push(nb); }
          }
        }
        return seen;
      };
      const eqA = reachGemini(A.id);
      const eqB = reachGemini(B.id);
      for (let i = 0; i < this.deltaEdges.length; i++) {
        const e = this.deltaEdges[i];
        const da = compOf[g.edgeA[e]];
        const db = compOf[g.edgeB[e]];
        if ((eqA.has(da) && eqB.has(db)) || (eqA.has(db) && eqB.has(da))) return true;
      }
    }
    return false;
  }

  propagate(state: State): boolean {
    const g = state.grid;
    const edgeA = g.edgeA;
    const edgeB = g.edgeB;
    const compOf = state.compOf;
    const compById = state.compById;
    const edges = this.edges;
    const isGemini = this.kind === 'gemini';
    let maxTwinArea = Math.floor(g.activeCount / 2);
    if (isGemini) {
      // Two copies must leave either no cells or enough for another
      // region. A larger exact clue cannot belong to either copy.
      let min=Infinity, largest=0;
      for(const c of state.comps.values()){
        min=Math.min(min,c.lo);
        largest=Math.max(largest,c.lo);
      }
      if(g.activeCount % 2 || this.deltaEdges.length) maxTwinArea = Math.floor((g.activeCount-min)/2);
      if(largest>maxTwinArea) maxTwinArea=Math.floor((g.activeCount-largest)/2);
    }
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      let A = compById[compOf[edgeA[e]]]!;
      let B = compById[compOf[edgeB[e]]]!;
      if (A === B) return false;
      if (isGemini) {
        const lo = A.lo > B.lo ? A.lo : B.lo;
        const hi = Math.min(A.hi, B.hi, maxTwinArea);
        if (state.proofCap === 2 && !state.skipOwnerClosureOnce && (A.areaMask !== undefined || B.areaMask !== undefined)) {
          const mask = (A.areaMask ?? -1n) & (B.areaMask ?? -1n);
          if (!state.restrictAreas(A, mask) || !state.restrictAreas(B, mask)) return false;
          A = compById[A.id]!; B = compById[B.id]!;
        }
        if (!state.narrow(A, lo, hi) || !state.narrow(B, lo, hi)) return false;
        A = compById[A.id]!;
        B = compById[B.id]!;
        if (!g.extraEdges?.length && A.lo === A.hi && A.lo <= 5 && A.shapes === null) {
          const allowed = allPolyominoes(A.lo).filter((k) => !A.notShapes.has(k) && !B.notShapes.has(k));
          if (!state.restrictShapes(A, allowed)) return false;
          A = compById[A.id]!;
          B = compById[B.id]!;
        }
        if (A.notShapes.size > 0) for (const k of A.notShapes) if (!state.excludeShape(B, k)) return false;
        if (B.notShapes.size > 0) for (const k of B.notShapes) if (!state.excludeShape(A, k)) return false;
        A = compById[A.id]!;
        B = compById[B.id]!;
        if (A.shapes && !state.restrictShapes(B, A.shapes)) return false;
        if (B.shapes && !state.restrictShapes(A, B.shapes)) return false;
      } else {
        if (A.shapes?.size === 1) for (const k of A.shapes) if (!state.excludeShape(B, k)) return false;
        A = compById[A.id]!;
        B = compById[B.id]!;
        if (B.shapes?.size === 1) for (const k of B.shapes) if (!state.excludeShape(A, k)) return false;
      }
    }
    return true;
  }

  placementConflict(state: State, _base: Comp, cells: readonly number[], inside: Int32Array, stamp: number, knownKey?: ShapeKey): boolean {
    const g = state.grid;
    const n = cells.length;
    const isGemini = this.kind === 'gemini';
    const edgeA = g.edgeA;
    const edgeB = g.edgeB;
    const compOf = state.compOf;
    const compById = state.compById;
    let key: ShapeKey | undefined = knownKey;
    for (let ci = 0; ci < n; ci++) {
      const c = cells[ci];
      const list = this.edgesAtCell[c];
      for (let ei = 0; ei < list.length; ei++) {
        const e = list[ei];
        const a = edgeA[e];
        const b = edgeB[e];
        const otherCellIdx = a === c ? b : a;
        if (inside[otherCellIdx] === stamp) return true;
        const other = compById[compOf[otherCellIdx]]!;
        if (isGemini) {
          if (n < other.lo || n > other.hi) return true;
          if (other.shapes || other.notShapes.size > 0) {
            key ??= regionKey(g.w, cells);
            if (other.notShapes.has(key)) return true;
            if (other.shapes && !other.shapes.has(key)) return true;
          }
        } else if (other.shapes?.size === 1) {
          key ??= regionKey(g.w, cells);
          if (other.shapes.has(key)) return true;
        }
      }
    }
    return false;
  }

  check(g: Grid, labels: Labels, regions: number[][]): boolean {
    for (const e of this.edges) {
      const a = labels[g.edgeA[e]];
      const b = labels[g.edgeB[e]];
      if (a === b) return false;
      const same = regionKey(g.w, regions[a]) === regionKey(g.w, regions[b]);
      if (same !== (this.kind === 'gemini')) return false;
    }
    return true;
  }
}

/**
 * Mingle Shape: bordering regions have different shapes, Delta on every
 * border. Once a region's shape is pinned, every region across a wall from it
 * excludes that shape; a candidate placement is rejected when a pinned
 * component outside it touches it (they will share a border).
 */
const SMALL_1_TO_3: ShapeKey[] = [...allPolyominoes(1), ...allPolyominoes(2), ...allPolyominoes(3)];
const KEY_O1: ShapeKey = allPolyominoes(1)[0];
const KEY_I2: ShapeKey = allPolyominoes(2)[0];

export class MingleRule implements Rule {
  readonly kind = 'mingle';

  init(): boolean {
    return true;
  }

  private pinned(c: Comp): ShapeKey | null {
    if (c.shapes?.size === 1) for (const k of c.shapes) return k;
    return null;
  }

  propagate(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    const edge = state.edge;
    const compOf = state.compOf;
    const compById = state.compById;
    for (const rawComp of state.comps.values()) {
      let comp = compById[rawComp.id]!;
      // Exclude impossible small sizes encoded via notShapes even when shapes is null.
      if (comp.lo === 1 && comp.notShapes.has(KEY_O1)) {
        if (!state.narrow(comp, 2, comp.hi)) return false;
        comp = compById[comp.id]!;
      }
      if (!g.extraEdges?.length && comp.lo === 2 && comp.notShapes.has(KEY_O1) && comp.notShapes.has(KEY_I2)) {
        if (!state.narrow(comp, 3, comp.hi)) return false;
        comp = compById[comp.id]!;
      }
      if (!g.extraEdges?.length && comp.shapes === null && comp.hi <= 3) {
        const allowed = SMALL_1_TO_3.filter((k) => {
          const sz = shapeSize(k);
          return sz >= comp.lo && sz <= comp.hi && !comp.notShapes.has(k);
        });
        if (!state.restrictShapes(comp, allowed)) return false;
        comp = compById[comp.id]!;
      }
      const k = this.pinned(comp);
      if (k === null) continue;
      const cells = comp.cells;
      for (let ci = 0; ci < cells.length; ci++) {
        const c = cells[ci];
        const es = g.adjEdge[c];
        const nbs = g.adj[c];
        for (let i = 0; i < es.length; i++) {
          const e = es[i];
          const ev = edge[e];
          const oid = compOf[nbs[i]];
          if (oid === comp.id) continue;
          const nb = compById[oid]!;
          if (ev === WALL) {
            if (!state.excludeShape(nb, k)) return false;
          } else if (ev === UNKNOWN && this.pinned(nb) === k) {
            // Mingle: two touching components pinned to the same shape cannot stay separate.
            out.push({ edge: e, value: JOIN, technique: 'mingle-merge', tier: 2 });
          }
        }
      }
    }
    return true;
  }

  placementConflict(state: State, base: Comp, cells: readonly number[], inside: Int32Array, stamp: number, knownKey?: ShapeKey): boolean {
    const g = state.grid;
    let key: ShapeKey | null = knownKey ?? null;
    for (let ci = 0; ci < cells.length; ci++) {
      const c = cells[ci];
      const nbs = g.adj[c];
      for (let i = 0; i < nbs.length; i++) {
        const o = nbs[i];
        if (inside[o] === stamp) continue;
        const oc = state.comp(o);
        if (oc === base) continue;
        const k = this.pinned(oc);
        if (k === null) continue;
        key ??= regionKey(g.w, cells);
        if (k === key) return true;
      }
    }
    return false;
  }

  check(g: Grid, labels: Labels, regions: number[][]): boolean {
    const keys = regions.map((r) => regionKey(g.w, r));
    for (let e = 0; e < g.edges; e++) {
      const a = labels[g.edgeA[e]];
      const b = labels[g.edgeB[e]];
      if (a !== b && keys[a] === keys[b]) return false;
    }
    return true;
  }
}

const shapeParityCache = new Map<ShapeKey, number>();
function shapeParityDiff(k: ShapeKey): number {
  let d = shapeParityCache.get(k);
  if (d !== undefined) return d;
  let bal = 0;
  for (const [x, y] of parseKey(k)) bal += (x + y) & 1 ? -1 : 1;
  d = Math.abs(bal);
  shapeParityCache.set(k, d);
  return d;
}

/**
 * Match: every region has the same shape, so every region has the same area.
 * Enforces divisor bounds (`match-divisor`), checkerboard parity quota
 * (`match-parity`), and global shape-set intersection across all components.
 */
function gcdInt(a: number, b: number): number {
  let x = a;
  let y = b;
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

const shapeSpanCache = new Map<ShapeKey, readonly [number, number]>();
function shapeSpan(k: ShapeKey): readonly [number, number] {
  let s = shapeSpanCache.get(k);
  if (s !== undefined) return s;
  let mx = 0;
  let my = 0;
  for (const [x, y] of parseKey(k)) {
    if (x > mx) mx = x;
    if (y > my) my = y;
  }
  const bw = Math.min(mx + 1, my + 1);
  const bh = Math.max(mx + 1, my + 1);
  s = [bw, bh];
  shapeSpanCache.set(k, s);
  return s;
}

export class MatchRule implements Rule {
  readonly kind = 'match';
  private readonly count?: number;
  constructor(count?: number) {
    this.count = count;
  }

  refine(state: State, out: Deduction[], _small = false, deltaOnly = false): boolean {
    if (this.exactSize && this.exactSize * 2 === state.grid.activeCount) {
      if (state.proofCap === 1) return true;
      if (!twinSupport(state, out)) return false;
      if (out.length) return true;
    } else if (!deltaOnly && this.exactSize && this.exactSize > 6 && !this.cachedSingle) {
      if (!featureSupport(state, out, this.exactSize)) return false;
      if (out.length) return true;
    }
    return state.proofCap === 1 || shapeSupport(state, out, true);
  }
  private exactSize: number | null = null;
  private cachedOwner = -1;
  private cachedVersion = -1;
  private cachedLo = 1;
  private cachedHi = 999;
  private cachedSingle: ShapeKey | null = null;

  init(): boolean {
    return true;
  }

  /** Dynamic exact region size once Match narrows all regions to a single area. */
  currentExactSize(): number | null {
    return this.exactSize;
  }

  propagate(state: State): boolean {
    const g = state.grid;
    const total = g.activeCount;
    if (this.count !== undefined && (!this.count || total % this.count)) return false;
    let lo = this.count ? total / this.count : 1;
    let hi = this.count ? lo : total;
    let reqMinDim = 1;
    let reqMaxDim = 1;
    let commonShapes: Set<ShapeKey> | null = null;
    const commonNot = new Set<ShapeKey>();

    for (const comp of state.comps.values()) {
      lo = Math.max(lo, comp.lo, comp.cells.length);
      if (comp.hi < hi) hi = comp.hi;
      if (comp.cells.length > 1) {
        let minX = Infinity, maxX = -1, minY = Infinity, maxY = -1;
        for (let i = 0; i < comp.cells.length; i++) {
          const c = comp.cells[i];
          const x = c % g.w;
          const y = (c - x) / g.w;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
        const cw = Math.min(maxX - minX + 1, maxY - minY + 1);
        const ch = Math.max(maxX - minX + 1, maxY - minY + 1);
        if (cw > reqMinDim) reqMinDim = cw;
        if (ch > reqMaxDim) reqMaxDim = ch;
      }
      for (const k of comp.notShapes) commonNot.add(k);
      if (state.isClosed(comp)) {
        const ck = state.shapeOf(comp);
        if (commonNot.has(ck)) return false;
        if (commonShapes === null) {
          commonShapes = new Set([ck]);
        } else if (!commonShapes.has(ck)) {
          return false;
        } else if (commonShapes.size > 1) {
          commonShapes = new Set([ck]);
        }
      } else if (comp.shapes) {
        if (commonShapes === null) {
          commonShapes = new Set(comp.shapes);
        } else {
          for (const k of [...commonShapes]) if (!comp.shapes.has(k)) commonShapes.delete(k);
          if (commonShapes.size === 0) return false;
        }
      }
    }

    // Compute GCD of all maximal non-WALL pockets: universal Match size must divide every pocket.
    let pocketGcd = total;
    const pockets: [number, number][] = [];
    if (pocketGcd > 1) {
      const seen = new Uint8Array(g.cells);
      const q: number[] = [];
      for (let s = 0; s < g.cells; s++) {
        if (!g.active[s] || seen[s]) continue;
        seen[s] = 1;
        q.length = 0;
        q.push(s);
        let balance = 0;
        for (let head = 0; head < q.length; head++) {
          const c = q[head];
          balance += ((c % g.w + Math.floor(c / g.w)) & 1) ? -1 : 1;
          const es = g.adjEdge[c];
          for (let j = 0; j < es.length; j++) {
            const e = es[j];
            if (state.edge[e] === WALL) continue;
            const o = g.adj[c][j];
            if (!seen[o]) { seen[o] = 1; q.push(o); }
          }
        }
        pocketGcd = gcdInt(pocketGcd, q.length);
        pockets.push([q.length, Math.abs(balance)]);
      }
    }

    // Pairwise incompatible components require distinct copies. A greedy
    // clique suffices for a lower bound, even if it misses a larger one.
    if ((state.proofCap ?? 2) >= 2 && hi > lo && state.edge.includes(WALL)) {
      const clique: Comp[] = [];
      for (let e = 0; e < g.edges; e++) {
        if (state.edge[e] !== WALL) continue;
        for (const cell of [g.edgeA[e], g.edgeB[e]]) {
          const c = state.comp(cell);
          if (clique.every(b => b !== c && state.mergeConflict(b, c))) clique.push(c);
        }
      }
      hi = Math.min(hi, Math.floor(total / clique.length));
    }

    // Snap [lo, hi] to divisors of `pocketGcd`
    while (lo <= hi && pocketGcd % lo !== 0) lo++;
    while (lo <= hi && pocketGcd % hi !== 0) hi--;
    if (lo > hi) return false;

    // Each copy contributes +d or -d black-minus-white cells. The number
    // of positive copies in every isolated pocket must be integral.
    const fitsParity = (k: ShapeKey) => {
      const d = shapeParityDiff(k);
      const area = shapeSize(k);
      for (const [size, imbalance] of pockets) {
        const copies = size / area;
        if (imbalance > copies * d || (d && (imbalance + copies * d) % (2 * d))) return false;
      }
      return true;
    };
    if (commonShapes !== null) {
      for (const k of [...commonShapes]) {
        const sz = shapeSize(k);
        const [bw, bh] = shapeSpan(k);
        if (
          commonNot.has(k) ||
          sz < lo ||
          sz > hi ||
          pocketGcd % sz !== 0 ||
          bw < reqMinDim ||
          bh < reqMaxDim ||
          !fitsParity(k)
        ) {
          commonShapes.delete(k);
        }
      }
      if (commonShapes.size === 0) return false;
      let sLo = Infinity;
      let sHi = 0;
      for (const k of commonShapes) {
        const sz = shapeSize(k);
        if (sz < sLo) sLo = sz;
        if (sz > sHi) sHi = sz;
      }
      if (sLo > lo) lo = sLo;
      if (sHi < hi) hi = sHi;
      if (lo > hi) return false;
    }

    this.exactSize = lo === hi ? lo : null;

    if (!state.grid.extraEdges?.length && commonShapes === null && (hi <= 6 || (lo === 7 && hi === 7))) {
      commonShapes = new Set();
      for (let n = lo; n <= hi; n++) {
        if (pocketGcd % n) continue;
        for (const k of allPolyominoes(n)) {
          const [bw, bh] = shapeSpan(k);
          if (!commonNot.has(k) && bw >= reqMinDim && bh >= reqMaxDim && fitsParity(k)) commonShapes.add(k);
        }
      }
      if (commonShapes.size === 0) return false;
    }

    for (const comp of state.comps.values()) {
      if (!state.narrow(comp, lo, hi)) return false;
      if (commonShapes !== null) {
        if (!state.restrictShapes(comp, commonShapes)) return false;
      } else if (commonNot.size > 0) {
        for (const k of commonNot) if (!state.excludeShape(comp, k)) return false;
      }
    }
    this.cachedOwner = state.ownerId;
    this.cachedVersion = state.version;
    this.cachedLo = lo;
    this.cachedHi = hi;
    if (commonShapes?.size === 1) {
      for (const k of commonShapes) this.cachedSingle = k;
    } else {
      this.cachedSingle = null;
    }
    return true;
  }

  placementConflict(state: State, _base: Comp, cells: readonly number[], _inside?: Int32Array, _stamp?: number, knownKey?: ShapeKey): boolean {
    if (state.ownerId !== this.cachedOwner || state.version !== this.cachedVersion) {
      let lo = 1;
      let hi = state.grid.activeCount;
      let single: ShapeKey | null = null;
      for (const comp of state.comps.values()) {
        if (comp.lo > lo) lo = comp.lo;
        if (comp.hi < hi) hi = comp.hi;
        if (comp.shapes?.size === 1) {
          for (const s of comp.shapes) single = s;
        }
      }
      this.cachedOwner = state.ownerId;
      this.cachedVersion = state.version;
      this.cachedLo = lo;
      this.cachedHi = hi;
      this.cachedSingle = single;
    }
    if (cells.length < this.cachedLo || cells.length > this.cachedHi) return true;
    if (this.cachedSingle !== null) {
      const key = knownKey ?? regionKey(state.grid.w, cells);
      if (key !== this.cachedSingle) return true;
    }
    return false;
  }

  check(g: Grid, _labels: Labels, regions: number[][]): boolean {
    const keys = regions.map((r) => regionKey(g.w, r));
    return keys.every((k) => k === keys[0]);
  }
}

/**
 * Mismatch: no two regions share a shape. A shape one component is pinned to
 * is excluded from every other. The original's Mismatch-only windows rest on
 * counting: once every polyomino of up to m cells is taken by a finished
 * region, a walled-off pocket of up to 2m+1 cells cannot be cut in two (one
 * piece would have at most m cells and repeat a taken shape), so it joins
 * (`mismatch-count`, tier 2).
 */
export class MismatchRule implements Rule {
  readonly kind = 'mismatch';
  /** with Boxy, the inventory of shapes is the rectangles only */
  private rectangles: boolean;
  private nonBoxy: boolean;
  private conflictRules: Rule[] = [];
  private cachedOwner = -1;
  private cachedVersion = -1;
  private cachedPinned = new Map<ShapeKey, number[]>();
  constructor(rectangles = false, nonBoxy = false) {
    this.rectangles = rectangles;
    this.nonBoxy = nonBoxy;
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

  private inventory(m: number): number {
    if (this.rectangles) {
      let count = 0;
      for (let w = 1; w * w <= m; w++) if (m % w === 0) count++;
      return count;
    }
    if (this.nonBoxy) {
      if (m <= 2) return 0;
      if (m > 8) return Infinity;
      let rects = 0;
      for (let w = 1; w * w <= m; w++) if (m % w === 0) rects++;
      return allPolyominoes(m).length - rects;
    }
    if (m > 8) return Infinity;
    return allPolyominoes(m).length;
  }

  refine(state: State, out: Deduction[], small = false): boolean {
    if (state.grid.extraEdges?.length && !this.rectangles) return true;
    const v = state.version;
    const {pocketOf, sizes, minLos, inner} = this.pockets(state);
    const maxHis = sizes.map(() => 0);
    const pinned = new Map<ShapeKey, number>();
    for (const c of state.comps.values()) {
      const pk = pocketOf[c.cells[0]];
      maxHis[pk] = Math.max(maxHis[pk], c.hi);
      if (c.shapes?.size === 1) for (const k of c.shapes) pinned.set(k, pk);
      // Materialize only small, complete inventories. The core then checks
      // the actual runs, corners and blocks against each legal orientation.
      const hi = Math.min(sizes[pk], c.hi);
      if (!c.shapes && hi <= 5) {
        const allowed: ShapeKey[] = [];
        for (let n = Math.max(c.cells.length, c.lo); n <= hi; n++) {
          for (const k of allPolyominoes(n)) {
            if (this.rectangles && !isRectangleKey(k) || this.nonBoxy && isRectangleKey(k)) continue;
            allowed.push(k);
          }
        }
        if (!state.restrictShapes(c, allowed)) return false;
      }
    }
    for (let pk = 0; pk < sizes.length; pk++) {
      const area = sizes[pk];
      if (!inner[pk].length || area > 160) continue;
      const taken = new Map<number, number>();
      for (const [k, owner] of pinned) {
        if (owner === pk) continue;
        const n = shapeSize(k);
        taken.set(n, (taken.get(n) ?? 0) + 1);
      }
      // Bounded subset sum by shape multiplicity. Counts are upper bounds:
      // an unknown inventory permits unlimited copies, never zero copies.
      let sums = 1n;
      const bit = 1n << BigInt(area);
      const hi = Math.min(area - 1, maxHis[pk]);
      for (let n = minLos[pk]; n <= hi && !(sums & bit); n++) {
        const copies = Math.min(Math.floor(area / n), this.inventory(n) - (taken.get(n) ?? 0));
        for (let i = 0; i < copies; i++) sums |= sums << BigInt(n);
      }
      if (!(sums & bit)) {
        for (const e of inner[pk]) out.push({edge:e, value:JOIN, technique:'mismatch-partition', tier:3});
      }
    }
    if (out.length || v !== state.version) return true;
    if (!reserveShapes(state, (a,b) => pocketOf[a.cells[0]] !== pocketOf[b.cells[0]] || this.hasConflict(state,a,b))) return false;
    return state.version !== v || (small && state.comps.size > 45) || shapeSupport(state, out, false);
  }

  init(): boolean {
    return true;
  }

  /** Pocket id per cell: cells joined through non-wall edges (components that could still become one region). */
  private pockets(state: State): { pocketOf: Int32Array; sizes: number[]; minLos: number[]; inner: number[][] } {
    const g = state.grid;
    const pocketOf = new Int32Array(g.cells).fill(-1);
    const sizes: number[] = [];
    const minLos: number[] = [];
    const inner: number[][] = [];
    for (let start = 0; start < g.cells; start++) {
      if (!g.active[start] || pocketOf[start] >= 0) continue;
      const id = sizes.length;
      const cells: number[] = [start];
      const edges: number[] = [];
      let minLo = state.compById[state.compOf[start]]!.lo;
      pocketOf[start] = id;
      for (let i = 0; i < cells.length; i++) {
        const c = cells[i];
        const cLo = state.compById[state.compOf[c]]!.lo;
        if (cLo < minLo) minLo = cLo;
        const es = g.adjEdge[c];
        for (let j = 0; j < es.length; j++) {
          const e = es[j];
          if (state.edge[e] === WALL) continue;
          if (state.edge[e] === UNKNOWN && g.adj[c][j] > c) edges.push(e);
          const o = g.adj[c][j];
          if (pocketOf[o] < 0) {
            pocketOf[o] = id;
            cells.push(o);
          }
        }
      }
      sizes.push(cells.length);
      minLos.push(minLo);
      inner.push(edges);
    }
    return { pocketOf, sizes, minLos, inner };
  }

  propagate(state: State, out: Deduction[]): boolean {
    if (this.rectangles) {
      for (const comp of state.comps.values()) {
        if (comp.lo === comp.hi && comp.shapes === null && comp.lo <= 12) {
          const allowed: ShapeKey[] = [];
          for (let rw = 1; rw * rw <= comp.lo; rw++) {
            if (comp.lo % rw !== 0) continue;
            const rh = comp.lo / rw;
            const pts: number[] = [];
            for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) pts.push(y * rw + x);
            const rk = regionKey(rw, pts);
            if (!comp.notShapes.has(rk)) allowed.push(rk);
          }
          if (!state.restrictShapes(comp, allowed)) return false;
        }
      }
    } else if (!state.grid.extraEdges?.length) {
      let commonExact: number | null = null;
      let uniformExact = true;
      for (const comp of state.comps.values()) {
        if (comp.lo === comp.hi && comp.lo <= 5) {
          if (comp.shapes === null) {
            const allowed = allPolyominoes(comp.lo).filter(
              (k) => !comp.notShapes.has(k) && (!this.nonBoxy || !isRectangleKey(k)),
            );
            if (!state.restrictShapes(comp, allowed)) return false;
          }
          if (commonExact === null) commonExact = comp.lo;
          else if (commonExact !== comp.lo) uniformExact = false;
        } else {
          uniformExact = false;
        }
      }
      if ((state.proofCap ?? 2) >= 2 && uniformExact && commonExact !== null && commonExact >= 2 && commonExact <= 5) {
        const bank = allPolyominoes(commonExact).filter((k) => !this.nonBoxy || !isRectangleKey(k));
        if (state.grid.activeCount === commonExact * bank.length) {
          // mismatch-census: every allowed shape of size commonExact must appear once.
          for (const k of bank) {
            let holder: Comp | null = null;
            let count = 0;
            for (const comp of state.comps.values()) {
              if (comp.shapes ? comp.shapes.has(k) : !comp.notShapes.has(k)) {
                holder = comp;
                count++;
                if (count > 1) break;
              }
            }
            if (count === 0) return false;
            if (count === 1 && holder && (!holder.shapes || holder.shapes.size !== 1)) {
              if (!state.restrictShapes(holder, [k])) return false;
            }
          }
        }
      }
    }

    const { pocketOf, sizes, minLos, inner } = this.pockets(state);
    // pinned components: a single allowed shape, or closed
    const pinned = new Map<number, ShapeKey>(); // comp id → shape
    const byShape = new Map<ShapeKey, number>();
    for (const comp of state.comps.values()) {
      let k: ShapeKey | null = null;
      if (comp.shapes?.size === 1) for (const s of comp.shapes) k = s;
      else if (state.isClosed(comp)) k = state.shapeOf(comp);
      if (k === null) continue;
      const otherId = byShape.get(k);
      if (otherId !== undefined) {
        const otherComp = state.compById[otherId]!;
        if (pocketOf[otherComp.cells[0]] !== pocketOf[comp.cells[0]] || this.hasConflict(state, otherComp, comp)) {
          return false;
        }
      }
      pinned.set(comp.id, k);
      byShape.set(k, comp.id);
    }

    // a pinned shape is excluded from every component that can never merge with it
    for (const [id, k] of pinned) {
      const owner = state.compById[id]!;
      const pk = pocketOf[owner.cells[0]];
      for (const comp of state.comps.values()) {
        if (comp.id === id) continue;
        if (pocketOf[comp.cells[0]] === pk && !this.hasConflict(state, owner, comp)) continue;
        if (!state.excludeShape(comp, k)) return false;
      }
    }

    if ((state.proofCap ?? 2) >= 2 && !this.reservePairs(state, pocketOf)) return false;

    if (pinned.size === 0 || (state.grid.extraEdges?.length && !this.rectangles)) return true;
    return this.countPockets(pinned, state, pocketOf, sizes, minLos, inner, out);
  }

  private reservePairs(state: State, pocketOf: Int32Array): boolean {
    // Slot reservation across mutually non-mergeable components (naked pairs of size-2 shape sets).
    const pairBuckets = new Map<string, { comp: Comp; pk: number; keys: ShapeKey[] }[]>();
    for (const comp of state.comps.values()) {
      if (!comp.shapes || comp.shapes.size !== 2) continue;
      const pk = pocketOf[comp.cells[0]];
      const keys = [...comp.shapes].sort();
      const sig = `${keys[0]}|${keys[1]}`;
      let list = pairBuckets.get(sig);
      if (!list) { list = []; pairBuckets.set(sig, list); }
      list.push({ comp, pk, keys });
    }
    for (const list of pairBuckets.values()) {
      if (list.length < 2) continue;
      const group: { comp: Comp; pk: number; keys: ShapeKey[] }[] = [];
      for (const item of list) {
        let conflictsAll = true;
        for (const m of group) {
          if (m.pk === item.pk && !this.hasConflict(state, m.comp, item.comp)) {
            conflictsAll = false;
            break;
          }
        }
        if (conflictsAll) group.push(item);
      }
      if (group.length > 2) return false;
      if (group.length === 2) {
        const c1 = group[0];
        const c2 = group[1];
        const [k1, k2] = c1.keys;
        for (const comp of state.comps.values()) {
          if (comp.id === c1.comp.id || comp.id === c2.comp.id) continue;
          const pk = pocketOf[comp.cells[0]];
          const sep1 = pk !== c1.pk || this.hasConflict(state, comp, c1.comp);
          const sep2 = pk !== c2.pk || this.hasConflict(state, comp, c2.comp);
          if (!sep1 || !sep2) continue;
          if (!state.excludeShape(comp, k1) || !state.excludeShape(comp, k2)) return false;
        }
      }
    }

    return true;
  }

  private countPockets(pinned: Map<number, ShapeKey>, state: State, pocketOf: Int32Array,
    sizes: number[], minLos: number[], inner: number[][], out: Deduction[]): boolean {
    // counting: a pocket cannot be cut when every shape a piece could take is already taken elsewhere
    const pinnedPocket = new Map<number, ShapeKey[]>();
    for (const [id, k] of pinned) {
      const pk = pocketOf[state.comps.get(id)!.cells[0]];
      (pinnedPocket.get(pk) ?? pinnedPocket.set(pk, []).get(pk)!).push(k);
    }
    for (let pk = 0; pk < sizes.length; pk++) {
      if (!inner[pk].length) continue;
      const own = pinnedPocket.get(pk) ?? [];
      // a component inside pinned to a smaller shape means the pocket will be cut
      if (own.some((k) => shapeSize(k) !== sizes[pk])) continue;
      const takenShapes = new Set<ShapeKey>();
      for (const [id, k] of pinned) if (pocketOf[state.comps.get(id)!.cells[0]] !== pk) takenShapes.add(k);
      const takenBySize = new Map<number, number>();
      for (const k of takenShapes) {
        if (this.nonBoxy && isRectangleKey(k)) continue;
        if (this.rectangles && !isRectangleKey(k)) continue;
        takenBySize.set(shapeSize(k), (takenBySize.get(shapeSize(k)) ?? 0) + 1);
      }
      let minAvail = Math.max(1, minLos[pk]);
      while (minAvail <= 8 && (takenBySize.get(minAvail) ?? 0) >= this.inventory(minAvail)) {
        minAvail++;
      }
      // If even the smallest untaken legal shape exceeds half the pocket, the pocket cannot split.
      if (2 * minAvail > sizes[pk]) {
        for (const e of inner[pk]) out.push({ edge: e, value: JOIN, technique: 'mismatch-count', tier: 2, minimum: minAvail, count: sizes[pk] });
      }
    }
    return true;
  }

  placementConflict(state: State, base: Comp, cells: readonly number[], inside: Int32Array, stamp: number, knownKey?: ShapeKey): boolean {
    if (state.ownerId !== this.cachedOwner || state.version !== this.cachedVersion) {
      this.cachedPinned.clear();
      for (const comp of state.comps.values()) {
        if (comp.shapes?.size === 1) {
          for (const s of comp.shapes) {
            let arr = this.cachedPinned.get(s);
            if (!arr) { arr = []; this.cachedPinned.set(s, arr); }
            arr.push(comp.cells[0]);
          }
        }
      }
      this.cachedOwner = state.ownerId;
      this.cachedVersion = state.version;
    }
    if (this.cachedPinned.size === 0) return false;
    const key = knownKey ?? regionKey(state.grid.w, cells);
    const cellList = this.cachedPinned.get(key);
    if (cellList === undefined) return false;
    for (let i = 0; i < cellList.length; i++) {
      const cell0 = cellList[i];
      if (state.compOf[cell0] !== base.id && inside[cell0] !== stamp) return true;
    }
    return false;
  }

  check(g: Grid, _labels: Labels, regions: number[][]): boolean {
    const keys = regions.map((r) => regionKey(g.w, r));
    return new Set(keys).size === keys.length;
  }
}

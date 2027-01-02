import type { Grid } from '../grid.ts';
import { edgeBetween, neighbourInDirection, vertexCells, vertexEdges } from '../grid.ts';
import { JOIN, UNKNOWN, WALL, type Comp, type State } from '../state.ts';
import type { FenceShapeClue, Labels, PalisadeClue, WatchtowerClue } from '../types.ts';
import { fenceRotations } from './foreign.ts';
import type { Deduction, Rule } from './rule.ts';

/**
 * Palisade: a tile shows which of its cell's four sides are borders. The
 * sides are facts from the start (tier 1); the difficulty of the original's
 * Palisade windows comes from reading several tiles together.
 */
export class PalisadeRule implements Rule {
  readonly kind = 'palisade';
  private clues: PalisadeClue[];
  constructor(clues: PalisadeClue[]) {
    this.clues = clues;
  }

  init(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    for (const c of this.clues) {
      for (let dir = 0; dir < 4; dir++) {
        const n = neighbourInDirection(g, c.cell, dir);
        const wall = (c.sides >> dir) & 1;
        if (n < 0) {
          if (!wall) return false; // a side on the frame or a hole is always a border
          continue;
        }
        out.push({ edge: edgeBetween(g, c.cell, n), value: wall ? WALL : JOIN, technique: 'palisade', tier: 1 });
      }
    }
    return true;
  }

  propagate(): boolean {
    return true;
  }

  check(g: Grid, labels: Labels): boolean {
    for (const c of this.clues) {
      for (let dir = 0; dir < 4; dir++) {
        const n = neighbourInDirection(g, c.cell, dir);
        const wall = ((c.sides >> dir) & 1) === 1;
        if (n < 0 ? !wall : (labels[c.cell] !== labels[n]) !== wall) return false;
      }
    }
    return true;
  }
}

/** The (x, y) vertices of a grid, with the edges meeting at each and concave corner flag. */
function allVertices(g: Grid): { x: number; y: number; edges: number[]; concave: boolean }[] {
  const out: { x: number; y: number; edges: number[]; concave: boolean }[] = [];
  for (let y = 0; y <= g.h; y++) {
    for (let x = 0; x <= g.w; x++) {
      const edges = vertexEdges(g, x, y);
      if (!edges.length) continue;
      let concave = false;
      if (edges.length === 2) {
        const [nw, ne, sw, se] = vertexCells(g, x, y);
        const cnt = (nw >= 0 ? 1 : 0) + (ne >= 0 ? 1 : 0) + (sw >= 0 ? 1 : 0) + (se >= 0 ? 1 : 0);
        if (cnt === 3) concave = true;
      }
      out.push({ x, y, edges, concave });
    }
  }
  return out;
}
const vertexCache = new WeakMap<Grid, { x: number; y: number; edges: number[]; concave: boolean }[]>();
function vertices(g: Grid): { x: number; y: number; edges: number[]; concave: boolean }[] {
  let v = vertexCache.get(g);
  if (!v) {
    v = allVertices(g);
    vertexCache.set(g, v);
  }
  return v;
}

const quadsCache = new WeakMap<Grid, [number, number, number, number][]>();
function activeQuads(g: Grid): [number, number, number, number][] {
  let q = quadsCache.get(g);
  if (!q) {
    q = [];
    for (let y = 1; y < g.h; y++) {
      for (let x = 1; x < g.w; x++) {
        const [nw, ne, sw, se] = vertexCells(g, x, y);
        if (nw >= 0 && ne >= 0 && sw >= 0 && se >= 0) q.push([nw, ne, sw, se]);
      }
    }
    quadsCache.set(g, q);
  }
  return q;
}

export interface BrickyOptions {
  hasSizeSep?: boolean;
  twoSizes?: boolean;
}

/** Bricky: no vertex has four borders. Three borders at a vertex make the fourth edge a join. */
export class BrickyRule implements Rule {
  readonly kind = 'bricky';
  private readonly hasSizeSep: boolean;
  private readonly twoSizes: boolean;
  private conflictRules: Rule[] = [];

  constructor(opts: BrickyOptions = {}) {
    this.hasSizeSep = opts.hasSizeSep === true;
    this.twoSizes = opts.twoSizes === true;
  }

  setConflictRules(rules: Rule[]): void {
    this.conflictRules = rules.filter((r) => r.mergeConflict !== undefined);
  }

  private hasMergeConflict(state: State, A: Comp, B: Comp): boolean {
    if (state.mergeConflict(A, B)) return true;
    for (let i = 0; i < this.conflictRules.length; i++) {
      if (this.conflictRules[i].mergeConflict!(state, A, B)) return true;
    }
    return false;
  }

  init(): boolean {
    return true;
  }

  propagate(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    const verts = vertices(g);
    const twoSizeLoopy = this.hasSizeSep && this.twoSizes;
    for (let vi = 0; vi < verts.length; vi++) {
      const v = verts[vi];
      if (v.concave) {
        let walls = 0;
        let unknowns = 0;
        let unknown = -1;
        for (let ei = 0; ei < v.edges.length; ei++) {
          const e = v.edges[ei];
          if (state.edge[e] === WALL) walls++;
          else if (state.edge[e] === UNKNOWN) {
            unknowns++;
            unknown = e;
          }
        }
        if (walls === 2) return false;
        if (walls === 1 && unknown >= 0) out.push({ edge: unknown, value: JOIN, technique: 'bricky', tier: 1, vertex: v });
        continue;
      }
      if (v.edges.length < 4) continue;
      let walls = 0;
      let unknowns = 0;
      let unknown = -1;
      for (let ei = 0; ei < v.edges.length; ei++) {
        const e = v.edges[ei];
        if (state.edge[e] === WALL) walls++;
        else if (state.edge[e] === UNKNOWN) {
          unknowns++;
          unknown = e;
        }
      }
      if (walls === 4) return false;
      if (walls === 3 && unknown >= 0) {
        out.push({ edge: unknown, value: JOIN, technique: 'bricky', tier: 1, vertex: v });
      } else if (twoSizeLoopy && state.proofCap !== 0) {
        // With SizeSeparation + 2 globally allowed sizes, 3-way T-junctions are also impossible: degree is 0 or 2 only.
        if (walls >= 3) return false;
        if (walls === 2 && unknowns > 0) {
          for (let ei = 0; ei < v.edges.length; ei++) {
            const e = v.edges[ei];
            if (state.edge[e] === UNKNOWN) out.push({ edge: e, value: JOIN, technique: 'bricky-loopy', tier: 2 });
          }
        } else if (walls === 1 && unknowns === 1) {
          out.push({ edge: unknown, value: WALL, technique: 'bricky-loopy', tier: 2 });
        }
      }
    }

    if (this.hasSizeSep) {
      // Bricky + SizeSeparation: diagonally adjacent cells with the same exact area must belong to the same region.
      const quads = activeQuads(g);
      const compOf = state.compOf;
      const compById = state.compById;
      for (let qi = 0; qi < quads.length; qi++) {
        const [nw, ne, sw, se] = quads[qi];
        const pairs: [number, number, number, number][] = [
          [nw, se, ne, sw],
          [ne, sw, nw, se],
        ];
        for (let pi = 0; pi < 2; pi++) {
          const [d1, d2, s1, s2] = pairs[pi];
          const c1 = compById[compOf[d1]]!;
          const c2 = compById[compOf[d2]]!;
          if (c1 === c2 || c1.lo !== c1.hi || c2.lo !== c2.hi || c1.lo !== c2.lo) continue;
          if (this.hasMergeConflict(state, c1, c2)) return false;
          // At least one of s1, s2 must bridge c1 and c2 without conflicting.
          const e1a = edgeBetween(g, d1, s1);
          const e1b = edgeBetween(g, d2, s1);
          const e2a = edgeBetween(g, d1, s2);
          const e2b = edgeBetween(g, d2, s2);
          const cs1 = compById[compOf[s1]]!;
          const cs2 = compById[compOf[s2]]!;
          const ok1 =
            state.edge[e1a] !== WALL &&
            state.edge[e1b] !== WALL &&
            (cs1 === c1 || !this.hasMergeConflict(state, c1, cs1)) &&
            (cs1 === c2 || !this.hasMergeConflict(state, c2, cs1));
          const ok2 =
            state.edge[e2a] !== WALL &&
            state.edge[e2b] !== WALL &&
            (cs2 === c1 || !this.hasMergeConflict(state, c1, cs2)) &&
            (cs2 === c2 || !this.hasMergeConflict(state, c2, cs2));
          if (!ok1 && !ok2) return false;
          if (!ok1 && ok2) {
            if (state.edge[e2a] === UNKNOWN) out.push({ edge: e2a, value: JOIN, technique: 'bricky-size-sep', tier: 2 });
            if (state.edge[e2b] === UNKNOWN) out.push({ edge: e2b, value: JOIN, technique: 'bricky-size-sep', tier: 2 });
          } else if (ok1 && !ok2) {
            if (state.edge[e1a] === UNKNOWN) out.push({ edge: e1a, value: JOIN, technique: 'bricky-size-sep', tier: 2 });
            if (state.edge[e1b] === UNKNOWN) out.push({ edge: e1b, value: JOIN, technique: 'bricky-size-sep', tier: 2 });
          }
        }
      }
    }
    return true;
  }

  check(g: Grid, labels: Labels): boolean {
    for (const v of vertices(g)) {
      if (v.edges.length < 4 && !v.concave) continue;
      if (v.edges.every((e) => labels[g.edgeA[e]] !== labels[g.edgeB[e]])) return false;
    }
    return true;
  }
}

export interface LoopyOptions {
  noCross?: boolean;
  fences?: FenceShapeClue[];
}

interface LoopyPrecomp {
  exteriorCells: number[];
  holeGroups: number[][];
  concaveCorners: [number, number][];
}

const loopyPrecompCache = new WeakMap<Grid, LoopyPrecomp>();
function loopyPrecompFor(g: Grid): LoopyPrecomp {
  let cached = loopyPrecompCache.get(g);
  if (cached) return cached;

  // Identify exterior-reachable inactive space using a padded (w+2) x (h+2) grid.
  const pw = g.w + 2;
  const ph = g.h + 2;
  const pCount = pw * ph;
  const ext = new Uint8Array(pCount);
  const stack: number[] = [0];
  ext[0] = 1;
  while (stack.length) {
    const p = stack.pop()!;
    const px = p % pw;
    const py = (p - px) / pw;
    const step = (nx: number, ny: number) => {
      if (nx < 0 || ny < 0 || nx >= pw || ny >= ph) return;
      const np = ny * pw + nx;
      if (ext[np]) return;
      const gx = nx - 1;
      const gy = ny - 1;
      if (gx >= 0 && gy >= 0 && gx < g.w && gy < g.h && g.active[gy * g.w + gx]) return;
      ext[np] = 1;
      stack.push(np);
    };
    step(px - 1, py);
    step(px + 1, py);
    step(px, py - 1);
    step(px, py + 1);
  }

  const exteriorCells: number[] = [];
  for (let y = 0; y < g.h; y++) {
    for (let x = 0; x < g.w; x++) {
      const c = y * g.w + x;
      if (!g.active[c]) continue;
      const px = x + 1;
      const py = y + 1;
      if (ext[py * pw + px - 1] || ext[py * pw + px + 1] || ext[(py - 1) * pw + px] || ext[(py + 1) * pw + px]) {
        exteriorCells.push(c);
      }
    }
  }

  // Group active cells touching each internal hole component (all share the same parity as each other).
  const holeSeen = new Uint8Array(g.cells);
  const holeGroups: number[][] = [];
  for (let y = 0; y < g.h; y++) {
    for (let x = 0; x < g.w; x++) {
      const c = y * g.w + x;
      if (g.active[c] || holeSeen[c] || ext[(y + 1) * pw + (x + 1)]) continue;
      const touchSet = new Set<number>();
      const hStack = [c];
      holeSeen[c] = 1;
      while (hStack.length) {
        const cur = hStack.pop()!;
        const cx = cur % g.w;
        const cy = (cur - cx) / g.w;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= g.w || ny >= g.h) continue;
          const nc = ny * g.w + nx;
          if (g.active[nc]) touchSet.add(nc);
          else if (!holeSeen[nc]) {
            holeSeen[nc] = 1;
            hStack.push(nc);
          }
        }
      }
      if (touchSet.size >= 2) holeGroups.push([...touchSet]);
    }
  }

  // Concave corners: vertices with 3 active cells and 1 inactive cell. Diagonal active cells share parity.
  const concaveCorners: [number, number][] = [];
  for (let y = 0; y <= g.h; y++) {
    for (let x = 0; x <= g.w; x++) {
      const [nw, ne, sw, se] = vertexCells(g, x, y);
      const count = (nw >= 0 ? 1 : 0) + (ne >= 0 ? 1 : 0) + (sw >= 0 ? 1 : 0) + (se >= 0 ? 1 : 0);
      if (count !== 3) continue;
      if (nw < 0 || se < 0) concaveCorners.push([ne, sw]);
      else concaveCorners.push([nw, se]);
    }
  }

  cached = { exteriorCells, holeGroups, concaveCorners };
  loopyPrecompCache.set(g, cached);
  return cached;
}

interface LoopyFencePrep {
  cell: number;
  rots: number[];
  nbCells: [number, number, number, number];
  edges: [number, number, number, number];
}

/**
 * Loopy: an even number of borders at every vertex (0, 2 or 4). Where all
 * but one edge of a vertex are known, the last one fixes the parity.
 * Also propagates the 2-coloring parity graph (`loopy-parity`), concave corner
 * transfers (`loopy-corner`), no-crossing 2x2 parity (`loopy-no-cross`),
 * and fence-parity coupling (`loopy-fence`).
 */
export class LoopyRule implements Rule {
  readonly kind = 'loopy';
  private readonly noCross: boolean;
  private readonly fenceClues: FenceShapeClue[];
  private prepGrid: Grid | null = null;
  private prepFences: LoopyFencePrep[] = [];
  private parRoot: Int32Array = new Int32Array(0);
  private parDiff: Uint8Array = new Uint8Array(0);

  constructor(opts: LoopyOptions = {}) {
    this.noCross = opts.noCross === true;
    this.fenceClues = opts.fences ?? [];
  }

  private ensurePrepared(g: Grid): void {
    if (this.prepGrid === g) return;
    this.prepGrid = g;
    this.parRoot = new Int32Array(g.cells);
    this.parDiff = new Uint8Array(g.cells);
    this.prepFences = this.fenceClues.map((c) => {
      const nbCells: [number, number, number, number] = [-1, -1, -1, -1];
      const edges: [number, number, number, number] = [-1, -1, -1, -1];
      let frameMask = 0;
      for (let dir = 0; dir < 4; dir++) {
        const n = neighbourInDirection(g, c.cell, dir);
        nbCells[dir] = n;
        if (n < 0) frameMask |= 1 << dir;
        else edges[dir] = edgeBetween(g, c.cell, n);
      }
      const rots = fenceRotations(c.sides).filter((r) => (r & frameMask) === frameMask);
      return { cell: c.cell, rots, nbCells, edges };
    });
  }

  private find(x: number): [number, number] {
    const root = this.parRoot;
    const diff = this.parDiff;
    let cur = x;
    let parity = 0;
    while (root[cur] !== cur) {
      parity ^= diff[cur];
      cur = root[cur];
    }
    let p = x;
    let acc = parity;
    while (p !== cur) {
      const nxt = root[p];
      const d = diff[p];
      root[p] = cur;
      diff[p] = acc;
      acc ^= d;
      p = nxt;
    }
    return [cur, parity];
  }

  private unite(a: number, b: number, rel: number): boolean {
    const [ra, pa] = this.find(a);
    const [rb, pb] = this.find(b);
    if (ra === rb) return (pa ^ pb) === rel;
    this.parRoot[rb] = ra;
    this.parDiff[rb] = pa ^ pb ^ rel;
    return true;
  }

  init(): boolean {
    return true;
  }

  propagate(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    this.ensurePrepared(g);
    const verts = vertices(g);
    const emittedAtEdge = new Set<number>();

    // Tier 1: vertex parity
    for (let vi = 0; vi < verts.length; vi++) {
      const v = verts[vi];
      let walls = 0;
      let unknowns = 0;
      let last = -1;
      for (let ei = 0; ei < v.edges.length; ei++) {
        const e = v.edges[ei];
        if (state.edge[e] === WALL) walls++;
        else if (state.edge[e] === UNKNOWN) {
          unknowns++;
          last = e;
        }
      }
      if (unknowns === 0 && walls % 2 === 1) return false;
      if (unknowns === 1) {
        out.push({ edge: last, value: walls % 2 === 1 ? WALL : JOIN, technique: 'loopy', tier: 1, vertex: v });
        emittedAtEdge.add(last);
      }
    }

    // Tier 2: 2-coloring parity model
    const root = this.parRoot;
    const diff = this.parDiff;
    for (let c = 0; c < g.cells; c++) {
      root[c] = c;
      diff[c] = 0;
    }

    const pre = loopyPrecompFor(g);
    if (pre.exteriorCells.length >= 2) {
      const anchor = pre.exteriorCells[0];
      for (let i = 1; i < pre.exteriorCells.length; i++) {
        if (!this.unite(anchor, pre.exteriorCells[i], 0)) return false;
      }
    }
    for (let hi = 0; hi < pre.holeGroups.length; hi++) {
      const grp = pre.holeGroups[hi];
      for (let i = 1; i < grp.length; i++) {
        if (!this.unite(grp[0], grp[i], 0)) return false;
      }
    }
    const cornerSet = new Set<number>();
    if (state.proofCap !== 0) for (let ci = 0; ci < pre.concaveCorners.length; ci++) {
      const [a, b] = pre.concaveCorners[ci];
      const [ra, pa] = this.find(a);
      const [rb, pb] = this.find(b);
      if (ra === rb) {
        if (pa !== pb) return false;
      } else {
        this.unite(a, b, 0);
        cornerSet.add(a);
        cornerSet.add(b);
      }
    }

    for (let e = 0; e < g.edges; e++) {
      const v = state.edge[e];
      if (v === UNKNOWN) continue;
      if (!this.unite(g.edgeA[e], g.edgeB[e], v === WALL ? 1 : 0)) return false;
    }

    const fenceDerived = new Set<number>();
    const noCrossDerived = new Set<number>();
    const quads = this.noCross && state.proofCap !== 0 ? activeQuads(g) : null;

    let changed = true;
    let rounds = 0;
    while (changed && rounds < 4) {
      changed = false;
      rounds++;

      // No-cross 2x2 corner transfer: A B / B ? => ? = B
      if (quads) {
        for (let qi = 0; qi < quads.length; qi++) {
          const [nw, ne, sw, se] = quads[qi];
          const pairs: [number, number, number, number][] = [
            [nw, ne, se, sw],
            [ne, se, sw, nw],
            [se, sw, nw, ne],
            [sw, nw, ne, se],
          ];
          for (let pi = 0; pi < 4; pi++) {
            const [a, b, c, d] = pairs[pi];
            const [rb, pb] = this.find(b);
            const [rd, pd] = this.find(d);
            if (rb !== rd || pb !== pd) continue;
            const [ra, pa] = this.find(a);
            if (ra !== rb || pa === pb) continue;
            const [rc, pc] = this.find(c);
            if (rc === rb) {
              if (pc !== pb) return false;
            } else {
              this.unite(b, c, 0);
              noCrossDerived.add(c);
              changed = true;
            }
          }
        }
      }

      // Fence-parity coupling
      if (state.proofCap !== 0) for (let fi = 0; fi < this.prepFences.length; fi++) {
        const f = this.prepFences[fi];
        const validRots: number[] = [];
        for (let ri = 0; ri < f.rots.length; ri++) {
          const r = f.rots[ri];
          let ok = true;
          for (let dir = 0; dir < 4; dir++) {
            const e = f.edges[dir];
            if (e < 0) continue;
            const ev = state.edge[e];
            const isWall = (r >> dir) & 1;
            if ((ev === WALL && !isWall) || (ev === JOIN && isWall)) { ok = false; break; }
            const [rc, pc] = this.find(f.cell);
            const [rn, pn] = this.find(f.nbCells[dir]);
            if (rc === rn && (pc ^ pn) !== isWall) { ok = false; break; }
          }
          if (!ok) continue;
          // Also check neighbor-to-neighbor parity consistency implied by r
          for (let i = 0; i < 4 && ok; i++) {
            if (f.nbCells[i] < 0) continue;
            const [r1, p1] = this.find(f.nbCells[i]);
            for (let j = i + 1; j < 4; j++) {
              if (f.nbCells[j] < 0) continue;
              const [r2, p2] = this.find(f.nbCells[j]);
              if (r1 === r2 && (p1 ^ p2) !== (((r >> i) & 1) ^ ((r >> j) & 1))) {
                ok = false;
                break;
              }
            }
          }
          if (ok) validRots.push(r);
        }
        if (validRots.length === 0) return false;

        // Propagate invariant (cell, nb_i) and (nb_i, nb_j) parity links across validRots
        for (let i = 0; i < 4; i++) {
          if (f.nbCells[i] < 0) continue;
          const rel0 = (validRots[0] >> i) & 1;
          let same = true;
          for (let ri = 1; ri < validRots.length; ri++) {
            if (((validRots[ri] >> i) & 1) !== rel0) { same = false; break; }
          }
          if (same) {
            const [rc, pc] = this.find(f.cell);
            const [rn, pn] = this.find(f.nbCells[i]);
            if (rc !== rn) {
              this.unite(f.cell, f.nbCells[i], rel0);
              fenceDerived.add(f.cell);
              fenceDerived.add(f.nbCells[i]);
              changed = true;
            } else if ((pc ^ pn) !== rel0) {
              return false;
            }
          }
          for (let j = i + 1; j < 4; j++) {
            if (f.nbCells[j] < 0) continue;
            const nbRel0 = ((validRots[0] >> i) & 1) ^ ((validRots[0] >> j) & 1);
            let nbSame = true;
            for (let ri = 1; ri < validRots.length; ri++) {
              const nr = ((validRots[ri] >> i) & 1) ^ ((validRots[ri] >> j) & 1);
              if (nr !== nbRel0) { nbSame = false; break; }
            }
            if (nbSame) {
              const [r1, p1] = this.find(f.nbCells[i]);
              const [r2, p2] = this.find(f.nbCells[j]);
              if (r1 !== r2) {
                this.unite(f.nbCells[i], f.nbCells[j], nbRel0);
                fenceDerived.add(f.nbCells[i]);
                fenceDerived.add(f.nbCells[j]);
                changed = true;
              } else if ((p1 ^ p2) !== nbRel0) {
                return false;
              }
            }
          }
        }
      }
    }

    for (let e = 0; e < g.edges; e++) {
      if (state.edge[e] !== UNKNOWN || emittedAtEdge.has(e)) continue;
      const a = g.edgeA[e];
      const b = g.edgeB[e];
      const [ra, pa] = this.find(a);
      const [rb, pb] = this.find(b);
      if (ra === rb) {
        const val = pa === pb ? JOIN : WALL;
        const tech = noCrossDerived.has(a) || noCrossDerived.has(b)
          ? 'loopy-no-cross'
          : fenceDerived.has(a) || fenceDerived.has(b)
            ? 'loopy-fence'
            : cornerSet.has(a) || cornerSet.has(b)
              ? 'loopy-corner'
              : 'loopy-parity';
        out.push({ edge: e, value: val, technique: tech, tier: 2 });
      }
    }
    return true;
  }

  check(g: Grid, labels: Labels): boolean {
    for (const v of vertices(g)) {
      let walls = 0;
      for (const e of v.edges) if (labels[g.edgeA[e]] !== labels[g.edgeB[e]]) walls++;
      if (walls % 2 === 1) return false;
    }
    return true;
  }
}

// Precomputed partitions of `n` elements into exactly `k` groups (for Watchtower local enumeration).
const PARTITIONS_3_2: readonly (readonly number[])[] = [
  [0, 0, 1],
  [0, 1, 0],
  [0, 1, 1],
];
const PARTITIONS_4_2: readonly (readonly number[])[] = [
  [0, 0, 0, 1],
  [0, 0, 1, 0],
  [0, 0, 1, 1],
  [0, 1, 0, 0],
  [0, 1, 0, 1],
  [0, 1, 1, 0], // alternating diagonal checkerboard [nw=se=0, ne=sw=1] — rejected when all 4 cells present
  [0, 1, 1, 1],
];
const PARTITIONS_4_3: readonly (readonly number[])[] = [
  [0, 0, 1, 2],
  [0, 1, 0, 2],
  [0, 1, 2, 0],
  [0, 1, 1, 2],
  [0, 1, 2, 1],
  [0, 1, 2, 2],
];

interface PreparedTower {
  index: number;
  x: number; y: number;
  cells: number[];
  edges: number[];
  edgePairs: [number, number, number][]; // [edgeIdx, i, j]
  count: number;
  isFullQuad: boolean;
}

/**
 * Watchtower: the vertex touches exactly `count` regions. One region joins
 * all its cells; as many regions as cells walls them all off and keeps the
 * diagonal cells apart. In between, enumerates consistent local partitions
 * (including planar 2-region non-checkerboard) to force implied edges (`watchtower-local`).
 */
export class WatchtowerRule implements Rule {
  readonly kind = 'watchtower';
  private seenTower: Int32Array;
  private towerStamp = 0;
  private towers: PreparedTower[];
  get ownerTowers(): readonly { readonly cells: readonly number[]; readonly count: number }[] { return this.towers; }
  private towersAtCell: PreparedTower[][];
  private conflictRules: Rule[] = [];

  constructor(clues: WatchtowerClue[], grid: Grid) {
    this.seenTower = new Int32Array(clues.length);
    this.towers = clues.map((c, index) => {
      const raw = vertexCells(grid, c.x, c.y);
      const isFullQuad = raw[0] >= 0 && raw[1] >= 0 && raw[2] >= 0 && raw[3] >= 0;
      const cells = raw.filter((x) => x >= 0);
      if (!Number.isInteger(c.count) || c.count < 1 || c.count > cells.length) {
        throw new Error(`watchtower at ${c.x},${c.y} cannot see ${c.count} regions`);
      }
      const edges = vertexEdges(grid, c.x, c.y);
      const edgePairs: [number, number, number][] = [];
      for (let i = 0; i < cells.length; i++) {
        for (let j = i + 1; j < cells.length; j++) {
          const e = edgeBetween(grid, cells[i], cells[j]);
          if (e >= 0) edgePairs.push([e, i, j]);
        }
      }
      return { index, x: c.x, y: c.y, cells, edges, edgePairs, count: c.count, isFullQuad };
    });
    this.towersAtCell = Array.from({ length: grid.cells }, () => []);
    for (const t of this.towers) {
      for (const c of t.cells) this.towersAtCell[c].push(t);
    }
  }

  setConflictRules(rules: Rule[]): void {
    this.conflictRules = rules.filter((r) => r.mergeConflict !== undefined && r !== this);
  }

  private hasMergeConflict(state: State, A: Comp, B: Comp): boolean {
    if (state.mergeConflict(A, B)) return true;
    for (let i = 0; i < this.conflictRules.length; i++) {
      if (this.conflictRules[i].mergeConflict!(state, A, B)) return true;
    }
    return false;
  }

  init(_state: State, out: Deduction[]): boolean {
    for (const t of this.towers) {
      if (t.count === 1) for (const e of t.edges) out.push({ edge: e, value: JOIN, technique: 'watchtower', tier: 1, vertex: t });
      if (t.count === t.cells.length && t.count > 1) for (const e of t.edges) out.push({ edge: e, value: WALL, technique: 'watchtower', tier: 1, vertex: t });
    }
    return true;
  }

  /** Zero-allocation count of distinct component IDs among 1..4 cells touching a tower. */
  private distinctCount(compOf: Int32Array, cells: number[]): number {
    const n = cells.length;
    if (n === 0) return 0;
    const a = compOf[cells[0]];
    if (n === 1) return 1;
    const b = compOf[cells[1]];
    if (n === 2) return a === b ? 1 : 2;
    const c = compOf[cells[2]];
    let dCount = 1;
    if (b !== a) dCount++;
    if (c !== a && c !== b) dCount++;
    if (n === 3) return dCount;
    const d = compOf[cells[3]];
    if (d !== a && d !== b && d !== c) dCount++;
    return dCount;
  }

  private towerHasPairAtLimit(compOf: Int32Array, cells: number[], count: number, idA: number, idB: number): boolean {
    let hasA = false;
    let hasB = false;
    for (let i = 0; i < cells.length; i++) {
      const id = compOf[cells[i]];
      if (id === idA) hasA = true;
      else if (id === idB) hasB = true;
    }
    if (!hasA || !hasB) return false;
    return this.distinctCount(compOf, cells) === count;
  }

  propagate(state: State, out: Deduction[], failure?: { cell?: number; tower?: { x: number; y: number; count: number; cells: number[] } }): boolean {
    const compOf = state.compOf;
    const compById = state.compById;
    const edge = state.edge;
    for (let i = 0; i < this.towers.length; i++) {
      const t = this.towers[i];
      if (failure) failure.tower = t;
      if (this.distinctCount(compOf, t.cells) < t.count) return false;
      if (t.count <= 1 || t.count >= t.cells.length) continue;

      let hasUnknown = false;
      for (let ei = 0; ei < t.edgePairs.length; ei++) {
        if (edge[t.edgePairs[ei][0]] === UNKNOWN) { hasUnknown = true; break; }
      }

      const parts =
        t.cells.length === 3 && t.count === 2
          ? PARTITIONS_3_2
          : t.cells.length === 4 && t.count === 2
            ? PARTITIONS_4_2
            : t.cells.length === 4 && t.count === 3
              ? PARTITIONS_4_3
              : null;
      if (!parts) continue;

      const groups: string[] = [];
      let validCount = 0;
      let only: readonly number[] | undefined;
      const edgeMaskAllSame = new Uint8Array(t.edgePairs.length).fill(1);
      const edgeMaskAllDiff = new Uint8Array(t.edgePairs.length).fill(1);

      for (let pi = 0; pi < parts.length; pi++) {
        const p = parts[pi];
        // Planar non-crossing rule: around a 4-cell vertex with 2 regions, alternating [0, 1, 1, 0] is impossible
        // unless diagonal edges (crossbridge / cornerBridges) are present.
        if (!state.grid.extraEdges?.length && t.isFullQuad && t.count === 2 && p[0] === p[3] && p[1] === p[2] && p[0] !== p[1]) continue;

        let ok = true;
        for (let ei = 0; ei < t.edgePairs.length; ei++) {
          const [e, a, b] = t.edgePairs[ei];
          const ev = edge[e];
          if (ev === WALL && p[a] === p[b]) { ok = false; break; }
          if (ev === JOIN && p[a] !== p[b]) { ok = false; break; }
        }
        if (!ok) continue;

        const n = t.cells.length;
        for (let a = 0; a < n && ok; a++) {
          const ca = compById[compOf[t.cells[a]]]!;
          for (let b = a + 1; b < n; b++) {
            const cb = compById[compOf[t.cells[b]]]!;
            if (ca === cb) {
              if (p[a] !== p[b]) { ok = false; break; }
            } else if (p[a] === p[b] && this.hasMergeConflict(state, ca, cb)) {
              ok = false;
              break;
            }
          }
        }
        if (!ok) continue;

        validCount++;
        groups.push(p.join(''));
        only = p;
        for (let ei = 0; ei < t.edgePairs.length; ei++) {
          const [, a, b] = t.edgePairs[ei];
          if (p[a] === p[b]) edgeMaskAllDiff[ei] = 0;
          else edgeMaskAllSame[ei] = 0;
        }
      }

      if (validCount === 0) return false;
      // A tower may require two diagonally touching cells to meet around
      // a hole. Every path must avoid the other groups at that tower.
      if (validCount === 1 && only && t.count === t.cells.length - 1) {
        const i = only.findIndex((v, k) => only!.indexOf(v) !== k);
        const j = only.indexOf(only[i]);
        const a = t.cells[i], b = t.cells[j];
        if (compOf[a] !== compOf[b] && edgeBetween(state.grid, a, b) < 0 &&
            !this.connectDiagonal(state, t, a, b, out)) return false;
      }
      if (hasUnknown) {
        for (let ei = 0; ei < t.edgePairs.length; ei++) {
          const [e] = t.edgePairs[ei];
          if (edge[e] !== UNKNOWN) continue;
          if (edgeMaskAllSame[ei]) out.push({ edge: e, value: JOIN, technique: 'watchtower-local', tier: 2, vertex: t, count: validCount, groups });
          else if (edgeMaskAllDiff[ei]) out.push({ edge: e, value: WALL, technique: 'watchtower-local', tier: 2, vertex: t, count: validCount, groups });
        }
      }
    }
    if (failure) failure.tower = undefined;
    return true;
  }

  mergeConflict(state: State, A: Comp, B: Comp): boolean {
    const smaller = A.cells.length <= B.cells.length ? A : B;
    const compOf = state.compOf;
    const idA = A.id;
    const idB = B.id;
    const cells = smaller.cells;
    for (let ci = 0; ci < cells.length; ci++) {
      const list = this.towersAtCell[cells[ci]];
      for (let ti = 0; ti < list.length; ti++) {
        const t = list[ti];
        if (this.towerHasPairAtLimit(compOf, t.cells, t.count, idA, idB)) return true;
      }
    }
    return false;
  }

  private connectDiagonal(state: State, tower: PreparedTower, a: number, b: number, out: Deduction[]): boolean {
    const g = state.grid;
    const blocked = new Uint8Array(g.cells);
    for (const c of tower.cells) if (c !== a && c !== b) blocked[state.compOf[c]] = 1;
    const order = new Int32Array(g.cells), low = new Int32Array(g.cells);
    let tick = 0;
    function visit(c: number, parent: number): boolean {
      order[c] = low[c] = ++tick;
      let target = c === b;
      for (let k = 0; k < g.adj[c].length; k++) {
        const e = g.adjEdge[c][k], n = g.adj[c][k];
        if (e === parent || state.edge[e] === WALL || blocked[state.compOf[n]]) continue;
        if (order[n]) low[c] = Math.min(low[c], order[n]);
        else {
          if (visit(n, e)) {
            target = true;
            if (low[n] > order[c] && !state.edge[e]) out.push({
              edge: e, value: JOIN, technique: 'tower-path', tier: 3, vertex: tower, diagonal: [a, b],
            });
          }
          low[c] = Math.min(low[c], low[n]);
        }
      }
      return target;
    }
    return visit(a, -1);
  }

  /** Collect component IDs sharing a watchtower with both `idA` and `idB` (used by lookahead). */
  sharedTowerComps(state: State, idA: number, idB: number, out: number[]): void {
    const compOf = state.compOf;
    const compA = state.compById[idA];
    const compB = state.compById[idB];
    if (!compA || !compB) return;
    const smaller = compA.cells.length <= compB.cells.length ? compA : compB;
    const cells = smaller.cells;
    for (let ci = 0; ci < cells.length; ci++) {
      const list = this.towersAtCell[cells[ci]];
      for (let ti = 0; ti < list.length; ti++) {
        const t = list[ti];
        let hasA = false;
        let hasB = false;
        for (let k = 0; k < t.cells.length; k++) {
          const id = compOf[t.cells[k]];
          if (id === idA) hasA = true;
          else if (id === idB) hasB = true;
        }
        if (hasA && hasB) {
          for (let k = 0; k < t.cells.length; k++) out.push(compOf[t.cells[k]]);
        }
      }
    }
  }

  placementConflict(state: State, _base: Comp, cells: readonly number[], inside: Int32Array, stamp: number): boolean {
    if (++this.towerStamp >= 0x7fffffff) { this.seenTower.fill(0); this.towerStamp = 1; }
    for (const cell of cells) for (const t of this.towersAtCell[cell]) {
      if (this.seenTower[t.index] === this.towerStamp) continue;
      this.seenTower[t.index] = this.towerStamp;
      let k = 0;
      for (const c of t.cells) if (inside[c] === stamp) k++;
      if (k === 0) continue;
      if (t.count === 1 && k < t.cells.length) return true;
      if (k === t.cells.length && t.count > 1) return true;
      if (1 + (t.cells.length - k) < t.count) return true;
      // Also disallow planar alternating checkerboard on 2-region 4-cell towers (unless diagonal edges exist)
      if (!state.grid.extraEdges?.length && t.isFullQuad && t.count === 2 && k === 2) {
        const [nw, ne, sw, se] = t.cells;
        if ((inside[nw] === stamp && inside[se] === stamp) || (inside[ne] === stamp && inside[sw] === stamp)) {
          return true;
        }
      }
      void state;
    }
    return false;
  }

  check(_g: Grid, labels: Labels): boolean {
    for (const t of this.towers) if (new Set(t.cells.map((c) => labels[c])).size !== t.count) return false;
    return true;
  }
}

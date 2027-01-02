import { edgeBetween, neighbourInDirection, otherCell, type Grid } from '../grid.ts';
import { canonical, type Pt } from '../shape.ts';
import type { CompassClue, FenceShapeClue, Labels } from '../types.ts';
import type { Deduction, Rule } from './rule.ts';
import { JOIN, UNKNOWN, WALL, type Comp, type State } from '../state.ts';

export function fenceRotations(sides: number): number[] {
  const out: number[] = [];
  let s = sides & 15;
  for (let i = 0; i < 4; i++) {
    if (!out.includes(s)) out.push(s);
    s = ((s & 1) << 1) | ((s & 2) << 1) | ((s & 4) << 1) | ((s & 8) >> 3);
  }
  return out;
}

export function canonicalFenceSides(sides: number): number {
  return Math.min(...fenceRotations(sides));
}

export function fencePatternKey(sides: number): string {
  const p: Pt[] = [[1, 1]];
  if (sides & 1) p.push([1, 0]);
  if (sides & 2) p.push([2, 1]);
  if (sides & 4) p.push([1, 2]);
  if (sides & 8) p.push([0, 1]);
  return canonical(p);
}

export function popcount4(x: number): number {
  return ((x & 1) ? 1 : 0) + ((x & 2) ? 1 : 0) + ((x & 4) ? 1 : 0) + ((x & 8) ? 1 : 0);
}

interface PreparedFence {
  cell: number;
  wallCount: number;
  e0: number;
  e1: number;
  e2: number;
  e3: number;
  n0: number;
  n1: number;
  n2: number;
  n3: number;
  rots: number[];
}

/** Original Glimmith fence clues compare the cross up to rotation/reflection. */
export class FenceShapeRule implements Rule {
  readonly kind = 'fenceShape';
  private readonly clues: { cell: number; sides: number; wallCount: number; rots: number[] }[];
  private preparedGrid: Grid | null = null;
  private prepared: PreparedFence[] = [];
  private adjDeadEnds: [number, number, number][] = []; // [edge, c1, c2] for adjacent 3-side fences
  private conflictRules: Rule[] = [];

  constructor(clues: FenceShapeClue[]) {
    this.clues = clues.map((c) => ({
      cell: c.cell,
      sides: c.sides,
      wallCount: popcount4(c.sides & 15),
      rots: fenceRotations(c.sides),
    }));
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

  private ensurePrepared(g: Grid): void {
    if (this.preparedGrid === g) return;
    this.preparedGrid = g;
    const byCell = new Map<number, number>();
    this.prepared = this.clues.map((c, idx) => {
      byCell.set(c.cell, idx);
      const edges = [-1, -1, -1, -1];
      const nbs = [-1, -1, -1, -1];
      let frameMask = 0;
      for (let dir = 0; dir < 4; dir++) {
        const n = neighbourInDirection(g, c.cell, dir);
        nbs[dir] = n;
        if (n < 0) frameMask |= 1 << dir;
        else edges[dir] = edgeBetween(g, c.cell, n);
      }
      const rots = c.rots.filter((r) => (r & frameMask) === frameMask);
      return {
        cell: c.cell,
        wallCount: c.wallCount,
        e0: edges[0],
        e1: edges[1],
        e2: edges[2],
        e3: edges[3],
        n0: nbs[0],
        n1: nbs[1],
        n2: nbs[2],
        n3: nbs[3],
        rots,
      };
    });
    // A three-sided fence can still extend through a diagonal bridge.
    const bridged = new Set(g.extraEdges?.flat());
    this.adjDeadEnds = [];
    for (let i = 0; i < this.prepared.length; i++) {
      const f = this.prepared[i];
      if (f.wallCount !== 3 || bridged.has(f.cell)) continue;
      for (const [e, n] of [[f.e1, f.n1], [f.e2, f.n2]] as const) {
        if (e < 0 || n < 0 || bridged.has(n)) continue;
        const j = byCell.get(n);
        if (j !== undefined && this.prepared[j].wallCount === 3) {
          this.adjDeadEnds.push([e, f.cell, n]);
        }
      }
    }
  }

  init(state: State, out: Deduction[]): boolean {
    this.ensurePrepared(state.grid);
    for (let i = 0; i < this.prepared.length; i++) {
      const c = this.prepared[i];
      const openSides = 4 - c.wallCount;
      const minArea = 1 + openSides;
      const maxArea = c.wallCount === 4 && !state.grid.extraEdges?.length ? 1 : state.comp(c.cell).hi;
      if (!state.narrow(state.comp(c.cell), minArea, maxArea)) return false;
    }
    return this.propagate(state, out);
  }

  propagate(state: State, out: Deduction[], failure?: { cell?: number }): boolean {
    this.ensurePrepared(state.grid);
    const edge = state.edge;
    const compOf = state.compOf;
    const compById = state.compById;
    const prep = this.prepared;

    for (let i = 0; i < this.adjDeadEnds.length; i++) {
      const [e, c1, c2] = this.adjDeadEnds[i];
      if (edge[e] === UNKNOWN) {
        const k1 = compById[compOf[c1]]!;
        const k2 = compById[compOf[c2]]!;
        if (k1.lo >= 3 || k2.lo >= 3) out.push({ edge: e, value: WALL, technique: 'fence-deadend', tier: 2 });
      }
    }

    for (let ci = 0; ci < prep.length; ci++) {
      const c = prep[ci];
      let knownWall = 0;
      let knownJoin = 0;
      const es = [c.e0, c.e1, c.e2, c.e3];
      const nbs = [c.n0, c.n1, c.n2, c.n3];
      for (let d = 0; d < 4; d++) {
        const e = es[d];
        if (e >= 0) {
          const v = edge[e];
          if (v === WALL) knownWall |= 1 << d;
          else if (v === JOIN) knownJoin |= 1 << d;
        }
      }

      const comp = compById[compOf[c.cell]]!;
      const nbComps: (Comp | null)[] = [null, null, null, null];
      for (let d = 0; d < 4; d++) {
        if (nbs[d] >= 0) nbComps[d] = compById[compOf[nbs[d]]]!;
      }

      let edgeOnlyWall = 15;
      let edgeOnlyJoin = 15;
      let edgeOnlyValid = 0;

      let wallAll = 15;
      let joinAll = 15;
      let valid = 0, rotations = 0;
      const rots = c.rots;

      for (let ri = 0; ri < rots.length; ri++) {
        const r = rots[ri];
        if ((r & knownWall) !== knownWall || (r & knownJoin) !== 0) continue;
        edgeOnlyValid++;
        edgeOnlyWall &= r;
        edgeOnlyJoin &= ~r & 15;

        // Component-aware pruning (`fence-comp`, tier 2):
        let compOk = true;
        let extraCells = 0;
        const openComps: Comp[] = [];
        for (let d = 0; d < 4; d++) {
          const nc = nbComps[d];
          if (!nc) continue;
          const isWall = (r >> d) & 1;
          if (isWall) {
            if (nc === comp) { compOk = false; break; }
          } else if (nc !== comp) {
            if (this.hasMergeConflict(state, comp, nc)) { compOk = false; break; }
            if (!openComps.includes(nc)) {
              // Ensure no other direction in `r` puts a WALL against the same component `nc`!
              for (let d2 = 0; d2 < 4; d2++) {
                if (nbComps[d2] === nc && ((r >> d2) & 1)) { compOk = false; break; }
              }
              if (!compOk) break;
              // Ensure pairwise compatibility among open-side components
              for (let oi = 0; oi < openComps.length; oi++) {
                if (this.hasMergeConflict(state, openComps[oi], nc)) { compOk = false; break; }
              }
              if (!compOk) break;
              openComps.push(nc);
              extraCells += nc.cells.length;
            }
          }
        }
        if (!compOk) continue;
        if (comp.cells.length + extraCells > comp.hi) continue;

        valid++;
        rotations |= 1 << r;
        wallAll &= r;
        joinAll &= ~r & 15;
      }

      if (valid === 0 || edgeOnlyValid === 0) {
        if (failure) failure.cell = c.cell;
        return false;
      }
      for (let d = 0; d < 4; d++) {
        const e = es[d];
        if (e < 0 || edge[e] !== UNKNOWN) continue;
        const bit = 1 << d;
        if (wallAll & bit) {
          const fromEdgeOnly = (edgeOnlyWall & bit) !== 0;
          out.push({ edge: e, value: WALL, technique: fromEdgeOnly ? 'palisade' : 'fence-comp', source: c.cell, rotations, tier: fromEdgeOnly ? 1 : 2 });
        } else if (joinAll & bit) {
          const fromEdgeOnly = (edgeOnlyJoin & bit) !== 0;
          out.push({ edge: e, value: JOIN, technique: fromEdgeOnly ? 'palisade' : 'fence-comp', source: c.cell, rotations, tier: fromEdgeOnly ? 1 : 2 });
        }
      }
    }
    return true;
  }

  placementConflict(state: State, _base: Comp, cells: readonly number[], inside: Int32Array, stamp: number): boolean {
    this.ensurePrepared(state.grid);
    for (const c of this.prepared) {
      if (inside[c.cell] !== stamp) continue;
      const mask = (inside[c.n0] === stamp ? 0 : 1) | (inside[c.n1] === stamp ? 0 : 2) |
        (inside[c.n2] === stamp ? 0 : 4) | (inside[c.n3] === stamp ? 0 : 8);
      if (!c.rots.includes(mask)) return true;
    }
    return false;
  }

  check(grid: Grid, labels: Labels): boolean {
    const { w, h } = grid;
    for (const { cell, sides } of this.clues) {
      const x = cell % w, y = Math.floor(cell / w), region = labels[cell];
      let mask = 0;
      for (const [dx, dy, bit] of [[0, -1, 1], [1, 0, 2], [0, 1, 4], [-1, 0, 8]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || nx >= w || ny < 0 || ny >= h || !grid.active[ny * w + nx] ||
            labels[ny * w + nx] !== region) mask |= bit;
      }
      if (fencePatternKey(mask) !== fencePatternKey(sides)) return false;
    }
    return true;
  }
}

interface PreparedCompass {
  cell: number;
  x: number;
  y: number;
  up: number;
  down: number;
  left: number;
  right: number;
  eUp: number;
  eRight: number;
  eDown: number;
  eLeft: number;
}

/** Original Glimmith compass counts cells of its region anywhere on each side. */
export class CompassRule implements Rule {
  /** A partial region may undershoot a compass but can never undo an excess. */
  overQuota(cells: number[], w: number, extra?: number[]): boolean {
    const n = cells.length, end = n + (extra?.length ?? 0);
    for (let i = 0; i < end; i++) {
      const id = this.clueAtCell[i < n ? cells[i] : extra![i - n]];
      if (id < 0) continue;
      const clue = this.prepared[id];
      if (!clue) continue;
      let u = 0, d = 0, l = 0, r = 0;
      const row = clue.y * w;
      for (let j = 0; j < end; j++) {
        const c = j < n ? cells[j] : extra![j - n], x = c % w;
        if (c < row) u++;
        else if (c >= row + w) d++;
        if (x < clue.x) l++;
        else if (x > clue.x) r++;
      }
      if ((clue.up >= 0 && u > clue.up) || (clue.down >= 0 && d > clue.down) ||
        (clue.left >= 0 && l > clue.left) || (clue.right >= 0 && r > clue.right)) return true;
    }
    return false;
  }
  readonly kind = 'compass';
  readonly clues: readonly Readonly<CompassClue>[];
  private preparedGrid: Grid | null = null;
  private prepared: PreparedCompass[] = [];
  private clueAtCell: Int32Array = new Int32Array(0);
  private seenStamp: Int32Array = new Int32Array(0);
  private stamp = 0;
  private stack: number[] = [];
  private conflictRules: Rule[] = [];

  constructor(clues: CompassClue[]) {
    this.clues = Object.freeze(clues.map(c => Object.freeze({ ...c })));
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

  private ensurePrepared(g: Grid): void {
    if (this.preparedGrid === g) return;
    this.preparedGrid = g;
    this.clueAtCell = new Int32Array(g.cells).fill(-1);
    this.seenStamp = new Int32Array(g.cells);
    this.stamp = 0;
    this.prepared = this.clues.map((c, idx) => {
      const x = c.cell % g.w;
      const y = (c.cell - x) / g.w;
      this.clueAtCell[c.cell] = idx;
      const edgeDir = (dir: number) => {
        const n = neighbourInDirection(g, c.cell, dir);
        return n >= 0 ? edgeBetween(g, c.cell, n) : -1;
      };
      return {
        cell: c.cell,
        x,
        y,
        up: c.up,
        down: c.down,
        left: c.left,
        right: c.right,
        eUp: edgeDir(0),
        eRight: edgeDir(1),
        eDown: edgeDir(2),
        eLeft: edgeDir(3),
      };
    });
  }

  init(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    this.ensurePrepared(g);
    for (let i = 0; i < this.prepared.length; i++) {
      const c = this.prepared[i];
      const comp = state.comp(c.cell);
      const minV = (c.up > 0 ? c.up : 0) + (c.down > 0 ? c.down : 0);
      const minH = (c.left > 0 ? c.left : 0) + (c.right > 0 ? c.right : 0);
      // Without extra edges the first step away from the clue stays on one axis. If both
      // axes need N off-axis cells, N other cells cannot suffice.
      const minArea = 1 + Math.max(minV, minH) + Number(!g.extraEdges?.length && minV > 0 && minV === minH);
      // A region fits inside the two half-plane quotas plus the cells on
      // the dividing line. Missing quotas use the entire active half-plane.
      let up = 0, down = 0, left = 0, right = 0;
      for (let cell = 0; cell < g.cells; cell++) {
        if (!g.active[cell]) continue;
        const x = cell % g.w, y = Math.floor(cell / g.w);
        if (x < c.x) left++;
        if (x > c.x) right++;
        if (y < c.y) up++;
        if (y > c.y) down++;
      }
      const cap = (n: number, quota: number) => quota < 0 ? n : Math.min(n, quota);
      const v = cap(up, c.up) + cap(down, c.down);
      const h = cap(left, c.left) + cap(right, c.right);
      const maxArea = Math.min(comp.hi, 1 + v + h,
        v + g.activeCount - up - down, h + g.activeCount - left - right);
      if (!state.narrow(comp, minArea, maxArea)) return false;
      if (c.up === 0 && c.eUp >= 0) out.push({ edge: c.eUp, value: WALL, technique: 'compass', source: c.cell, tier: 1 });
      if (c.right === 0 && c.eRight >= 0) out.push({ edge: c.eRight, value: WALL, technique: 'compass', source: c.cell, tier: 1 });
      if (c.down === 0 && c.eDown >= 0) out.push({ edge: c.eDown, value: WALL, technique: 'compass', source: c.cell, tier: 1 });
      if (c.left === 0 && c.eLeft >= 0) out.push({ edge: c.eLeft, value: WALL, technique: 'compass', source: c.cell, tier: 1 });
    }
    return true;
  }

  private exceedsWith(
    c: PreparedCompass,
    curUp: number,
    curDown: number,
    curLeft: number,
    curRight: number,
    other: Comp,
    w: number,
  ): boolean {
    let u = curUp;
    let d = curDown;
    let l = curLeft;
    let r = curRight;
    const cells = other.cells;
    const cx = c.x;
    const cy = c.y;
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      const px = cell % w;
      const py = (cell - px) / w;
      if (py < cy) {
        if (c.up >= 0 && (cy - py > c.up || ++u > c.up)) return true;
      } else if (py > cy) {
        if (c.down >= 0 && (py - cy > c.down || ++d > c.down)) return true;
      }
      if (px < cx) {
        if (c.left >= 0 && (cx - px > c.left || ++l > c.left)) return true;
      } else if (px > cx) {
        if (c.right >= 0 && (px - cx > c.right || ++r > c.right)) return true;
      }
    }
    return false;
  }

  private cluesShareConflict(a: PreparedCompass, b: PreparedCompass): boolean {
    // Connectivity requires at least one cell in each intervening
    // column or row, including the farther clue's own column or row.
    const dx = Math.abs(a.x - b.x), dy = Math.abs(a.y - b.y);
    if (a.x < b.x) {
      if (a.right >= 0 && b.right >= 0 && a.right < b.right + dx) return true;
      if (a.left >= 0 && b.left >= 0 && b.left < a.left + dx) return true;
    } else if (a.x > b.x) {
      if (b.right >= 0 && a.right >= 0 && b.right < a.right + dx) return true;
      if (b.left >= 0 && a.left >= 0 && a.left < b.left + dx) return true;
    } else {
      if (a.right >= 0 && b.right >= 0 && a.right !== b.right) return true;
      if (a.left >= 0 && b.left >= 0 && a.left !== b.left) return true;
    }
    if (a.y < b.y) {
      if (a.down >= 0 && b.down >= 0 && a.down < b.down + dy) return true;
      if (a.up >= 0 && b.up >= 0 && b.up < a.up + dy) return true;
    } else if (a.y > b.y) {
      if (b.down >= 0 && a.down >= 0 && b.down < a.down + dy) return true;
      if (b.up >= 0 && a.up >= 0 && a.up < b.up + dy) return true;
    } else {
      if (a.down >= 0 && b.down >= 0 && a.down !== b.down) return true;
      if (a.up >= 0 && b.up >= 0 && a.up !== b.up) return true;
    }
    return false;
  }

  mergeConflict(state: State, A: Comp, B: Comp): boolean {
    const g = state.grid;
    this.ensurePrepared(g);
    const clueAtCell = this.clueAtCell;
    const w = g.w;
    if (A.cells.length === 1 && B.cells.length === 1 &&
        clueAtCell[A.cells[0]] < 0 && clueAtCell[B.cells[0]] < 0) return false;
    const cluesA: PreparedCompass[] = [];
    const cluesB: PreparedCompass[] = [];
    const checkCells = (owner: Comp, other: Comp, listOut: PreparedCompass[]): boolean => {
      const cells = owner.cells;
      for (let i = 0; i < cells.length; i++) {
        const idx = clueAtCell[cells[i]];
        if (idx < 0) continue;
        const c = this.prepared[idx];
        listOut.push(c);
        let u = 0;
        let d = 0;
        let l = 0;
        let r = 0;
        const cx = c.x;
        const cy = c.y;
        for (let j = 0; j < cells.length; j++) {
          const cell = cells[j];
          const px = cell % w;
          const py = (cell - px) / w;
          if (py < cy) { if (c.up >= 0 && cy - py > c.up) return true; u++; }
          else if (py > cy) { if (c.down >= 0 && py - cy > c.down) return true; d++; }
          if (px < cx) { if (c.left >= 0 && cx - px > c.left) return true; l++; }
          else if (px > cx) { if (c.right >= 0 && px - cx > c.right) return true; r++; }
        }
        if ((c.up >= 0 && u > c.up) || (c.down >= 0 && d > c.down) || (c.left >= 0 && l > c.left) || (c.right >= 0 && r > c.right)) {
          return true;
        }
        if (this.exceedsWith(c, u, d, l, r, other, w)) return true;
      }
      return false;
    };
    if (checkCells(A, B, cluesA) || checkCells(B, A, cluesB)) return true;
    for (let i = 0; i < cluesA.length; i++) {
      for (let j = 0; j < cluesB.length; j++) {
        if (this.cluesShareConflict(cluesA[i], cluesB[j])) return true;
      }
    }
    return false;
  }

  // One clue's blocked-exit trials all use the same components,
  // directional counts and bounds. Only the excluded edge varies.
  private compatible = new Int8Array(0);

  private reachableDirs(
    state: State,
    comp: Comp,
    c: PreparedCompass,
    curUp: number,
    curDown: number,
    curLeft: number,
    curRight: number,
    blockedEdge: number,
    stopEarly: boolean,
    needUp: number,
    needDown: number,
    needLeft: number,
    needRight: number,
  ): { rUp: number; rDown: number; rLeft: number; rRight: number } {
    const g = state.grid;
    const w = g.w;
    const edge = state.edge;
    const compOf = state.compOf;
    const compById = state.compById;
    const cx = c.x;
    const cy = c.y;
    if (this.stamp >= 0x7fffffff) {
      this.seenStamp.fill(0);
      this.stamp = 0;
    }
    const st = ++this.stamp;
    const seen = this.seenStamp;
    const stack = this.stack;
    stack.length = 0;
    seen[comp.id] = st;
    for (let i = 0; i < comp.cells.length; i++) stack.push(comp.cells[i]);
    let rUp = 0;
    let rDown = 0;
    let rLeft = 0;
    let rRight = 0;
    while (stack.length) {
      const cur = stack.pop()!;
      const es = g.adjEdge[cur];
      for (let i = 0; i < es.length; i++) {
        const e = es[i];
        if (e === blockedEdge || edge[e] === WALL) continue;
        const n = otherCell(g, e, cur);
        const oid = compOf[n];
        if (seen[oid] === st) continue;
        seen[oid] = st;
        const oc = compById[oid]!;
        if (!this.compatible[oid]) {
          this.compatible[oid] = this.hasMergeConflict(state, comp, oc) ||
            this.exceedsWith(c, curUp, curDown, curLeft, curRight, oc, w) ? -1 : 1;
        }
        if (this.compatible[oid] < 0) continue;
        const oCells = oc.cells;
        for (let j = 0; j < oCells.length; j++) {
          const cell = oCells[j];
          const px = cell % w;
          const py = (cell - px) / w;
          if (py < cy) rUp++;
          else if (py > cy) rDown++;
          if (px < cx) rLeft++;
          else if (px > cx) rRight++;
          stack.push(cell);
        }
        if (stopEarly && rUp >= needUp && rDown >= needDown && rLeft >= needLeft && rRight >= needRight) {
          stack.length = 0;
          break;
        }
      }
    }
    return { rUp, rDown, rLeft, rRight };
  }

  propagate(state: State, out: Deduction[], failure?: { cell?: number; shortage?: [number, number, number] }): boolean {
    const g = state.grid;
    this.ensurePrepared(g);
    const w = g.w;
    const edge = state.edge;
    const compOf = state.compOf;
    const compById = state.compById;

    for (let ci = 0; ci < this.prepared.length; ci++) {
      const c = this.prepared[ci];
      if (failure) failure.cell = c.cell;
      let comp = compById[compOf[c.cell]]!;
      const cx = c.x;
      const cy = c.y;
      let curUp = 0;
      let curDown = 0;
      let curLeft = 0;
      let curRight = 0;
      const compCells = comp.cells;
      for (let i = 0; i < compCells.length; i++) {
        const cell = compCells[i];
        const px = cell % w;
        const py = (cell - px) / w;
        if (py < cy) { if (c.up >= 0 && cy - py > c.up) return false; curUp++; }
        else if (py > cy) { if (c.down >= 0 && py - cy > c.down) return false; curDown++; }
        if (px < cx) { if (c.left >= 0 && cx - px > c.left) return false; curLeft++; }
        else if (px > cx) { if (c.right >= 0 && px - cx > c.right) return false; curRight++; }
      }
      if (
        (c.up >= 0 && curUp > c.up) ||
        (c.down >= 0 && curDown > c.down) ||
        (c.left >= 0 && curLeft > c.left) ||
        (c.right >= 0 && curRight > c.right)
      ) {
        return false;
      }

      if (state.isClosed(comp)) {
        if (
          (c.up >= 0 && curUp !== c.up) ||
          (c.down >= 0 && curDown !== c.down) ||
          (c.left >= 0 && curLeft !== c.left) ||
          (c.right >= 0 && curRight !== c.right)
        ) {
          return false;
        }
        continue;
      }

      const needUp = c.up >= 0 ? c.up - curUp : 0;
      const needDown = c.down >= 0 ? c.down - curDown : 0;
      const needLeft = c.left >= 0 ? c.left - curLeft : 0;
      const needRight = c.right >= 0 ? c.right - curRight : 0;
      const needV = needUp + needDown;
      const needH = needLeft + needRight;
      const minTotal = compCells.length + (needV > needH ? needV : needH);
      let maxTotal = comp.hi;
      if (c.up >= 0 && c.down >= 0 && c.left >= 0 && c.right >= 0) {
        maxTotal = Math.min(maxTotal, 1 + c.up + c.down + c.left + c.right);
      }
      if (c.up === 0 && c.down === 0 && c.left >= 0 && c.right >= 0) {
        maxTotal = Math.min(maxTotal, 1 + c.left + c.right);
      }
      if (c.left === 0 && c.right === 0 && c.up >= 0 && c.down >= 0) {
        maxTotal = Math.min(maxTotal, 1 + c.up + c.down);
      }
      if (c.up >= 0 && c.down >= 0) {
        maxTotal = Math.min(maxTotal, w + c.up + c.down);
      }
      if (c.left >= 0 && c.right >= 0) {
        maxTotal = Math.min(maxTotal, g.h + c.left + c.right);
      }
      if (minTotal > comp.lo || maxTotal < comp.hi) {
        if (!state.narrow(comp, Math.max(comp.lo, minTotal), maxTotal)) return false;
        comp = compById[comp.id]!;
      }

      if (state.proofCap === 2 && !state.skipOwnerClosureOnce && Math.min(c.up,c.down,c.left,c.right) >= 0) {
        const vertical = c.up+c.down, horizontal = c.left+c.right;
        const row = (i: number) => Math.floor(i/w) === cy;
        const col = (i: number) => i%w === cx;
        const axes = [[row,vertical],[col,horizontal]] as const;
        const reach = (blocked: number) => {
          const ids = new Set([comp.id]);
          for (const id of ids) for (const cell of compById[id]!.cells) for (const e of g.adjEdge[cell]) {
            if (e === blocked || edge[e] === WALL) continue;
            const nb = state.comp(otherCell(g,e,cell));
            if (!ids.has(nb.id) && !this.hasMergeConflict(state,comp,nb)) ids.add(nb.id);
          }
          return [...ids].map(id => compById[id]!);
        };
        const possible = reach(-1);
        for (const [line,off] of axes) {
          const lo = off + comp.cells.filter(line).length;
          const hi = off + possible.reduce((n,u) => n + u.cells.filter(line).length,0);
          if (!state.narrow(comp,lo,hi)) return false;
          comp = compById[comp.id]!;
        }
        for (const e of state.openEdges(comp)) {
          const nb = state.comp(compOf[g.edgeA[e]] === comp.id ? g.edgeB[e] : g.edgeA[e]);
          if (axes.some(([line,off]) => off + comp.cells.filter(line).length + nb.cells.filter(line).length > comp.hi)) {
            out.push({ edge: e, value: WALL, tier: 3, technique: 'compass-axis-balance', source: c.cell });
            continue;
          }
          if (!axes.some(([line,off]) => off + comp.cells.filter(line).length < comp.lo)) continue;
          const cut = reach(e);
          if (axes.some(([line,off]) => off + cut.reduce((n,u) => n + u.cells.filter(line).length,0) < comp.lo))
            out.push({ edge: e, value: JOIN, tier: 3, technique: 'compass-axis-balance', source: c.cell });
        }
      }
      // Emit walls on open edges whose neighbour would overflow any saturated/zero direction.
      const satUp = c.up >= 0 && curUp === c.up;
      const satDown = c.down >= 0 && curDown === c.down;
      const satLeft = c.left >= 0 && curLeft === c.left;
      const satRight = c.right >= 0 && curRight === c.right;
      if (satUp || satDown || satLeft || satRight) {
        for (let i = 0; i < compCells.length; i++) {
          const cell = compCells[i];
          const es = g.adjEdge[cell];
          for (let j = 0; j < es.length; j++) {
            const e = es[j];
            if (edge[e] !== UNKNOWN) continue;
            const oid = compOf[otherCell(g, e, cell)];
            if (oid === comp.id) continue;
            const other = compById[oid]!;
            if (this.exceedsWith(c, curUp, curDown, curLeft, curRight, other, w)) {
              const tier = (c.up === 0 || c.down === 0 || c.left === 0 || c.right === 0) ? 1 : 2;
              out.push({ edge: e, value: WALL, technique: 'compass', source: c.cell, tier });
            }
          }
        }
      }

      // Directional reachability & forced bottleneck edges (`compass-reach`, tier 3).
      if (needUp > 0 || needDown > 0 || needLeft > 0 || needRight > 0) {
        if (this.compatible.length < g.cells) this.compatible = new Int8Array(g.cells);
        else this.compatible.fill(0);
        if (state.proofCap === 0) continue;
        const fullReach = this.reachableDirs(
          state, comp, c, curUp, curDown, curLeft, curRight, -1,
          false, needUp, needDown, needLeft, needRight,
        );
        if (
          fullReach.rUp < needUp ||
          fullReach.rDown < needDown ||
          fullReach.rLeft < needLeft ||
          fullReach.rRight < needRight
        ) {
          if (failure) {
            const need = [needUp, needRight, needDown, needLeft];
            const available = [fullReach.rUp, fullReach.rRight, fullReach.rDown, fullReach.rLeft];
            const i = need.findIndex((n,k) => available[k] < n);
            failure.shortage = [i, need[i], available[i]];
          }
          return false;
        }
        const tightUp = needUp > 0 && fullReach.rUp === needUp;
        const tightDown = needDown > 0 && fullReach.rDown === needDown;
        const tightLeft = needLeft > 0 && fullReach.rLeft === needLeft;
        const tightRight = needRight > 0 && fullReach.rRight === needRight;
        const open = state.openEdges(comp);
        if (tightUp || tightDown || tightLeft || tightRight || open.length <= 10) {
          for (let oi = 0; oi < open.length; oi++) {
            const e = open[oi];
            const a = g.edgeA[e];
            const nbCell = compOf[a] === comp.id ? g.edgeB[e] : a;
            const oc = compById[compOf[nbCell]]!;
            if (this.compatible[oc.id] < 0) continue;
            let mustJoin = false;
            let available = fullReach;
            if (tightUp || tightDown || tightLeft || tightRight) {
              for (let j = 0; j < oc.cells.length; j++) {
                const cell = oc.cells[j];
                const px = cell % w;
                const py = (cell - px) / w;
                if ((tightUp && py < cy) || (tightDown && py > cy) || (tightLeft && px < cx) || (tightRight && px > cx)) {
                  mustJoin = true;
                  break;
                }
              }
            }
            if (!mustJoin && open.length <= 10) {
              const rWithout = this.reachableDirs(
                state, comp, c, curUp, curDown, curLeft, curRight, e,
                true, needUp, needDown, needLeft, needRight,
              );
              if (
                rWithout.rUp < needUp ||
                rWithout.rDown < needDown ||
                rWithout.rLeft < needLeft ||
                rWithout.rRight < needRight
              ) {
                mustJoin = true;
                available = rWithout;
              }
            }
            if (mustJoin) {
              const needs = [needUp, needRight, needDown, needLeft];
              const counts = [available.rUp, available.rRight, available.rDown, available.rLeft];
              const dir = needs.findIndex((n, i) => n > 0 && (available === fullReach
                ? counts[i] === n && oc.cells.some(v => [Math.floor(v/w) < cy, v%w > cx, Math.floor(v/w) > cy, v%w < cx][i])
                : counts[i] < n));
              out.push({ edge: e, value: JOIN, technique: 'compass-reach', source: c.cell, tier: 3,
                quota: dir < 0 ? undefined : [dir, needs[dir], counts[dir]] });
            }
          }
        }
      }
    }
    return true;
  }

  placementConflict(state: State, _base: Comp, cells: readonly number[], inside: Int32Array, stamp: number): boolean {
    const g = state.grid;
    this.ensurePrepared(g);
    const w = g.w;
    for (let i = 0; i < this.prepared.length; i++) {
      const c = this.prepared[i];
      if (inside[c.cell] !== stamp) continue;
      let u = 0;
      let d = 0;
      let l = 0;
      let r = 0;
      const cx = c.x;
      const cy = c.y;
      for (let j = 0; j < cells.length; j++) {
        const cell = cells[j];
        const px = cell % w;
        const py = (cell - px) / w;
        if (py < cy) u++;
        else if (py > cy) d++;
        if (px < cx) l++;
        else if (px > cx) r++;
      }
      if (
        (c.up >= 0 && u !== c.up) ||
        (c.down >= 0 && d !== c.down) ||
        (c.left >= 0 && l !== c.left) ||
        (c.right >= 0 && r !== c.right)
      ) {
        return true;
      }
    }
    return false;
  }

  check(grid: Grid, labels: Labels): boolean {
    for (const clue of this.clues) {
      const x = clue.cell % grid.w, y = Math.floor(clue.cell / grid.w);
      const counts = { up: 0, down: 0, left: 0, right: 0 };
      for (let c = 0; c < grid.cells; c++) {
        if (c === clue.cell || labels[c] !== labels[clue.cell]) continue;
        const px = c % grid.w, py = Math.floor(c / grid.w);
        if (py < y) counts.up++;
        if (py > y) counts.down++;
        if (px < x) counts.left++;
        if (px > x) counts.right++;
      }
      for (const d of ['up', 'down', 'left', 'right'] as const) {
        if (clue[d] >= 0 && clue[d] !== counts[d]) return false;
      }
    }
    return true;
  }
}

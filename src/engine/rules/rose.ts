import { conflictList, hookConflict } from './rule.ts';
import type { Grid } from '../grid.ts';
import { edgeBetween, otherCell } from '../grid.ts';
import { JOIN, UNKNOWN, WALL, type Comp, type State } from '../state.ts';
import type { Labels, RoseClue } from '../types.ts';
import type { Deduction, Rule } from './rule.ts';

/**
 * Rose Window: every region contains exactly one cell of each symbol kind.
 * (With one symbol kind this is a one-symbol rose window; the Solitude rule,
 * which counts every cell clue as a symbol, is built on the same class.)
 */
export class RoseRule implements Rule {
  readonly kind: string = 'rose';
  readonly k: number;
  /** symbol kind per cell, -1 if none */
  readonly symbolOf: Int8Array;
  /** technique name of the wall between two like symbols */
  protected wallTechnique = 'same-symbol';
  private seenStamp: Int32Array;
  private stamp = 0;
  protected fastSolitude = false;
  private reachCount: Int32Array;
  private soleOwner: Int32Array;
  private heldCache: Int16Array;
  private baseHeld: Int16Array;
  private stack: number[] = [];
  private conflictStamp: Int32Array;
  private cStamp = 0;
  private adj: number[][];
  private subSym: Int32Array;
  private disc: Int32Array;
  private dfsSeen: Int32Array;
  private bfsSeen: Int32Array;
  private dfsStamp = 0;
  private bfsStamp = 0;
  private low: Int32Array;
  private parentEdge: Int32Array;
  private nextEdge: Int32Array;
  private neutral: Uint8Array;
  private shared: Uint8Array;
  private subNeutral: Int32Array;
  private bridges: number[] = [];
  private certificates: number[][][] = [];
  private endpoints: Int32Array;
  private flow: Int8Array;
  private queue: Int32Array;
  private conflictRules: Rule[] = [];

  setConflictRules(rules: Rule[]): void {
    this.conflictRules = conflictList(rules.filter(r => r !== this));
  }

  private resetConflicts(): void {
    if (++this.cStamp >= 0x7fffffff) {
      this.conflictStamp.fill(0);
      this.cStamp = 1;
    }
  }

  private hasConflict(state: State, A: Comp, B: Comp): boolean {
    if (A.cells.length + B.cells.length > Math.min(A.hi, B.hi)) return true;
    const n = state.grid.cells;
    const key = A.id < B.id ? A.id * n + B.id : B.id * n + A.id;
    const cached = this.conflictStamp[key];
    if (cached === this.cStamp) return true;
    if (cached === -this.cStamp) return false;
    const conflict = state.mergeConflict(A, B) || hookConflict(state, A, B, this.conflictRules);
    this.conflictStamp[key] = conflict ? this.cStamp : -this.cStamp;
    return conflict;
  }

  constructor(clue: RoseClue, grid: Grid) {
    this.k = clue.symbolCount;
    const n = grid.cells;
    this.endpoints = new Int32Array(grid.edges);
    this.flow = new Int8Array(grid.edges);
    this.queue = new Int32Array(n);
    this.conflictStamp = new Int32Array(n * n);
    this.adj = Array.from({ length: n }, () => []);
    this.subSym = new Int32Array(n * this.k);
    this.disc = new Int32Array(n);
    this.dfsSeen = new Int32Array(n);
    this.bfsSeen = new Int32Array(n);
    this.low = new Int32Array(n);
    this.parentEdge = new Int32Array(n);
    this.nextEdge = new Int32Array(n);
    this.neutral = new Uint8Array(n);
    this.shared = new Uint8Array(n);
    this.subNeutral = new Int32Array(n);
    this.symbolOf = new Int8Array(grid.cells).fill(-1);
    this.seenStamp = new Int32Array(grid.cells);
    this.reachCount = new Int32Array(n);
    this.soleOwner = new Int32Array(n);
    this.heldCache = new Int16Array(grid.cells);
    this.baseHeld = new Int16Array(grid.cells);
    for (const s of clue.symbols) {
      if (s.symbol < 0 || s.symbol >= this.k) throw new Error('rose symbol out of range');
      this.symbolOf[s.cell] = s.symbol;
    }
  }

  /** Bitmask of symbols held by a component. Returns -1 if a symbol repeats. */
  private held(c: Comp): number {
    let mask = 0;
    const cells = c.cells;
    for (let i = 0; i < cells.length; i++) {
      const s = this.symbolOf[cells[i]];
      if (s < 0) continue;
      if (mask & (1 << s)) return -1;
      mask |= 1 << s;
    }
    return mask;
  }

  init(state: State, out: Deduction[]): boolean {
    const g = state.grid;
    for (const comp of state.comps.values()) if (!state.narrow(comp, this.k, comp.hi)) return false;
    for (let e = 0; e < g.edges; e++) {
      const a = this.symbolOf[g.edgeA[e]];
      if (a >= 0 && a === this.symbolOf[g.edgeB[e]]) out.push({ edge: e, value: WALL, technique: this.wallTechnique, tier: 1 });
    }
    return true;
  }

  mergeConflict(_state: State, A: Comp, B: Comp): boolean {
    const a = this.held(A);
    if (a < 0) return true;
    const b = this.held(B);
    return b < 0 || (a & b) !== 0;
  }

  propagate(state: State, out: Deduction[], failure?: {cell?: number; missing?: number}): boolean {
    const full = (1 << this.k) - 1;
    const heldCache = this.heldCache;
    const ids = state.compIds;
    const compById = state.compById;
    for (let i = 0; i < ids.length; i++) {
      const comp = compById[ids[i]]!;
      const h = this.held(comp);
      if (h < 0) { if (failure) failure.cell = comp.cells[0]; return false; }
      heldCache[comp.id] = h;
    }
    this.resetConflicts();
    const g = state.grid;
    const { adj, neutral, shared } = this;
    shared.fill(0);
    for (const id of ids) {
      adj[id].length = 0;
      const c = compById[id]!;
      neutral[id] = Number(!this.conflictRules.length && !heldCache[id] && c.lo <= this.k &&
        c.hi >= g.activeCount && c.shapes === null && !c.notShapes.size && c.areaMask === undefined);
    }
    for (let e = 0; e < g.edges; e++) {
      const a = state.compOf[g.edgeA[e]], b = state.compOf[g.edgeB[e]];
      if (a === b) continue;
      if (state.edge[e] === WALL) {
        // A wall can exclude a vertex even if another path reaches it.
        neutral[a] = neutral[b] = 0;
      } else {
        this.endpoints[e] = a ^ b;
        adj[a].push(e);
        adj[b].push(e);
      }
    }
    for (const id of ids) {
      if (heldCache[id] === full || shared[id]) continue;
      if (this.k === 1 && !neutral[id]) {
        const root = compById[id]!;
        // The sole exit is already mandatory. For larger degrees, two
        // edge-disjoint paths to symbols rule out every compulsory bridge.
        if (this.fastSolitude && root.cells.length === 1 && adj[id].length === 1) {
          out.push({ edge: adj[id][0], value: JOIN, technique: 'rose-bridge', tier: 3, source: root.cells[0], symbol: 0 });
          continue;
        }
        if (this.twoShortPaths(state, root)) continue;
      }
      // A non-shared root with two edge-disjoint short paths to each
      // missing color cannot have a compulsory bridge. This skips work
      // only; failure to find such paths still runs the complete DFS.
      if (this.k >= 2 && !neutral[id] && adj[id].length > 1) {
        const root = compById[id]!;
        let need = full & ~heldCache[id];
        while (need) {
          const bit = need & -need;
          if (!this.twoShortPaths(state, root, bit)) break;
          need ^= bit;
        }
        if (!need) continue;
      }
      if (!this.symbolBridges(state, compById[id]!, full & ~heldCache[id], out, failure)) return false;
    }
    return (state.proofCap ?? 2) < 2 || this.k !== 1 || this.solitudeOwners(state, heldCache, out);
  }

  refine(state: State, out: Deduction[], small = false, deadline = Infinity, maxCandidates = Infinity): boolean {
    if (small || this.k < 2 || out.length) return true;
    this.resetConflicts();
    for (const c of state.comps.values()) {
      const h = this.held(c);
      if (h < 0) return false;
      this.heldCache[c.id] = h;
    }
    return this.narrowExit(state, this.heldCache, out, deadline, maxCandidates);
  }

  private twoShortPaths(state: State, root: Comp, target = 1): boolean {
    const { compById } = state;
    const have = this.heldCache[root.id];
    let first = -1;
    for (const edge of this.adj[root.id]) {
      const v = this.endpoints[edge] ^ root.id;
      if (v === first || (this.heldCache[v] & have) || this.hasConflict(state, root, compById[v]!)) continue;
      let found = !!(this.heldCache[v] & target);
      if (!found) for (const next of this.adj[v]) {
        const w = this.endpoints[next] ^ v;
        if ((this.heldCache[w] & target) && !(this.heldCache[w] & have) && !this.hasConflict(state, root, compById[w]!)) {
          found = true;
          break;
        }
      }
      if (!found) continue;
      if (first >= 0) return true;
      first = v;
    }
    return this.disjointPaths(state, root, target);
  }

  // A certificate stores original edges, never component IDs. Replaying
  // the walk checks continuity even on siblings where a JOIN disappeared.
  private disjointPaths(state: State, root: Comp, target: number): boolean {
    const { grid: g, compOf, compById } = state;
    const { flow, queue, parentEdge, heldCache, adj } = this;
    const source = root.id, have = heldCache[source];
    if (this.neutral[source] || adj[source].length < 2) return false;
    const index = source * this.k + 31 - Math.clz32(target);
    const cached = this.certificates[index];
    flow.fill(0);
    if (cached) {
      let valid = true;
      paths: for (const path of cached) {
        let u = source;
        for (const e of path) {
          const a = compOf[g.edgeA[e]], b = compOf[g.edgeB[e]];
          if (state.edge[e] === WALL || flow[e] || (u !== a && u !== b)) { valid = false; break paths; }
          flow[e] = 1;
          u = u === a ? b : a;
          if (u !== source && ((heldCache[u] & have) || this.hasConflict(state, root, compById[u]!))) {
            valid = false;
            break paths;
          }
        }
        if (!(heldCache[u] & target)) { valid = false; break; }
      }
      if (valid) return true;
      flow.fill(0);
    }
    // Unit undirected capacity. The second BFS can cancel a used edge
    // in reverse. Decompose the resulting flow before retaining paths.
    const paths: number[][] = [];
    for (let pass = 0; pass < 4; pass++) {
      const extract = pass >= 2;
      if (++this.bfsStamp >= 0x7fffffff) { this.bfsSeen.fill(0); this.bfsStamp = 1; }
      const seen = this.bfsSeen, stamp = this.bfsStamp;
      seen[source] = stamp;
      parentEdge[source] = -2;
      queue[0] = source;
      let end = -1, tail = 1;
      bfs: for (let head = 0; head < tail; head++) {
        const u = queue[head];
        for (const e of adj[u]) {
          const a = compOf[g.edgeA[e]], dir = u === a ? 1 : -1;
          if (extract ? flow[e] !== dir : flow[e] === dir) continue;
          const v = dir === 1 ? compOf[g.edgeB[e]] : a;
          if (seen[v] === stamp) continue;
          seen[v] = stamp;
          if (!extract && ((heldCache[v] & have) || this.hasConflict(state, root, compById[v]!))) {
            parentEdge[v] = -2;
            continue;
          }
          parentEdge[v] = e;
          if (heldCache[v] & target) { end = v; break bfs; }
          queue[tail++] = v;
        }
      }
      if (end < 0) return false;
      const path: number[] = [];
      while (end !== source) {
        const e = parentEdge[end], a = compOf[g.edgeA[e]];
        if (extract) { path.push(e); flow[e] = 0; }
        else flow[e] += end === a ? -1 : 1;
        end = end === a ? compOf[g.edgeB[e]] : a;
      }
      if (extract) paths.push(path.reverse());
    }
    this.certificates[index] = paths;
    return true;
  }

  private symbolBridges(state: State, root: Comp, need: number, out: Deduction[], failure?: {cell?: number; missing?: number}): boolean {
    const { adj, disc, low, nextEdge, parentEdge, stack, bridges, subSym, subNeutral, k, heldCache } = this;
    const { compById } = state;
    const have = heldCache[root.id];
    if (++this.dfsStamp >= 0x7fffffff) { this.dfsSeen.fill(0); this.dfsStamp = 1; }
    const seen = this.dfsSeen, stamp = this.dfsStamp;
    seen[root.id] = stamp;
    bridges.length = stack.length = 0;
    let time = 0;
    const enter = (u: number, e: number) => {
      stack.push(u);
      parentEdge[u] = e;
      disc[u] = low[u] = ++time;
      nextEdge[u] = 0;
      // Same size matters because other vertices may have tighter area caps.
      const c = compById[u]!;
      const share = this.neutral[root.id] && this.neutral[u] &&
        c.cells.length === root.cells.length && c.lo === root.lo && c.hi === root.hi;
      subNeutral[u] = Number(share);
      if (share) this.shared[u] = 1;
      for (let s = 0; s < k; s++) subSym[u * k + s] = (heldCache[u] >>> s) & 1;
    };
    enter(root.id, -1);
    while (stack.length) {
      const u = stack[stack.length - 1];
      if (nextEdge[u] < adj[u].length) {
        const e = adj[u][nextEdge[u]++];
        if (e === parentEdge[u]) continue; // Parallel edges are back edges.
        const v = this.endpoints[e] ^ u;
        if (seen[v] === stamp) {
          if (disc[v] > 0) low[u] = Math.min(low[u], disc[v]);
        } else {
          seen[v] = stamp;
          if ((heldCache[v] & have) || this.hasConflict(state, root, compById[v]!)) disc[v] = -1;
          else enter(v, e);
        }
        continue;
      }
      stack.pop();
      if (!stack.length) break;
      const p = stack[stack.length - 1];
      low[p] = Math.min(low[p], low[u]);
      if (low[u] > disc[p]) bridges.push(u);
      subNeutral[p] += subNeutral[u];
      for (let s = 0; s < k; s++) subSym[p * k + s] += subSym[u * k + s];
    }
    // The root subtree contains every reachable symbol.
    const offset = root.id * k;
    for (let s = 0; s < k; s++) if ((need & (1 << s)) && !subSym[offset + s]) {
      if (failure) { failure.cell = root.cells[0]; failure.missing = s; }
      return false;
    }
    for (const v of bridges) {
      const e = parentEdge[v];
      if (state.edge[e] !== UNKNOWN) continue;
      for (let s = 0; s < k; s++) {
        if (!(need & (1 << s))) continue;
        const inside = subSym[v * k + s];
        // A shared neutral root on the child side also needs symbols outside.
        if (inside === subSym[offset + s] || (!inside && subNeutral[v])) {
          out.push({ edge: e, value: JOIN, technique: 'rose-bridge', tier: 3, source: inside ? root.cells[0] : undefined, symbol: s, count: inside });
          break;
        }
      }
    }
    return true;
  }

  /**
   * solitude-owner (tier 3): under 1-symbol Rose / Solitude, every neutral
   * component must merge into a symbol-holding owner reachable via compatible
   * neutral cells within that owner's capacity. If only 1 owner can reach a neutral
   * component, wall off any open edge leading to incompatible or rival components.
   */
  private solitudeOwners(state: State, heldArr: Int16Array, out: Deduction[]): boolean {
    const g = state.grid;
    const ids = state.compIds;
    const compById = state.compById;
    const compOf = state.compOf;
    const owners: Comp[] = [];
    for (let i = 0; i < ids.length; i++) {
      const c = compById[ids[i]]!;
      if (heldArr[c.id] === 1) owners.push(c);
    }
    if (owners.length < 2) return true;

    const { reachCount, soleOwner } = this;
    reachCount.fill(0); // soleOwner is only read when reachCount is one.
    const seen = this.seenStamp;
    const stack = this.stack;

    for (let oi = 0; oi < owners.length; oi++) {
      const m = owners[oi];
      if (this.stamp >= 0x7fffffff) { seen.fill(0); this.stamp = 0; }
      const st = ++this.stamp;
      stack.length = 0;
      seen[m.id] = st;
      for (let i = 0; i < m.cells.length; i++) stack.push(m.cells[i]);
      while (stack.length) {
        const c = stack.pop()!;
        const es = g.adjEdge[c];
        for (let i = 0; i < es.length; i++) {
          const e = es[i];
          if (state.edge[e] === WALL) continue;
          const n = otherCell(g, e, c);
          const oid = compOf[n];
          if (seen[oid] === st) continue;
          seen[oid] = st;
          if (heldArr[oid] !== 0) continue;
          const oc = compById[oid]!;
          if (m.cells.length + oc.cells.length > m.hi) continue;
          if (this.hasConflict(state, m, oc)) continue;
          reachCount[oid]++;
          soleOwner[oid] = oi;
          for (let j = 0; j < oc.cells.length; j++) stack.push(oc.cells[j]);
        }
      }
    }

    for (let i = 0; i < ids.length; i++) {
      const u = compById[ids[i]]!;
      if (heldArr[u.id] !== 0) continue;
      if (reachCount[u.id] === 0) return false;
      if (reachCount[u.id] === 1) {
        const oi = soleOwner[u.id];
        const sole = owners[oi];
        const nLo = Math.max(u.lo, sole.lo);
        const nHi = Math.min(u.hi, sole.hi);
        if (nLo > nHi) return false;
        const before = state.version;
        if (!state.narrow(u, nLo, nHi)) return false;
        if (state.version !== before) this.resetConflicts();
        for (let ci = 0; ci < u.cells.length; ci++) {
          const c = u.cells[ci];
          const es = g.adjEdge[c];
          for (let ei = 0; ei < es.length; ei++) {
            const e = es[ei];
            if (state.edge[e] !== UNKNOWN) continue;
            const o = otherCell(g, e, c);
            const vid = compOf[o];
            if (vid === u.id || vid === sole.id) continue;
            const v = compById[vid]!;
            if (
              heldArr[vid] !== 0 ||
              this.hasConflict(state, sole, v) ||
              (reachCount[vid] === 1 && soleOwner[vid] !== oi)
            ) {
              out.push({ edge: e, value: WALL, technique: 'solitude-owner', tier: 3 });
            } else if (vid === sole.id || (reachCount[vid] === 1 && soleOwner[vid] === oi)) {
              out.push({ edge: e, value: JOIN, technique: 'solitude-owner', tier: 3 });
            }
          }
        }
      }
    }
    return true;
  }

  /**
   * rose-narrow-exit (tier 3): if two unknown edges {e1, e2} form a 2-edge cut
   * isolating a small pocket S that holds 2 copies of some symbol `s` and 0 copies
   * of another symbol `t`, both regions containing `s` must exit S via e1 and e2.
   * Thus e1 and e2 are both JOIN, and any unknown edge connecting their outside
   * endpoints directly is WALL.
   */
  private narrowExit(state: State, heldArr: Int16Array, out: Deduction[], deadline: number, maxCandidates: number): boolean {
    const g = state.grid;
    // Candidate cut edges: unknown edges adjacent to at least one symbol component or bounded by walls/frame.
    const candidates: number[] = [];
    for (let e = 0; e < g.edges; e++) {
      if (state.edge[e] !== UNKNOWN) continue;
      const a = g.edgeA[e];
      const b = g.edgeB[e];
      const ha = heldArr[state.compOf[a]];
      const hb = heldArr[state.compOf[b]];
      if (ha !== 0 || hb !== 0) { candidates.push(e); continue; }
      let wa = 0;
      let wb = 0;
      const esa = g.adjEdge[a];
      for (let i = 0; i < esa.length; i++) if (state.edge[esa[i]] === WALL) wa++;
      const esb = g.adjEdge[b];
      for (let i = 0; i < esb.length; i++) if (state.edge[esb[i]] === WALL) wb++;
      if (esa.length - wa <= 2 || esb.length - wb <= 2) candidates.push(e);
    }
    if (candidates.length < 2 || candidates.length > maxCandidates) return true;

    // A two-edge cut crosses every cycle zero or two times. Its edges must
    // therefore occur in precisely the same fundamental cycles. Give each
    // non-tree edge a tag and XOR it along the tree path between its ends
    // (one bottom-up pass). Collisions only cost an extra bridge check.
    const parent = new Int32Array(g.cells).fill(-1);
    const tags = new Int32Array(g.edges);
    const delta = new Int32Array(g.cells);
    const order: number[] = [];
    for (let root = 0; root < g.cells; root++) {
      if (!g.active[root] || parent[root] !== -1) continue;
      parent[root] = -2;
      const start = order.length;
      order.push(root);
      for (let i = start; i < order.length; i++) {
        const u = order[i];
        for (const e of g.adjEdge[u]) {
          if (state.edge[e] === WALL || e === parent[u]) continue;
          const v = otherCell(g, e, u);
          if (parent[v] === -1) {
            parent[v] = e;
            order.push(v);
          } else if (u < v) {
            tags[e] = Math.imul(e + 1, 0x9e3779b1);
            delta[u] ^= tags[e];
            delta[v] ^= tags[e];
          }
        }
      }
    }
    for (let i = order.length - 1; i >= 0; i--) {
      const u = order[i], e = parent[u];
      if (e < 0) continue;
      tags[e] = delta[u];
      delta[otherCell(g, e, u)] ^= delta[u];
    }
    const last = new Map<number, number>();
    for (let e = 0; e < g.edges; e++) if (state.edge[e] === UNKNOWN) last.set(tags[e], e);

    const disc = new Int32Array(g.cells);
    const low = new Int32Array(g.cells);
    const sub = new Int32Array(g.cells);
    const dfsOrder = new Int32Array(g.cells);
    const stackU = new Int32Array(g.cells);
    const stackI = new Int32Array(g.cells);
    const stackPE = new Int32Array(g.cells);
    const symCounts = new Int32Array(this.k);
    const seenEdges = new Set<number>();

    const inPocket = new Int32Array(g.cells);
    let pocketStamp = 0;
    const checkPocketCells = (e1: number, e2: number, pocketCells: number[]): void => {
      symCounts.fill(0);
      for (let idx = 0; idx < pocketCells.length; idx++) {
        const s = this.symbolOf[pocketCells[idx]];
        if (s >= 0) symCounts[s]++;
      }
      let hasPair = false;
      let hasZero = false;
      for (let s = 0; s < this.k; s++) {
        if (symCounts[s] === 2) hasPair = true;
        else if (symCounts[s] === 0) hasZero = true;
      }
      if (!hasPair || !hasZero) return;
      if (state.edge[e1] === UNKNOWN) out.push({ edge: e1, value: JOIN, technique: 'rose-narrow-exit', tier: 3 });
      if (state.edge[e2] === UNKNOWN) out.push({ edge: e2, value: JOIN, technique: 'rose-narrow-exit', tier: 3 });
      pocketStamp++;
      for (let idx = 0; idx < pocketCells.length; idx++) inPocket[pocketCells[idx]] = pocketStamp;
      const o1 = inPocket[g.edgeA[e1]] === pocketStamp ? g.edgeB[e1] : g.edgeA[e1];
      const o2 = inPocket[g.edgeA[e2]] === pocketStamp ? g.edgeB[e2] : g.edgeA[e2];
      const between = edgeBetween(g, o1, o2);
      if (between >= 0 && state.edge[between] === UNKNOWN) {
        out.push({ edge: between, value: WALL, technique: 'rose-narrow-exit', tier: 3 });
      }
    };

    // DFS preorder makes each subtree a contiguous interval.

    for (let ci = 0; ci < candidates.length; ci++) {
      if (deadline !== Infinity && Date.now() >= deadline) break;
      const e1 = candidates[ci];
      if (last.get(tags[e1]) === e1) continue;
      // Run Tarjan bridge search from g.edgeA[e1] skipping edge e1 to detect small 2-edge cuts {e1, e2}.
      disc.fill(-1);
      let time = 0;
      const root = g.edgeA[e1];
      let sp = 1;
      stackU[0] = root;
      stackI[0] = 0;
      stackPE[0] = -1;
      dfsOrder[time] = root;
      disc[root] = low[root] = time++;
      sub[root] = 1;
      const bridges: [number, number][] = [];

      while (sp > 0) {
        const top = sp - 1;
        const u = stackU[top];
        const es = g.adjEdge[u];
        const ei = stackI[top];
        if (ei < es.length) {
          stackI[top] = ei + 1;
          const e = es[ei];
          if (e === e1 || e === stackPE[top] || state.edge[e] === WALL) continue;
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

      // Only if e1 and e2 remain connected without crossing both: if edgeB[e1] was NOT reached,
      // then e1 itself was a 1-edge bridge (already covered by rose-bridge).
      if (disc[g.edgeB[e1]] < 0) continue;
      for (let bi = 0; bi < bridges.length; bi++) {
        const [e2, u] = bridges[bi];
        if (e2 < e1 || state.edge[e2] !== UNKNOWN) continue;
        // {e1, e2} is a 2-edge cut iff edgeB[e1] lies on the opposite side of e2 from edgeA[e1]!
        const bInSub = disc[g.edgeB[e1]] >= disc[u] && disc[g.edgeB[e1]] < disc[u] + sub[u];
        if (!bInSub) continue;
        const s1 = sub[u];
        const s2 = time - s1;
        if ((s1 >= 2 && s1 <= 14) || (s2 >= 2 && s2 <= 14)) {
          const key = e1 * g.edges + e2;
          if (!seenEdges.has(key)) {
            seenEdges.add(key);
            if (s1 >= 2 && s1 <= 14) {
              const cells1: number[] = [];
              for (let k = disc[u]; k < disc[u] + s1; k++) cells1.push(dfsOrder[k]);
              checkPocketCells(e1, e2, cells1);
            }
            if (s2 >= 2 && s2 <= 14) {
              const cells2: number[] = [];
              for (let k = 0; k < time; k++) if (k < disc[u] || k >= disc[u] + s1) cells2.push(dfsOrder[k]);
              checkPocketCells(e1, e2, cells2);
            }
          }
        }
      }
    }
    return true;
  }

  /**
   * Precompute per-component reachability witness reverse index at a fixpoint
   * so `lookahead()` only re-checks Rose components whose witness was touched.
   */
  buildLookaheadDeps(state: State): number[][] {
    const g = state.grid;
    const deps: number[][] = Array.from({ length: g.cells }, () => []);
    const full = (1 << this.k) - 1;
    this.resetConflicts();
    const baseHeld = this.baseHeld;
    for (const comp of state.comps.values()) baseHeld[comp.id] = this.held(comp);
    const witness: number[] = [];
    for (const comp of state.comps.values()) {
      const have = baseHeld[comp.id];
      if (have < 0 || have === full) continue;
      const need = full & ~have;
      witness.length = 0;
      this.canReach(state, comp, have, need, baseHeld, witness);
      for (let i = 0; i < witness.length; i++) deps[witness[i]].push(comp.id);
    }
    return deps;
  }

  /**
   * Incremental propagate used during lookahead when only `dirtyIds` could be
   * affected. Reuses `baseHeld` computed once at fixpoint in O(1) instead of
   * rescanning every component on the board.
   */
  propagateSubset(
    state: State,
    dirtyIds: readonly number[],
    v: 1 | 2,
    origIdA: number,
    origIdB: number,
    mergedId: number,
  ): boolean {
    const full = (1 << this.k) - 1;
    const baseHeld = this.baseHeld;
    this.resetConflicts();
    let patched = false;
    let prevHeld = 0;
    if (v === 1 && origIdA !== origIdB) {
      const ha = baseHeld[origIdA];
      const hb = baseHeld[origIdB];
      if (ha < 0 || hb < 0 || (ha & hb) !== 0) return false;
      prevHeld = baseHeld[mergedId];
      baseHeld[mergedId] = ha | hb;
      patched = true;
    }
    const compById = state.compById;
    let ok = true;
    for (let i = 0; i < dirtyIds.length; i++) {
      const comp = compById[dirtyIds[i]];
      if (!comp) continue;
      const have = baseHeld[comp.id];
      if (have < 0) { ok = false; break; }
      if (have === full) continue;
      if (state.isClosed(comp)) { ok = false; break; }
      const need = full & ~have;
      if (!this.canReach(state, comp, have, need, baseHeld)) { ok = false; break; }
    }
    if (patched) baseHeld[mergedId] = prevHeld;
    return ok;
  }

  private canReach(
    state: State,
    comp: Comp,
    have: number,
    need: number,
    heldArr: Int16Array,
    witnessOut?: number[],
  ): boolean {
    const g = state.grid;
    if (this.stamp >= 0x7fffffff) {
      this.seenStamp.fill(0);
      this.stamp = 0;
    }
    const st = ++this.stamp;
    const seen = this.seenStamp;
    const stack = this.stack;
    stack.length = 0;
    seen[comp.id] = st;
    if (witnessOut) witnessOut.push(comp.id);
    for (let i = 0; i < comp.cells.length; i++) stack.push(comp.cells[i]);
    let found = 0;
    while (stack.length) {
      const c = stack.pop()!;
      const es = g.adjEdge[c];
      for (let i = 0; i < es.length; i++) {
        const e = es[i];
        if (state.edge[e] === WALL) continue;
        const n = otherCell(g, e, c);
        const oid = state.compOf[n];
        if (seen[oid] === st) continue;
        seen[oid] = st;
        const h = heldArr[oid];
        if ((h & have) !== 0) continue;
        const oc = state.compById[oid]!;
        if (this.hasConflict(state, comp, oc)) continue;
        if (witnessOut) witnessOut.push(oid);
        found |= h;
        if ((found & need) === need) return true;
        const ocCells = oc.cells;
        for (let j = 0; j < ocCells.length; j++) stack.push(ocCells[j]);
      }
    }
    return (found & need) === need;
  }

  placementConflict(_state: State, _base: Comp, cells: readonly number[]): boolean {
    let mask = 0;
    for (const c of cells) {
      const s = this.symbolOf[c];
      if (s < 0) continue;
      if (mask & (1 << s)) return true;
      mask |= 1 << s;
    }
    return mask !== (1 << this.k) - 1;
  }

  check(_g: Grid, _labels: Labels, regions: number[][]): boolean {
    const full = (1 << this.k) - 1;
    for (const r of regions) {
      let mask = 0;
      for (const c of r) {
        const s = this.symbolOf[c];
        if (s < 0) continue;
        if (mask & (1 << s)) return false;
        mask |= 1 << s;
      }
      if (mask !== full) return false;
    }
    return true;
  }
}

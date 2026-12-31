import { verify, type Engine } from './engine.ts';
import { JOIN, WALL, type State } from './state.ts';
import type { Labels } from './types.ts';

// Each region needs at least k-1 material contacts. In a tight branch
// every contact joins, and each color spends exactly k-1 of them.
// Enumerate the whole branch when an acceptance callback is supplied.
export function sectionTrees(branch: Engine, state: State, contacts: number[], k: number,
  deadline: number, nodeLimit: number, accept?: (l: Labels) => boolean): { nodes: number; labels?: Labels; exhausted?: boolean } {
  const g = state.grid, target = k - 1;
  const result: { nodes: number; labels?: Labels; exhausted?: boolean } = { nodes: 0 };
  if (target <= 0 || contacts.length !== 3 * target || g.extraEdges?.length ||
      branch.puzzle.clues.length !== 1) return result;
  const wt = new Int32Array(g.cells);
  for (const e of contacts) {
    if (state.edge[e] !== JOIN || ++wt[state.compOf[g.edgeA[e]]] > target) return result;
  }
  const vertices = [...state.comps.values()].map(c => c.id);
  const neighbors = Array.from({length: g.cells}, () => new Set<number>());
  const walls: [number, number][] = [];
  const same: number[] = [], cross = new Set(contacts);
  for (let e = 0; e < g.edges; e++) {
    const a = state.compOf[g.edgeA[e]], b = state.compOf[g.edgeB[e]];
    if (!cross.has(e) && state.edge[e] !== WALL) same.push(e);
    if (a === b) continue;
    if (state.edge[e] === WALL) walls.push([a,b], [b,a]);
    else { neighbors[a].add(b); neighbors[b].add(a); }
  }
  const adj = neighbors.map(s => [...s]);
  const seeds = vertices.filter(i => wt[i]).sort((a,b) => wt[b] - wt[a]);
  const bins: number[][] = [[], [], []], cost = [0,0,0];
  const domain = new Uint8Array(g.cells).fill(7);
  function tick() {
    if (result.nodes >= nodeLimit || Date.now() >= deadline) return false;
    result.nodes++;
    return true;
  }
  function assign(i: number): boolean {
    if (!tick()) return false;
    if (i === seeds.length) return paint(domain.slice());
    const a = seeds[i];
    for (let c = 0; c < bins.length; c++) {
      if (cost[c] + wt[a] > target) continue;
      domain[a] = 1 << c;
      cost[c] += wt[a];
      bins[c].push(a);
      if (!walls.some(([x,y]) => x === a && domain[y] === domain[a]) && assign(i+1)) return true;
      bins[c].pop();
      cost[c] -= wt[a];
      domain[a] = 7;
      if (!cost[c]) break;
    }
    return false;
  }
  function paint(d: Uint8Array): boolean {
    if (!tick()) return false;
    const disc = new Int32Array(g.cells), low = disc.slice(), subReq = disc.slice();
    for (let changed = true; changed;) {
      changed = false;
      for (const [a,b] of walls) if (!(d[a] & (d[a]-1)) && (d[b] & d[a])) {
        d[b] &= ~d[a];
        if (!d[b]) return false;
        changed = true;
      }
      for (let c = 0; c < bins.length; c++) {
        const bit = 1 << c;
        disc.fill(0);
        let time = 0;
        // The root is required. A child subtree with no back edge above
        // its parent needs that parent to reach the root from any terminal.
        function visit(a: number, parent: number) {
          disc[a] = low[a] = ++time;
          subReq[a] = Number(d[a] === bit);
          for (const b of adj[a]) if (b !== parent && (d[b] & bit)) {
            if (disc[b]) low[a] = Math.min(low[a], disc[b]);
            else {
              visit(b, a);
              low[a] = Math.min(low[a], low[b]);
              subReq[a] += subReq[b];
              if (d[a] !== bit && low[b] >= disc[a] && subReq[b] > 0) {
                d[a] = bit;
                changed = true;
              }
            }
          }
        }
        visit(bins[c][0], -1);
        for (const a of vertices) if (!disc[a] && (d[a] & bit)) {
          d[a] &= ~bit;
          if (!d[a]) return false;
          changed = true;
        }
      }
    }
    const parent = Int32Array.from(g.active, (_,i) => i);
    function root(i: number) {
      while (parent[i] !== i) i = parent[i];
      return i;
    }
    function link(e: number) {
      const a = root(g.edgeA[e]), b = root(g.edgeB[e]);
      parent[a] = b;
      return a !== b;
    }
    for (const e of same) if (state.edge[e] !== WALL) {
      const a = d[state.compOf[g.edgeA[e]]], b = d[state.compOf[g.edgeB[e]]];
      if (a === b && !(a & (a-1))) link(e);
    }
    // Keep parallel contacts separate even though DFS uses simple adjacency.
    for (const e of contacts) if (!link(e)) return false;
    let best = -1, score = -1;
    for (const a of vertices) if (d[a] & (d[a]-1)) {
      let value = d[a] === 7 ? 0 : g.cells;
      for (const b of adj[a]) if (!(d[b] & (d[b]-1))) value++;
      if (value > score) { score = value; best = a; }
    }
    if (best < 0) {
      const labels = Int32Array.from(g.active, (v,i) => v ? d[state.compOf[i]] : -1);
      if (!verify(branch, labels)) return false;
      const ids = new Map<number, number>();
      result.labels = labels.map(x => {
        if (x < 0) return -1;
        if (!ids.has(x)) ids.set(x, ids.size);
        return ids.get(x)!;
      });
      return !accept || accept(result.labels);
    }
    for (const bit of [2,1,4]) if (d[best] & bit) {
      const child = d.slice();
      child[best] = bit;
      if (paint(child)) return true;
    }
    return false;
  }
  const done = assign(0);
  if (accept) result.exhausted = !done && result.nodes < nodeLimit && Date.now() < deadline;
  return result;
}

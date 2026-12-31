import { propagate, type Engine } from './engine.ts';
import { componentSweep } from './componentSweep.ts';
import { JOIN, WALL, type State } from './state.ts';
import type { RoseClue } from './types.ts';
import type { Deduction } from './rules/rule.ts';
// For any two symbol types a solution supplies one disjoint path per
// region. Split every joined component into an input and output with
// unit capacity. Different regions cannot use the same component.
function flow(s: State, rose: RoseClue): Deduction[] | null {
  const g = s.grid,
    n = g.cells * 2 + 2,
    src = n - 2,
    end = n - 1;
  const marks = new Map<number, 1 | 2>();
  const symbols = new Int32Array(g.cells);
  for (const q of rose.symbols) {
    const c = s.compOf[q.cell];
    if (symbols[c] & (1 << q.symbol)) return null;
    symbols[c] |= 1 << q.symbol;
  }
  for (let i = 0; i < rose.symbolCount; i++)
    for (let j = 0; j < i; j++) {
      const adj: number[][] = Array.from({ length: n }, () => []),
        to: number[] = [],
        cap: number[] = [];
      function add(a: number, b: number) {
        let e = to.length;
        adj[a].push(e);
        adj[b].push(e + 1);
        to.push(b, a);
        cap.push(1, 0);
        return e;
      }
      const through = new Int32Array(g.cells),
        arcs = new Int32Array(g.edges).fill(-1);
      let need = 0;
      for (const c of s.compIds) {
        through[c] = add(2 * c, 2 * c + 1);
        if (symbols[c] & (1 << i)) {
          add(src, 2 * c);
          need++;
        }
        if (symbols[c] & (1 << j)) add(2 * c + 1, end);
      }
      for (let e = 0; e < g.edges; e++)
        if (!s.edge[e]) {
          const a = s.compOf[g.edgeA[e]],
            b = s.compOf[g.edgeB[e]];
          if (symbols[a] & symbols[b]) continue;
          arcs[e] = add(2 * a + 1, 2 * b);
          add(2 * b + 1, 2 * a);
        }
      const seen = new Int32Array(n);
      let st = 0;
      function path(a: number): boolean {
        if (a === end) return true;
        seen[a] = st;
        for (const e of adj[a])
          if (cap[e] && seen[to[e]] !== st && path(to[e])) {
            cap[e] = 0;
            cap[e ^ 1] = 1;
            return true;
          }
        return false;
      }
      while (need--) {
        st++;
        if (!path(src)) return null;
      }
      // Differences between full flows are circulations. Only arcs within
      // one strongly connected residual component can change their flow.
      const low = new Int32Array(n),
        tag = new Int32Array(n),
        stack: number[] = [];
      seen.fill(0);
      st = 0;
      function visit(a: number) {
        seen[a] = low[a] = ++st;
        stack.push(a);
        for (const e of adj[a])
          if (cap[e]) {
            const b = to[e];
            if (!seen[b]) {
              visit(b);
              low[a] = Math.min(low[a], low[b]);
            } else if (!tag[b]) low[a] = Math.min(low[a], seen[b]);
          }
        if (low[a] === seen[a])
          for (;;) {
            const b = stack.pop()!;
            tag[b] = a + 1;
            if (b === a) break;
          }
      }
      for (let a = 0; a < n; a++) if (!seen[a]) visit(a);
      const locked = (e: number) => tag[to[e]] !== tag[to[e ^ 1]];
      const forced = (e: number) => !cap[e] && locked(e);
      for (let e = 0; e < g.edges; e++)
        if (arcs[e] >= 0) {
          const u = arcs[e],
            v = u + 2;
          if (forced(u) || forced(v)) marks.set(e, JOIN);
          // If both components are mandatory and shared a region, its path
          // could shortcut directly between them in one of the two directions.
          else if (
            cap[u] &&
            cap[v] &&
            locked(u) &&
            locked(v) &&
            forced(through[s.compOf[g.edgeA[e]]]) &&
            forced(through[s.compOf[g.edgeB[e]]])
          )
            marks.set(e, WALL);
        }
    }
  return Array.from(marks, ([edge, value]) => ({ edge, value, technique: 'rose-paths', tier: 6 }));
}

export function rosePathSupport(engine: Engine, state: State, rose: RoseClue, deadline: number): Deduction[] {
  // Each pair of symbol types requires one simultaneous route per region.
  const routes = rose.symbols.length / rose.symbolCount;
  const s = state.clone(),
    g = s.grid;
  function settle(z: State, trial: boolean) {
    for (let round = 0; round < 10; round++) {
      if (Date.now() >= deadline) return undefined;
      const marks = flow(z, rose);
      if (!marks) return false;
      if (!marks.length) return true;
      for (const d of marks) if (!z.setEdge(d.edge, d.value)) return false;
      if (!trial && !propagate(engine, z)) return false;
    }
    return true;
  }
  if (!settle(s, false)) return [];
  // One edge assumption at a time, with no branching inside propagation.
  const common = new Uint8Array(g.edges);
  for (let edge = 0; edge < g.edges; edge++)
    if (!s.edge[edge] && !common[edge]) {
      const options: State[] = [];
      for (const v of [JOIN, WALL] as const) {
        const z = s.clone();
        if (!z.setEdge(edge, v)) continue;
        const ok = settle(z, true);
        if (ok === undefined) return [];
        if (ok) options.push(z);
      }
      if (!options.length) return [];
      for (let j = 0; j < g.edges; j++)
        if (!s.edge[j] && options[0].edge[j] && options.every((z) => z.edge[j] === options[0].edge[j]))
          common[j] = options[0].edge[j];
    }
  for (let j = 0; j < g.edges; j++) if (common[j] && !s.setEdge(j, common[j] as 1 | 2)) return [];
  if (!propagate(engine, s) || !settle(s, false)) return [];
  const out: Deduction[] = [];
  for (let edge = 0; edge < g.edges; edge++)
    if (!state.edge[edge] && s.edge[edge])
      out.push({ edge, value: s.edge[edge] as 1 | 2, technique: 'rose-paths', tier: 6, tableMaxWidth: routes });
  return out.concat(componentSweep(s, engine.puzzle.clues, deadline, true));
}

import { keyOrientations } from './shape.ts';
import { verify, type Engine } from './engine.ts';
import { Rng } from './random.ts';
import type { Labels } from './types.ts';

// Place the indicated pieces on their material first, then try disjoint
// connections to their clues. Only verified witnesses leave this routine.
// No conclusion follows from a missed placement or a failed route.
export function affinityPaths(engine: Engine, end: number, budget: number) {
  const { grid: g, puzzle } = engine;
  const shapes = puzzle.clues.filter((c) => c.type === 'polyominoAffinity');
  const numbers = puzzle.clues.filter((c) => c.type === 'areaAffinity');
  const material = shapes[0]?.material;
  let nodes = 0,
    labels: Labels | undefined;
  if (
    shapes.length < 2 ||
    shapes.length + numbers.length !== puzzle.clues.length ||
    shapes.length > 24 ||
    g.cells > 225 ||
    puzzle.clues.some((c) => !('material' in c) || c.material !== material)
  )
    return { nodes, labels };
  const dark = new Set(puzzle.etched);
  const glass = Array.from(g.active.keys()).filter(
    (i) => g.active[i] && dark.has(i) === (material === 'etched')
  );
  const target = new Set(glass);
  const total = shapes.reduce((n, c) => n + c.shape.split(';').length, 0);
  const spare = glass.length - total;
  if (spare < 0 || shapes.some((c) => target.has(c.cell)) || numbers.some((c) => !target.has(c.cell)))
    return { nodes, labels };
  const values = new Map(numbers.map((c) => [c.cell, c.value]));
  const owner = new Int32Array(g.cells).fill(-1);
  const rng = new Rng(345);
  const rows = shapes.map((c, i) => {
    owner[c.cell] = i;
    const options: number[][] = [];
    for (const shape of keyOrientations(c.shape))
      for (const z of glass) {
        const dx = (z % g.w) - shape[0][0],
          dy = Math.floor(z / g.w) - shape[0][1];
        if (shape.some(([x]) => x + dx < 0 || x + dx >= g.w)) continue;
        const cells = shape.map(([x, y]) => x + dx + (y + dy) * g.w);
        if (cells.every((v) => target.has(v) && (!values.has(v) || values.get(v) === cells.length)))
          options.push(cells);
      }
    // Prefer nearby pieces to leave space for other routes.
    const distance = (cells: number[]) =>
      Math.min(
        ...cells.map(
          (v) =>
            Math.abs((v % g.w) - (c.cell % g.w)) + Math.abs(Math.floor(v / g.w) - Math.floor(c.cell / g.w))
        )
      );
    if (numbers.length) options.sort((a, b) => distance(a) - distance(b));
    return options;
  });
  const used = new Uint8Array(rows.length);
  const prev = new Int32Array(g.cells);
  const adj = g.adj.map((a) => Array.from(a));
  function finish() {
    const left = glass.filter((i) => owner[i] < 0);
    if (left.some((c) => values.has(c) && values.get(c) !== spare)) return false;
    if (spare) {
      const fixed = owner.slice();
      for (const v of left) fixed[v] = shapes.length;
      const path = connectPieces(engine, fixed, Math.min(320, budget - nodes), end);
      nodes += path.work;
      labels = path.found;
      return !!labels;
    }
    const order = shapes.map((_, i) => i);
    for (let trial = 0; trial < 500; trial++) {
      if (nodes >= budget || Date.now() >= end) return true;
      nodes++;
      const ids = owner.slice();
      let success = true;
      for (const i of rng.shuffle(order)) {
        const start = shapes[i].cell;
        const queue = [start];
        prev.fill(-1);
        prev[start] = start;
        let dest = -1;
        for (const c of queue) {
          if (target.has(c)) {
            dest = c;
            break;
          }
          for (const v of rng.shuffle(adj[c].slice()))
            if (prev[v] < 0 && (ids[v] < 0 || ids[v] === i)) {
              prev[v] = c;
              queue.push(v);
            }
        }
        if (dest < 0) {
          success = false;
          break;
        }
        while (dest !== start) {
          ids[dest] = i;
          dest = prev[dest];
        }
      }
      if (!success) continue;
      for (let i = 0; i < g.cells; i++) if (g.active[i] && ids[i] < 0) ids[i] = i + shapes.length + 1;
      if (verify(engine, ids)) {
        labels = ids;
        return true;
      }
    }
    return false;
  }
  function search(depth: number): boolean {
    if (nodes >= budget || Date.now() >= end) return true;
    nodes++;
    if (depth === rows.length) return finish();
    let options: number[][] | undefined,
      id = -1;
    for (let i = 0; i < rows.length; i++)
      if (!used[i]) {
        const available = rows[i].filter((row) => row.every((c) => owner[c] < 0));
        if (!available.length) return false;
        if (!options || available.length < options.length) {
          id = i;
          options = available;
        }
      }
    used[id] = 1;
    for (const row of options!) {
      for (const c of row) owner[c] = id;
      if (search(depth + 1)) return true;
      for (const c of row) owner[c] = -1;
    }
    used[id] = 0;
    return false;
  }
  search(0);
  return { nodes, labels };
}

// Branch on the first exit of a disconnected piece. Prefer routes that
// explore many cells before reaching a partner, with deterministic tie breaks.
function connectPieces(e: Engine, ids: Labels, budget: number, deadline: number) {
  const rng = new Rng(25),
    adj = e.grid.adj.map((a) => rng.shuffle(Array.from(a))),
    tie = new Rng(706683989);
  const g = e.grid,
    n = g.cells,
    seen = new Int32Array(n),
    banned = new Int32Array(n),
    visit = new Int32Array(n),
    queue = new Int32Array(n),
    prev = new Int32Array(n);
  let stamp = 0,
    ver = 0,
    work = 0,
    found: Labels | undefined;
  const low = new Int32Array(n),
    dfn = new Int32Array(n),
    required = new Int32Array(n),
    totals = new Int32Array(n),
    mandatory = new Int32Array(n);
  // A cut vertex separating two terminals is mandatory for this placement.
  function cuts(roots: number[][]) {
    totals.fill(0);
    mandatory.fill(-1);
    for (let [i, c, k] of roots) totals[c] += k;
    for (let [i, c, k] of roots) {
      if (!totals[c] || totals[c] === k) continue;
      dfn.fill(0);
      let time = 0,
        fail = false;
      function visit(u: number, parent: number): void {
        low[u] = dfn[u] = ++time;
        required[u] = Number(ids[u] === c);
        for (let v of adj[u]) {
          if (v === parent || (ids[v] >= 0 && ids[v] !== c) || banned[v] & (1 << c)) continue;
          if (dfn[v]) low[u] = Math.min(low[u], dfn[v]);
          else {
            visit(v, u);
            required[u] += required[v];
            low[u] = Math.min(low[u], low[v]);
            if (ids[u] < 0 && required[v] && low[v] >= dfn[u]) {
              if (mandatory[u] >= 0 && mandatory[u] !== c) fail = true;
              mandatory[u] = c;
            }
          }
        }
      }
      visit(i, -1);
      if (fail || required[i] !== totals[c]) return false;
      totals[c] = 0;
    }
    return true;
  }
  function dfs(): boolean {
    if (work >= budget || Date.now() >= deadline) return false;
    work++;
    let best: number[] | undefined,
      owner = -1,
      score = Infinity;
    const round = ++stamp,
      roots: number[][] = [];
    for (let i = 0; i < n; i++)
      if (ids[i] >= 0 && seen[i] !== round) {
        let color = ids[i],
          l = 1;
        queue[0] = i;
        seen[i] = round;
        for (let j = 0; j < l; j++)
          for (let v of adj[queue[j]])
            if (ids[v] === color && seen[v] !== round) {
              queue[l++] = v;
              seen[v] = round;
            }
        roots.push([i, color, l]);
      }
    if (!cuts(roots)) return false;
    let added = [];
    for (let i = 0; i < n; i++)
      if (mandatory[i] >= 0) {
        ids[i] = mandatory[i];
        added.push(i);
      }
    if (added.length) {
      if (dfs()) return true;
      for (let i of added) ids[i] = -1;
      return false;
    }
    const counts = new Int32Array(n);
    for (let [i, c] of roots) counts[c]++;
    for (let [i, c, size] of roots) {
      if (counts[c] < 2) continue;
      const now = ++ver;
      queue[0] = i;
      visit[i] = now;
      let end = 1;
      for (let j = 0; j < end; j++)
        for (let v of adj[queue[j]])
          if (ids[v] === c && visit[v] !== now) {
            queue[end++] = v;
            visit[v] = now;
          }
      let next: number[] = [];
      for (let j = 0; j < size; j++)
        for (let v of adj[queue[j]])
          if (ids[v] < 0 && visit[v] !== now && !(banned[v] & (1 << c))) {
            queue[end++] = v;
            visit[v] = now;
            prev[v] = v;
            next.push(v);
          }
      if (!next.length) return false;
      let first = -1,
        dist = 0;
      for (let j = size; j < end && first < 0; j++)
        for (let v of adj[queue[j]])
          if (visit[v] !== now) {
            if (ids[v] === c) {
              first = prev[queue[j]];
              dist = j;
              break;
            }
            if (ids[v] < 0 && !(banned[v] & (1 << c))) {
              queue[end++] = v;
              visit[v] = now;
              prev[v] = prev[queue[j]];
            }
          }
      if (first < 0) return false;
      let rank = next.length - dist + counts[c] + size + tie.next() * 2;
      if (rank < score) {
        score = rank;
        best = next;
        owner = c;
        let ix = next.indexOf(first);
        next[ix] = next[0];
        next[0] = first;
      }
    }
    if (!best) {
      let l = Int32Array.from(ids, (x, i) => (!g.active[i] ? -1 : x < 0 ? i + n : x));
      if (verify(e, l)) {
        found = l;
        return true;
      }
      return false;
    }
    const bit = 1 << owner;
    for (let v of best) {
      ids[v] = owner;
      if (dfs()) return true;
      ids[v] = -1;
      banned[v] |= bit;
      if (work >= budget) break;
    }
    for (let v of best) banned[v] &= ~bit;
    return false;
  }
  dfs();
  return { found, work };
}

import { propagate, verify, type Engine } from './engine.ts';
import { JOIN, WALL, type State } from './state.ts';
import type { Deduction } from './rules/rule.ts';

export function compassPair(engine: Engine, state: State) {
  const clues = engine.puzzle.clues;
  if (!clues.every((c) => c.type === 'compass')) return;
  const bySize = new Map<number, number>();
  for (const clue of clues) {
    const { lo, hi, id } = state.comp(clue.cell);
    if (lo !== hi || state.isClosed(state.comp(clue.cell))) continue;
    const other = bySize.get(lo);
    if (other !== undefined && state.compOf[other] !== id) return { start: other, end: clue.cell, size: lo };
    bySize.set(lo, clue.cell);
  }
}

/** Two regions of size k cannot be separate if their reachable sets
 * together contain fewer than 2k cells. Compare the possible paths in
 * the shared region, reserving space for the other clues as we go. */
export function compassPaths(engine: Engine, state: State, deadline: number): Deduction[] {
  const pair = compassPair(engine, state);
  if (!pair) return [];
  const { start, end, size } = pair;
  const g = engine.grid,
    n = g.cells;
  const cells = Array.from(g.active.keys()).filter((c) => g.active[c]);
  const adj = g.adj.map((ns, c) => ns.filter((_, j) => state.edge[g.adjEdge[c][j]] !== WALL));
  const walls = Array.from(g.edgeA.keys()).filter((e) => state.edge[e] === WALL);
  const clues = engine.puzzle.clues
    .filter((c) => c.type === 'compass')
    .map((q) => {
      const a = q.cell,
        x = a % g.w,
        y = Math.floor(a / g.w),
        root = state.comp(a);
      const allowed = new Uint8Array(n);
      const queue = [a];
      allowed[a] = 1;
      for (const c of queue)
        for (const b of adj[c]) {
          if (allowed[b]) continue;
          const other = state.comp(b);
          if (
            root !== other &&
            (state.mergeConflict(root, other) || engine.rules.some((r) => r.mergeConflict?.(state, root, other)))
          )
            continue;
          allowed[b] = 1;
          queue.push(b);
        }
      const sides = [q.up, q.down, q.left, q.right].flatMap((total, i) =>
        total < 0
          ? []
          : [
              {
                total,
                side: Uint8Array.from(g.active, (_, b) =>
                  Number([b < y * g.w, b >= (y + 1) * g.w, b % g.w < x, b % g.w > x][i]),
                ),
              },
            ],
      );
      return { a, allowed, sides };
    });
  const first = clues.find((q) => q.a === start)!,
    last = clues.find((q) => q.a === end)!;
  if (cells.filter((c) => first.allowed[c] || last.allowed[c]).length >= 2 * size) return [];
  // 1 inside, -1 outside, 0 undecided. A partial pass only weakens
  // these bounds. A failed membership test must prove a contradiction.
  const m = new Int8Array(n),
    cost = new Int32Array(n);
  const area = { total: size, side: g.active };
  function refine() {
    for (let pass = 0; pass < 20; pass++) {
      let changed = false;
      for (const c of cells)
        if (m[c])
          for (const b of state.comp(c).cells) {
            if (m[b] && m[b] !== m[c]) return false;
            if (!m[b]) {
              changed = true;
              m[b] = m[c];
            }
          }
      for (const e of walls) {
        const a = g.edgeA[e],
          b = g.edgeB[e];
        if (m[a] !== 1 && m[b] !== 1) continue;
        if (m[a] === m[b]) return false;
        if (!m[a]) {
          m[a] = -1;
          changed = true;
        }
        if (!m[b]) {
          m[b] = -1;
          changed = true;
        }
      }
      const quotas = [area];
      for (const { a, allowed, sides } of clues)
        if (m[a] === 1) {
          quotas.push(...sides);
          for (const c of cells)
            if (!allowed[c] && m[c] !== -1) {
              if (m[c]) return false;
              m[c] = -1;
              changed = true;
            }
        }
      for (const { total, side } of quotas) {
        let spare = total,
          possible = 0;
        for (const c of cells)
          if (side[c] && m[c] >= 0) {
            possible++;
            if (m[c]) spare--;
          }
        if (spare < 0 || possible < total) return false;
        if (possible === total)
          for (const c of cells)
            if (!m[c] && side[c]) {
              m[c] = 1;
              changed = true;
            }
        // Charge a path only for previously unreserved cells on this side.
        cost.fill(n + 1);
        cost[start] = 0;
        const queue = [start];
        for (const c of queue)
          for (const b of adj[c])
            if (m[b] >= 0) {
              const d = cost[c] + (m[b] ? 0 : side[b]);
              if (d <= spare && cost[b] > d) {
                cost[b] = d;
                queue.push(b);
              }
            }
        for (const c of cells)
          if (m[c] >= 0 && cost[c] > spare) {
            if (m[c]) return false;
            m[c] = -1;
            changed = true;
          }
      }
      for (const { a, allowed, sides } of clues)
        if (m[a] === -1) {
          const seen = new Uint8Array(n),
            queue = [a];
          seen[a] = 1;
          for (const c of queue)
            for (const b of adj[c])
              if (!seen[b] && allowed[b] && m[b] !== 1) {
                seen[b] = 1;
                queue.push(b);
              }
          for (const { total, side } of sides) if (queue.filter((c) => side[c]).length < total) return false;
        }
      if (!changed) break;
    }
    return true;
  }
  function compareCells() {
    if (!refine()) return false;
    for (let pass = 0; pass < 6; pass++) {
      let changed = false;
      for (const c of cells)
        if (!m[c]) {
          if (Date.now() >= deadline) return undefined;
          const save = m.slice(),
            opts: Int8Array[] = [];
          for (const v of [1, -1]) {
            m[c] = v;
            if (refine()) opts.push(m.slice());
            m.set(save);
          }
          if (!opts.length) return false;
          for (const b of cells)
            if (!m[b] && opts[0][b] && opts.every((x) => x[b] === opts[0][b])) {
              m[b] = opts[0][b];
              changed = true;
            }
        }
      if (!changed) break;
    }
    return true;
  }
  m[start] = m[end] = 1;
  if (!compareCells()) return [];
  // A shortest path within any valid region has no chord. Expand one
  // step per layer, bounding the suffix length without touching earlier
  // vertices or their neighbours. No assumption about global distance.
  const base = m.slice(),
    nexts = adj.map((ns) => ns.filter((b) => base[b] !== -1));
  const dist = new Int32Array(n);
  let width = 1, survivors = 0;
  let rows = [[start]],
    common: Uint8Array | undefined,
    work = 0;
  while (rows.length) {
    const next: number[][] = [];
    for (const row of rows) {
      const c = row[row.length - 1];
      for (const b of nexts[c]) {
        if (row.includes(b) || nexts[b].some((z) => z !== c && row.includes(z))) continue;
        if (++work > 20000 || Date.now() >= deadline) return [];
        dist.fill(-1);
        for (const z of row) {
          dist[z] = -2;
          for (const x of nexts[z]) dist[x] = -2;
        }
        if (b !== end && dist[end] === -2) continue;
        dist[b] = 0;
        const queue = [b];
        for (const h of queue)
          for (const z of nexts[h])
            if (dist[z] === -1) {
              dist[z] = dist[h] + 1;
              queue.push(z);
            }
        if (dist[end] < 0 || dist[end] + row.length >= size) continue;
        m.set(base);
        for (const z of row) m[z] = 1;
        m[b] = 1;
        if (b !== end) {
          if (refine()) next.push([...row, b]);
          continue;
        }
        const ok = compareCells();
        if (ok === undefined) return [];
        if (!ok) continue;
        const trial = state.clone();
        let valid = true;
        for (let e = 0; e < g.edges; e++) {
          const a = m[g.edgeA[e]],
            d = m[g.edgeB[e]];
          if (a && d && (a === 1 || d === 1) && !trial.setEdge(e, a === d ? JOIN : WALL)) {
            valid = false;
            break;
          }
        }
        if (!valid || !propagate(engine, trial) || (trial.isComplete() && !verify(engine, trial.labels()))) continue;
        survivors++;
        if (!common) common = trial.edge.slice();
        else for (let e = 0; e < g.edges; e++) if (common[e] !== trial.edge[e]) common[e] = 0;
      }
    }
    width = Math.max(width, next.length, survivors);
    rows = next;
  }
  const out: Deduction[] = [];
  if (common && Date.now() < deadline)
    for (let edge = 0; edge < g.edges; edge++)
      if (!state.edge[edge] && common[edge])
        out.push({ edge, value: common[edge] as 1 | 2, technique: 'compass-paths', tier: 6, tableMaxWidth: width, cases: survivors });
  return out;
}

import { propagate, verify, type Engine } from './engine.ts';
import type { Deduction } from './rules/rule.ts';
import { JOIN, WALL, type State } from './state.ts';

// Relational join of component boundary tables. Columns are fixed at
// the root: every row sees the same group of contacts, in the same order.
// A live row represents *all* completions of the boundary patterns so far.
// Never project a partially computed product or infer anything from a cap.
export function boundaryTable(engine: Engine, root: State, end: number, links?: Set<number>[], v4 = false): Deduction[] {
  const g = root.grid;
  const clue = new Uint8Array(g.cells);
  for (const c of engine.puzzle.clues) {
    if ('cell' in c) clue[root.compOf[c.cell]] = 1;
    if ('symbols' in c) for (const s of c.symbols) clue[root.compOf[s.cell]] = 1;
  }
  const wide = engine.rules.some(r => r.kind === 'anchor' || r.kind === 'boxy' || r.kind === 'gemini' ||
    r.kind === 'fenceShape' || r.kind === 'areaAffinity' || r.kind === 'compass') && !engine.rules.some(r => r.kind === 'areaNumber' || r.kind === 'loopy');
  // Keep fewer simultaneous state clones on a broad frontier.
  const widthLimit = root.unknownCount < 60 ? 384 : root.unknownCount < 96 ? 160 : 32;
  const groups = [];
  for (const id of root.compIds) {
    const c = root.compById[id]!;
    const contacts = new Map<number, number>();
    for (const e of root.openEdges(c)) {
      const other = root.compOf[g.edgeA[e]] ^ root.compOf[g.edgeB[e]] ^ id;
      if (!contacts.has(other)) contacts.set(other, e);
    }
    const edges = [...contacts.values()];
    if (edges.length < 2 || edges.length > 4) continue;
    const pressure = edges.reduce((n,e) => n + (links?.[2*e]?.size ?? 0) + (links?.[2*e+1]?.size ?? 0), 0);
    const weight = 2 * clue[id] + 3 * c.cells.length + 10 / (1 + c.hi - c.cells.length) + pressure / edges.length;
    groups.push({ edges, weight });
  }
  let rows = [root], maxWidth = 1, work = 0;
  const agreed = root.edge.slice();
  for (let column = 0; column < 20 && groups.length; column++) {
    if (Date.now() >= end) break;
    // Minimize the number of compatible products across the whole table.
    let pick = -1, best = -Infinity;
    for (let i = 0; i < groups.length; i++) {
      const { edges, weight } = groups[i];
      let live = 0, size = 0;
      for (const row of rows) {
        let n = 0;
        for (const e of edges) if (!row.edge[e]) n++;
        if (n) live++;
        size += 1 << n;
      }
      if (!live) continue;
      const score = wide ? weight + 3 * live / rows.length - 6 * Math.log2(size / rows.length) + 4 * edges.length
        : weight + 6 * live / rows.length - 5 * Math.log2(size / rows.length);
      if (score > best) { best = score; pick = i; }
    }
    if (pick < 0) break;
    const { edges } = groups.splice(pick, 1)[0];
    const next: State[] = [];
    for (const row of rows) {
      const open = edges.filter(e => !row.edge[e]);
      if (!open.length) { next.push(row); continue; }
      patterns: for (let pattern = 0; pattern < 1 << open.length; pattern++) {
        if (Date.now() >= end || ++work > 5000) return project();
        const s = row.clone();
        for (let j = 0; j < open.length; j++) {
          const e = open[j], value = pattern & (1 << j) ? JOIN : WALL;
          if (!s.setEdge(e, value)) continue patterns;
          const implied = links?.[2 * e + value - 1];
          if (implied) for (const m of implied) if (!s.setEdge(m >> 1, m & 1 ? WALL : JOIN)) continue patterns;
        }
        if (!propagate(engine, s, v4 ? { explicitSmall: false, deadlineMs: end } : { small: true, deadlineMs: end })) continue;
        if (Date.now() >= end) return project();
        if (s.isComplete() && !verify(engine, s.labels())) continue;
        next.push(s);
        if (next.length > widthLimit) return project();
      }
    }
    if (next.length > widthLimit) return project();
    if (!next.length) return [];
    rows = next;
    maxWidth = Math.max(maxWidth, rows.length);
    agreed.set(rows[0].edge);
    for (let i = 1; i < rows.length; i++) for (let e = 0; e < g.edges; e++) {
      if (agreed[e] !== rows[i].edge[e]) agreed[e] = 0;
    }
    if (rows.length === 1 && rows[0].isComplete()) break;
    if (rows.length > 24 && root.unknownCount > 50 && agreed.some((v,e) => v && !root.edge[e])) break;
  }
  return project();

  // Only the last completely joined table may contribute unanimous marks.
  function project(): Deduction[] {
    const out: Deduction[] = [];
    for (let e = 0; e < g.edges; e++) if (agreed[e] && !root.edge[e]) {
      out.push({ edge: e, value: agreed[e] as 1 | 2, technique: 'boundary-table', tier: 6,
        tableMaxWidth: maxWidth, tableSurvivors: rows.length });
    }
    return out;
  }
}

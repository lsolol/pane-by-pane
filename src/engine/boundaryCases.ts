import { propagate, verify, type Engine } from './engine.ts';
import { caseScoreV4 } from './rootDeductions.ts';
import type { Deduction } from './rules/rule.ts';
import { JOIN, WALL, type State } from './state.ts';

// Compare the complete boundary patterns of one existing component.
// Parallel contacts encode the same equality. Each alternative is a
// single local pattern followed by direct propagation, with no branching.
export function boundaryCases(engine: Engine, state: State, end: number, links?: Set<number>[], v4 = false, stopAtScore = Infinity): Deduction[] {
  if (v4 && stopAtScore <= 5.15) return [];
  const g = state.grid;
  const clues = new Uint8Array(g.cells);
  for (const c of engine.puzzle.clues) {
    if ('cell' in c) clues[c.cell] = 1;
    if ('symbols' in c) for (const s of c.symbols) clues[s.cell] = 1;
  }
  const groups = [];
  for (const id of state.compIds) {
    const comp = state.compById[id]!;
    if (comp.closedChecked) continue;
    const contacts = new Map<number, number>();
    for (const e of state.openEdges(comp)) {
      const a = state.compOf[g.edgeA[e]], b = state.compOf[g.edgeB[e]];
      contacts.set(a === id ? b : a, e);
    }
    if (contacts.size < 2 || contacts.size > 4) continue;
    const edges = [...contacts.values()];
    const score = 4 * comp.cells.length + 8 * Number(comp.cells.some(c => clues[c])) +
      16 / (1 + comp.hi - comp.cells.length) +
      edges.reduce((sum, e) => sum + (links?.[2*e]?.size ?? 0) + (links?.[2*e+1]?.size ?? 0), 0) - edges.length;
    groups.push({ edges, score });
  }
  // The rows were proved under this root or a weaker ancestor. A
  // consequence and its contrapositive remain valid in every pattern.
  function settle(s: State): boolean {
    let settled = false;
    for (;;) {
      const before = s.unknownCount;
      if (links) for (let j = 0; j < g.edges; j++) {
        if (!s.edge[j] || state.edge[j]) continue;
        const row = links[2 * j + s.edge[j] - 1];
        if (row) for (const m of row) if (!s.setEdge(m >> 1, m & 1 ? WALL : JOIN)) return false;
      }
      if (s.unknownCount === before && settled) return true;
      if (!propagate(engine, s, v4 ? { explicitSmall: false, deadlineMs: end } : { small: true, deadlineMs: end })) return false;
      if (Date.now() >= end) return true;
      if (s.isComplete()) return verify(engine, s.labels());
      if (!links || s.unknownCount === before) return true;
      settled = true;
    }
  }
  let budget = 144;
  let best: Deduction[] = [];
  for (const { edges } of groups.sort((a,b) => b.score - a.score)) {
    const count = 1 << edges.length;
    if ((budget -= count) < 0) break;
    if (v4 && (caseScoreV4({ technique: 'junction-cases', cases: count } as Deduction) >= stopAtScore ||
        (best.length && count >= best[0].cases!))) continue;
    let common: Uint8Array | undefined;
    for (let i = 0; i < count; i++) {
      if (Date.now() >= end) return [];
      const s = state.clone();
      const mask = i ^ (i >> 1);
      if (!edges.every((e,j) => s.setEdge(e, mask & (1 << j) ? JOIN : WALL))) continue;
      if (!settle(s)) continue;
      if (Date.now() >= end) return [];
      if (!common) common = s.edge.slice();
      else {
        let any = false;
        for (let j = 0; j < g.edges; j++) {
          if (common[j] !== s.edge[j]) common[j] = 0;
          if (common[j] && !state.edge[j]) any = true;
        }
        if (!any) break;
      }
    }
    const out: Deduction[] = [];
    if (common) for (let e = 0; e < g.edges; e++) {
      if (common[e] && !state.edge[e]) out.push({ edge: e, value: common[e] as 1 | 2, tier: 6, technique: 'junction-cases', cases: count });
    }
    if (out.length && (!v4 || count <= 4)) return out;
    if (out.length && (!best.length || count < best[0].cases!)) best = out;
  }
  return best;
}

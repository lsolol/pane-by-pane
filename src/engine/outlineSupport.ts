import type { Engine } from './engine.ts';
import type { Deduction } from './rules/rule.ts';
import { completeRegions } from './rules/regionOptions.ts';
import { JOIN, WALL, type State } from './state.ts';

// Each component belongs to exactly one final region. Its outline and
// another component's outline must be identical or disjoint. Ignore any
// incomplete catalog entirely, even when it contains promising placements.
export function outlineSupport(engine: Engine, state: State, end: number, links?: Set<number>[]): Deduction[] {
  const g = engine.grid;
  const bit = Array.from({length: g.cells}, (_, i) => 1n << BigInt(i));
  const lists: { anchor: number; masks: bigint[] }[] = [];
  const clues = new Uint8Array(g.cells);
  for (const c of engine.puzzle.clues) if ('cell' in c) clues[c.cell] = 1;
  const comps = [...state.comps.values()];
  const priority = new Float64Array(g.cells);
  for (const c of comps) {
    priority[c.id] = 4 * Number(c.cells.some(x => clues[x])) - (c.hi - c.cells.length);
    if (links) for (const e of state.openEdges(c)) priority[c.id] += (links[2*e]?.size ?? 0) + (links[2*e+1]?.size ?? 0);
  }
  comps.sort((a,b) => priority[b.id] - priority[a.id]);
  for (const c of comps) {
    if (Date.now() >= end || lists.length >= 24) break;
    if (!state.openEdges(c).length) continue;
    const options = completeRegions(state, engine.rules, c.id, end, 48, 340);
    if (!options?.length) continue;
    const masks = options.map(cells => cells.reduce((m,i) => m | bit[i], 0n));
    lists.push({ anchor: c.cells[0], masks });
  }
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (const a of lists) {
      if (Date.now() >= end) return [];
      const kept = a.masks.filter(m => lists.every(b =>
        b === a || b.masks.some(n => n === m || !(m & n))));
      if (!kept.length) return [];
      changed ||= kept.length < a.masks.length;
      a.masks = kept;
    }
    if (!changed) break;
  }
  const out = new Map<number, Deduction>();
  for (const {anchor, masks} of lists) {
    const required = masks.reduce((m,n) => m & n);
    const possible = masks.reduce((m,n) => m | n);
    for (let e = 0; e < g.edges; e++) {
      if (state.edge[e] || out.has(e)) continue;
      const pair = bit[g.edgeA[e]] | bit[g.edgeB[e]];
      if (!(pair & required)) continue;
      // Both endpoints may be outside this region. Never wall them off.
      if ((pair & required) !== pair && (pair & possible) === pair) continue;
      out.set(e, {edge:e, value:(pair & required) === pair ? JOIN : WALL,
        technique:'region-options', tier:3, outline:{anchor, count:masks.length}});
    }
  }
  return [...out.values()];
}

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

export interface SupportLimits {
  maxOptions?: number;
  visitsPerBase?: number;
  visitsPerRoot?: number;
  pairCheckCap?: number;
}

/** A deletion cites a complete blocking domain after all previous deletions.
 * Masks are hexadecimal so the witness can be serialized and replayed. */
export function candidateSupport(engine: Engine, state: State, end = Infinity, limits: SupportLimits = {}) {
  const g = engine.grid;
  const result = {
    marks: [] as Deduction[], contradiction: false, cutoff: false, checks: 0,
    blockers: [] as { anchor: number; mask: string; blocker: number }[],
    empty: undefined as number | undefined,
  };
  if (g.extraEdges?.length || engine.puzzle.cornerBridges?.length || (g as { cornerBridges?: unknown[] }).cornerBridges?.length) return result;
  const { maxOptions = 64, visitsPerBase = 800, visitsPerRoot = 18000, pairCheckCap = 50000 } = limits;
  const bits = Array.from({ length: g.cells }, (_, i) => 1n << BigInt(i));
  type Domain = { anchor: number; masks: Set<bigint>; neighbors: Set<Domain> };
  const index: Domain[][] = bits.map(() => []);
  const domains: Domain[] = [];
  const meter = { used: 0 };
  const bases = [...state.comps.values()].sort((a,b) => a.hi - a.cells.length - b.hi + b.cells.length || a.id - b.id);
  for (const c of bases) {
    if (!state.openEdges(c).length) continue;
    const visits = Math.min(visitsPerBase, visitsPerRoot - meter.used);
    if (visits <= 0 || maxOptions <= 0 || Date.now() >= end) { result.cutoff = true; break; }
    const list = completeRegions(state, engine.rules, c.id, end, maxOptions, visits, meter);
    if (!list) { result.cutoff = true; continue; }
    const d: Domain = { anchor: c.cells[0], masks: new Set(), neighbors: new Set() };
    if (!list.length) { result.contradiction = true; result.empty = d.anchor; return result; }
    const union = new Set<number>();
    for (const cells of list) {
      let mask = 0n;
      for (const i of cells) { mask |= bits[i]; union.add(i); }
      d.masks.add(mask);
    }
    for (const i of union) {
      for (const other of index[i]) { other.neighbors.add(d); d.neighbors.add(other); }
      index[i].push(d);
    }
    domains.push(d);
  }
  const queue = new Set(domains);
  scan: while (queue.size) {
    const b = queue.values().next().value!;
    queue.delete(b);
    if (Date.now() >= end) { result.cutoff = true; break; }
    for (const a of b.neighbors) {
      candidate: for (const x of a.masks) {
        for (const y of b.masks) {
          if (result.checks >= pairCheckCap) { result.cutoff = true; break scan; }
          result.checks++;
          if (x === y || !(x & y)) continue candidate;
        }
        a.masks.delete(x);
        result.blockers.push({ anchor: a.anchor, mask: x.toString(16), blocker: b.anchor });
        if (!a.masks.size) { result.contradiction = true; result.empty = a.anchor; return result; }
        queue.add(a);
      }
    }
  }
  const seen = new Uint8Array(g.edges);
  for (const { anchor, masks } of domains) {
    let required = -1n, possible = 0n;
    for (const mask of masks) { required &= mask; possible |= mask; }
    for (let edge = 0; edge < g.edges; edge++) {
      if (state.edge[edge] || seen[edge]) continue;
      const pair = bits[g.edgeA[edge]] | bits[g.edgeB[edge]];
      if (!(required & pair) || (required & pair) !== (possible & pair)) continue;
      seen[edge] = 1;
      result.marks.push({ edge, value: (required & pair) === pair ? JOIN : WALL,
        tier: 3, technique: 'candidate-support', outline: { anchor, count: masks.size } });
    }
  }
  return result;
}

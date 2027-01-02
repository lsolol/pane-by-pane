import { conflictList, hookConflict } from './rule.ts';
import type { Rule, Deduction } from './rule.ts';
import type { CompassRule } from './foreign.ts';
import type { DifferenceRule } from './compare.ts';
import type { RoseRule } from './rose.ts';
import { JOIN, WALL, type Comp, type State } from '../state.ts';

/** Each Solitude symbol owns one region. Compare even disconnected
 * reservations against the same owner's compass and area budget. */
export function ownerQuotas(state: State, rules: Rule[], out: Deduction[]): boolean {
  const rose = rules.find(r => r.kind === 'solitude' || (r.kind === 'rose' && (r as RoseRule).k === 1)) as RoseRule | undefined;
  if (!rose) return true;
  const owners = [...state.comps.values()].filter(c => c.cells.some(x => rose.symbolOf[x] === 0));
  return runOwnerQuotas(state, rules, owners, 'owner-quota', out);
}

export function runOwnerQuotas(state: State, rules: readonly Rule[], owners: Comp[], technique: string, out: Deduction[]): boolean {
  const hooks = state.proofCap === 2 && !state.skipOwnerClosureOnce ? conflictList(rules) : undefined;
  const compass = rules.find(r => r.kind === 'compass') as CompassRule | undefined;
  const g = state.grid;
  if (!owners.length) return false;
  const difference = rules.find(r => r.kind === 'difference') as DifferenceRule | undefined;
  if (difference && !difference.restrictOwnerAreas(state, owners.length)) return false;
  const masks = Array<bigint>(g.cells).fill((1n << BigInt(owners.length)) - 1n);
  const bits = owners.map((o, i) => masks[o.id] = 1n << BigInt(i));
  const minArea = owners.map(c => Math.max(c.cells.length, c.lo));
  const maxArea = owners.map(c => c.hi);
  for (let pass = 0; pass < 5; pass++) {
    let changed = false;
    for (let i = 0; i < owners.length; i++) {
      const owner = owners[i], bit = bits[i];
      const fixed = state.compIds.filter(id => masks[id] === bit).map(id => state.compById[id]!);
      const cells = fixed.flatMap(c => c.cells);
      const max = Math.min(maxArea[i], ...fixed.map(c => c.hi));
      // Even a shortest path from the owner to a reserved square must
      // fit in the area budget. Ignore obstacles for a safe lower bound.
      const anchor = owner.cells[0];
      const x = anchor % g.w, y = Math.floor(anchor / g.w);
      const useManhattan = !g.extraEdges?.length && max < g.w + g.h;
      const tooFar = (c: number) => Math.abs(c % g.w - x) + Math.abs(Math.floor(c / g.w) - y) >= max;
      if (useManhattan && cells.some(tooFar)) return false;
      minArea[i] = Math.max(minArea[i], cells.length, ...fixed.map(c => c.lo));
      if (cells.length > max || compass?.overQuota(cells, g.w)) return false;
      const seen = new Uint8Array(g.cells);
      const queue = [owner.id];
      seen[owner.id] = 1;
      for (const id of queue) for (const c of state.compById[id]!.cells) {
        for (let j = 0; j < g.adj[c].length; j++) {
          if (state.edge[g.adjEdge[c][j]]) continue;
          const other = state.comp(g.adj[c][j]);
          if (seen[other.id] || !(masks[other.id] & bit)) continue;
          seen[other.id] = 2;
          if (masks[other.id] !== bit && (cells.length + other.cells.length > Math.min(max, other.hi) ||
            (useManhattan && other.cells.some(tooFar)) ||
            fixed.some(m => state.mergeConflict(m, other) || hooks && hookConflict(state, m, other, hooks)) || compass?.overQuota(cells, g.w, other.cells))) continue;
          seen[other.id] = 1;
          queue.push(other.id);
        }
      }
      for (const id of state.compIds) if ((masks[id] & bit) && seen[id] !== 1) {
        masks[id] &= ~bit;
        if (!masks[id]) return false;
        changed = true;
      }
      maxArea[i] = Math.min(max, queue.reduce((sum,id)=>sum+state.compById[id]!.cells.length,0));
    }
    // Every active square goes to exactly one owner, including the blanks.
    const spare = g.activeCount - minArea.reduce((a,b)=>a+b,0);
    const excess = maxArea.reduce((a,b)=>a+b,0) - g.activeCount;
    if (spare < 0 || excess < 0) return false;
    for (let i=0;i<owners.length;i++) {
      const hi = Math.min(maxArea[i],minArea[i]+spare);
      const lo = Math.max(minArea[i],maxArea[i]-excess);
      if (lo>hi || !state.narrow(owners[i],lo,hi)) return false;
      if (hi<maxArea[i]) changed=true;
      minArea[i]=lo;
      maxArea[i]=hi;
    }
    if (!changed) break;
  }
  for (let e = 0; e < g.edges; e++) {
    if (state.edge[e]) continue;
    const a = masks[state.compOf[g.edgeA[e]]], b = masks[state.compOf[g.edgeB[e]]];
    if (!(a & b)) out.push({ edge: e, value: WALL, technique, tier: 3 });
    else if (a === b && !(a & (a - 1n))) out.push({ edge: e, value: JOIN, technique, tier: 3 });
  }
  return true;
}

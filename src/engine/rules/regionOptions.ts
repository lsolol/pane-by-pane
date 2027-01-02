import { conflictList, hookConflict } from './rule.ts';
import { JOIN, WALL, type State } from '../state.ts';
import type { Rule, Deduction } from './rule.ts';
import { regionKey } from '../shape.ts';
import type { CompassRule } from './foreign.ts';

interface RoScratch {
  inside: Int32Array;
  status: Int8Array;
  possible: Uint32Array;
  conflict: Int8Array;
}
const roScratchCache = new WeakMap<State['grid'], RoScratch>();
function roScratchFor(g: State['grid']): RoScratch {
  let s = roScratchCache.get(g);
  if (!s) {
    s = {
      inside: new Int32Array(g.cells),
      status: new Int8Array(g.cells),
      possible: new Uint32Array(g.cells),
      conflict: new Int8Array(g.cells),
    };
    roScratchCache.set(g, s);
  }
  return s;
}

/** Enumerate connected regions by including/excluding the next frontier
 * component. No partial list is ever used as a complete list of options. */
export function regionOptions(state: State, rules: Rule[], out: Deduction[], small: boolean, lists?: number[][][],
  catalog?: { ids: Set<number>; skipPlcCache?: true; meter?: { used: number }; maxOptions?: number; visits?: number; deadline: number; target?: number; allow?: (cell: number) => boolean; reject?: (cells: number[], inside: Int32Array) => boolean },
  deadline = catalog?.deadline): boolean {
  const g = state.grid;
  const adj = g.adj, adjEdge = g.adjEdge, edge = state.edge, compOf = state.compOf, compById = state.compById;
  const hooks = rules.filter(r => r.placementConflict);
  const hookLen = hooks.length;
  const compass = rules.find(r => r.kind === 'compass') as CompassRule | undefined;
  const conflicts = conflictList(rules);
  const sc = roScratchFor(g);
  const inside = sc.inside;
  const status = sc.status;
  inside.fill(0);
  status.fill(0);
  const cells: number[] = [];
  const frontier: number[] = [];
  const possible = sc.possible;
  let total = catalog ? 900000 : lists ? 60000 : small ? 400 : 18000;
  const skipPlcCache = catalog?.skipPlcCache ?? !!catalog;
  let anyAreaMask = false, anyShape = false;
  const ordered = [];
  for (let i = 0; i < state.compIds.length; i++) {
    const base = compById[state.compIds[i]]!;
    if (base.areaMask !== undefined) anyAreaMask = true;
    if (base.shapes || base.notShapes.size) anyShape = true;
    if (catalog && !catalog.ids.has(base.id)) continue;
    if (!lists && (base.shapes || base.hi > 64 ||
      (small && base.hi > 5) || (base.hi > 8 && base.lo <= 1 && base.cells.length < 2))) continue;
    let exits = 0;
    const bCells = base.cells;
    for (let j = 0; j < bCells.length; j++) {
      const es = adjEdge[bCells[j]];
      for (let k = 0; k < es.length; k++) if (!edge[es[k]]) exits++;
    }
    if (!exits && !catalog) continue;
    ordered.push({ base, slack: base.hi - bCells.length, fixed: base.lo === base.hi, exits });
  }
  const hasCellConstraints = anyAreaMask || anyShape;
  const catalogAllow = catalog?.allow;
  const catalogReject = catalog?.reject;
  const catalogMaxOptions = catalog?.maxOptions;
  ordered.sort((a, b) => a.slack - b.slack || Number(b.fixed) - Number(a.fixed) || a.exits - b.exits);
  for (const { base, exits } of ordered) {
    if (deadline !== undefined && Date.now() >= deadline) return !lists;
    if (!exits) {
      lists!.push([base.cells.slice()]);
      continue;
    }
    if (!skipPlcCache && lists && base.plc && base.plc.length <= 64) {
      lists.push(base.plc.map(p => [...p.cells]));
      continue;
    }
    const options: number[][] = [];
    const limit = catalogMaxOptions ?? (catalog ? 25000 : 64);
    let budget = Math.min(total, catalog?.visits ?? Infinity, catalog?.target ? total : catalog ? 300000 : lists ? 2500 : small ? 48 : 800);
    const start = budget;
    let count = 0, min = Infinity, max = 0;
    possible.fill(0);
    // State is unchanged during one base enumeration. Different frontier
    // paths test the same ordered pair, independently of the partial list.
    const conflict = sc.conflict.fill(0);
    const baseId = base.id;
    const visit = (id: number, index: number, lo: number, hi: number): void => {
      if (--budget < 0) return;
      if (deadline !== undefined && (budget & 2047) === 0 && Date.now() >= deadline) { budget = -1; return; }
      const comp = compById[id]!;
      if (comp.lo > lo) lo = comp.lo;
      if (comp.hi < hi) hi = comp.hi;
      const cc = comp.cells, ccLen = cc.length, prevLen = cells.length;
      if (lo > hi || prevLen + ccLen > hi) return;
      if (id !== baseId) {
        let cf = conflict[id];
        if (!cf) {
          cf = (state.mergeConflict(base, comp) || hookConflict(state, base, comp, conflicts)) ? -1 : 1;
          conflict[id] = cf;
        }
        if (cf < 0) return;
        for (let k = 0; k < ccLen; k++) {
          const c = cc[k], nbs = adj[c], es = adjEdge[c];
          for (let j = 0; j < nbs.length; j++) {
            if (edge[es[j]] === WALL && inside[nbs[j]]) return;
          }
        }
      }
      if (catalogAllow) {
        for (let k = 0; k < ccLen; k++) if (!catalogAllow(cc[k])) return;
      }
      const len = frontier.length;
      const canGrow = prevLen + ccLen < hi;
      for (let k = 0; k < ccLen; k++) {
        const c = cc[k];
        cells.push(c);
        inside[c] = 1;
        if (canGrow) {
          const nbs = adj[c], es = adjEdge[c];
          for (let j = 0; j < nbs.length; j++) {
            if (edge[es[j]]) continue;
            const other = compOf[nbs[j]];
            if (status[other]) continue;
            status[other] = 1;
            frontier.push(other);
          }
        }
      }
      const curLen = cells.length;
      const excess = (catalogReject !== undefined && catalogReject(cells, inside)) || (compass !== undefined && compass.overQuota(cells, g.w));
      if (!excess && curLen >= lo) {
        let valid = true;
        for (let k = 0; k < hookLen; k++) {
          if (hooks[k].placementConflict!(state, base, cells, inside, 1)) { valid = false; break; }
        }
        if (valid && hasCellConstraints) {
          let key: string | undefined;
          const areaBit = anyAreaMask ? 1n << BigInt(curLen) : 0n;
          for (let k = 0; k < curLen; k++) {
            const m = compById[compOf[cells[k]]]!;
            if (m.areaMask !== undefined && !(m.areaMask & areaBit)) { valid = false; break; }
            if (m.shapes || m.notShapes.size) {
              key ??= regionKey(g.w, cells);
              if (m.notShapes.has(key) || (m.shapes && !m.shapes.has(key))) { valid = false; break; }
            }
          }
        }
        if (valid) {
          if (lists && count < limit) options.push(cells.slice());
          if (++count > limit && catalogMaxOptions) budget = -1;
          if (curLen < min) min = curLen;
          if (curLen > max) max = curLen;
          if (!lists) for (let k = 0; k < curLen; k++) possible[cells[k]]++;
        }
      }
      if (!excess && curLen < hi) {
        for (let i = index; i < frontier.length && budget >= 0; i++) {
          visit(frontier[i], i + 1, lo, hi);
        }
      }
      while (frontier.length > len) status[frontier.pop()!] = 0;
      for (let k = 0; k < ccLen; k++) inside[cc[k]] = 0;
      while (cells.length > prevLen) cells.pop();
    };
    status[base.id] = 1;
    visit(base.id, 0, catalog?.target ?? base.lo, catalog?.target ?? base.hi);
    status[base.id] = 0;
    total -= start - budget;
    if (catalog?.meter) catalog.meter.used += start - Math.max(0, budget);
    if (lists) {
      // Metered v4 catalogs expose a certified empty domain. Legacy
      // catalog callers retain their original undefined-on-empty contract.
      if (budget >= 0 && (count || catalog?.meter) && count <= limit) lists.push(options);
      else if (catalog) return false;
      if (total <= 0) break;
      continue;
    }
    if (budget >= 0) {
      if (!count || !state.narrow(base, min, max)) return false;
      for (let c = 0; c < g.cells; c++) if (possible[c] === count) {
        for (let j = 0; j < g.adj[c].length; j++) {
          const e = g.adjEdge[c][j];
          if (state.edge[e]) continue;
          const hits = possible[g.adj[c][j]];
          if (!hits || hits === count) out.push({
            edge: e, value: hits ? JOIN : WALL, technique: 'region-options', tier: 3,
            outline: { anchor: base.cells[0], count },
          });
        }
      }
    }
    if (total <= 0 || out.length) break;
  }
  return true;
}

/** Explicit catalogs bypass base.plc. Never expose a prefix on cutoff. */
export function completeRegions(state: State, rules: Rule[], id: number, deadline: number,
  maxOptions: number, visits: number, meter?: { used: number }): number[][] | undefined {
  const lists: number[][][] = [];
  if (!regionOptions(state, rules, [], false, lists, {
    ids: new Set([id]), skipPlcCache: true, deadline, maxOptions, visits, meter,
  }) || Date.now() >= deadline) return;
  return lists[0];
}

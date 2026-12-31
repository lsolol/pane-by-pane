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
  catalog?: { ids: Set<number>; skipPlcCache?: true; maxOptions?: number; visits?: number; deadline: number; target?: number; allow?: (cell: number) => boolean; reject?: (cells: number[], inside: Int32Array) => boolean },
  deadline = catalog?.deadline): boolean {
  const g = state.grid;
  const hooks = rules.filter(r => r.placementConflict);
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
  const ordered = [];
  for (const base of state.comps.values()) {
    if (catalog && !catalog.ids.has(base.id)) continue;
    if (!lists && (base.shapes || base.hi > 64 ||
      (small && base.hi > 5) || (base.hi > 8 && base.lo <= 1 && base.cells.length < 2))) continue;
    let exits = 0;
    for (const cell of base.cells) for (const edge of g.adjEdge[cell]) {
      if (!state.edge[edge]) exits++;
    }
    if (!exits && !catalog) continue;
    ordered.push({ base, slack: base.hi - base.cells.length, fixed: base.lo === base.hi, exits });
  }
  ordered.sort((a, b) => a.slack - b.slack || Number(b.fixed) - Number(a.fixed) || a.exits - b.exits);
  for (const { base, exits } of ordered) {
    if (deadline !== undefined && Date.now() >= deadline) return false;
    if (!exits) {
      lists!.push([base.cells.slice()]);
      continue;
    }
    if (!skipPlcCache && lists && base.plc && base.plc.length <= 64) {
      lists.push(base.plc.map(p => [...p.cells]));
      continue;
    }
    const options: number[][] = [];
    const limit = catalog?.maxOptions ?? (catalog ? 25000 : 64);
    let budget = Math.min(total, catalog?.visits ?? Infinity, catalog?.target ? total : catalog ? 300000 : lists ? 2500 : small ? 48 : 800);
    const start = budget;
    let count = 0, min = Infinity, max = 0;
    possible.fill(0);
    // State is unchanged during one base enumeration. Different frontier
    // paths test the same ordered pair, independently of the partial list.
    const conflict = sc.conflict.fill(0);
    const visit = (id: number, index: number, lo: number, hi: number): void => {
      if (--budget < 0) return;
      if (deadline !== undefined && (budget & 2047) === 0 && Date.now() >= deadline) { budget = -1; return; }
      const comp = state.compById[id]!;
      lo = Math.max(lo, comp.lo);
      hi = Math.min(hi, comp.hi);
      if (lo > hi || cells.length + comp.cells.length > hi) return;
      if (id !== base.id) {
        if (!conflict[id]) {
          const bad = state.mergeConflict(base, comp) || hookConflict(state, base, comp, conflicts);
          conflict[id] = bad ? -1 : 1;
        }
        if (conflict[id] < 0) return;
      }
      if (catalog?.allow && comp.cells.some(c => !catalog.allow!(c))) return;
      for (const c of comp.cells) {
        for (let j = 0; j < g.adj[c].length; j++) {
          if (state.edge[g.adjEdge[c][j]] === WALL && inside[g.adj[c][j]]) return;
        }
      }
      const len = frontier.length, previous = cells.length;
      const canGrow = cells.length + comp.cells.length < hi;
      for (const c of comp.cells) {
        cells.push(c);
        inside[c] = 1;
        if (!canGrow) continue;
        for (let j = 0; j < g.adj[c].length; j++) {
          if (state.edge[g.adjEdge[c][j]]) continue;
          const other = state.compOf[g.adj[c][j]];
          if (status[other]) continue;
          status[other] = 1;
          frontier.push(other);
        }
      }
      const excess = catalog?.reject?.(cells, inside) || compass?.overQuota(cells, g.w);
      if (!excess && cells.length >= lo) {
        let valid = true;
        for (let k = 0; k < hooks.length; k++) {
          if (hooks[k].placementConflict!(state, base, cells, inside, 1)) { valid = false; break; }
        }
        if (valid) {
          let key: string | undefined;
          for (const c of cells) {
            const m = state.comp(c);
            if (m.areaMask !== undefined && !(m.areaMask & (1n << BigInt(cells.length)))) { valid = false; break; }
            if (m.shapes || m.notShapes.size) {
              key ??= regionKey(g.w, cells);
              if (m.notShapes.has(key) || (m.shapes && !m.shapes.has(key))) { valid = false; break; }
            }
          }
        }
        if (valid) {
          if (lists && count < limit) options.push(cells.slice());
          if (++count > limit && catalog?.maxOptions) budget = -1;
          min = Math.min(min, cells.length);
          max = Math.max(max, cells.length);
          if (!lists) for (const c of cells) possible[c]++;
        }
      }
      if (!excess && cells.length < hi) for (let i = index; i < frontier.length && budget >= 0; i++) {
        visit(frontier[i], i + 1, lo, hi);
      }
      while (frontier.length > len) status[frontier.pop()!] = 0;
      for (const c of comp.cells) inside[c] = 0;
      cells.length = previous;
    };
    status[base.id] = 1;
    visit(base.id, 0, catalog?.target ?? base.lo, catalog?.target ?? base.hi);
    status[base.id] = 0;
    total -= start - budget;
    if (lists) {
      if (budget >= 0 && count && count <= limit) lists.push(options);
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
  maxOptions: number, visits: number): number[][] | undefined {
  const lists: number[][][] = [];
  if (!regionOptions(state, rules, [], false, lists, {
    ids: new Set([id]), skipPlcCache: true, deadline, maxOptions, visits,
  }) || Date.now() >= deadline) return;
  return lists[0];
}

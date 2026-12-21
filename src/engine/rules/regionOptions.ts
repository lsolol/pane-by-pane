import { JOIN, WALL, type State } from '../state.ts';
import type { Rule, Deduction } from './rule.ts';
import { regionKey } from '../shape.ts';
import type { CompassRule } from './foreign.ts';

/** Enumerate connected regions by including/excluding the next frontier
 * component. No partial list is ever used as a complete list of options. */
export function regionOptions(state: State, rules: Rule[], out: Deduction[], small: boolean, lists?: number[][][],
  catalog?: { ids: Set<number>; deadline: number; target?: number; allow?: (cell: number) => boolean; reject?: (cells: number[], inside: Int32Array) => boolean }): boolean {
  const g = state.grid;
  const hooks = rules.filter(r => r.placementConflict);
  const compass = rules.find(r => r.kind === 'compass') as CompassRule | undefined;
  const conflicts = rules.filter(r => r.mergeConflict);
  const inside = new Int32Array(g.cells);
  const status = new Int8Array(g.cells);
  const cells: number[] = [];
  const frontier: number[] = [];
  const possible = new Uint32Array(g.cells);
  let total = catalog ? 900000 : lists ? 60000 : small ? 400 : 18000;
  const ordered = [];
  for (const base of state.comps.values()) {
    if (catalog && !catalog.ids.has(base.id)) continue;
    if (!lists && (base.shapes || base.hi > 64 ||
      (small && base.hi > 5) || (base.hi > 8 && base.lo <= 1 && base.cells.length < 2))) continue;
    ordered.push({ base, slack: base.hi - base.cells.length, fixed: base.lo === base.hi, exits: state.openEdges(base).length });
  }
  ordered.sort((a, b) => a.slack - b.slack || Number(b.fixed) - Number(a.fixed) || a.exits - b.exits);
  for (const { base } of ordered) {
    if (catalog && Date.now() >= catalog.deadline) return false;
    if (catalog && state.isClosed(base)) lists!.push([base.cells.slice()]);
    if (state.isClosed(base)) continue;
    if (lists && base.plc && base.plc.length <= 64) {
      lists.push(base.plc.map(p => [...p.cells]));
      continue;
    }
    const options: number[][] = [];
    const limit = catalog ? 25000 : 64;
    let budget = Math.min(total, catalog?.target ? total : catalog ? 300000 : lists ? 2500 : small ? 48 : 800);
    const start = budget;
    let count = 0, min = Infinity, max = 0;
    possible.fill(0);
    const visit = (id: number, index: number, lo: number, hi: number): void => {
      if (--budget < 0) return;
      if (catalog && (budget & 2047) === 0 && Date.now() >= catalog.deadline) { budget = -1; return; }
      const comp = state.compById[id]!;
      lo = Math.max(lo, comp.lo);
      hi = Math.min(hi, comp.hi);
      if (lo > hi || cells.length + comp.cells.length > hi) return;
      if (id !== base.id && (state.mergeConflict(base, comp) ||
        conflicts.some(r => r.mergeConflict!(state, base, comp)))) return;
      if (catalog?.allow && comp.cells.some(c => !catalog.allow!(c))) return;
      for (const c of comp.cells) {
        for (let j = 0; j < g.adj[c].length; j++) {
          if (state.edge[g.adjEdge[c][j]] === WALL && inside[g.adj[c][j]]) return;
        }
      }
      const len = frontier.length;
      for (const c of comp.cells) {
        cells.push(c);
        inside[c] = 1;
        for (let j = 0; j < g.adj[c].length; j++) {
          if (state.edge[g.adjEdge[c][j]]) continue;
          const other = state.compOf[g.adj[c][j]];
          if (status[other]) continue;
          status[other] = 1;
          frontier.push(other);
        }
      }
      const excess = catalog?.reject?.(cells, inside) || compass?.overQuota(cells, g.w);
      if (!excess && cells.length >= lo && !hooks.some(r => r.placementConflict!(state, base, cells, inside, 1))) {
        let valid = true;
        let key: string | undefined;
        for (const c of cells) {
          const m = state.comp(c);
          if (m.areaMask !== undefined && !(m.areaMask & (1n << BigInt(cells.length)))) { valid = false; break; }
          if (m.shapes || m.notShapes.size) {
            key ??= regionKey(g.w, cells);
            if (m.notShapes.has(key) || (m.shapes && !m.shapes.has(key))) { valid = false; break; }
          }
        }
        if (valid) {
          if (lists && count < limit) options.push(cells.slice());
          count++;
          min = Math.min(min, cells.length);
          max = Math.max(max, cells.length);
          for (const c of cells) possible[c]++;
        }
      }
      if (!excess && cells.length < hi) for (let i = index; i < frontier.length && budget >= 0; i++) {
        visit(frontier[i], i + 1, lo, hi);
      }
      while (frontier.length > len) status[frontier.pop()!] = 0;
      for (const c of comp.cells) inside[c] = 0;
      cells.length -= comp.cells.length;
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

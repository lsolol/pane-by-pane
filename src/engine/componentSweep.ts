import type { Deduction } from './rules/rule.ts';
import { vertexEdges } from './grid.ts';
import type { Clue } from './types.ts';
import { JOIN, WALL, type State } from './state.ts';

interface Cut {
  labels: number[];
  // One entry per live block: either a Rose mask or target area
  // in the high byte and current area in the low byte.
  facts: number[];
  apart: number[];
  joins: bigint;
  walls: bigint;
}

/** Sweep joined components instead of individual squares. Unfinished
 * pieces need no region names. Track their clues and separating walls.
 * Other clues are relaxed, so only unanimous marks may be used. */
export function componentSweep(state: State, clues: Clue[], deadline = Infinity, reverseDiagonal = false): Deduction[] {
  const g = state.grid;
  const rose = clues.find((c) => c.type === 'rose');
  const loops = clues.some((c) => c.type === 'loopy');
  const brick = clues.some((c) => c.type === 'bricky');
  if ((rose?.symbolCount ?? 0) > 15 || state.compIds.length > 100) return [];
  const range = clues.find((c) => c.type === 'range');
  const small = range?.min ?? 0;
  const binary = !rose && small > 0 && range?.max === small + 1 && clues.some((c) => c.type === 'sizeSeparation');
  if (!rose && (g.activeCount >= 255 || (binary && small >= 255))) return [];
  const full = (1 << (rose?.symbolCount ?? 0)) - 1;
  const symbols = new Int32Array(g.cells);
  for (const { cell, symbol } of rose?.symbols ?? []) symbols[state.compOf[cell]] |= 1 << symbol;
  const cap = new Int32Array(g.cells);
  let largest = 0;
  if (!rose)
    for (const c of clues)
      if (c.type === 'areaNumber') {
        cap[state.compOf[c.cell]] = c.value;
        largest = Math.max(largest, c.value);
      }
  if (binary) largest = small + 1;
  // A diagonal cut across a perforated Rose board can retire whole
  // corners before the sweep reaches the dense middle.
  const diagonal = rose && brick && g.activeCount < g.cells;
  const rank = (c: number) => {
    const x = c % g.w, y = Math.floor(c / g.w);
    if (reverseDiagonal) return -(x + y) * g.w - x;
    if (diagonal) return (x - y) * g.w + x;
    return binary ? x * g.h + y : c;
  };
  const start = (id: number) => Math.min(...state.compById[id]!.cells.map(rank));
  const order = state.compIds.slice().sort((a, b) => start(a) - start(b));
  const pos = new Int32Array(g.cells);
  order.forEach((id, i) => (pos[id] = i));
  const last = pos.slice();
  // Several grid edges may touch the same two components. Those
  // edges must all agree, so each neighbor costs just one decision.
  const back = order.map(() => new Map<number, bigint>());
  let fixed = 0n;
  for (let e = 0; e < g.edges; e++) {
    let a = state.compOf[g.edgeA[e]],
      b = state.compOf[g.edgeB[e]];
    if (a === b) continue;
    if (pos[a] > pos[b]) [a, b] = [b, a];
    last[a] = Math.max(last[a], pos[b]);
    const bit = 1n << BigInt(e),
      links = back[pos[b]];
    links.set(a, (links.get(a) ?? 0n) | bit);
    if (state.edge[e] === WALL) fixed |= bit;
  }
  const checks = order.map(() => [] as number[][][]);
  // Retain all endpoints until the last piece of a vertex arrives.
  // Then its incident borders are known, including around holes.
  if (loops || brick || binary)
    for (let y = 0; y <= g.h; y++)
      for (let x = 0; x <= g.w; x++) {
        const es = vertexEdges(g, x, y);
        if (!es.length || (!loops && es.length < 4 && !(brick && es.length === 2))) continue;
        const ends = es.map((e) => [state.compOf[g.edgeA[e]], state.compOf[g.edgeB[e]]]);
        const at = Math.max(...ends.flat().map((c) => pos[c]));
        for (const c of ends.flat()) last[c] = Math.max(last[c], at);
        checks[at].push(ends);
      }
  let live: number[] = [];
  const widths: number[] = [];
  let layer = new Map<string, Cut>([['', { labels: [], facts: [], apart: [], joins: 0n, walls: 0n }]]);
  let work = 0;
  for (const [i, id] of order.entries()) {
    const links = [...back[i]].map(([a, mask]) => ({ index: live.indexOf(a), mask }));
    if (links.length > 6 || live.length > 14) return [];
    const extended = [...live, id];
    const tests = checks[i].map((es) => es.map((pair) => pair.map((c) => extended.indexOf(c))));
    const keep = extended.map((_, j) => j).filter((j) => last[extended[j]] > i);
    const next = new Map<string, Cut>();
    for (const row of layer.values()) {
      if (next.size > 50000 || ((++work & 127) === 0 && Date.now() >= deadline)) return [];
      const n = row.facts.length;
      choices: for (let choice = 0; choice < (binary ? 2 : 1) << links.length; choice++) {
        let merged = 0,
          excluded = 0,
          held = symbols[id],
          joins = row.joins,
          walls = row.walls;
        let target = cap[id],
          count = state.compById[id]!.cells.length;
        if (binary) {
          const size = small + (choice >> links.length);
          if (target && target !== size) continue;
          target = size;
        }
        for (let j = 0; j < links.length; j++) {
          const { index, mask } = links[j],
            label = row.labels[index],
            bit = 1 << label;
          if (choice & (1 << j)) {
            if (mask & fixed) continue choices;
            joins |= mask;
            if (merged & bit) continue;
            if (rose && held & row.facts[label]) continue choices;
            if (!rose) {
              const other = row.facts[label] >> 8;
              if (target && other && target !== other) continue choices;
              target ||= other;
              count += row.facts[label] & 255;
            }
            merged |= bit;
            held |= row.facts[label];
            excluded |= row.apart[label];
          } else {
            if (binary && row.facts[label] >> 8 === target) continue choices;
            walls |= mask;
            excluded |= bit;
          }
        }
        if (merged & excluded) continue;
        if (!rose) {
          if (target && count > target) continue;
          // Larger unnumbered blocks can no longer meet any number.
          held = (target << 8) | Math.min(count, largest + 1);
        }
        for (const es of tests) {
          let borders = 0;
          for (const [a, b] of es) {
            const u = row.labels[a] ?? n,
              v = row.labels[b] ?? n;
            if ((merged & (1 << u) ? n : u) !== (merged & (1 << v) ? n : v)) borders++;
          }
          if (
            ((loops || (binary && es.length === 4)) && borders % 2) ||
            (brick && borders === es.length && (es.length === 2 || es.length === 4))
          )
            continue choices;
        }
        // Renumber blocks by their first appearance on the new cut.
        const ids: number[] = [],
          labels: number[] = [];
        let present = merged;
        for (const j of keep) {
          const old = j === live.length ? n : row.labels[j];
          const block = merged & (1 << old) ? n : old;
          present |= 1 << block;
          let label = ids.indexOf(block);
          if (label < 0) label = ids.push(block) - 1;
          labels.push(label);
        }
        // Once a block vanishes from the cut it can never grow again.
        for (let j = 0; j <= n; j++)
          if (!(present & (1 << j))) {
            const v = j === n ? held : row.facts[j];
            if (rose ? v !== full : v >> 8 && v >> 8 !== (v & 255)) continue choices;
          }
        const bag = ids.map((j) => (j === n ? held : row.facts[j]));
        const apart = ids.map((a) => {
          let mask = 0;
          for (let j = 0; j < ids.length; j++) {
            const b = ids[j];
            if (a === b) continue;
            if (a === n ? excluded & (1 << b) : b === n ? excluded & (1 << a) : row.apart[a] & (1 << b)) mask |= 1 << j;
          }
          return mask;
        });
        // Equal profiles admit identical continuations. Keep only
        // edges common to every history reaching the profile.
        const key = String.fromCharCode(...labels, ...bag, ...apart);
        const old = next.get(key);
        if (old) {
          old.joins &= joins;
          old.walls &= walls;
        } else next.set(key, { labels, facts: bag, apart, joins, walls });
      }
    }
    if (!next.size) return [];
    widths.push(next.size);
    layer = next;
    live = keep.map((j) => extended[j]);
  }
  const result = layer.get('');
  if (!result || Date.now() >= deadline) return [];
  const out: Deduction[] = [];
  for (let e = 0; e < g.edges; e++) {
    const bit = 1n << BigInt(e);
    if (!state.edge[e] && (result.joins | result.walls) & bit)
      out.push({ edge: e, value: result.joins & bit ? JOIN : WALL, technique: 'strip-support', tier: 6, table: { start: state.compById[order[0]]!.cells[0], widths } });
  }
  return out;
}

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boundaryTable } from '../src/engine/boundaryTable.ts';
import { createEngine, initialState, propagate, verify } from '../src/engine/engine.ts';
import { edgeBetween } from '../src/engine/grid.ts';
import { BalanceRule, ReplicasRule } from '../src/engine/rules/dlc.ts';
import { conflictList, hookConflict, type Deduction } from '../src/engine/rules/rule.ts';
import { JOIN, State, WALL } from '../src/engine/state.ts';
import type { Puzzle } from '../src/engine/types.ts';

test('Wall index distinguishes sibling trials and a later component merge', () => {
  const g = createEngine({ width: 3, height: 2, clues: [] }).grid;
  const root = new State(g), a = root.clone(), b = root.clone();
  assert(a.setEdge(edgeBetween(g, 0, 1), WALL));
  assert(b.setEdge(edgeBetween(g, 1, 2), WALL));
  for (const s of [a, b, a]) {
    s.indexWalls();
    assert.equal(s.wallBetween(s.comp(0), s.comp(1)), s === a);
    assert.equal(s.wallBetween(s.comp(2), s.comp(1)), s === b);
  }
  assert(a.setEdge(edgeBetween(g, 0, 3), JOIN));
  assert(a.wallBetween(a.comp(3), a.comp(1)));
  assert(!root.wallBetween(root.comp(0), root.comp(1)));
});

for (const lean of ['equal', 'etched', 'pristine'] as const) {
  test('Balance cache observes the slack of a ' + lean + ' merge', () => {
    const g = createEngine({ width: 3, height: 2, clues: [] }).grid;
    const state = new State(g);
    const mask = new Uint8Array(g.cells).fill(lean === 'etched' ? 0 : 1);
    const rules = conflictList([new BalanceRule([{ type: 'balance', cell: 0, lean }], mask)]);
    const conflict = (s: State) => hookConflict(s, s.comp(0), s.comp(1), rules);
    const n = lean === 'equal' ? 4 : 5;
    assert(state.narrow(state.comp(0), 1, n));
    assert(!conflict(state));
    const child = state.clone();
    assert(child.narrow(child.comp(1), 1, n - 1));
    assert(conflict(child));
    assert(!conflict(state));
  });
}

test('Replicas never promotes a truncated inventory or aliases a mutable placement', () => {
  const p: Puzzle = { width: 4, height: 3, clues: [
    { type: 'replicas', cell: 0, symbol: 0 }, { type: 'replicas', cell: 11, symbol: 0 },
  ] };
  const e = createEngine(p), r = e.rules.find(rule => rule instanceof ReplicasRule);
  const s = new State(e.grid), out: Deduction[] = [];
  assert(r && r.retryTranslations(s, out, 0));
  assert.deepEqual(out, []);
  assert(s.setEdge(edgeBetween(e.grid, 10, 11), JOIN));
  for (const edge of s.openEdges(s.comp(11))) assert(s.setEdge(edge, WALL));
  const cells = [0, 1], inside = new Int32Array(e.grid.cells);
  for (const b of [1, 4, 1]) {
    cells[1] = b;
    inside.fill(0);
    inside[0] = inside[b] = 1;
    assert.equal(r.placementConflict(s, s.comp(0), cells, inside, 1), b === 4);
  }
});

const packs: Puzzle[] = [
  { width: 3, height: 2, etched: [0, 5], clues: [
    { type: 'balance', cell: 2, lean: 'pristine' }, { type: 'anchor', cell: 0, side: 'down' },
    { type: 'crossbridge', x: 1, y: 1, pair: 'main' },
  ] },
  { width: 3, height: 3, etched: [0, 1, 4, 5], clues: [
    { type: 'sectioned', count: 2 }, { type: 'range', max: 5 },
  ] },
  { width: 3, height: 3, clues: [
    { type: 'anchor', cell: 0, side: 'right' }, { type: 'anchor', cell: 8, side: 'left' },
    { type: 'range', max: 4 },
  ] },
  { width: 3, height: 3, clues: [0, 2, 6, 8].map((cell, symbol) => ({ type: 'replicas', cell, symbol })) },
  { width: 3, height: 2, etched: [0, 1, 5], clues: [
    { type: 'rose', symbolCount: 1, symbols: [{ cell: 1, symbol: 0 }, { cell: 5, symbol: 0 }] },
    { type: 'balance', cell: 0, lean: 'equal' },
  ] },
];

for (const p of packs) test('All viable edge patterns survive ' + p.clues.map(c => c.type).join(' + '), () => {
  const e = createEngine(p), g = e.grid;
  const valid: Uint8Array[] = [];
  // Enumerate all complete edge assignments without any deduction or solver heuristic.
  for (let mask = 0; mask < 1 << g.edges; mask++) {
    const s = new State(g);
    let ok = true;
    for (let j = 0; j < g.edges; j++) if (!s.setEdge(j, mask & (1 << j) ? JOIN : WALL)) { ok = false; break; }
    if (ok && verify(e, s.labels())) valid.push(s.edge);
  }
  assert(valid.length > 0);
  const root = initialState(e, { propagate: false });
  assert(root);
  for (const choice of [0, JOIN, WALL] as const) {
    const s = root.clone(), pivot = s.edge.indexOf(0);
    if (choice && (pivot < 0 || !s.setEdge(pivot, choice))) continue;
    const survivors = valid.filter(edges => s.edge.every((v, i) => !v || v === edges[i]));
    if (!survivors.length) continue;
    const before = s.edge.slice();
    assert.deepEqual(boundaryTable(e, s, 0), []);
    for (const { edge, value } of boundaryTable(e, s, Infinity)) {
      assert(!before[edge]);
      assert(survivors.every(edges => edges[edge] === value));
    }
    assert.deepEqual(s.edge, before);
    assert(propagate(e, s));
    for (const edges of survivors) assert(s.edge.every((v, i) => !v || edges[i] === v));
  }
});

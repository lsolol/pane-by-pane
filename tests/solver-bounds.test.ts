import { DifferenceRule } from '../src/engine/rules/compare.ts';
import { createEngine, initialState, verify } from '../src/engine/engine.ts';
import { coverSupport } from '../src/engine/cover.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeGrid, edgeBetween } from '../src/engine/grid.ts';
import { CompassRule } from '../src/engine/rules/foreign.ts';
import { MatchRule } from '../src/engine/rules/shapes.ts';
import { State, JOIN, WALL } from '../src/engine/state.ts';
import type { CompassClue } from '../src/engine/types.ts';

function compass(cell: number, right: number, down = -1): CompassClue {
  return { type: 'compass', cell, up: -1, left: -1, right, down };
}

test('Compass counts the first orthogonal step and caps the unmeasured column', () => {
  const state = new State(makeGrid(5, 3));
  const rule = new CompassRule([compass(0, 2, 2)]);
  assert.ok(rule.init(state, []));
  assert.equal(state.comp(0).lo, 4);
  assert.equal(state.comp(0).hi, 5);
  const other = new State(makeGrid(5, 3, [5]));
  assert.ok(new CompassRule([compass(0, 2)]).init(other, []));
  assert.equal(other.comp(0).hi, 4);
});

test('Compass sharing needs one cell per crossed column or row', () => {
  for (const vertical of [false, true]) {
    const state = new State(makeGrid(5, 5));
    const far = vertical ? 15 : 3;
    const clue = (cell: number, n: number) => vertical ? compass(cell, -1, n) : compass(cell, n);
    for (const n of [3, 4]) {
      const rule = new CompassRule([clue(0, n), clue(far, 1)]);
      assert.equal(rule.mergeConflict(state, state.comp(0), state.comp(far)), n === 3);
    }
  }
});

test('Match bounds copy size from three pairwise separated components', () => {
  const grid = makeGrid(2, 3);
  const state = new State(grid);
  assert.ok(state.setEdge(edgeBetween(grid, 0, 1), JOIN));
  for (const [a, b] of [[0, 2], [1, 3], [2, 3]])
    assert.ok(state.setEdge(edgeBetween(grid, a, b), WALL));
  const rule = new MatchRule();
  assert.ok(rule.propagate(state));
  assert.equal(rule.currentExactSize(), 2);
});


test('Difference uses one shared area triple and preserves repeated sizes', () => {
  const grid = makeGrid(7, 5);
  const marker = (a: number, value: number) => ({
    type: 'difference' as const, edge: { a, b: a + 1 }, value,
  });
  const state = new State(grid);
  const rule = new DifferenceRule([marker(0, 1), marker(7, 5), marker(14, 6)], grid);
  assert.ok(rule.restrictOwnerAreas(state, 3));
  const sizes = (...ns: number[]) => ns.reduce((m, n) => m | (1n << BigInt(n)), 0n);
  assert.equal(state.comp(2).areaMask, sizes(8, 13, 14));
  assert.equal(state.comp(0).areaMask, sizes(13, 14));
  assert.equal(state.comp(7).areaMask, sizes(8, 13));
  const repeated = new State(grid);
  assert.ok(new DifferenceRule([marker(0, 0), marker(7, 2)], grid).restrictOwnerAreas(repeated, 3));
  assert.equal(repeated.comp(0).areaMask, sizes(11));
});

test('tight wall pairs leave both possible majority outlines intact', () => {
  const engine = createEngine({ width: 3, height: 2, clues: [{ type: 'areaNumber', cell: 0, value: 4 }],
    walls: [{ a: 1, b: 4 }, { a: 2, b: 5 }] });
  const state = initialState(engine, { propagate: false })!;
  const marks = coverSupport(engine, state, Infinity);
  const grid = engine.grid;
  assert.ok(marks.some(d => d.edge === edgeBetween(grid, 0, 3) && d.value === JOIN));
  for (const labels of [[0,0,0,0,1,1], [0,1,1,0,0,0]]) {
    assert.ok(verify(engine, Int32Array.from(labels)));
    for (const d of marks)
      assert.equal(d.value, labels[grid.edgeA[d.edge]] === labels[grid.edgeB[d.edge]] ? JOIN : WALL);
  }
});

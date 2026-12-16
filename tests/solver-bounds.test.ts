import { DifferenceRule } from '../src/engine/rules/compare.ts';
import { createEngine, initialState, verify } from '../src/engine/engine.ts';
import { coverSupport } from '../src/engine/cover.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeGrid, edgeBetween, neighbourInDirection } from '../src/engine/grid.ts';
import { SizeSeparationRule } from '../src/engine/rules/size.ts';
import { ownerQuotas } from '../src/engine/rules/owners.ts';
import type { Deduction } from '../src/engine/rules/rule.ts';
import { CompassRule } from '../src/engine/rules/foreign.ts';
import { MatchRule } from '../src/engine/rules/shapes.ts';
import { State, JOIN, WALL } from '../src/engine/state.ts';
import type { CompassClue, Puzzle } from '../src/engine/types.ts';

test('owner distance counts the starting cell and permits the last reachable cell', () => {
  const engine = createEngine({ width: 6, height: 1, clues: [
    { type: 'solitude' },
    { type: 'areaNumber', cell: 0, value: 2 },
    { type: 'areaNumber', cell: 5, value: 4 },
  ] });
  const state = initialState(engine, { propagate: false })!;
  const marks: Deduction[] = [];
  assert.ok(ownerQuotas(state, engine.rules, marks));
  for (let a = 0; a < 5; a++) {
    const edge = edgeBetween(engine.grid, a, a + 1);
    assert.equal(marks.find(d => d.edge === edge)?.value, a === 1 ? WALL : JOIN);
  }
});

test('Size Separation excludes an interior area without losing either bound', () => {
  const state = new State(makeGrid(4, 2));
  assert.ok(state.setEdge(edgeBetween(state.grid, 1, 2), WALL));
  assert.ok(state.narrow(state.comp(1), 3, 3));
  assert.ok(state.narrow(state.comp(2), 2, 4));
  assert.ok(new SizeSeparationRule().propagate(state, []));
  assert.equal(state.comp(2).areaMask, (1n << 2n) | (1n << 4n));
  assert.equal(state.restrictAreas(state.comp(2), 1n << 3n), false);
});

test('Gemini mappings and rotating fences preserve all congruent 4x3 splits', () => {
  const grid = makeGrid(4, 3);
  let tested = 0;
  for (let mask = 2; mask < 1 << grid.cells; mask += 2) {
    const labels = Int32Array.from(grid.active, (_, i) => (mask >> i) & 1);
    if (labels.reduce((sum, v) => sum + v, 0) !== 6) continue;
    const edge = grid.edgeA.findIndex((a, e) => labels[a] !== labels[grid.edgeB[e]]);
    const puzzle: Puzzle = { width: 4, height: 3, clues: [
      { type: 'range', min: 6, max: 6 },
      { type: 'gemini', edge: { a: grid.edgeA[edge], b: grid.edgeB[edge] } },
    ] };
    if (!verify(createEngine(puzzle), labels)) continue;
    for (const cell of [5, 6, 0]) {
      let sides = 0;
      for (let d = 0; d < 4; d++)
        if (labels[neighbourInDirection(grid, cell, d)] !== labels[cell]) sides |= 1 << d;
      puzzle.clues.push({ type: 'fenceShape', cell, sides });
      const engine = createEngine(puzzle);
      assert.ok(verify(engine, labels));
      const state = initialState(engine);
      assert.ok(state);
      for (const [e, v] of state.edge.entries()) if (v)
        assert.equal(v, labels[grid.edgeA[e]] === labels[grid.edgeB[e]] ? JOIN : WALL);
      tested++;
    }
  }
  assert.ok(tested > 10);
});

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

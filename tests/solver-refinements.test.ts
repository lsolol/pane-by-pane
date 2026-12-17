import { rosePathSupport } from '../src/engine/roseFlow.ts';
import { pairedOutlines } from '../src/engine/rules/pairedOutlines.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createEngine, initialState, propagate, verify } from '../src/engine/engine.ts';
import { edgeBetween } from '../src/engine/grid.ts';
import { allDeductions, solveLogically } from '../src/engine/logical.ts';
import fs from 'node:fs';
import { featureSupport, reserveShapes, twinSupport } from '../src/engine/rules/shapeSupport.ts';
import type { Deduction } from '../src/engine/rules/rule.ts';
import { allPolyominoes, shapeFromName } from '../src/engine/shape.ts';
import { JOIN, WALL, State } from '../src/engine/state.ts';
import type { Clue, Puzzle } from '../src/engine/types.ts';
import { buildWalkthrough } from '../src/engine/walkthrough.ts';
import { componentSweep } from '../src/engine/componentSweep.ts';
import { matchPairSupport } from '../src/engine/rules/matchTemplate.ts';

const diff = (a: number, b: number, value: number): Clue => ({ type: 'difference', edge: { a, b }, value });

test('paired Match features preserve straight and rotated copies with partial joins', () => {
  for (const k of [3, 4, 5]) {
    const engine = createEngine({ width: 4, height: k, clues: [{ type: 'match' }] });
    const labels = Int32Array.from({ length: 4 * k }, (_, i) =>
      k === 4 ? 2 * Math.floor(i / 8) + [0, 0, 0, 1, 0, 1, 1, 1][i % 8] : Math.floor(i / 4));
    assert.ok(verify(engine, labels));
    const g = engine.grid;
    const state = new State(g);
    for (let e = 0; e < g.edges; e++) {
      const a = g.edgeA[e], b = g.edgeB[e];
      if (labels[a] !== labels[b]) assert.ok(state.setEdge(e, WALL));
      else if (k === 4 ? a % 4 === 1 || b - a === 4 : a % 2 === 0) assert.ok(state.setEdge(e, JOIN));
    }
    assert.equal(state.compIds.length, 2 * k);
    assert.ok(matchPairSupport(state, 4));
    assert.ok(matchPairSupport(state, 4, 0));
  }
});

test('Hall triples and quadruples reserve shapes only for provably separate regions', () => {
  for (const n of [3, 4]) {
    const keys = allPolyominoes(4);
    const state = new State(createEngine({ width: 5, height: 4, clues: [] }).grid);
    for (let i = 0; i < n; i++) state.restrictShapes(state.comp(i), [keys[i], keys[(i + 1) % n]]);
    const branch = state.clone();
    assert.ok(reserveShapes(branch, () => true));
    assert.deepEqual([...branch.comp(n).notShapes].sort(), keys.slice(0, n).sort());
    assert.ok(reserveShapes(state, (a, b) => a.id > 1 || b.id > 1));
    assert.equal(state.comp(n).notShapes.size, 0);
  }
});

test('Mismatch cannot split a four-cell pocket into two distinct dominoes', () => {
  const eng = createEngine({ width: 4, height: 1, clues: [{ type: 'mismatch' }, { type: 'range', min: 2 }] });
  const s = initialState(eng, { propagate: false })!;
  const out: Deduction[] = [];
  assert.ok(eng.rules.find(r => r.kind === 'mismatch')!.refine!(s, out));
  assert.equal(out.filter(d => d.technique === 'mismatch-partition' && d.value === JOIN).length, 3);
  const ambiguous = solveLogically({ width: 5, height: 1, clues: [{ type: 'mismatch' }, { type: 'range', min: 2 }] });
  assert.equal(ambiguous.solved, false);
  assert.equal(ambiguous.broken, false);
});

test('Match uses symbol counts, rejects impossible counts, and respects pocket colors', () => {
  const match: Clue = { type: 'match' };
  const rose: Clue = { type: 'rose', symbolCount: 1, symbols: [{ cell: 0, symbol: 0 }, { cell: 2, symbol: 0 }] };
  const s = initialState(createEngine({ width: 4, height: 3, clues: [match, rose] }))!;
  assert.equal(s.comp(1).lo, 6);
  assert.equal(s.comp(1).hi, 6);
  assert.equal(initialState(createEngine({ width: 3, height: 3, clues: [match, rose] })), null);
  const solitude = initialState(createEngine({
    width: 4, height: 3, clues: [match, { type: 'solitude' },
      { type: 'compass', cell: 0, left: 0, right: -1, up: 0, down: -1 },
      { type: 'compass', cell: 2, left: -1, right: -1, up: 0, down: -1 }]
  }))!;
  assert.equal(solitude.comp(0).hi, 6);
  // Two 2x2 pockets are both balanced. Each needs one balanced tetromino.
  const eng = createEngine({ width: 4, height: 2, walls: [{ a: 1, b: 2 }, { a: 5, b: 6 }], clues: [match, { type: 'range', min: 4, max: 4 }] });
  const start = initialState(eng, { propagate: false })!;
  assert.ok(eng.rules.find(r => r.kind === 'match')!.propagate(start, []));
  assert.equal(start.comp(0).shapes!.has(shapeFromName('T4')), false);
  assert.ok(start.comp(0).shapes!.has(shapeFromName('O4')));
});

test('large congruent halves and finite shape coverage produce replayable direct steps', () => {
  const cases: [Puzzle, string][] = [
    [{
      width: 5, height: 4, holes: [3, 4], clues: [{ type: 'match' }, {
        type: 'rose', symbolCount: 1,
        symbols: [{ cell: 11, symbol: 0 }, { cell: 13, symbol: 0 }]
      }]
    }, 'match-twins'],
    [{
      width: 8, height: 8, holes: [0, 1, 6, 7, 8, 15, 19, 20, 48, 55, 56, 57, 58, 61, 62, 63], walls: [{ a: 10, b: 11 }, { a: 2, b: 10 }],
      clues: [{ type: 'match' }, { type: 'range', min: 4, max: 4 }]
    }, 'match-cover'],
    [{
      width: 6, height: 5, holes: [0, 5, 11, 12, 17, 18, 24, 25, 27, 29],
      clues: [{ type: 'mismatch' }, { type: 'range', min: 4, max: 4 }]
    }, 'mismatch-cover'],
  ];
  for (const [p, tech] of cases) {
    const r = solveLogically(p, { allowBifurcation: false, allowLookahead: false });
    assert.ok(r.solved && r.labels && verify(createEngine(p), r.labels));
    assert.ok(r.techniques[tech]);
    const trace = buildWalkthrough(p);
    assert.ok(trace.solved && !trace.usedSearchFallback && trace.steps.some(s => s.technique === tech && s.lessonId));
  }
  const empty: Deduction[] = [];
  assert.ok(twinSupport(new State(createEngine({ width: 2, height: 2, clues: [] }).grid), empty));
  assert.equal(empty.length, 0);
});

test('a six-cell run transfers to a second partial heptomino only when overlap is necessary', () => {
  const eng = createEngine({ width: 7, height: 3, clues: [{ type: 'match' }, { type: 'range', min: 7, max: 7 }] });
  const s = initialState(eng, { propagate: false })!;
  for (let i = 0; i < 5; i++) assert.ok(s.setEdge(edgeBetween(eng.grid, i, i + 1), JOIN));
  const out: Deduction[] = [];
  assert.ok(featureSupport(s, out, 7));
  assert.equal(out.length, 0);
  assert.ok(s.setEdge(edgeBetween(eng.grid, 14, 15), JOIN));
  assert.ok(featureSupport(s, out, 7));
  assert.ok(out.some(d => d.edge === edgeBetween(eng.grid, 15, 16) && d.value === JOIN));
});

test('non-contiguous area facts survive a merge and respect branch isolation', () => {
  const state = new State(createEngine({ width: 4, height: 3, clues: [] }).grid);
  assert.ok(state.restrictAreas(state.comp(0), 0b100100n)); // {2,5}
  const branch = state.clone();
  assert.ok(branch.restrictAreas(branch.comp(1), 0b101000n)); // {3,5}
  assert.ok(branch.setEdge(edgeBetween(state.grid, 0, 1), JOIN));
  assert.equal(branch.comp(0).areaMask, 1n << 5n);
  assert.equal(state.comp(0).areaMask, 0b100100n);
  assert.equal(state.comp(1).areaMask, undefined);
  assert.ok(state.restrictAreas(state.comp(1), 1n << 3n));
  assert.ok(state.mergeConflict(state.comp(0), state.comp(1)));
});

test('signed paths force separation, while inconsistent cycles are impossible', () => {
  const eng = createEngine({ width: 4, height: 4, clues: [diff(0, 1, 1), diff(1, 5, 1), diff(5, 4, 4)] });
  const s = initialState(eng, { propagate: false })!;
  const out: Deduction[] = [];
  const rule = eng.rules.find(r => r.kind === 'difference')!;
  assert.ok(rule.refine!(s, out));
  assert.ok(out.some(d => d.technique === 'difference-path' && d.edge === edgeBetween(eng.grid, 0, 4) && d.value === WALL));
  const impossible = createEngine({ width: 4, height: 4, clues: [...eng.puzzle.clues, diff(4, 0, 0)] });
  assert.equal(initialState(impossible), null);
});

test('Difference counts connected area support without discarding a flexible exit', () => {
  const eng = createEngine({ width: 3, height: 2, walls: [{ a: 4, b: 5 }], clues: [diff(0, 1, 0)] });
  const s = initialState(eng, { propagate: false })!;
  const rule = eng.rules.find(r => r.kind === 'difference')!;
  assert.ok(s.restrictAreas(s.comp(0), 0b1100n));
  assert.ok(s.restrictAreas(s.comp(4), 0b1010n));
  assert.ok(s.restrictAreas(s.comp(5), 0b1010n));
  const out: Deduction[] = [];
  assert.ok(rule.refine!(s, out));
  assert.ok(out.some(d => d.technique === 'difference-reach' && d.edge === edgeBetween(eng.grid, 0, 3) && d.value === JOIN));
  assert.ok(!out.some(d => d.edge === edgeBetween(eng.grid, 3, 4)));
  assert.ok(verify(eng, Int32Array.from([0, 1, 1, 0, 2, 3])));
  assert.ok(verify(eng, Int32Array.from([0, 1, 1, 0, 0, 1])));
});

test('Difference cache tracks clone ownership and joins that leave bounds unchanged', () => {
  const eng = createEngine({ width: 3, height: 2, clues: [diff(0, 1, 1), diff(3, 4, 0)] });
  const s = initialState(eng, { propagate: false })!;
  const rule = eng.rules.find(r => r.kind === 'difference')!;
  const other = s.clone();
  assert.equal(rule.mergeConflict!(s, s.comp(1), s.comp(4)), false);
  const v = s.version;
  assert.ok(s.setEdge(edgeBetween(eng.grid, 0, 3), JOIN));
  assert.equal(s.version, v);
  assert.equal(rule.mergeConflict!(s, s.comp(1), s.comp(4)), true);
  assert.ok(other.setEdge(edgeBetween(eng.grid, 2, 5), JOIN));
  assert.equal(rule.mergeConflict!(other, other.comp(1), other.comp(4)), false);
});

// Generate each set partition directly, independently of the solver's DFS
// and propagation. For each valid completion, try every subset of its marks.
test('all partial edge patterns retain every valid completion on 3x2 boards', () => {
  const variants: Clue[][] = [
    [{ type: 'match' }], [{ type: 'match' }, { type: 'range', min: 3, max: 3 }],
    [{ type: 'mismatch' }], [{ type: 'mismatch' }, { type: 'boxy' }],
    [diff(0, 1, 0)], [diff(0, 1, 1)], [diff(0, 1, 2)], [diff(0, 1, 0), diff(1, 4, 1)],
    [diff(0, 1, 1), { type: 'sizeSeparation' }], [diff(0, 1, 1), { type: 'mismatch' }],
    [{ type: 'compass', cell: 1, up: 0, down: 1, left: -1, right: -1 }],
    [{ type: 'solitude' }, { type: 'compass', cell: 0, up: 0, down: -1, left: 0, right: 1 },
    { type: 'compass', cell: 5, up: -1, down: 0, left: 1, right: 0 }],
    [{ type: 'rose', symbolCount: 1, symbols: [{ cell: 0, symbol: 0 }, { cell: 5, symbol: 0 }] }],
    [{ type: 'sizeSeparation' }, { type: 'areaNumber', cell: 0, value: 3 }],
    [{ type: 'watchtower', x: 1, y: 1, count: 3 }],
    [{ type: 'gemini', edge: { a: 0, b: 1 } }],
    [{ type: 'loopy' }], [{ type: 'palisade', cell: 0, sides: 9 }],
  ];
  for (const clues of variants) {
    const eng = createEngine({ width: 3, height: 2, clues });
    const g = eng.grid;
    const labels = new Int32Array(g.cells);
    let valid = 0;
    function enumerate(cell: number, highest: number) {
      if (cell < g.cells) {
        for (let v = 0; v <= highest + 1; v++) {
          labels[cell] = v;
          enumerate(cell + 1, Math.max(highest, v));
        }
        return;
      }
      if (!verify(eng, labels)) return;
      valid++;
      const answer = Array.from({ length: g.edges }, (_, e) => labels[g.edgeA[e]] === labels[g.edgeB[e]] ? JOIN : WALL);
      const base = initialState(eng, { propagate: false })!;
      for (let mask = 0; mask < 1 << g.edges; mask++) {
        const s = base.clone();
        for (let e = 0; e < g.edges; e++) if (mask & (1 << e)) assert.ok(s.setEdge(e, answer[e]));
        assert.ok(propagate(eng, s), JSON.stringify({ clues, labels: [...labels], mask }));
        if (!s.isComplete() && mask === 0) {
          const ds = allDeductions(eng, s);
          assert.ok(ds);
          for (const d of ds) assert.equal(d.value, answer[d.edge]);
        }
        for (let e = 0; e < g.edges; e++) assert.ok(!s.edge[e] || s.edge[e] === answer[e]);
        for (const c of s.comps.values()) {
          const area = labels.filter(x => x === labels[c.cells[0]]).length;
          assert.ok(c.lo <= area && area <= c.hi && (c.areaMask === undefined || (c.areaMask & (1n << BigInt(area)))));
        }
      }
    }
    enumerate(1, 0);
    assert.ok(valid, JSON.stringify(clues));
  }
});

test('case comparisons respect the hypothetical limit and never guess on a symmetric board', () => {
  const puzzle: Puzzle = {
    width: 5, height: 4, clues: [{ type: 'match' }], holes: [11, 19],
    walls: [{ a: 6, b: 7 }, { a: 7, b: 8 }, { a: 2, b: 7 }]
  };
  const capped = solveLogically(puzzle, { maxBifurcations: 0 });
  assert.equal(capped.solved, false);
  assert.equal(capped.bifurcations, 0);
  const full = solveLogically(puzzle);
  assert.ok(full.solved && full.techniques['match-cases']);
  const ambiguous = solveLogically({ width: 3, height: 3, clues: [{ type: 'range', min: 3, max: 3 }] });
  assert.ok(!ambiguous.solved && !ambiguous.broken);
});

test('cross-rule walkthrough steps reproduce the reference edges without search fallback', t => {
  const file = 'public/presets/betaller.json';
  if (!fs.existsSync(file)) return t.skip('Optional Betaller pack absent');
  const levels: { id: string; puzzle: Puzzle; solution: number[] }[] = JSON.parse(fs.readFileSync(file, 'utf8')).levels;
  for (const [id, tech] of [['0729', 'region-options'], ['0417', 'owner-quota'], ['0662', 'bifurcation'],
    ['0881g', 'both-ways'], ['0300', 'region-cases'], ['1025', 'cover-table'], ['0372', 'match-cases'],
    ['0276', 'edge-links'], ['0276', 'junction-cases'], ['0710', 'strip-support'],
    ['0928', 'cover-table'], ['0983', 'cover-table'], ['0262', 'cover-table'],
    ['0373', 'cover-table'], ['0374', 'cover-table'], ['1092', 'cover-table'], ['1407a', 'strip-support'],
    ['0970', 'match-cases'], ['1085a', 'cover-table'], ['0844', 'strip-support'],
    ['0312', 'strip-support'], ['1246', 'strip-support'],
    ['0683', 'owner-cases'], ['1080', 'owner-cases'], ['1093', 'owner-cases'], ['1258', 'owner-cases'], ['0850', 'region-cases'], ['1434', 'rose-paths'],
    ['1395b', 'compass-paths'],
    ['0864b', 'match-cases'], ['1348', 'cover-table'], ['0999', 'strip-support'],
    ['0977', 'strip-support'], ['1322', 'strip-support']]) {
    const level = levels.find(l => l.id.endsWith('/' + id))!;
    const trace = buildWalkthrough(level.puzzle);
    assert.ok(trace.solved && !trace.usedSearchFallback, id);
    assert.ok(trace.steps.some(s => s.technique === tech && s.lessonId), tech);
    const grid = createEngine(level.puzzle).grid;
    const edges = trace.steps.at(-1)!.afterEdges;
    for (let e = 0; e < grid.edges; e++) {
      assert.equal(edges[e], level.solution[grid.edgeA[e]] === level.solution[grid.edgeB[e]] ? JOIN : WALL, id);
    }
  }
});

test('Rose bridges distinguish parallel grid edges and both sides of a neutral pocket', () => {
  const clue: Clue = { type: 'rose', symbolCount: 1, symbols: [{ cell: 0, symbol: 0 }] };
  for (const width of [2, 4]) {
    const eng = createEngine({ width, height: width === 2 ? 2 : 1, clues: [clue] });
    const state = initialState(eng, { propagate: false })!;
    if (width === 2) {
      assert.ok(state.setEdge(edgeBetween(eng.grid, 0, 1), JOIN));
      assert.ok(state.setEdge(edgeBetween(eng.grid, 2, 3), JOIN));
    }
    const out: Deduction[] = [];
    assert.ok(eng.rules.find(r => r.kind === 'rose')!.propagate(state, out));
    const bridges = out.filter(d => d.technique === 'rose-bridge');
    assert.equal(bridges.length, width === 2 ? 0 : 3);
    assert.ok(bridges.every(d => d.value === JOIN));
  }
});

test('Core caps pocket areas even with a minimum of one', () => {
  const eng = createEngine({ width: 5, height: 1, clues: [] });
  const state = new State(eng.grid);
  assert.ok(state.setEdge(edgeBetween(eng.grid, 1, 2), WALL));
  assert.ok(eng.rules.find(r => r.kind === 'core')!.propagate(state, []));
  assert.deepEqual([0, 1, 2, 3, 4].map(i => state.comp(i).hi), [2, 2, 3, 3, 3]);
});

test('Core reach bridges agree with exact area after cutting either exit of a line', () => {
  for (let width = 4; width <= 8; width++) {
    const eng = createEngine({ width, height: 1, clues: [] });
    for (let x = 1; x < width - 1; x++) for (let lo = 2; lo < width; lo++) {
      const state = new State(eng.grid);
      assert.ok(state.narrow(state.comp(x), lo, width));
      const out: Deduction[] = [];
      assert.ok(eng.rules.find(r => r.kind === 'core')!.propagate(state, out));
      const expected = new Set<number>();
      if (width - x < lo) expected.add(edgeBetween(eng.grid, x - 1, x));
      if (x + 1 < lo) expected.add(edgeBetween(eng.grid, x, x + 1));
      const bridges = out.filter(d => d.technique === 'reach-bridge');
      assert.ok(bridges.every(d => d.value === JOIN));
      assert.deepEqual(new Set(bridges.map(d => d.edge)), expected);
    }
  }
});

import { coverSupport } from '../src/engine/cover.ts';
import { stripSupport } from '../src/engine/strip.ts';

test('majority cover keeps the unnumbered L when a straight triomino is marked', () => {
  const engine = createEngine({ width: 3, height: 5, clues: [
    { type: 'range', min: 3 }, { type: 'sizeSeparation' }, { type: 'mismatch' },
    { type: 'areaNumber', cell: 0, value: 3 }, { type: 'areaNumber', cell: 7, value: 9 },
  ] });
  const labels = Int32Array.from([1,1,1, 2,2,2, 2,2,2, 3,2,2, 3,3,2]);
  assert.ok(verify(engine, labels));
  const state = initialState(engine, { propagate: false })!;
  for (const c of [3, 4, 5, 7]) assert.ok(state.narrow(state.comp(c), 9, 9));
  const g = engine.grid;
  for (let e = 0; e < g.edges; e++) if (labels[g.edgeA[e]] === 1 || labels[g.edgeB[e]] === 1)
    assert.ok(state.setEdge(e, labels[g.edgeA[e]] === labels[g.edgeB[e]] ? JOIN : WALL));
  const marks = coverSupport(engine, state, Infinity);
  assert.ok(marks.length);
  for (const { edge, value } of marks)
    assert.equal(value, labels[g.edgeA[edge]] === labels[g.edgeB[edge]] ? JOIN : WALL);
});

test('placement and sweep tables preserve every completion of every partial edge pattern', () => {
  const area = (cell: number, value: number): Clue => ({ type: 'areaNumber', cell, value });
  const range = (min: number, max: number): Clue => ({ type: 'range', min, max });
  const tile: Clue = { type: 'polyomino', cell: 1, shape: shapeFromName('I2') };
  const variants: Puzzle[] = [
    { width: 2, height: 2, clues: [{ type: 'inequality', edge: { a: 0, b: 1 }, larger: 'a' }] },
    { width: 3, height: 2, holes: [2, 5], clues: [{ type: 'inequality', edge: { a: 0, b: 3 }, larger: 'b' }] },
    { width: 3, height: 3, walls: [{ a: 1, b: 4 }], clues: [{ type: 'loopy' }, range(1, 8)] },
    { width: 3, height: 2, walls: [{ a: 0, b: 1 }], clues: [range(3, 3)] },
    { width: 4, height: 2, clues: [range(2, 2), { type: 'watchtower', x: 2, y: 1, count: 4 }] },
    { width: 3, height: 2, clues: [range(3, 3), { type: 'watchtower', x: 0, y: 1, count: 2 },
      { type: 'watchtower', x: 3, y: 1, count: 2 }] },
    { width: 3, height: 2, holes: [2], clues: [{ type: 'bricky' },
      { type: 'rose', symbolCount: 2, symbols: [0, 3, 1, 5].map((cell, i) => ({ cell, symbol: i % 2 })) }] },
    { width: 4, height: 2, holes: [3], clues: [{ type: 'bricky' }, { type: 'sizeSeparation' }, range(3, 4)] },
    ...([
      [{ type: 'bricky' }, { type: 'sizeSeparation' }, range(2, 4)],

      [diff(0, 1, 2), { type: 'rose', symbolCount: 1, symbols: [{ cell: 0, symbol: 0 }, { cell: 5, symbol: 0 }] }],
      [area(0, 1), area(1, 2), area(3, 3), { type: 'inequality', edge: { a: 0, b: 1 }, larger: 'b' }],
      [area(0, 4)], [area(2, 5)],
      [{ type: 'rose', symbolCount: 2, symbols: [0, 2, 3, 5].map((cell,i) => ({cell, symbol: i % 2})) }],
      [{ type: 'rose', symbolCount: 3, symbols: [0, 1, 2, 3, 4, 5].map(cell => ({cell, symbol: cell % 3})) }],
      [area(0, 4), area(4, 4), area(2, 2)],
      [area(0, 1), area(1, 2), area(5, 3),
        { type: 'inequality', edge: { a: 0, b: 1 }, larger: 'b' },
        { type: 'inequality', edge: { a: 1, b: 4 }, larger: 'b' }],
      [area(0, 2), range(2, 4), { type: 'gemini', edge: { a: 1, b: 2 } }],
      [range(1, 3), { type: 'mismatch' }, diff(0, 1, 2)],
      [range(2, 4), { type: 'mismatch' }, { type: 'sizeSeparation' }, area(0, 2), area(5, 4)],
      [{ type: 'solitude' }, { type: 'compass', cell: 0, up: -1, down: 1, left: -1, right: -1 },
        { type: 'compass', cell: 5, up: -1, down: -1, left: 1, right: -1 }],
      [{ type: 'solitude' }, { type: 'sizeSeparation' },
        { type: 'compass', cell: 0, up: -1, down: -1, left: -1, right: 0 },
        { type: 'compass', cell: 5, up: 2, down: -1, left: -1, right: -1 }],
      [tile, { type: 'solitude' }, { type: 'compass', cell: 0, up: -1, down: 1, left: -1, right: -1 },
        { type: 'compass', cell: 5, up: 1, down: -1, left: -1, right: -1 }],
      [area(5, 3), { type: 'compass', cell: 0, up: -1, down: -1, left: -1, right: 2 }],
      [{ type: 'fenceShape', cell: 1, sides: 13 },
        { type: 'compass', cell: 0, up: -1, down: 2, left: -1, right: -1 },
        { type: 'compass', cell: 5, up: 2, down: -1, left: -1, right: -1 }],
      [range(1, 3), { type: 'mismatch' }, diff(1, 0, 2), diff(1, 4, 2)],
      [range(2, 3)], [tile, area(5, 4)], [{ type: 'boxy' }, { type: 'mismatch' }],
      [tile, { type: 'rose', symbolCount: 1, symbols: [1, 3].map(cell => ({ cell, symbol: 0 })) }],
      [{ ...tile, cell: 2 }, { type: 'rose', symbolCount: 1, symbols: [2, 0, 3].map(cell => ({ cell, symbol: 0 })) },
        { type: 'gemini', edge: { a: 0, b: 3 } }],
      [{ type: 'sizeSeparation' }, area(0, 2),
        { type: 'rose', symbolCount: 1, symbols: [0, 5].map(cell => ({ cell, symbol: 0 })) }],
      [{ type: 'watchtower', x: 1, y: 1, count: 3 }, tile],
      [{ type: 'sizeSeparation' }, area(1, 3), range(1, 4)],
      [{ type: 'sizeSeparation' }, { type: 'rose', symbolCount: 1, symbols: [{ cell: 0, symbol: 0 }, { cell: 5, symbol: 0 }] }],
    ] as Clue[][]).map(clues => ({ width: 3, height: 2, clues })),
  ];
  for (const puzzle of variants) {
    const engine = createEngine(puzzle);
    const g = engine.grid;
    const base = initialState(engine, { propagate: false })!;
    const labels = new Int32Array(g.cells);
    const cache = new Map<string, Deduction[]>();
    function enumerate(c: number, high: number) {
      if (c < g.cells) {
        if (!g.active[c]) {
          labels[c] = -1;
          enumerate(c + 1, high);
          return;
        }
        for (let v = 0; v <= high + 1; v++) {
          labels[c] = v;
          enumerate(c + 1, Math.max(high, v));
        }
        return;
      }
      if (!verify(engine, labels)) return;
      const answer = Array.from(g.edgeA, (a, e) => labels[a] === labels[g.edgeB[e]] ? JOIN : WALL);
      for (let mask = 0; mask < 1 << g.edges; mask++) {
        const state = base.clone();
        for (let e = 0; e < g.edges; e++) if (mask & (1 << e)) assert.ok(state.setEdge(e, answer[e]));
        const key = state.edge.join('');
        let marks = cache.get(key);
        if (!marks) {
          marks = coverSupport(engine, state, Infinity);
          marks.push(...componentSweep(state, puzzle.clues));
          const rose = puzzle.clues.find(c => c.type === 'rose');
          if (rose && rose.symbolCount > 1) marks.push(...rosePathSupport(engine, state, rose, Infinity));
          for (let d = 0; d < 8; d++) marks.push(...stripSupport(engine, state, undefined, d));
          cache.set(key, marks);
        }
        for (const mark of marks) assert.equal(mark.value, answer[mark.edge]);
        for (const clue of puzzle.clues) if (clue.type === 'gemini') {
          const { a, b } = clue.edge;
          const pairs = pairedOutlines(state, a, b);
          assert.ok(pairs?.some(([left, right]) => [left, right].every((cells, i) =>
            labels.every((label, x) => cells.includes(x) === (label === labels[i ? b : a])))));
          assert.equal(pairedOutlines(state, a, b, 0), undefined);
        }
      }
    }
    enumerate(1, 0);
    assert.ok(cache.size, JSON.stringify(puzzle));
  }
});

test('large Compass owner tables preserve every completion across a hole and a narrow passage', () => {
  // A blank row isolates the small test from 30 single-cell regions.
  // This exercises the same representation as the 44-owner board.
  const puzzle: Puzzle = { width: 3, height: 13, holes: [6, 7, 8], clues: [
    { type: 'solitude' },
    { type: 'compass', cell: 0, up: -1, down: 1, left: -1, right: -1 },
    { type: 'compass', cell: 5, up: -1, down: -1, left: 1, right: -1 },
    ...Array.from({ length: 30 }, (_, i): Clue => ({
      type: 'compass', cell: i + 9, up: 0, down: 0, left: 0, right: 0,
    })),
  ] };
  const engine = createEngine(puzzle), g = engine.grid;
  const base = initialState(engine, { propagate: false })!;
  const edges = Array.from(g.edgeA.keys()).filter(e => g.edgeA[e] < 6);
  const labels = Int32Array.from(g.active, (v, c) => v ? c : -1);
  let valid = 0, checked = 0;
  for (let bits = 0; bits < 16; bits++) {
    for (let c = 1; c < 5; c++) labels[c] = bits & (1 << (c - 1)) ? 5 : 0;
    if (!verify(engine, labels)) continue;
    valid++;
    const answer = Array.from(g.edgeA, (a, e) => labels[a] === labels[g.edgeB[e]] ? JOIN : WALL);
    for (let pattern = 0; pattern < 1 << edges.length; pattern++) {
      const state = base.clone();
      edges.forEach((e, i) => { if (pattern & (1 << i)) assert.ok(state.setEdge(e, answer[e])); });
      for (const mark of coverSupport(engine, state, Infinity)) {
        assert.equal(mark.value, answer[mark.edge]);
        checked++;
      }
    }
  }
  assert.ok(valid && checked);
  assert.deepEqual(coverSupport(engine, base, Date.now() - 1), []);
});
import { compassPaths } from '../src/engine/compassPaths.ts';

test('Compass paths preserve every small-board completion and discard unfinished comparisons', () => {
  // The extreme rows each contain just one cell. Both clues therefore
  // specify the same exact size. The two leftover cells can join or split.
  for (const end of [9, 10, 11]) {
    const puzzle: Puzzle = { width: 3, height: 4, holes: [0, 2, ...[9, 10, 11].filter(c => c !== end)], clues: [
      { type: 'compass', cell: 1, up: -1, down: 5, left: -1, right: -1 },
      { type: 'compass', cell: end, up: 5, down: -1, left: -1, right: -1 },
    ] };
    const engine = createEngine(puzzle), g = engine.grid;
    const base = initialState(engine, { propagate: false })!;
    assert.deepEqual(compassPaths(engine, base, 0), []);
    const cache = new Map<string, Deduction[]>();
    let valid = 0, checked = 0;
    for (let a = 3; a <= 8; a++) for (let b = a + 1; b <= 8; b++) for (const other of [1, 2]) {
      const labels = Int32Array.from(g.active, v => v ? 0 : -1);
      labels[a] = 1;
      labels[b] = other;
      if (!verify(engine, labels)) continue;
      valid++;
      const answer = Array.from(g.edgeA, (c, e) => labels[c] === labels[g.edgeB[e]] ? JOIN : WALL);
      for (let mask = 0; mask < 1 << g.edges; mask++) {
        const state = base.clone();
        for (let e = 0; e < g.edges; e++) if (mask & (1 << e)) assert.ok(state.setEdge(e, answer[e]));
        const key = state.edge.join('');
        const marks = cache.get(key) ?? compassPaths(engine, state, Infinity);
        cache.set(key, marks);
        for (const d of marks) {
          assert.equal(d.value, answer[d.edge]);
          checked++;
        }
      }
    }
    assert.ok(valid > 1 && checked > 0);
  }
});

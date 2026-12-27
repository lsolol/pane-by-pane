import assert from 'node:assert/strict';
import test from 'node:test';
import { createEngine, initialState, verify } from '../src/engine/engine.ts';
import { JOIN, WALL } from '../src/engine/state.ts';
import { edgeBetween } from '../src/engine/grid.ts';
import { solve } from '../src/engine/solver.ts';
import { buildWalkthrough } from '../src/engine/walkthrough.ts';
import type { Puzzle } from '../src/engine/types.ts';
import { readFileSync } from 'node:fs';

test('Only a rule forbidding adjacent identical copies forces touching replicas to fuse', () => {
  for (const meticulous of [false, true])
    for (const extra of ['sizeSeparation', 'mingle', null] as const) {
      const puzzle: Puzzle = {
        width: 4,
        height: 2,
        etched: [0, 1],
        clues: [
          { type: 'replicas', cell: 0, symbol: 0 },
          { type: 'replicas', cell: 1, symbol: 0 },
        ],
      };
      if (meticulous) puzzle.clues.push({ type: 'meticulous' });
      if (extra) puzzle.clues.push({ type: extra });
      const e = createEngine(puzzle),
        s = initialState(e, { propagate: false })!;
      assert.equal(s.edge[edgeBetween(e.grid, 0, 1)], extra ? JOIN : 0);
      const separate = Int32Array.from([0, 1, 2, 2, 0, 1, 2, 2]);
      assert.equal(verify(e, separate), !extra);
    }
});

test('Transition counts force joins even if the two sections span several cells', () => {
  const p: Puzzle = { width: 3, height: 4, etched: [0, 1, 3, 4], clues: [{ type: 'sectioned', count: 3 }] };
  const e = createEngine(p),
    s = initialState(e, { propagate: false })!;
  for (const [a, b] of [
    [1, 2],
    [3, 6],
    [4, 5],
    [4, 7],
  ])
    assert.equal(s.edge[edgeBetween(e.grid, a, b)], JOIN);
  assert.ok(verify(e, Int32Array.from([0, 0, 0, 0, 1, 1, 0, 1, 0, 0, 0, 0])));
  const single = createEngine({
    width: 2,
    height: 2,
    etched: [0, 1],
    clues: [{ type: 'sectioned', count: 2 }],
  });
  const open = initialState(single, { propagate: false })!;
  assert.equal(open.edge[edgeBetween(single.grid, 0, 2)], 0);
  assert.ok(verify(single, Int32Array.of(0, 0, 0, 0)));
  assert.ok(verify(single, Int32Array.of(0, 1, 0, 1)));
});

test('Single-cell sections never impose a border when a larger region is allowed', () => {
  const base: Puzzle = {
    width: 3,
    height: 2,
    etched: [0, 1, 4, 5],
    clues: [{ type: 'sectioned', count: 3 }],
  };
  const e = createEngine({ ...base, clues: [...base.clues, { type: 'range', max: 3 }] });
  assert.equal(initialState(e)!.edge[edgeBetween(e.grid, 0, 1)], WALL);
  const larger = createEngine(base);
  assert.ok(verify(larger, Int32Array.of(0, 0, 0, 0, 0, 0)));
  assert.notEqual(initialState(larger)!.edge[edgeBetween(larger.grid, 0, 1)], WALL);
});

test('Sectioned material-contact deductions preserve every small connected partition', () => {
  // Verify independently of the derived two-region rule.
  for (const bridge of [false, true])
    for (let mask = 0; mask < 32; mask++)
      for (const count of [2, 3, 4]) {
        const p: Puzzle = {
          width: 3,
          height: 2,
          etched: [0, 1, 2, 3, 4].filter((i) => mask & (1 << i)),
          clues: [{ type: 'sectioned', count }],
          cornerBridges: bridge ? [{ a: 0, b: 4 }] : [],
        };
        const e = createEngine(p);
        const reference = { ...e, rules: e.rules.filter((rule) => rule.kind !== 'twoRegion') };
        const labels = new Int32Array(6),
          expected = new Set<string>();
        function grow(i: number, n: number) {
          if (i === 6) {
            if (verify(reference, labels)) expected.add(labels.join());
            return;
          }
          for (let value = 0; value <= n; value++) {
            labels[i] = value;
            grow(i + 1, Math.max(n, value + 1));
          }
        }
        grow(0, 0);
        const result = solve(e, { limit: expected.size + 1 });
        assert.equal(result.aborted, false);
        assert.deepEqual(new Set(result.solutions.map((a) => a.join())), expected, JSON.stringify(p));
      }
});

test('Sparse Sectioned boards solve without falling back to search', () => {
  for (const id of ['SEC-027', 'SEC-031', 'SEC-034', 'SEC-060']) {
    const puzzle = JSON.parse(readFileSync('dlc-puzzle-json/SEC/' + id + '.json', 'utf8')).levels[0].puzzle;
    const trace = buildWalkthrough(puzzle);
    assert.ok(trace.solved && !trace.usedSearchFallback, id);
    assert.ok(
      trace.steps.some((step) => step.technique === 'sectioned-budget'),
      id
    );
  }
});

test('A quota can pin an all-etched remainder only after distinct numbered regions are counted', () => {
  const puzzle: Puzzle = {
    width: 3,
    height: 2,
    etched: [0, 2, 3, 5],
    clues: [
      { type: 'areaNumber', cell: 0, value: 4 },
      { type: 'etchedPrecision', count: 2 },
    ],
  };
  const e = createEngine(puzzle),
    state = initialState(e, { propagate: false })!;
  assert.equal(state.edge[edgeBetween(e.grid, 2, 5)], JOIN);
  assert.equal(state.edge[edgeBetween(e.grid, 1, 2)], WALL);
  assert.equal(state.edge[edgeBetween(e.grid, 4, 5)], WALL);
  const repeated = createEngine({
    ...puzzle,
    clues: [...puzzle.clues, { type: 'areaNumber', cell: 1, value: 4 }],
  });
  assert.ok(verify(repeated, Int32Array.from([0, 0, 1, 0, 0, 1])));
  assert.equal(solve(repeated).solutions.length, 1);
});

test('Balance and a quota bound area on both sides of a tie', () => {
  for (const [lean, lo, hi] of [
    ['equal', 4, 4],
    ['etched', 2, 3],
    ['pristine', 5, 9],
  ] as const) {
    const e = createEngine({
      width: 3,
      height: 3,
      etched: [0, 2, 3, 5],
      clues: [
        { type: 'etchedPrecision', count: 2 },
        { type: 'balance', cell: 1, lean },
      ],
    });
    const c = initialState(e, { propagate: false })!.comp(1);
    assert.deepEqual([c.lo, c.hi], [lo, hi]);
  }
});

test('An etched island respects preprinted borders before initialization marks are applied', () => {
  const puzzle: Puzzle = {
    width: 4,
    height: 2,
    etched: [0, 1, 2, 3],
    walls: [{ a: 1, b: 2 }],
    clues: [
      { type: 'areaNumber', cell: 0, value: 6 },
      { type: 'etchedPrecision', count: 2 },
    ],
  };
  const e = createEngine(puzzle);
  assert.ok(verify(e, Int32Array.of(0, 0, 1, 1, 0, 0, 0, 0)));
  const s = initialState(e, { propagate: false })!;
  assert.equal(s.edge[edgeBetween(e.grid, 2, 3)], JOIN);
  assert.equal(s.edge[edgeBetween(e.grid, 1, 2)], WALL);
  assert.equal(s.edge[edgeBetween(e.grid, 2, 6)], WALL);
});

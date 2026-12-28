import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine, initialState, verify } from '../src/engine/engine.ts';
import { dlcCover } from '../src/engine/dlcCover.ts';
import { solve } from '../src/engine/solver.ts';
import type { Labels, Puzzle } from '../src/engine/types.ts';

function partition(labels: Labels): string {
  const ids = new Map<number, number>();
  return labels
    .map((id) => {
      if (id < 0) return -1;
      if (!ids.has(id)) ids.set(id, ids.size);
      return ids.get(id)!;
    })
    .join(',');
}

// Every connected partition is induced by some subset of the grid edges.
// Enumerate those subsets independently of the solver's component bounds.
function partitions(puzzle: Puzzle) {
  const engine = createEngine(puzzle);
  const g = engine.grid;
  assert.ok(g.edges <= 17);
  const seen = new Set<string>(),
    valid = new Set<string>();
  for (let mask = 0; mask < 2 ** g.edges; mask++) {
    const labels = Int32Array.from(g.active, (active, i) => (active ? i : -1));
    for (let e = 0; e < g.edges; e++)
      if (mask & (1 << e)) {
        const a = labels[g.edgeA[e]],
          b = labels[g.edgeB[e]];
        if (a === b) continue;
        for (let j = 0; j < labels.length; j++) if (labels[j] === b) labels[j] = a;
      }
    const key = partition(labels);
    if (seen.has(key)) continue;
    seen.add(key);
    if (verify(engine, labels)) valid.add(key);
  }
  return { engine, valid };
}

function exhaustive(puzzle: Puzzle) {
  const { engine, valid } = partitions(puzzle);
  const state = initialState(engine, { propagate: false })!;
  const before = state.edge.slice();
  const cover = dlcCover(engine, state, Infinity, valid.size + 1, 500000);
  assert.ok(cover);
  assert.deepEqual(state.edge, before);
  assert.equal(cover.solutions.length, new Set(cover.solutions.map(partition)).size);
  for (const labels of cover.solutions) assert.ok(valid.has(partition(labels)));
  if (!cover.aborted) assert.deepEqual(new Set(cover.solutions.map(partition)), valid);
  const result = solve(engine, { limit: valid.size + 1 });
  assert.equal(result.aborted, false);
  assert.equal(result.solutions.length, valid.size);
  assert.deepEqual(new Set(result.solutions.map(partition)), valid);
  return cover;
}

test('DLC bounded catalogs preserve shape, size, and replica constraints', () => {
  for (const clues of [
    [{ type: 'balance', cell: 1, lean: 'equal' }, { type: 'sizeSeparation' }],
    [{ type: 'meticulous' }, { type: 'mismatch' }],
    [
      { type: 'meticulous' },
      { type: 'replicas', cell: 0, symbol: 0 },
      { type: 'replicas', cell: 8, symbol: 0 },
      { type: 'replicas', cell: 5, symbol: 1 },
    ],
    [
      { type: 'sectioned', count: 2 },
      { type: 'calipers', cell: 3, aspect: 'wide' },
    ],
  ] satisfies Puzzle['clues'][]) {
    const result = exhaustive({
      width: 3,
      height: 3,
      etched: [0, 1, 3, 5, 8],
      clues: [...clues, { type: 'range', max: 4 }],
    });
    assert.equal(result.aborted, false);
  }
});

test('Submatch covers include reflected, rotated, and translated pairs around holes', () => {
  for (const etched of [
    [1, 2, 4, 6, 8],
    [2, 3, 6, 7, 10],
    [1, 3, 4, 6, 9],
  ]) {
    const cover = exhaustive({
      width: 4,
      height: 3,
      holes: [0, 11],
      etched,
      clues: [{ type: 'sectioned', count: 2 }, { type: 'submatch' }],
    });
    assert.equal(cover.aborted, false);
  }
});

test('A restricted catalog cannot establish uniqueness or exclude a shared number', () => {
  const result = exhaustive({
    width: 3,
    height: 3,
    etched: [0, 1, 2],
    clues: [
      { type: 'sizeSeparation' },
      { type: 'balance', cell: 0, lean: 'etched' },
      { type: 'areaNumber', cell: 0, value: 3 },
      { type: 'areaNumber', cell: 1, value: 3 },
      { type: 'areaNumber', cell: 2, value: 3 },
    ],
  });
  assert.ok(result.aborted);
});

test('Section catalogs respect divider walls, bridges and matching outlines', () => {
  const two = exhaustive({
    width: 3,
    height: 3,
    etched: [0, 2, 3, 5, 8],
    cornerBridges: [{ a: 0, b: 4 }],
    walls: [{ a: 0, b: 1 }],
    clues: [
      { type: 'sectioned', count: 2 },
      { type: 'balance', cell: 0, lean: 'equal' },
    ],
  });
  assert.ok(two.solutions.length);
  const three = exhaustive({
    width: 3,
    height: 3,
    etched: [1, 4, 7],
    clues: [
      { type: 'sectioned', count: 3 },
      { type: 'gemini', edge: { a: 0, b: 3 } },
    ],
  });
  assert.ok(three.solutions.length);
});

test('Cover search respects exhausted budgets and the preferred partition', () => {
  const puzzle: Puzzle = {
    width: 4,
    height: 3,
    etched: [0, 2, 5, 7, 8, 10],
    clues: [{ type: 'submatch' }, { type: 'sectioned', count: 2 }],
  };
  const engine = createEngine(puzzle);
  const state = initialState(engine)!;
  for (const [end, nodes] of [
    [0, 500000],
    [Infinity, 0],
  ]) {
    const r = dlcCover(engine, state, end, 2, nodes);
    assert.ok(r?.aborted);
    assert.equal(r.solutions.length, 0);
  }
  const prefer = Int32Array.from({ length: 12 }, (_, i) => i >> 1);
  assert.deepEqual(solve(engine, { limit: 1, prefer }).solutions[0], prefer);
});

test('Rule-directed sweeps enumerate each valid partition once in either branch order', () => {
  const cases: Puzzle['clues'][] = [
    [
      { type: 'areaAffinity', cell: 1, material: 'etched', value: 1 },
      { type: 'watchtower', x: 2, y: 1, count: 2 },
    ],
    [
      { type: 'sectioned', count: 2 },
      { type: 'replicas', cell: 1, symbol: 0 },
      { type: 'replicas', cell: 10, symbol: 0 },
    ],
    [
      { type: 'sectioned', count: 2 },
      { type: 'balloon', cell: 5, side: 'up' },
      { type: 'polyominoAffinity', cell: 1, material: 'etched', shape: '0,0;1,0' },
    ],
    [
      { type: 'submatch' },
      { type: 'etchedRange', min: 1 },
      { type: 'pristineRange', min: 1 },
      { type: 'calipers', cell: 5, aspect: 'wide' },
    ],
    [
      { type: 'balance', cell: 4, lean: 'equal' },
      { type: 'fenceShape', cell: 0, sides: 3 },
      {
        type: 'rose',
        symbolCount: 1,
        symbols: [
          { cell: 1, symbol: 0 },
          { cell: 10, symbol: 0 },
        ],
      },
    ],
  ];
  for (const clues of cases) {
    const { engine, valid } = partitions({ width: 4, height: 3, etched: [0, 1, 2, 3, 8, 9], clues });
    const answer = solve(engine, { limit: valid.size + 1 });
    assert.equal(answer.aborted, false);
    assert.equal(answer.solutions.length, valid.size);
    assert.deepEqual(new Set(answer.solutions.map(partition)), valid);
  }
});

test('Uniform mismatch material budgets preserve every tiling', () => {
  for (const etched of [[0], [0, 1, 3], [0, 2, 4], [0, 1, 2, 3, 4]]) {
    const cover = exhaustive({
      width: 3,
      height: 2,
      etched,
      clues: [{ type: 'range', min: 2, max: 2 }, { type: 'meticulous' }, { type: 'mismatch' }],
    });
    assert.equal(cover.aborted, false);
  }
});

test('Quota capacity bounds preserve partitions across walls and diagonal links', () => {
  for (const cornerBridges of [[], [{ a: 0, b: 4 }], [{ a: 1, b: 5 }]]) {
    for (const lean of ['equal', 'etched', 'pristine'] as const) {
      exhaustive({
        width: 3, height: 3, etched: [1, 3, 5, 7],
        walls: [{ a: 0, b: 1 }], cornerBridges,
        clues: [{ type: 'etchedPrecision', count: 2 }, { type: 'balance', cell: 2, lean }],
      });
    }
  }
});

test('Material caps and area differences preserve complete covers', () => {
  for (const value of [0, 1, 2]) {
    exhaustive({
      width: 3, height: 3, etched: [1, 3, 5, 7],
      clues: [
        { type: 'etchedRange', min: 1, max: 2 },
        { type: 'pristineRange', min: 1, max: 3 },
        { type: 'difference', edge: { a: 0, b: 1 }, value },
      ],
    });
  }
});

test('Routing witnesses satisfy the original rules without mutating the search root', async () => {
  const { readFileSync } = await import('node:fs');
  const { replicaPaths } = await import('../src/engine/replicaPaths.ts');
  const { anchorPaths } = await import('../src/engine/anchorPaths.ts');
  for (const id of ['REP-020', 'REP-070', 'ANC-015', 'ANC-046']) {
    const file = 'dlc-puzzle-json/' + id.split('-')[0] + '/' + id + '.json';
    const engine = createEngine(JSON.parse(readFileSync(file, 'utf8')).levels[0].puzzle);
    const root = initialState(engine)!;
    const before = root.edge.slice();
    const result = id === 'REP-070'
      ? replicaPaths(engine, Infinity, 500000)
      : anchorPaths(engine, root, Infinity, 500000);
    assert.ok(result.labels && verify(engine, result.labels), id);
    assert.deepEqual(root.edge, before);
  }
});

test('Affinity routing verifies disjoint material placements and honors cutoffs', async () => {
  const { readFileSync } = await import('node:fs');
  const { affinityPaths } = await import('../src/engine/affinityPaths.ts');
  for (const id of ['AFF-026','AFF-041']) {
    const file = 'dlc-puzzle-json/AFF/' + id + '.json';
    const engine = createEngine(JSON.parse(readFileSync(file, 'utf8')).levels[0].puzzle);
    const empty = affinityPaths(engine, Infinity, 0);
    assert.equal(empty.labels, undefined);
    assert.equal(empty.nodes, 0);
    const result = affinityPaths(engine, Infinity, 500000);
    assert.ok(result.labels && verify(engine,result.labels), id);
  }
});

test('Section catalogs with towers and balance preserve small-board partitions', () => {
  for (const count of [2, 3]) {
    exhaustive({
      width: 3, height: 3, etched: [0,2,4,6,8],
      clues: [
        { type: 'sectioned', count: 2 },
        { type: 'rose', symbolCount: 1, symbols: [0, 4, 8].map(cell => ({cell, symbol: 0})) },
        { type: 'watchtower', x: 1, y: 1, count },
      ],
    });
  }
  exhaustive({
    width: 3, height: 3, etched: [1,3,5,7],
    clues: [{type: 'sectioned', count: 3}, {type:'balance',cell:0,lean:'pristine'}],
  });
});

test('Submatch and translated copies preserve exhaustive covers with and without bridges', () => {
  for (const cornerBridges of [[], [{ a: 0, b: 4 }]]) {
    for (const etched of [[0,2,4,6,8], [0,3,6], [0,1,3,4]]) {
      const result = exhaustive({
        width: 3, height: 3, etched, cornerBridges,
        clues: [
          { type: 'range', min: 1, max: 9 },
          { type: 'submatch' },
          { type: 'replicas', cell: 0, symbol: 0 },
          { type: 'replicas', cell: 8, symbol: 0 },
          { type: 'replicas', cell: 3, symbol: 1 },
        ],
      });
      assert.equal(result.aborted, false);
    }
  }
});

test('Two-color Rose reachability preserves solutions across competing routes', () => {
  for (const other of [1, 2, 4]) {
    const puzzle: Puzzle = {
      width: 3, height: 3, holes: [6],
      clues: [{ type: 'rose', symbolCount: 2, symbols: [
        { cell: 0, symbol: 0 }, { cell: 8, symbol: 0 },
        { cell: other, symbol: 1 }, { cell: 7, symbol: 1 },
      ] }],
    };
    const { engine, valid } = partitions(puzzle);
    const result = solve(engine, { limit: valid.size + 1 });
    assert.equal(result.aborted, false);
    assert.deepEqual(new Set(result.solutions.map(partition)), valid);
  }
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createEngine, initialState, verify } from '../src/engine/engine.ts';
import { proofSearch } from '../src/engine/proofSearch.ts';
import { routeProof } from '../src/engine/routeProof.ts';
import { solve } from '../src/engine/solver.ts';
import type { State } from '../src/engine/state.ts';
import type { Labels, Puzzle } from '../src/engine/types.ts';

function key(labels: Labels) {
  const ids = new Map<number, number>();
  return Array.from(labels, id => {
    if (id < 0) return -1;
    if (!ids.has(id)) ids.set(id, ids.size);
    return ids.get(id);
  }).join(',');
}

// Enumerate restricted-growth strings without using any search or propagation.
// The leaf verifier checks rules and connectivity. Also enforce initial edge
// facts explicitly, since verify alone need not check puzzle givens.
function partitions(p: Puzzle) {
  const engine = createEngine(p);
  const labels = new Int32Array(p.width * p.height).fill(-1);
  const cells = Array.from(labels.keys()).filter(i => !p.holes?.includes(i));
  const expected = new Set<string>();
  function visit(index: number, next: number) {
    if (index === cells.length) {
      if (p.walls?.some(({ a, b }) => labels[a] === labels[b])) return;
      if (p.cornerBridges?.some(({ a, b }) => labels[a] !== labels[b])) return;
      for (const c of p.clues) if (c.type === 'crossbridge') {
        const a = (c.y - 1) * p.width + c.x - 1;
        if (labels[a] !== labels[a + p.width + 1] || labels[a + 1] !== labels[a + p.width] ||
            labels[a] === labels[a + 1]) return;
      }
      if (verify(engine, labels)) expected.add(labels.join(','));
      return;
    }
    for (let value = 0; value <= next; value++) {
      labels[cells[index]] = value;
      visit(index + 1, Math.max(next, value + 1));
    }
  }
  visit(0, 0);
  return expected;
}

function snapshot(s: State) {
  // shapeKey is a lazy cache shared by copy-on-write components.
  return structuredClone([s.edge, s.unknownCount, s.compOf, s.version, s.compIds,
    s.compIds.map(id => {
      const { shapeKey, ...facts } = s.compById[id]!;
      return facts;
    })]);
}

function replicas(...cells: number[]): Puzzle {
  return { width: 3, height: 2, clues: [{ type: 'mismatch' },
    ...cells.map((cell, i) => ({ type: 'replicas' as const, cell, symbol: i >> 1 }))] };
}

// Counts independently established by the CP27 geometry and clue oracle.
const cases: [string, number, Puzzle][] = [
  ['corner bridge and hole', 21, { width: 3, height: 3, holes: [7], etched: [1, 5, 6, 8],
    cornerBridges: [{ a: 0, b: 4 }],
    clues: [{ type: 'areaAffinity', cell: 2, value: 2, material: 'etched' }] }],
  ['crossbridge', 4, { width: 3, height: 2, etched: [0, 1, 2, 3, 4], clues: [
    { type: 'balance', cell: 5, lean: 'etched' }, { type: 'anchor', cell: 0, side: 'down' },
    { type: 'crossbridge', x: 1, y: 1, pair: 'main' }] }],
  ['probe trial', 396, { width: 3, height: 3, etched: [0, 3, 4, 6, 7, 8],
    clues: [{ type: 'areaAffinity', cell: 6, value: 3, material: 'etched' }] }],
  ['anchors with wall', 1, { width: 3, height: 2, walls: [{ a: 0, b: 1 }], clues: [
    { type: 'solitude' }, { type: 'anchor', cell: 1, side: 'right' },
    { type: 'anchor', cell: 0, side: 'right' }] }],
  ['anchor paths', 4, { width: 3, height: 3, clues: [
    { type: 'solitude' }, { type: 'anchor', cell: 0, side: 'down' },
    { type: 'anchor', cell: 3, side: 'down' }] }],
  ['impossible replicas', 0, replicas(5, 1, 0, 4)],
  ['unique replicas', 1, replicas(2, 3, 1, 0)],
  ['multiple replicas', 5, replicas(2, 5, 0, 1)],
];

for (const [name, count, puzzle] of cases) test('CP27 exhaustive parity: ' + name, () => {
  const expected = partitions(puzzle);
  assert.equal(expected.size, count);
  const engine = createEngine(puzzle);
  const root = initialState(engine);
  assert.ok(root);
  const before = snapshot(root);
  const prefer = new Int32Array(engine.grid.cells).fill(1234);
  for (const limit of [1, 2, 3, count + 1]) {
    const result = solve(engine, { limit, prefer });
    assert.equal(result.aborted, false);
    const keys = new Set(result.solutions.map(key));
    assert.equal(keys.size, result.solutions.length);
    assert.equal(keys.size, Math.min(limit, count));
    for (const k of keys) assert.ok(expected.has(k));
    if (limit > count) assert.deepEqual(keys, expected);
  }
  for (const options of [{ nodeLimit: 0 }, { deadlineMs: 0 }]) {
    const result = solve(engine, { ...options, prefer });
    assert.ok(result.aborted);
    assert.ok(result.nodes <= 1); // DFS counts the root before testing the cutoff.
    assert.deepEqual(result.solutions, []);
  }

  const route = puzzle.clues.some(c => c.type === 'solitude' || c.type === 'mismatch');
  for (const order of ['scan', 'growth', 'full', 'degree', 'probe', 'deep', 'route'] as const) {
    for (const [end, budget, limit] of [[0, 100], [Infinity, 0], [Infinity, 1], [Infinity, 3],
      [Infinity, 100000, 2], [Infinity, 100000, Infinity]]) {
      const seen = new Set<string>();
      const accept = (labels: Labels) => {
        const k = key(labels);
        assert.ok(expected.has(k), order);
        seen.add(k);
        return seen.size >= limit;
      };
      const result: ReturnType<typeof routeProof> = order === 'route' ? routeProof(engine, root, end, budget, prefer, accept)
        : proofSearch(engine, root, order, end, budget, prefer, accept);
      assert.deepEqual(snapshot(root), before, order);
      if (order === 'route' && !route) {
        assert.equal(result, undefined);
        break;
      }
      assert.ok(result, order);
      assert.ok(result.nodes <= budget);
      if (!end || !budget) {
        assert.equal(result.nodes, 0);
        assert.equal(result.exhausted, false);
      }
      if (result.exhausted) assert.deepEqual(seen, expected);
      if (limit !== undefined) {
        assert.equal(result.exhausted, count < limit);
        assert.equal(seen.size, Math.min(limit, count));
      }
    }
  }
});

for (const id of [
  'GRD-014', // anchor + rose + crossbridge: probeAfter
  'SEC-059', // sectioned + balance: preferAfter
  'AFF-007', 'MET-043', 'QTA-044', 'SEC-054', 'ANC-015', 'REP-020',
  'ANC-026', 'BAL-030', 'FIN-006',
]) test('CP27 official solutions: ' + id, () => {
  const url = new URL('../dlc-puzzle-json/' + id.split('-')[0] + '/' + id + '.json', import.meta.url);
  const engine = createEngine(JSON.parse(readFileSync(url, 'utf8')).levels[0].puzzle);
  const multiple = id === 'ANC-026' || id === 'BAL-030';
  const result = solve(engine, { limit: 2, deadlineMs: Date.now() + 10000 });
  assert.equal(result.aborted, false);
  assert.equal(result.solutions.length, multiple ? 2 : 1);
  assert.equal(new Set(result.solutions.map(key)).size, result.solutions.length);
  for (const labels of result.solutions) assert.ok(verify(engine, labels));
});

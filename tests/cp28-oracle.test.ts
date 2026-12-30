import { pairedFrontier } from '../src/engine/pairedFrontier.ts';
import { tileProof, rectangleProof } from '../src/engine/materialProof.ts';
import { seedProof } from '../src/engine/seedProof.ts';
import { completeSections } from '../src/engine/dlcCover.ts';
import { sectionRows } from '../src/engine/sectionCover.ts';
import { buildEtchedMask } from '../src/engine/rules/dlc.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createEngine, initialState, verify } from '../src/engine/engine.ts';
import { proofSearch } from '../src/engine/proofSearch.ts';
import { routeProof } from '../src/engine/routeProof.ts';
import { solve } from '../src/engine/solver.ts';
import type { State } from '../src/engine/state.ts';
import type { Clue, Labels, Puzzle } from '../src/engine/types.ts';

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
  // Meticulous Match tiles each use the same positive amount of etched glass.
  // This bounds the region count even for the 12-cell symmetric tile case.
  const tileBound = p.clues.some(c => c.type === 'match') && p.clues.some(c => c.type === 'meticulous')
    ? p.etched?.length || Infinity : Infinity;
  const expected = new Set<string>();
  function visit(index: number, next: number) {
    if (index === cells.length) {
      if (tileBound !== Infinity && (tileBound % next || cells.length % next)) return;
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
    for (let value = 0; value <= next && value < tileBound; value++) {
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

const sections: typeof routeProof = (e, root, end, budget, _, accept) => {
  const r = completeSections(e, root, end, 100000, budget);
  if (!r) return;
  const stopped = r.solutions.some(accept);
  return { nodes: r.nodes, exhausted: !stopped && !r.aborted };
};
const sample: typeof routeProof = (e, root, end, budget, prefer, accept) =>
  proofSearch(e, root, 'sample', end, budget, prefer, accept);

const two: Clue = { type: 'sectioned', count: 2 };
const box: Clue = { type: 'etchedBoxy' };
const meticulous: Clue = { type: 'meticulous' };
const quota = (cell: number, value: number): Clue => ({ type: 'areaAffinity', material: 'etched', cell, value });
const equal = (cell: number): Clue => ({ type: 'balance', lean: 'equal', cell });
const rose = (...cells: number[]): Clue => ({ type: 'rose', symbolCount: cells.length / 2,
  symbols: cells.map((cell, i) => ({ cell, symbol: i >> 1 })) });
const rectangle: Puzzle = { width: 3, height: 3, etched: [0, 1, 2],
  clues: [two, box, quota(6, 1), quota(8, 2)] };
const anchors: Clue[] = [{ type: 'solitude' }, { type: 'anchor', cell: 0, side: 'down' },
  { type: 'anchor', cell: 1, side: 'right' }];
const gem: Clue = { type: 'gemini', edge: { a: 0, b: 1 } };
const open: Puzzle = { width: 3, height: 3, clues: [] };

function parity(name: string, method: typeof routeProof, puzzle: Puzzle, minimum = 1) {
  test('CP28 exhaustive parity: ' + name, () => {
    const e = createEngine(puzzle);
    const root = initialState(e);
    assert.ok(root);
    const before = snapshot(root);
    const expected = partitions(puzzle);
    assert.ok(expected.size >= minimum, 'fixture needs more solutions: ' + expected.size);
    // Interrupt before entry, during expansion and on the first witness. Each
    // retry starts at the same root and must still enumerate every partition.
    for (const [end, budget, limit] of [[0, 100], [Infinity, 0], [Infinity, 1],
      [Infinity, 3], [Infinity, 1000000, 1], [Infinity, 1000000, Infinity]]) {
      const seen = new Set<string>();
      const result = method(e, root, end, budget, undefined, labels => {
        const k = key(labels);
        assert.ok(expected.has(k), k);
        seen.add(k);
        return seen.size >= limit;
      });
      assert.deepEqual(snapshot(root), before);
      assert.ok(result, 'strategy declined');
      assert.ok(result.nodes <= budget);
      if (!end || !budget) assert.equal(result.exhausted, false);
      if (result.exhausted) assert.deepEqual(seen, expected);
      if (limit !== undefined) {
        assert.equal(seen.size, Math.min(limit, expected.size));
        assert.equal(result.exhausted, expected.size < limit);
      }
    }
    const r = solve(e, { limit: expected.size + 1, nodeLimit: 1000000 });
    assert.equal(r.aborted, false);
    assert.equal(r.solutions.length, expected.size);
    assert.deepEqual(new Set(r.solutions.map(key)), expected);
  });
}

parity('frontier sibling profiles after failed edge completions', pairedFrontier,
  { ...replicas(0, 8, 2, 5), height: 3, walls: [{ a: 0, b: 1 }] }, 2);
parity('frontier multiple completions', pairedFrontier, replicas(2, 5, 0, 1), 5);
parity('frontier dead geometry', pairedFrontier, replicas(5, 1, 0, 4), 0);
parity('small connected material-preserving tiles', tileProof,
  { width: 3, height: 2, etched: [0, 5], clues: [meticulous, { type: 'match' }] }, 2);
parity('size-six tiles with symmetric etched dominoes', tileProof,
  { width: 6, height: 2, etched: [0, 1, 4, 5], clues: [meticulous, { type: 'match' }] }, 2);
parity('rectangle chord pruning and reachable fill colors', rectangleProof, rectangle, 2);
parity('tight section contacts', seedProof, { width: 3, height: 2, etched: [0, 1, 2],
  walls: [{ a: 1, b: 4 }], clues: [two, quota(3, 1), quota(5, 2)] });
parity('articulation between required Rose occurrences', seedProof,
  { ...open, holes: [1], clues: [rose(0, 2, 3, 4)] }, 4);
parity('unjoined extra polyomino placeholders', seedProof, { ...open, etched: [0, 1, 2],
  walls: [{ a: 6, b: 7 }], clues: [
    { type: 'polyominoAffinity', material: 'etched', cell: 3, shape: '0,0' },
    { type: 'polyominoAffinity', material: 'etched', cell: 5, shape: '0,0;1,0' }] }, 3);
parity('union over Rose fence colors and rotations', seedProof,
  { ...open, clues: [rose(0, 8, 2, 6), { type: 'fenceShape', cell: 4, sides: 3 }] }, 2);
for (const holes of [[], [0], [4]]) {
  // (3,0) projects off-board twice. At waste == 2 its two other images
  // force (3,1) into the equal region, even near a missing neighbor.
  parity('sparse Balance boundary, holes ' + holes, seedProof, { width: 4, height: 2,
    holes, etched: [5, 7], clues: [rose(1, 3), equal(3)] });
}
parity('both bridge diagonals', routeProof, { ...open,
  clues: [...anchors, { type: 'crossbridge', x: 1, y: 1, pair: 'main' }] });
parity('chord counters unwind and sibling step buffers survive recursion', routeProof,
  { ...open, clues: anchors }, 2);
parity('balanced box section bound', sections, { width: 3, height: 2, etched: [0, 1, 2],
  clues: [two, box, equal(3), equal(4), equal(5)] }, 2);
parity('meticulous Gemini twins', sections, { width: 2, height: 3, etched: [0, 1],
  clues: [two, meticulous, gem] });
parity('three sections and meticulous twins', sections, { width: 2, height: 3, etched: [2, 3],
  clues: [{ type: 'sectioned', count: 3 }, meticulous, gem] });
parity('sample keeps both branches across twelve surviving splits', sample, open, 1000);


test('CP28 frontier rejects unsupported geometry and terminal multiplicities', () => {
  const p = replicas(0, 1, 2, 5);
  for (const puzzle of [{ ...p, holes: [4] }, { ...p, cornerBridges: [{ a: 0, b: 4 }] },
    { ...p, width: 12 }, replicas(0, 1, 2)]) {
    const e = createEngine(puzzle);
    const root = initialState(e, { propagate: false });
    assert.ok(root);
    assert.equal(pairedFrontier(e, root, Infinity, 100, undefined, () => assert.fail()), undefined);
  }
  // Eleven top plugs and the left plug. Slot 11 encodes as digit 19.
  const largest = Array.from({ length: 12 }).reduce<number>(n => n * 20 + 19, 0);
  assert.ok(largest < 2 ** 53);
  assert.equal(BigInt(largest), 20n ** 12n - 1n);
});

test('CP28 rectangle quotas must be positive, distinct and consume all etched cells', () => {
  for (const [a, b] of [[0, 3], [1, 1], [1, 3], [2, 2]]) {
    const e = createEngine({ ...rectangle, etched: a === b ? (a === 1 ? [0, 1] : [0, 1, 2, 3]) : rectangle.etched,
      clues: [two, box, quota(6, a), quota(8, b)] });
    const root = initialState(e, { propagate: false });
    assert.ok(root);
    assert.equal(rectangleProof(e, root, Infinity, 100, undefined, () => assert.fail()), undefined);
  }
});

test('CP28 section rows default to arbitrary shapes and extend L prefixes into rectangles', () => {
  const e = createEngine({ ...open, etched: [0, 1, 3, 4], clues: [two] });
  const root = initialState(e)!;
  const mask = buildEtchedMask(e.grid, e.puzzle.etched);
  function collect(...flag: [boolean?]) {
    const rows = new Set<string>();
    sectionRows(e, root, mask, 2, false, 9, () => {}, cells => {
      rows.add([...cells].sort().join(','));
    }, ...flag);
    return rows;
  }
  const all = collect(), boxes = collect(true);
  assert.deepEqual(all, collect(false));
  assert.ok(all.has('0,1,2,3'));
  assert.ok(!boxes.has('0,1,2,3'));
  assert.ok(boxes.has('0,1,2,3,4'));
});

test('CP28 discovery deadline releases only after a verified witness', t => {
  const e = createEngine({ width: 3, height: 1, clues: [] });
  const root = initialState(e)!;
  const before = snapshot(root);
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  for (const release of [undefined, 20]) {
    now = 0;
    const found = new Set<string>();
    const r = proofSearch(e, root, 'sample', 10, 100, undefined, labels => {
      assert.ok(verify(e, labels));
      found.add(key(labels));
      now = 11;
      return false;
    }, release);
    assert.equal(r.exhausted, release !== undefined);
    assert.equal(found.size, release ? 4 : 1);
    assert.deepEqual(snapshot(root), before);
  }
  for (const opts of [{ nodeLimit: 0 }, { deadlineMs: now }, { nodeLimit: 1 }]) {
    const result = solve(open, opts);
    assert.ok(result.aborted);
    assert.ok(result.solutions.length < 2);
  }
});

for (const id of 'SEC-052 SUB-024 ANC-046 BAL-016 REP-070 MET-057 TSQ-024 TSQ-037 TSQ-053 ANC-026 BAL-030 GRD-015'.split(' ')) {
  test('CP28 official regression: ' + id, () => {
    const url = new URL('../dlc-puzzle-json/' + id.slice(0, 3) + '/' + id + '.json', import.meta.url);
    const e = createEngine(JSON.parse(readFileSync(url, 'utf8')).levels[0].puzzle);
    const discovery = id === 'GRD-015';
    const multiple = id === 'ANC-026' || id === 'BAL-030';
    // Keep the two-answer dispatch for GRD-015. The regression was loss of
    // its first witness while spending a five-second uniqueness budget.
    const r = solve(e, { limit: 2, deadlineMs: Date.now() + (discovery ? 5000 : 10000) });
    if (!discovery) assert.equal(r.aborted, false);
    assert.equal(r.solutions.length, multiple ? 2 : 1);
    assert.equal(new Set(r.solutions.map(key)).size, r.solutions.length);
    for (const labels of r.solutions) assert.ok(verify(e, labels));
  });
}

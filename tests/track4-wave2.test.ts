import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { boundaryCases } from '../src/engine/boundaryCases.ts';
import { createEngine, initialState, propagate, verify } from '../src/engine/engine.ts';
import { solveLogically } from '../src/engine/logical.ts';
import { solve } from '../src/engine/solver.ts';
import { JOIN, WALL, type State } from '../src/engine/state.ts';
import type { Puzzle } from '../src/engine/types.ts';

test('component alternatives preserve all five completions and abandon an expired comparison', () => {
  const p: Puzzle = { width: 3, height: 2, etched: [0, 5], clues: [
    { type: 'balance', cell: 2, lean: 'pristine' }, { type: 'anchor', cell: 0, side: 'down' },
    { type: 'crossbridge', x: 1, y: 1, pair: 'main' },
  ] };
  const engine = createEngine(p), g = engine.grid;
  const root = initialState(engine, { propagate: false });
  assert(root);
  const before = root.edge.slice();
  const all = solve(p, { limit: 6 });
  assert(!all.aborted && all.solutions.length === 5);
  assert.deepEqual(boundaryCases(engine, root, 0), []);
  const marks = boundaryCases(engine, root, Infinity);
  assert(marks.some(d => d.value === WALL));
  for (const { edge, value } of marks) for (const l of all.solutions) {
    assert.equal(value, l[g.edgeA[edge]] === l[g.edgeB[edge]] ? JOIN : WALL);
  }
  assert.deepEqual(root.edge, before);
});

test('Boxy and Replicas do not borrow closure or merge facts across equal-size sibling trials', () => {
  const p: Puzzle = { width: 4, height: 3, clues: [
    { type: 'boxy' }, { type: 'replicas', cell: 0, symbol: 0 },
    { type: 'replicas', cell: 11, symbol: 0 }, { type: 'replicas', cell: 6, symbol: 1 },
  ] };
  const engine = createEngine(p), root = initialState(engine);
  assert(root);
  const snapshot = root.edge.slice();
  for (const e of root.edge.keys()) if (!root.edge[e]) for (const v of [JOIN, WALL] as const) {
    const child: State = root.clone();
    const freshEngine = createEngine(structuredClone(p)), fresh = initialState(freshEngine);
    assert(fresh);
    const ok: boolean = child.setEdge(e, v) && propagate(engine, child);
    assert.equal(ok, fresh.setEdge(e, v) && propagate(freshEngine, fresh));
    if (ok) assert.deepEqual(child.edge, fresh.edge);
  }
  assert.deepEqual(root.edge, snapshot);
});

for (const id of ['TSQ-002', 'SUB-017']) test(id + ' solves with timed single-layer retries available', () => {
  const p = JSON.parse(readFileSync('dlc-puzzle-json/' + id.split('-')[0] + '/' + id + '.json', 'utf8')).levels[0].puzzle;
  const result = solveLogically(p, { deadlineMs: Date.now() + 5000 });
  assert(result.solved && !result.broken && result.labels && verify(createEngine(p), result.labels));
});

test('short local tables do not leave Original boards stalled before the deadline', () => {
  const { levels } = JSON.parse(readFileSync('public/presets/betaller.json', 'utf8'));
  for (const id of [
    'Zone2/1-area-numbers/0710', 'Zone2/5-minmax/1351', 'Zone3/2-loopy/0209',
    'Zone3/6-compass-main/0373', 'Zone3/8-endgame/1322',
  ]) {
    const { puzzle } = levels.find((level: { id: string }) => level.id === id);
    const engine = createEngine(puzzle);
    const deadlineMs = Date.now() + 800;
    const result = solveLogically(engine, { deadlineMs });
    const remaining = deadlineMs - Date.now();
    assert(!result.broken, id);
    if (result.solved) assert(result.labels && verify(engine, result.labels), id);
    else assert(remaining <= 0, id + ' stalled with ' + remaining + ' ms left');
  }
});

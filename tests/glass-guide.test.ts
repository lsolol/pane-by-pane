import assert from 'node:assert/strict';
import test from 'node:test';
import { createEngine } from '../src/engine/engine.ts';
import { JOIN, WALL } from '../src/engine/state.ts';
import type { Puzzle } from '../src/engine/types.ts';
import { explainWalkthroughStep, type WalkthroughStep } from '../src/engine/walkthrough.ts';
import { checkCompletion, findViolations } from '../src/web/analysis.ts';
import { PlayerState, WALL as BORDER } from '../src/web/model.ts';
import { playerStateFromEdges } from '../src/web/walkthroughUi.ts';
import { uniqueRuleClues } from '../src/web/ruleHelp.ts';

test('Playback, border completion and old saves share the two bridge channels', () => {
  const puzzle: Puzzle = { width: 2, height: 2, clues: [{ type: 'crossbridge', x: 1, y: 1, pair: 'main' }] };
  const engine = createEngine(puzzle);
  const edges = Uint8Array.from([WALL, WALL, WALL, WALL, JOIN, JOIN]);
  const ps = playerStateFromEdges(puzzle, edges);
  assert.equal(ps.grid, engine.grid);
  assert.equal(ps.paint[0], ps.paint[3]);
  assert.equal(ps.paint[1], ps.paint[2]);
  assert.notEqual(ps.paint[0], ps.paint[1]);
  assert.equal(checkCompletion(engine, ps).done, true);
  assert.equal(findViolations(puzzle, ps).cells.size, 0);
  ps.setEdge(4, BORDER);
  assert.ok(!ps.isWall(4));
  const saved = ps.serialize();
  assert.equal(JSON.parse(saved).edge.length, 4);
  const restored = new PlayerState(puzzle);
  assert.ok(restored.deserialize(saved));
  assert.equal(restored.edge.length, 6);
  assert.equal(restored.paint[0], restored.paint[3]);
  assert.equal(checkCompletion(engine, restored).done, true);
  restored.paint[3] = 99;
  assert.ok(findViolations(puzzle, restored).cells.has(0));
});

test('Individual jump links connect regions across a hole in the walkthrough', () => {
  const p: Puzzle = { width: 3, height: 1, holes: [1], clues: [], cornerBridges: [{ a: 0, b: 2 }] };
  const ps = playerStateFromEdges(p, Uint8Array.of(JOIN));
  assert.equal(ps.paint[0], ps.paint[2]);
  assert.ok(ps.paint[0]);
  assert.equal(checkCompletion(createEngine(p), ps).done, true);
});

test('A Meticulous comparison distinguishes identical outlines with different etching', () => {
  const p: Puzzle = {
    width: 2,
    height: 2,
    etched: [0],
    clues: [{ type: 'meticulous' }, { type: 'mismatch' }],
  };
  const ps = new PlayerState(p);
  ps.paint.set([1, 1, 2, 2]);
  assert.equal(checkCompletion(createEngine(p), ps).done, true);
  assert.equal(findViolations(p, ps).cells.size, 0);
});

test('Rule descriptions combine each material range independently', () => {
  assert.deepEqual(
    uniqueRuleClues([
      { type: 'pristineRange', min: 1 },
      { type: 'etchedRange', min: 2 },
      { type: 'pristineRange', max: 3 },
      { type: 'etchedRange', max: 4 },
    ]),
    [
      { type: 'pristineRange', min: 1, max: 3 },
      { type: 'etchedRange', min: 2, max: 4 },
    ]
  );
});

test('Step explanations respect the actual mark and distinguish mixed edge actions', () => {
  const p: Puzzle = { width: 2, height: 2, clues: [] };
  const g = createEngine(p).grid;
  const step: WalkthroughStep = {
    index: 1,
    tier: 2,
    technique: 'calipers-bounds',
    lessonId: 'dlcCalipersSpan',
    weight: 1,
    beforeEdges: new Uint8Array(4),
    afterEdges: new Uint8Array(4),
    deducedEdges: [{ edge: 0, value: JOIN }],
    focusCells: [],
    focusEdges: [],
    focusVertices: [],
  };
  const summary = (data: Partial<WalkthroughStep>) =>
    explainWalkthroughStep({ ...step, ...data }, p, g, 'en').summary;
  assert.match(summary({}), /Keep the route open/);
  assert.doesNotMatch(
    summary({ technique: 'affinity-reach', deducedEdges: [{ edge: 0, value: WALL }] }),
    /must join/
  );
  assert.match(summary({ technique: 'region-options', outline: { anchor: 0, count: 2 } }), /Both cells/);
  assert.match(
    summary({
      technique: 'region-options',
      outline: { anchor: 0, count: 2 },
      deducedEdges: [{ edge: 0, value: WALL }],
    }),
    /outside/
  );
  assert.match(
    summary({
      technique: 'replicas-place',
      deducedEdges: [
        { edge: 0, value: JOIN },
        { edge: 1, value: WALL },
      ],
    }),
    /join R1C1.*border R1C1/
  );
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { coverSupport } from '../src/engine/cover.ts';
import { stripSupport } from '../src/engine/strip.ts';
import { createEngine, initialState, verify } from '../src/engine/engine.ts';
import { JOIN, WALL, State } from '../src/engine/state.ts';
import type { Puzzle } from '../src/engine/types.ts';
import { buildWalkthrough, explainWalkthroughStep } from '../src/engine/walkthrough.ts';

const file = 'public/presets/betaller.json';
const pack: { id: string; puzzle: Puzzle }[] = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).levels : [];
const puzzle = (id: string) => pack.find(l => l.id.endsWith('/' + id))!.puzzle;

test('the failing fence is distinct from the assumption', { skip: !pack.length }, () => {
  const p = puzzle('0618');
  // Independent clues may now occupy separate cards before this contradiction.
  const s = buildWalkthrough(p).steps.find(step => step.contradictionChain?.clueCell === 42);
  assert.ok(s);
  const chain = s.contradictionChain!;
  assert.equal(chain.clueCell, 42);
  assert.deepEqual(new Set(chain.linkedSides), new Set([50, 41]));
  assert.equal(chain.conflictEdges.length, 2);
  const grid = createEngine(p).grid;
  for (const { edge } of chain.conflictEdges) assert.ok([grid.edgeA[edge], grid.edgeB[edge]].includes(42));
  for (const lang of ['zh', 'en', 'ko'] as const) {
    const { summary } = explainWalkthroughStep(s, p, grid, lang);
    for (const cell of ['R6C3', 'R6C2', 'R7C3', 'R7C2']) assert.ok(summary.includes(cell), summary);
  }
});

test('Match lists divisors and gives the evidence for rejecting them', { skip: !pack.length }, () => {
  for (const [id, factors] of [['0254', '1, 2, 4, 5, 10, 20'], ['0960', '1, 2, 4, 23, 46, 92'], ['0372', '1, 2, 3, 6, 9, 18']]) {
    const p = puzzle(id), g = createEngine(p).grid;
    const trace = buildWalkthrough(p);
    assert.ok(trace.solved && !trace.usedSearchFallback, id);
    for (const lang of ['zh', 'en', 'ko'] as const) {
      const text = explainWalkthroughStep(trace.steps[0], p, g, lang).summary;
      assert.ok(text.replaceAll('、', ', ').includes(factors), text);
    }
    if (id === '0960') {
      const twin = trace.steps.find(s => s.technique === 'match-twins')!;
      assert.equal(twin.deducedEdges.length, 1);
      assert.match(explainWalkthroughStep(twin, p, g, 'en').summary, /R1C1 → R10C2/);
    }
    if (id === '0372') assert.match(explainWalkthroughStep(trace.steps[0], p, g, 'en').summary, /domino/);
  }
});

test('every valid small-board partition survives both tables in every sweep direction', () => {
  const boards: Puzzle[] = [
    { width: 3, height: 2, clues: [{ type: 'range', min: 2, max: 2 }] },
    { width: 3, height: 2, clues: [{ type: 'watchtower', x: 1, y: 1, count: 3 }] },
    { width: 3, height: 2, clues: [{ type: 'compass', cell: 1, up: 0, left: 0, right: 1, down: 1 }] },
    { width: 3, height: 2, clues: [{ type: 'areaNumber', cell: 0, value: 3 }, { type: 'mismatch' }] },
    { width: 3, height: 2, clues: [{ type: 'rose', symbolCount: 1, symbols: [{ cell: 0, symbol: 0 }, { cell: 1, symbol: 0 }] }] },
    { width: 3, height: 3, holes: [4], clues: [{ type: 'range', min: 2, max: 4 }, { type: 'gemini', edge: { a: 0, b: 1 } }] },
    { width: 3, height: 3, clues: [{ type: 'solitude' }, { type: 'boxy' },
      { type: 'compass', cell: 0, up: 0, left: 0, right: 0, down: 2 },
      { type: 'compass', cell: 8, up: -1, left: 3, right: 0, down: 0 }] },
  ];
  let stripMarks = 0, coverMarks = 0;
  for (const p of boards) {
    const eng = createEngine(p), g = eng.grid;
    const base = initialState(eng, { propagate: false })!;
    assert.deepEqual(stripSupport(eng, base, 0), []);
    assert.deepEqual(coverSupport(eng, base, 0), []);
    const cover = coverSupport(eng, base, Infinity);
    const strip = Array.from({ length: 8 }, (_, i) => stripSupport(eng, base, Infinity, i)).flat();
    coverMarks += cover.length;
    stripMarks += strip.length;
    let valid = 0;
    const marks = [...cover, ...strip];
    masks: for (let mask = 0; mask < 1 << g.edges; mask++) {
      const s = new State(g);
      for (let e = 0; e < g.edges; e++) if (!s.setEdge(e, mask & (1 << e) ? JOIN : WALL)) continue masks;
      if (!verify(eng, s.labels())) continue;
      valid++;
      for (const d of marks) assert.equal(d.value, s.edge[d.edge], JSON.stringify({ p, mask, d }));
    }
    assert.ok(valid, JSON.stringify(p));
  }
  assert.ok(stripMarks && coverMarks);
});

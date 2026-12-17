import assert from 'node:assert/strict';
import test from 'node:test';
import { createEngine } from '../src/engine/engine.ts';
import { nextHint } from '../src/web/analysis.ts';
import { PlayerState } from '../src/web/model.ts';
import { visibleBounds, visibleCell } from '../src/web/boardGeometry.ts';
import { encodeBoard, decodeBoard } from '../src/web/sharedBoard.ts';
import type { PresetLevel } from '../src/presets.ts';
import { M } from '../src/web/i18n.ts';

// The optional Betaller pack is downloaded after CI runs the tests.
// Reproduce #0008's empty first row and single-exit top-left pane.
const first: Pick<PresetLevel, 'puzzle' | 'solution'> = {
  puzzle: {
    width: 5, height: 6, holes: [0, 1, 2, 3, 4, 6],
    clues: [{ type: 'range', min: 2, max: 3 }],
  },
  solution: [
    -1, -1, -1, -1, -1,
     0, -1,  1,  1,  1,
     0,  2,  2,  3,  3,
     4,  5,  6,  7,  8,
     4,  5,  6,  7,  8,
     4,  5,  6,  7,  8,
  ],
};

test('Hints follow the visible top-left pane through all four turns', () => {
  const engine = createEngine(first.puzzle);
  const ps = new PlayerState(first.puzzle);
  assert.deepEqual(visibleBounds(ps.grid), { left: 0, top: 1, width: 5, height: 5 });
  for (const [angle, row, col] of [[0,1,1],[90,1,5],[180,5,5],[270,5,1]] as const) {
    const hint = nextHint(engine, ps, first.solution, angle);
    assert.ok(hint?.kind === 'step');
    assert.deepEqual(hint.region, [5]);
    assert.deepEqual(visibleCell(ps.grid, 5, angle), [row, col]);
    assert.equal(hint.where, M.h.where(M.h.cellAt(row, col)));
  }
});

test('shared boards preserve the exact puzzle independently of generator timing', () => {
  const { puzzle, solution } = first;
  const link = encodeBoard({ puzzle, solution, stars: 4, difficulty: 3 });
  const restored = decodeBoard(new URLSearchParams(new URLSearchParams({ board: link }).toString()).get('board')!, 5, 6);
  assert.deepEqual(restored.puzzle, puzzle);
  assert.equal(restored.stars, 4);
  assert.throws(() => decodeBoard(link, 6, 5));
  assert.throws(() => decodeBoard(encodeBoard({ puzzle, solution: [], stars: 4, difficulty: 3 }), 5, 6));
});

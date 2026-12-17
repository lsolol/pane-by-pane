import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createEngine } from '../src/engine/engine.ts';
import { nextHint } from '../src/web/analysis.ts';
import { PlayerState } from '../src/web/model.ts';
import { visibleBounds, visibleCell } from '../src/web/boardGeometry.ts';
import { encodeBoard, decodeBoard } from '../src/web/sharedBoard.ts';
import type { PresetLevel } from '../src/presets.ts';
import { M } from '../src/web/i18n.ts';

const levels: PresetLevel[] = JSON.parse(readFileSync('public/presets/betaller.json', 'utf8')).levels;
const first = levels.find(l => l.id.endsWith('/0008'))!;

test('0008 hints follow the visible top-left pane through all four turns', () => {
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

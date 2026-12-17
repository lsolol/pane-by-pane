import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { render } from '../src/engine/render.ts';
import type { Puzzle } from '../src/engine/types.ts';
import { isBoardOverlay, isBoardViewportControl } from '../src/web/boardTouch.ts';
import { SCENES } from '../src/web/tipScenes.ts';

/** A minimal element: `closest` walks the given ancestors (tag, #id or .class). */
function element(id: string, ...ancestors: string[]): EventTarget {
  return {
    id,
    closest(selector: string) {
      const wanted = selector.split(',').map((part) => part.trim());
      return ancestors.some((a) => wanted.includes(a)) ? {} : null;
    },
  } as unknown as EventTarget;
}

test('the iOS haptic switch over the board is not treated as a viewport control', () => {
  // On iOS the invisible <input type=checkbox switch id="haptic"> receives every board touch.
  assert.equal(isBoardViewportControl(element('haptic', 'input')), false);
  // Other inputs in the viewport still keep their native behavior.
  assert.equal(isBoardViewportControl(element('', 'input')), true);
});

test('taps on the pause overlay and generation banner do not reach the board', () => {
  assert.equal(isBoardOverlay(element('', 'div', '.pause-card', '.pause-overlay')), true);
  assert.equal(isBoardOverlay(element('gen-banner-text', 'span', '.gen-banner')), true);
  assert.equal(isBoardOverlay(element('board', 'canvas', '#stage')), false);
  assert.equal(isBoardOverlay(null), false);
});

test('ASCII render draws an inequality the same way whatever order its cells are listed in', () => {
  const leftLarger = (edge: { a: number; b: number }, larger: 'a' | 'b'): string =>
    render({ width: 2, height: 1, clues: [{ type: 'inequality', edge, larger }] } as Puzzle);
  assert.equal(leftLarger({ a: 1, b: 0 }, 'b'), leftLarger({ a: 0, b: 1 }, 'a'));
  assert.match(leftLarger({ a: 1, b: 0 }, 'b'), /> /);
  assert.match(leftLarger({ a: 1, b: 0 }, 'a'), /< /);
});

test('tip scenes never mark one edge both as a border and as a join', () => {
  for (const [lesson, scenes] of Object.entries(SCENES)) {
    scenes.forEach((scene, i) => {
      const open = new Set(scene.open ?? []);
      for (const wall of scene.walls ?? []) {
        assert.ok(!open.has(wall), `${lesson}[${i}] edge ${wall} is both a wall and open`);
      }
    });
  }
});

test('area budget tip draws its borders between the two finished regions', () => {
  const scene = SCENES.areaBudget[2];
  const letter = (key: string): string => {
    const [r, c] = key.split(',').map(Number);
    return scene.grid[r][c];
  };
  for (const wall of scene.walls ?? []) {
    const [r, c, dir] = wall.split(',');
    const other = dir === 'R' ? `${r},${Number(c) + 1}` : `${Number(r) + 1},${c}`;
    assert.notEqual(letter(`${r},${c}`), letter(other), `wall ${wall} runs inside one region`);
  }
});

test('`pbp --help` prints the help text and succeeds', () => {
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
  for (const flag of ['--help', '-h']) {
    const run = spawnSync(process.execPath, [cli, flag], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /pbp/);
  }
});

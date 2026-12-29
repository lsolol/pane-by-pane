import type { GlassClue } from './glassClues.ts';
import type { LessonScenes, Scene } from './tipScenes.ts';

export type GlassDiagram = {
  etched?: number[];
  clues?: GlassClue[];
  bridge?: [number, number];
};

// Indices refer to the same cells in every frame. Only the player's
// reasoning changes between stages, never the glass or printed clues.
type Step = [grid: string, focus: number[], walls?: string[], open?: string[], invalid?: boolean];
function stages(glass: GlassDiagram, first: Step, second: Step, last: Step): LessonScenes {
  function draw([layout, cells, walls, open, invalid]: Step): Scene {
    const grid = layout.split('/');
    const w = grid[0].length;
    const focus = cells.map((i) => [Math.floor(i / w), i % w].join(','));
    return { grid, focus, walls, open, invalid, glass };
  }
  return [draw(first), draw(second), draw(last)];
}
const letter = (cell: number, symbol = 0): GlassClue => ({ type: 'replicas', cell, symbol });
const bridgeWalls = ['0,0,R', '0,0,D', '0,1,D', '1,0,R'];
const bothRows = ['0,0,R', '1,0,R'];
const split = ['0,0,D', '0,1,D'];

export const glassScenes = {
  dlcReplicasMatch: stages(
    { clues: [letter(0), letter(1, 1), letter(5)] },
    ['.../...', [0, 1]],
    ['AB./A..', [0, 3, 5], ['0,0,R', '1,0,R'], ['0,0,D']],
    ['ABA/A.A', [2, 5], ['0,0,R', '1,0,R', '0,1,R', '1,1,R'], ['0,0,D', '0,2,D']]
  ),
  dlcCalipersSpan: stages(
    { clues: [{ type: 'calipers', cell: 0, aspect: 'tall' }] },
    ['.../.../...', [0]],
    ['AA./.../...', [0, 1], [], ['0,0,R']],
    ['AA./.../...', [2], ['0,1,R'], ['0,0,R']]
  ),
  dlcAnchorPath: stages(
    { clues: [{ type: 'anchor', cell: 4, side: 'up' }] },
    ['.../.../...', [4]],
    ['.../.../...', [1], ['1,0,R', '1,1,R', '1,1,D']],
    ['.A./.A./...', [1, 4], ['1,0,R', '1,1,R', '1,1,D'], ['0,1,D']]
  ),
  dlcBalloonExclude: stages(
    { clues: [{ type: 'balloon', cell: 4, side: 'up' }] },
    ['.../.../...', [4]],
    ['.../.../...', [0, 1, 2]],
    ['.../.../...', [1, 4], ['0,1,D']]
  ),
  dlcBalanceCount: stages(
    { etched: [0, 1, 4], clues: [{ type: 'balance', cell: 1, lean: 'equal' }] },
    ['.../...', [1]],
    ['AA./A..', [0, 1, 3], [], ['0,0,R', '0,0,D']],
    ['AAA/A..', [2], ['0,1,D', '1,0,R'], ['0,0,R', '0,0,D', '0,1,R']]
  ),
  dlcSectionedBounds: stages(
    { etched: [0, 1] },
    ['../..', [0, 1]],
    ['../..', [2, 3]],
    ['../..', [0, 2], split]
  ),
  dlcSubmatchShape: stages(
    { etched: [0, 1] },
    ['../..', [0, 1]],
    ['AA/..', [2, 3], [], ['0,0,R']],
    ['AA/AA', [0, 1, 2, 3], [], [...bothRows, ...split]]
  ),
  dlcAreaAffinityCap: stages(
    { etched: [0, 1, 2], clues: [{ type: 'areaAffinity', cell: 0, material: 'etched', value: 2 }] },
    ['.../...', [0]],
    ['AA./...', [0, 1], [], ['0,0,R']],
    ['AA./...', [1, 2], ['0,1,R'], ['0,0,R']]
  ),
  dlcPolyAffinityFit: stages(
    { etched: [0, 2], clues: [{ type: 'polyominoAffinity', cell: 1, material: 'etched', shape: '0,0;2,0' }] },
    ['.../...', [1]],
    ['.../...', [0, 2]],
    ['AAA/...', [0, 2], [], ['0,0,R', '0,1,R']]
  ),
  dlcEtchedQuota: stages(
    { etched: [0, 1, 2, 5] },
    ['.../...', [0, 1]],
    ['AA./...', [0, 1], [], ['0,0,R']],
    ['AA./...', [1, 2], ['0,1,R'], ['0,0,R']]
  ),
  dlcMeticulousMatch: stages(
    { etched: [0, 5], clues: [letter(0), letter(3)] },
    ['AAA/...', [0]],
    ['AAA/BBB', [3, 4, 5]],
    ['AAA/BBB', [0, 5], ['0,0,D', '0,1,D', '0,2,D'], [], true]
  ),
  dlcCrossbridge: stages(
    { bridge: [1, 1] },
    ['../..', [0, 3], bridgeWalls],
    ['A./.A', [1, 2], bridgeWalls],
    ['AB/BA', [0, 3], bridgeWalls]
  ),
  dlcEtchedBoxy: stages(
    { etched: [0, 1, 3, 4] },
    ['AA./...', [0, 1], [], ['0,0,R']],
    ['AA./A..', [0, 1, 3], [], ['0,0,R', '0,0,D']],
    ['AA./AA.', [4], [], ['0,0,R', '0,0,D', '0,1,D', '1,0,R']]
  ),
  replicaFusion: stages(
    { clues: [letter(0), letter(1)] },
    ['../..', [0, 1]],
    ['AB/AB', [0, 1], ['0,0,R', '1,0,R'], [], true],
    ['AA/..', [0, 1], [], ['0,0,R']]
  ),
  replicaBudget: stages(
    { clues: [letter(0), letter(1), letter(4, 1), letter(2, 2), letter(5, 2)] },
    ['.../#..', [0, 1]],
    ['.../#..', [2, 5]],
    ['AAC/#BC', [0, 1], ['0,1,R', '0,1,D', '1,1,R'], ['0,0,R', '0,2,D']]
  ),
  bridgeTally: stages(
    {
      bridge: [1, 1],
      etched: [0, 4, 5],
      clues: [{ type: 'areaAffinity', cell: 0, material: 'etched', value: 2 }],
    },
    ['.../...', [0], bridgeWalls],
    ['A../.A.', [0, 4], bridgeWalls],
    ['A../.A.', [4, 5], [...bridgeWalls, '1,1,R']]
  ),
  balanceConflict: stages(
    {
      etched: [0, 3],
      clues: [
        { type: 'balance', cell: 0, lean: 'etched' },
        { type: 'balance', cell: 1, lean: 'equal' },
      ],
    },
    ['../..', [0]],
    ['../..', [1]],
    ['../..', [0, 1], ['0,0,R']]
  ),
  equalSections: stages(
    { etched: [0, 1, 5] },
    ['.../...', [0, 1, 5]],
    ['.../...', [0, 1, 3], ['0,1,R', '1,0,R']],
    ['.../...', [0, 1, 3], ['0,1,R', '1,0,R'], ['0,1,D']]
  ),
  sectionBudget: stages(
    { etched: [0, 1, 3, 4] },
    ['.../.../.../...', [0, 1, 3, 4]],
    ['.../.../.../...', [1, 2, 3, 4, 5, 6, 7]],
    ['.../.../.../...', [1, 2, 3, 4, 5, 6, 7], [], ['0,1,R', '1,0,D', '1,1,R', '1,1,D']]
  ),
  sectionSingles: stages(
    { etched: [0, 1, 4, 5] },
    ['.../...', [0, 1, 2]],
    ['AA./...', [0, 1], [], ['0,0,R'], true],
    ['.../...', [0, 1], ['0,0,R']]
  ),
  quotaIsland: stages(
    { etched: [0, 2, 3, 5] },
    ['4../...', [0, 2, 3, 5]],
    ['4../...', [0]],
    ['4.B/..B', [2, 5], ['0,1,R', '1,1,R'], ['0,2,D']]
  ),
  quotaPocket: stages(
    { etched: [0, 2, 3, 5] },
    ['.../...', [0, 2, 3], ['1,0,R', '0,1,D']],
    ['.../...', [0, 1, 2, 3], ['0,2,D', '1,0,R', '0,1,D'], [], true],
    ['.../...', [2, 5], ['1,0,R', '0,1,D'], ['0,2,D']]
  ),
  anchorBalloon: stages(
    {
      clues: [
        { type: 'anchor', cell: 3, side: 'up' },
        { type: 'balloon', cell: 4, side: 'up' },
      ],
    },
    ['.../...', [3]],
    ['.../...', [4]],
    ['.../...', [3, 4], ['1,0,R']]
  ),
  caliperFactors: stages(
    { clues: [{ type: 'calipers', cell: 0, aspect: 'tall' }] },
    ['.6./.../...', [0, 1], [], ['0,0,R']],
    ['A6A/AAA/...', [0, 2, 3, 5], [], [], true],
    [
      'A6./AA./AA.',
      [0, 1, 3, 4, 6, 7],
      ['0,1,R', '1,1,R', '2,1,R'],
      ['0,0,R', '1,0,R', '2,0,R', '0,0,D', '1,0,D', '0,1,D', '1,1,D'],
    ]
  ),
  affinityConflict: stages(
    {
      etched: [0, 2, 4],
      clues: [
        { type: 'areaAffinity', cell: 0, material: 'etched', value: 1 },
        { type: 'areaAffinity', cell: 1, material: 'etched', value: 2 },
      ],
    },
    ['.../...', [0]],
    ['.../...', [1]],
    ['.../...', [0, 1], ['0,0,R']]
  ),
  sharedBend: stages(
    { etched: [0, 1, 3] },
    ['.../...', [0, 1, 3]],
    ['AA./A..', [2, 4, 5]],
    ['AAA/AAA', [2, 4, 5], [], ['0,0,R', '0,0,D', '0,1,R', '0,2,D', '1,1,R']]
  ),
  compassRemainder: stages(
    {},
    ['.../5../...', [4]],
    ['.../5A./...', [3, 4], [], ['1,0,R']],
    ['.../5A./...', [5, 7], ['1,1,R', '1,1,D'], ['1,0,R']]
  ),
  tetrominoParity: stages(
    {},
    ['010/101/010', [0, 2, 4]],
    ['010/101/010', [0, 1, 2, 4]],
    ['010/101/010', [0, 1, 2, 4]]
  ),
} satisfies Record<string, LessonScenes>;
for (const scene of glassScenes.compassRemainder) {
  scene.cellClues = [{ type: 'compass', r: 1, c: 1, up: 3, right: -1, down: -1, left: -1 }];
}

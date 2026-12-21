import type { ExtraTipId } from './tipCatalog.ts';
import type { TipId } from './beginnerTips.ts';

/**
 * Cell-based teaching stages, entirely detached from current puzzle state.
 * Borders are internal cell edges: row,column,R or row,column,D.
 * An "open" edge is a confirmed join. "focus" lists highlighted row,column cells.
 * Authentic clue graphics are rendered via cellClues / edgeClues / vertexClues.
 */
export type SceneCellClue =
  | { r: number; c: number; type: 'fenceShape'; sides: number }
  | { r: number; c: number; type: 'palisade'; sides: number }
  | { r: number; c: number; type: 'compass'; up: number; right: number; down: number; left: number }
  | { r: number; c: number; type: 'rose'; symbol: number }
  | { r: number; c: number; type: 'polyomino'; shape: string };

export type SceneEdgeClue =
  | { edge: string; type: 'gemini' | 'delta' }
  | { edge: string; type: 'inequality'; dir: 'left' | 'right' | 'up' | 'down' }
  | { edge: string; type: 'difference'; value: number };

export type SceneVertexClue = { r: number; c: number; count: number };

export type Scene = {
  grid: readonly string[];
  walls?: readonly string[];
  open?: readonly string[];
  focus?: readonly string[];
  vertex?: string;
  invalid?: boolean;
  cellClues?: readonly SceneCellClue[];
  edgeClues?: readonly SceneEdgeClue[];
  vertexClues?: readonly SceneVertexClue[];
};

export type LessonId = TipId | ExtraTipId;
export type LessonScenes = readonly [Scene, Scene, Scene];

type SceneExtras = {
  cellClues?: readonly SceneCellClue[];
  edgeClues?: readonly SceneEdgeClue[];
  vertexClues?: readonly SceneVertexClue[];
};

const frame = (
  grid: string[],
  walls: string[] = [],
  open: string[] = [],
  focus: string[] = [],
  vertex?: string,
  invalid?: boolean,
  extras?: SceneExtras,
): Scene => ({
  grid,
  walls,
  open,
  focus,
  vertex,
  invalid,
  ...(extras?.cellClues ? { cellClues: extras.cellClues } : {}),
  ...(extras?.edgeClues ? { edgeClues: extras.edgeClues } : {}),
  ...(extras?.vertexClues ? { vertexClues: extras.vertexClues } : {}),
});

const v = (...s: string[]) => s;

export const SCENES: Record<LessonId, LessonScenes> = {
  vertex: [
    frame(v('..', '..'), v('0,0,R', '0,0,D', '0,1,D')),
    frame(v('..', '..'), v('0,0,R', '0,0,D', '0,1,D'), [], ['1,1']),
    frame(v('..', '..'), v('0,0,R', '0,0,D', '0,1,D', '1,0,R'), [], ['1,0', '1,1']),
  ],
  parity: [
    frame(v('00000', '0...0', '0...0', '0...0', '00000'), [], [], ['0,0', '4,4']),
    frame(v('00000', '01110', '01.10', '01110', '00000'), [], [], ['1,1', '3,3']),
    frame(v('00000', '01110', '01010', '01110', '00000'), [], [], ['2,2']),
  ],
  exit: [
    frame(v('AA..', 'AA..', '....'), v('0,1,R', '1,0,D', '1,1,D'), [], ['0,0', '1,1']),
    frame(v('AA..', 'AA..', '....'), v('0,1,R', '1,0,D', '1,1,D'), [], ['1,1', '1,2']),
    frame(v('AA..', 'AAA.', '....'), v('0,1,R', '1,0,D', '1,1,D'), v('1,1,R'), ['1,2']),
  ],
  border: [
    frame(v('AAAB', 'AAAB', 'AABB', 'ABBB')),
    frame(v('AAAB', 'AAAB', 'AABB', 'ABBB'), [], [], ['1,2', '2,1']),
    frame(v('AAAB', 'AAAB', 'AABB', 'ABBB'), [], [], ['2,1', '2,2']),
  ],
  diagonal: [
    frame(v('AB', 'B.'), [], [], ['1,1']),
    frame(v('AB', 'BA'), [], [], ['0,0', '1,1']),
    frame(v('AB', 'BA'), [], [], ['0,0', '1,1'], undefined, true),
  ],
  path: [
    frame(v('#####', 'A...A', '#####'), [], [], ['1,0', '1,4']),
    frame(v('#####', 'A...A', '#####'), [], [], ['1,1', '1,2', '1,3']),
    frame(v('#####', 'AAAAA', '#####'), [], v('1,0,R', '1,1,R', '1,2,R', '1,3,R'), ['1,2']),
  ],
  areaFull: [
    frame(v('AA.', 'AA.', '...'), [], [], ['0,0', '1,1']),
    frame(v('AA.', 'AA.', '...'), [], [], ['0,1', '1,0']),
    frame(v('AA.', 'AA.', '...'), v('0,1,R', '1,1,R', '1,0,D', '1,1,D'), [], ['1,1']),
  ],
  areaRemainder: [
    frame(v('....', '....'), [], [], ['0,0']),
    frame(v('....', '....'), [], [], ['0,0', '0,1', '0,2', '0,3', '1,0', '1,1', '1,2', '1,3']),
    frame(v('....', '....'), [], [], ['0,0', '1,3'], undefined, true),
  ],
  fenceRotate: [
    frame(v('...', '...', '...'), [], [], ['1,1'], undefined, undefined, {
      cellClues: [{ r: 1, c: 1, type: 'fenceShape', sides: 3 }],
    }),
    frame(v('...', '...', '...'), v('1,1,R'), v('0,1,D'), ['1,1'], undefined, undefined, {
      cellClues: [{ r: 1, c: 1, type: 'fenceShape', sides: 3 }],
    }),
    frame(v('...', '...', '...'), v('1,1,R', '1,1,D'), v('0,1,D', '1,0,R'), ['1,1'], undefined, undefined, {
      cellClues: [{ r: 1, c: 1, type: 'fenceShape', sides: 3 }],
    }),
  ],
  fenceOpen: [
    frame(v('...', '...', '...'), [], [], ['1,1'], undefined, undefined, {
      cellClues: [{ r: 1, c: 1, type: 'fenceShape', sides: 5 }],
    }),
    frame(v('...', '...', '...'), v('0,1,D', '1,1,D'), [], ['1,1'], undefined, undefined, {
      cellClues: [{ r: 1, c: 1, type: 'fenceShape', sides: 5 }],
    }),
    frame(v('...', '...', '...'), v('0,1,D', '1,1,D'), v('1,0,R', '1,1,R'), ['1,0', '1,2'], undefined, undefined, {
      cellClues: [{ r: 1, c: 1, type: 'fenceShape', sides: 5 }],
    }),
  ],
  brickyThree: [
    frame(v('..', '..'), v('0,0,R', '0,0,D', '0,1,D')),
    frame(v('..', '..'), v('0,0,R', '0,0,D', '0,1,D'), [], ['1,1']),
    frame(v('..', '..'), v('0,0,R', '0,0,D', '0,1,D'), v('1,0,R'), ['1,0', '1,1']),
  ],
  boxyBounds: [
    frame(v('A..', '...', '..A'), [], [], ['0,0', '2,2']),
    frame(v('A..', '...', '..A'), [], [], ['0,1', '0,2', '1,0', '1,1', '1,2', '2,0', '2,1']),
    frame(v('AAA', 'AAA', 'AAA'), [], [], ['1,1', '1,2', '2,1']),
  ],
  shapeFilter: [
    frame(v('A..', 'A..', '...'), [], [], ['0,0', '1,0'], undefined, undefined, {
      cellClues: [{ r: 0, c: 0, type: 'polyomino', shape: '0,0;0,1;1,1' }],
    }),
    frame(v('A..', 'AA.', '...'), [], [], ['0,0', '1,0', '1,1'], undefined, undefined, {
      cellClues: [{ r: 0, c: 0, type: 'polyomino', shape: '0,0;0,1;1,1' }],
    }),
    frame(v('A..', 'AA.', '...'), [], v('0,0,D', '1,0,R'), ['1,1'], undefined, undefined, {
      cellClues: [{ r: 0, c: 0, type: 'polyomino', shape: '0,0;0,1;1,1' }],
    }),
  ],
  towerExtreme: [
    frame(v('..', '..'), [], [], [], undefined, undefined, {
      vertexClues: [{ r: 1, c: 1, count: 1 }],
    }),
    frame(v('AA', 'AA'), [], [], ['0,0', '1,1'], undefined, undefined, {
      vertexClues: [{ r: 1, c: 1, count: 1 }],
    }),
    frame(v('AB', 'CD'), v('0,0,R', '0,0,D', '0,1,D', '1,0,R'), [], ['0,0', '1,1'], undefined, undefined, {
      vertexClues: [{ r: 1, c: 1, count: 4 }],
    }),
  ],
  compassCount: [
    frame(v('...', '...', '...'), [], [], ['1,1'], undefined, undefined, {
      cellClues: [{ r: 1, c: 1, type: 'compass', up: 3, right: 3, down: 3, left: 3 }],
    }),
    frame(v('AAA', 'AAA', 'AAA'), [], [], ['0,1', '1,0', '1,2', '2,1'], undefined, undefined, {
      cellClues: [{ r: 1, c: 1, type: 'compass', up: 3, right: 3, down: 3, left: 3 }],
    }),
    frame(v('AAA', 'AAA', 'AAA'), [], [], ['0,0', '0,2', '2,0', '2,2'], undefined, undefined, {
      cellClues: [{ r: 1, c: 1, type: 'compass', up: 3, right: 3, down: 3, left: 3 }],
    }),
  ],
  roseSeparate: [
    frame(v('...', '...'), [], [], ['0,0'], undefined, undefined, {
      cellClues: [{ r: 0, c: 0, type: 'rose', symbol: 0 }, { r: 0, c: 1, type: 'rose', symbol: 0 }],
    }),
    frame(v('...', '...'), [], [], ['0,0', '0,1'], undefined, undefined, {
      cellClues: [{ r: 0, c: 0, type: 'rose', symbol: 0 }, { r: 0, c: 1, type: 'rose', symbol: 0 }],
    }),
    frame(v('...', '...'), v('0,0,R'), [], ['0,0', '0,1'], undefined, undefined, {
      cellClues: [{ r: 0, c: 0, type: 'rose', symbol: 0 }, { r: 0, c: 1, type: 'rose', symbol: 0 }],
    }),
  ],
  parityFence: [
    frame(v('.1.', '0.0', '.1.'), [], [], ['1,1'], undefined, undefined, {
      cellClues: [{ r: 1, c: 1, type: 'fenceShape', sides: 5 }],
    }),
    frame(v('.1.', '0.0', '.1.'), v('0,1,D', '1,1,D'), [], ['0,1', '2,1'], undefined, undefined, {
      cellClues: [{ r: 1, c: 1, type: 'fenceShape', sides: 5 }],
    }),
    frame(v('.1.', '0.0', '.1.'), v('0,1,D', '1,1,D'), v('1,0,R', '1,1,R'), ['1,0', '1,2'], undefined, undefined, {
      cellClues: [{ r: 1, c: 1, type: 'fenceShape', sides: 5 }],
    }),
  ],
  sealContradiction: [
    frame(v('...', '...'), [], [], ['0,0', '0,1', '1,0', '1,1']),
    frame(v('AA.', 'AA.', '...'), v('0,1,R', '1,0,D', '1,1,D'), [], ['0,0', '1,1'], undefined, true),
    frame(v('AA.', 'AA.', '...'), v('0,1,R', '1,0,D'), v('1,1,D'), ['1,1', '2,1']),
  ],
  commonOverlap: [
    frame(v('A..', '...', '...'), [], [], ['0,0']),
    frame(v('A..', 'AA.', '...'), [], [], ['0,0', '1,0', '1,1']),
    frame(v('AA.', 'AA.', '...'), [], v('0,0,D', '1,0,R'), ['1,0', '1,1']),
  ],
  areaBudget: [
    frame(v('3..', '..3'), [], [], ['0,0', '1,2']),
    frame(v('AA.', '.BB'), [], [], ['0,0', '1,2']),
    frame(v('AAA', 'BBB'), v('0,0,D', '0,1,D', '0,2,D'), v('0,0,R', '0,1,R', '1,0,R', '1,1,R'), ['0,2', '1,0']),
  ],
  loopyCorner: [
    frame(v('000', '0#.', '0..'), [], [], ['0,0', '0,2']),
    frame(v('000', '0#.', '0..'), [], [], ['0,2', '2,0']),
    frame(v('000', '0#0', '00.'), [], v('0,2,D'), ['0,2', '1,2']),
  ],
  brickySizeSep: [
    frame(v('4.', '.4'), [], [], ['0,0', '1,1']),
    frame(v('4B', 'C4'), v('0,0,R', '0,0,D', '0,1,D', '1,0,R'), [], ['0,0', '1,1'], undefined, true),
    frame(v('44', '44'), [], v('0,0,R', '0,0,D'), ['0,0', '1,1']),
  ],
  fenceSameComp: [
    frame(v('AAA', '...', '...'), [], v('0,0,R', '0,1,R'), ['0,1', '1,1'], undefined, undefined, {
      cellClues: [{ r: 1, c: 1, type: 'fenceShape', sides: 1 }],
    }),
    frame(v('AAA', '...', '...'), [], v('0,0,R', '0,1,R', '0,1,D'), ['1,1'], undefined, undefined, {
      cellClues: [{ r: 1, c: 1, type: 'fenceShape', sides: 1 }],
    }),
    frame(v('AAA', 'AAA', '...'), v('1,1,D'), v('0,1,D', '1,0,R', '1,1,R'), ['1,0', '1,1', '1,2'], undefined, undefined, {
      cellClues: [{ r: 1, c: 1, type: 'fenceShape', sides: 1 }],
    }),
  ],
  fenceCombo: [
    frame(v('...', '...', '...'), [], [], ['1,0', '1,1'], undefined, undefined, {
      cellClues: [
        { r: 1, c: 0, type: 'fenceShape', sides: 5 },
        { r: 1, c: 1, type: 'fenceShape', sides: 5 },
      ],
    }),
    frame(v('...', '...', '...'), v('0,0,D', '1,0,D', '0,1,D', '1,1,D'), [], ['1,0', '1,1'], undefined, undefined, {
      cellClues: [
        { r: 1, c: 0, type: 'fenceShape', sides: 5 },
        { r: 1, c: 1, type: 'fenceShape', sides: 5 },
      ],
    }),
    frame(v('...', '...', '...'), v('0,0,D', '1,0,D', '0,1,D', '1,1,D'), v('1,0,R', '1,1,R'), ['1,0', '1,1'], undefined, undefined, {
      cellClues: [
        { r: 1, c: 0, type: 'fenceShape', sides: 5 },
        { r: 1, c: 1, type: 'fenceShape', sides: 5 },
      ],
    }),
  ],
  fenceDeadEnd: [
    frame(v('....', '....', '....'), [], [], ['1,1', '1,2'], undefined, undefined, {
      cellClues: [
        { r: 1, c: 1, type: 'fenceShape', sides: 7 },
        { r: 1, c: 2, type: 'fenceShape', sides: 7 },
      ],
    }),
    frame(v('....', '....', '....'), v('0,1,D', '1,1,D', '1,0,R', '0,2,D', '1,2,D', '1,2,R'), [], ['1,1', '1,2'], undefined, true, {
      cellClues: [
        { r: 1, c: 1, type: 'fenceShape', sides: 7 },
        { r: 1, c: 2, type: 'fenceShape', sides: 7 },
      ],
    }),
    frame(v('....', '....', '....'), v('1,1,R', '0,1,D', '1,1,D', '0,2,D', '1,2,D'), v('1,0,R', '1,2,R'), ['1,1', '1,2'], undefined, undefined, {
      cellClues: [
        { r: 1, c: 1, type: 'fenceShape', sides: 7 },
        { r: 1, c: 2, type: 'fenceShape', sides: 7 },
      ],
    }),
  ],
  roseNarrowExit: [
    frame(v('...', '#..', '...'), [], [], ['0,0', '1,2'], undefined, undefined, {
      cellClues: [{ r: 0, c: 0, type: 'rose', symbol: 0 }, { r: 1, c: 2, type: 'rose', symbol: 0 }],
    }),
    frame(v('AA.', '##.', '...'), v('0,0,R'), [], ['0,2', '1,2'], undefined, undefined, {
      cellClues: [{ r: 0, c: 0, type: 'rose', symbol: 0 }, { r: 1, c: 2, type: 'rose', symbol: 0 }],
    }),
    frame(v('AAB', '##B', '...'), v('0,0,R', '0,1,R'), [], ['0,2'], undefined, undefined, {
      cellClues: [{ r: 0, c: 0, type: 'rose', symbol: 0 }, { r: 1, c: 2, type: 'rose', symbol: 0 }],
    }),
  ],
  rosePlanarity: [
    frame(v('...', '...'), [], [], ['0,0', '1,2'], undefined, undefined, {
      cellClues: [
        { r: 0, c: 0, type: 'rose', symbol: 0 },
        { r: 0, c: 2, type: 'rose', symbol: 1 },
        { r: 1, c: 0, type: 'rose', symbol: 1 },
        { r: 1, c: 2, type: 'rose', symbol: 0 },
      ],
    }),
    frame(v('.A.', '.B.'), [], [], ['0,1', '1,1'], undefined, true, {
      cellClues: [
        { r: 0, c: 0, type: 'rose', symbol: 0 },
        { r: 0, c: 2, type: 'rose', symbol: 1 },
        { r: 1, c: 0, type: 'rose', symbol: 1 },
        { r: 1, c: 2, type: 'rose', symbol: 0 },
      ],
    }),
    frame(v('AA.', 'BB.'), [], v('0,0,R', '1,0,R'), ['0,1', '1,1'], undefined, undefined, {
      cellClues: [
        { r: 0, c: 0, type: 'rose', symbol: 0 },
        { r: 0, c: 2, type: 'rose', symbol: 1 },
        { r: 1, c: 0, type: 'rose', symbol: 1 },
        { r: 1, c: 2, type: 'rose', symbol: 0 },
      ],
    }),
  ],
  geminiDeltaChain: [
    frame(v('ABC'), v('0,0,R', '0,1,R'), [], ['0,0', '0,1', '0,2'], undefined, undefined, {
      edgeClues: [
        { edge: '0,0,R', type: 'gemini' },
        { edge: '0,1,R', type: 'delta' },
      ],
    }),
    frame(v('ABC'), v('0,0,R', '0,1,R'), [], ['0,0', '0,1'], undefined, undefined, {
      edgeClues: [
        { edge: '0,0,R', type: 'gemini' },
        { edge: '0,1,R', type: 'delta' },
      ],
    }),
    frame(v('AAC'), v('0,0,R', '0,1,R'), [], ['0,1', '0,2'], undefined, undefined, {
      edgeClues: [
        { edge: '0,0,R', type: 'gemini' },
        { edge: '0,1,R', type: 'delta' },
      ],
    }),
  ],
  geminiAreaParity: [
    frame(v('AA', 'BB'), v('0,0,D', '0,1,D'), [], ['0,0', '1,0'], undefined, undefined, {
      edgeClues: [{ edge: '0,1,D', type: 'gemini' }],
    }),
    frame(v('AA.', 'BB.'), v('0,0,D', '0,1,D', '1,1,R'), [], ['0,2', '1,2'], undefined, true, {
      edgeClues: [{ edge: '0,1,D', type: 'gemini' }],
    }),
    frame(v('AAA', 'BBB'), v('0,0,D', '0,1,D', '0,2,D'), [], ['0,2', '1,2'], undefined, undefined, {
      edgeClues: [{ edge: '0,1,D', type: 'gemini' }],
    }),
  ],
  bankGeometry: [
    frame(v('AA.', '...'), [], v('0,0,R'), ['0,0', '0,1']),
    frame(v('AA.', '...'), [], [], ['0,2']),
    frame(v('AA.', '...'), v('0,1,R'), [], ['0,1', '0,2']),
  ],
  reachEnvelope: [
    frame(v('5..', '...'), v('0,1,R'), [], ['0,0']),
    frame(v('5..', '.#.'), v('0,1,R'), [], ['1,0']),
    frame(v('55.', '5#.'), v('0,1,R'), v('0,0,R', '0,0,D'), ['0,0', '0,1']),
  ],
  mingleExclude: [
    frame(v('AA', '..'), v('0,0,D', '0,1,D'), [], ['0,0', '0,1']),
    frame(v('AA', 'BB'), v('0,0,D', '0,1,D'), [], ['1,0', '1,1'], undefined, true),
    frame(v('AA', 'B.'), v('0,0,D', '0,1,D'), v('1,0,R'), ['1,0', '1,1']),
  ],
  mismatchInventory: [
    frame(v('A..', 'BB.'), v('0,0,R', '0,0,D', '1,1,R'), [], ['0,0', '1,0', '1,1']),
    frame(v('A.C', 'BBC'), v('0,0,R', '0,0,D', '1,1,R'), [], ['0,2', '1,2']),
    frame(v('ACC', 'BBC'), v('0,0,R', '0,0,D', '1,1,R'), v('0,1,R', '0,2,D'), ['0,1', '0,2']),
  ],
  matchDivisorParity: [
    frame(v('A..', '...', '...'), [], [], ['0,0', '2,2']),
    frame(v('+-+', '-+-', '+-+'), [], [], ['0,0', '1,1']),
    frame(v('AAA', 'BBB', 'CCC'), v('0,2,D', '1,2,D'), v('0,0,R', '0,1,R'), ['0,0', '0,2']),
  ],
  matchFeature: [
    frame(v('AAA', '...', '...'), v('0,2,D'), [], ['0,0', '0,1', '0,2']),
    frame(v('AAA', 'B..', 'B..'), v('0,2,D'), [], ['1,0', '2,0']),
    frame(v('AAA', 'BBB', 'CCC'), v('0,2,D', '1,2,D'), v('1,0,R', '1,1,R'), ['1,1', '1,2']),
  ],
  solitudeEmpty: [
    frame(v('22.', '...'), [], [], ['0,0', '0,1']),
    frame(v('22.', '...'), v('0,0,R', '0,1,R', '0,2,D'), [], ['0,2'], undefined, true),
    frame(v('22.', '...'), v('0,0,R'), v('0,1,R'), ['0,1', '0,2']),
  ],
  boxyFactorOwner: [
    frame(v('4..', '...', '...'), [], [], ['0,0']),
    frame(v('4..', '.#.', '...'), [], [], ['1,1']),
    frame(v('44.', '.#.'), v('0,1,R'), v('0,0,R'), ['0,0', '0,1']),
  ],
  nonBoxyBend: [
    frame(v('..', '..'), [], [], ['0,0', '0,1']),
    frame(v('AA', '..'), v('0,0,D', '0,1,D'), [], ['0,0', '0,1'], undefined, true),
    frame(v('AA', 'A.'), v('0,1,D'), v('0,0,R', '0,0,D'), ['0,0', '1,0']),
  ],
  sizeSepNeighbor: [
    frame(v('2..', '3..'), v('0,0,D'), [], ['0,0', '1,0']),
    frame(v('2A.', '3A.'), v('0,0,R', '1,0,R'), [], ['0,1', '1,1']),
    frame(v('24.', '34.'), v('0,0,R', '1,0,R'), v('0,1,D'), ['0,1', '1,1']),
  ],
  ineqNoCycle: [
    frame(v('A.B', '...'), v('0,0,R', '0,1,R'), [], ['0,0', '0,2']),
    frame(v('ABB', 'C..'), v('0,0,R', '0,0,D'), [], ['0,0', '1,0'], undefined, undefined, {
      edgeClues: [
        { edge: '0,0,R', type: 'inequality', dir: 'left' },
        { edge: '0,0,D', type: 'inequality', dir: 'down' },
      ],
    }),
    frame(v('ABB', 'CC.'), v('0,0,R', '0,0,D', '1,1,R'), [], ['1,1', '1,2'], undefined, undefined, {
      edgeClues: [
        { edge: '0,0,R', type: 'inequality', dir: 'left' },
        { edge: '0,0,D', type: 'inequality', dir: 'down' },
      ],
    }),
  ],
  diffParityBounds: [
    frame(v('2.', '..'), v('0,0,R'), [], ['0,0'], undefined, undefined, {
      edgeClues: [{ edge: '0,0,R', type: 'difference', value: 3 }],
    }),
    frame(v('2B', '..'), v('0,0,R'), [], ['0,1'], undefined, undefined, {
      edgeClues: [{ edge: '0,0,R', type: 'difference', value: 3 }],
    }),
    frame(v('25', '..'), v('0,0,R'), [], ['0,0', '0,1'], undefined, undefined, {
      edgeClues: [{ edge: '0,0,R', type: 'difference', value: 3 }],
    }),
  ],
  towerMid: [
    frame(v('..', '..'), [], [], [], undefined, undefined, {
      vertexClues: [{ r: 1, c: 1, count: 2 }],
    }),
    frame(v('AA', 'A.'), [], v('0,0,R', '0,0,D'), ['0,0', '1,0'], undefined, undefined, {
      vertexClues: [{ r: 1, c: 1, count: 2 }],
    }),
    frame(v('AA', 'AB'), v('0,1,D', '1,0,R'), v('0,0,R', '0,0,D'), ['1,1'], undefined, undefined, {
      vertexClues: [{ r: 1, c: 1, count: 2 }],
    }),
  ],
  compassShare: [
    frame(v('...', '...'), [], [], ['0,2'], undefined, undefined, {
      cellClues: [{ r: 0, c: 2, type: 'compass', up: -1, right: -1, down: -1, left: 2 }],
    }),
    frame(v('...', '...'), v('0,1,R'), [], ['0,1', '0,2'], undefined, undefined, {
      cellClues: [
        { r: 0, c: 1, type: 'compass', up: -1, right: 1, down: -1, left: -1 },
        { r: 0, c: 2, type: 'compass', up: -1, right: -1, down: -1, left: 2 },
      ],
    }),
    frame(v('...', '...'), [], [], ['0,2', '1,0'], undefined, undefined, {
      cellClues: [
        { r: 0, c: 2, type: 'compass', up: -1, right: -1, down: 2, left: -1 },
        { r: 1, c: 0, type: 'compass', up: -1, right: 2, down: -1, left: -1 },
      ],
    }),
  ],
  dlcReplicasMatch: [
    frame(v('A..', '...', '..A'), [], [], ['0,0', '2,2']),
    frame(v('AA.', '...', '.AA'), v('0,1,R', '1,0,D', '1,1,D'), [], ['0,0', '0,1', '2,1', '2,2']),
    frame(v('AA.', 'B..', '.AA'), v('0,1,R', '0,0,D', '1,0,R', '1,0,D'), [], ['1,0']),
  ],
  dlcCalipersSpan: [
    frame(v('A..', 'A..', '...'), [], [], ['0,0', '1,0']),
    frame(v('AA.', 'A..', '...'), v('0,1,R'), [], ['0,1', '1,0']),
    frame(v('AA.', 'A..', 'A..'), v('0,1,R', '1,1,R', '2,0,R'), v('1,0,D'), ['2,0']),
  ],
  dlcAnchorPath: [
    frame(v('...', '.A.', '...'), [], [], ['1,1']),
    frame(v('...', '.A.', '...'), v('1,0,R', '1,1,R', '1,1,D'), [], ['0,1']),
    frame(v('.A.', '.A.', '...'), v('1,0,R', '1,1,R', '1,1,D'), v('0,1,D'), ['0,1', '1,1']),
  ],
  dlcBalloonExclude: [
    frame(v('...', '.A.', '...'), [], [], ['1,1']),
    frame(v('...', '.A.', '...'), v('0,1,D'), [], ['0,1', '1,1']),
    frame(v('B..', '.A.', '...'), v('0,1,D', '0,0,R'), [], ['0,0', '0,1']),
  ],
  dlcBalanceCount: [
    frame(v('..', '..', '..'), [], [], ['0,0', '0,1']),
    frame(v('AA', '..', '..'), v('0,0,D'), [], ['0,0', '0,1']),
    frame(v('AA', 'BB', '..'), v('0,0,D', '0,1,D'), v('0,0,R'), ['0,0', '0,1']),
  ],
  dlcSectionedBounds: [
    frame(v('..', '..'), [], [], ['0,0', '0,1']),
    frame(v('AA', '..'), v('0,0,D', '0,1,D'), [], ['0,0', '0,1']),
    frame(v('AA', 'BB'), v('0,0,D', '0,1,D'), v('0,0,R', '1,0,R'), ['1,0', '1,1']),
  ],
  dlcSubmatchShape: [
    frame(v('...', '...'), [], [], ['0,0', '0,1']),
    frame(v('AA.', 'BB.'), [], [], ['0,0', '0,1', '1,0', '1,1']),
    frame(v('AA.', 'BB.'), v('0,1,R', '1,1,R'), v('0,0,R', '1,0,R'), ['0,0', '1,0']),
  ],
  dlcAreaAffinityCap: [
    frame(v('...', '...'), [], [], ['0,0', '0,1']),
    frame(v('AA.', '...'), v('0,1,R'), [], ['0,0', '0,1']),
    frame(v('AA.', 'B..'), v('0,1,R', '0,0,D'), v('0,0,R'), ['1,0']),
  ],
  dlcPolyAffinityFit: [
    frame(v('...', '...'), [], [], ['0,0', '1,0']),
    frame(v('A..', 'AA.'), v('0,0,R', '1,1,R'), [], ['0,0', '1,0', '1,1']),
    frame(v('A..', 'AA.'), v('0,0,R', '0,1,D', '1,1,R'), v('0,0,D', '1,0,R'), ['1,1']),
  ],
  dlcEtchedQuota: [
    frame(v('...', '...'), [], [], ['0,0', '1,0']),
    frame(v('AA.', '...'), v('0,1,R'), [], ['0,0', '0,1']),
    frame(v('AA.', 'B..'), v('0,1,R', '0,0,D'), v('0,0,R'), ['0,1']),
  ],
  dlcMeticulousMatch: [
    frame(v('A..', 'B..', '...'), [], [], ['0,0', '1,0']),
    frame(v('AA.', 'BB.', '...'), v('0,0,D', '0,1,D'), [], ['0,0', '0,1', '1,0', '1,1']),
    frame(v('AA.', 'BB.', '...'), v('0,0,D', '0,1,D', '0,1,R', '1,1,R'), v('0,0,R', '1,0,R'), ['0,1', '1,1'], undefined, true),
  ],
  dlcCrossbridge: [
    frame(v('..', '..'), [], [], ['0,0', '0,1', '1,0', '1,1']),
    frame(v('AB', 'CD'), v('0,0,R', '0,0,D'), [], ['0,0', '0,1', '1,0', '1,1']),
    frame(v('AB', 'CD'), v('0,0,R', '0,0,D', '0,1,D', '1,0,R'), [], ['0,0', '0,1', '1,0', '1,1']),
  ],
  dlcEtchedBoxy: [
    frame(v('...', '...'), [], [], ['0,0', '0,1']),
    frame(v('AA.', '...'), v('0,1,R', '0,0,D', '0,1,D'), [], ['0,0', '0,1']),
    frame(v('AA.', 'A..'), v('0,1,R', '1,0,R', '0,1,D'), [], ['0,0', '0,1', '1,0'], undefined, true),
  ],
};

/** The renderer validates diagrams before constructing DOM; also testable without DOM. */
export function validateScenes(): boolean {
  return Object.values(SCENES).every((scenes) => scenes.length === 3 && scenes.every((scene) => {
    const rows = scene.grid;
    if (!rows.length || !rows[0].length || rows.some((row) => row.length !== rows[0].length)) return false;
    const h = rows.length;
    const w = rows[0].length;
    for (const f of scene.focus || []) {
      const match = /^(\d+),(\d+)$/.exec(f);
      if (!match) return false;
      const r = Number(match[1]), c = Number(match[2]);
      if (r < 0 || c < 0 || r >= h || c >= w) return false;
    }
    for (const e of [...(scene.walls || []), ...(scene.open || [])]) {
      const match = /^(\d+),(\d+),([RD])$/.exec(e);
      if (!match) return false;
      const r = Number(match[1]), c = Number(match[2]);
      if (r < 0 || c < 0 || r >= h || c >= w ||
          (match[3] === 'R' && c + 1 >= w) ||
          (match[3] === 'D' && r + 1 >= h)) return false;
    }
    for (const cc of scene.cellClues || []) {
      if (cc.r < 0 || cc.c < 0 || cc.r >= h || cc.c >= w) return false;
    }
    for (const ec of scene.edgeClues || []) {
      const match = /^(\d+),(\d+),([RD])$/.exec(ec.edge);
      if (!match) return false;
      const r = Number(match[1]), c = Number(match[2]);
      if (r < 0 || c < 0 || r >= h || c >= w ||
          (match[3] === 'R' && c + 1 >= w) ||
          (match[3] === 'D' && r + 1 >= h)) return false;
    }
    for (const vc of scene.vertexClues || []) {
      if (vc.r < 0 || vc.c < 0 || vc.r > h || vc.c > w) return false;
    }
    return true;
  }));
}

import { createEngine, verify } from './engine/engine.ts';
import { RULE_KINDS, type Puzzle } from './engine/types.ts';

/** A local puzzle pack. Game-generated levels and personal exports share this schema. */
export interface PresetLevel {
  id: string;
  title: string;
  chapter?: string;
  source?: string;
  puzzle: Puzzle;
  solution: number[];
  stars: number;
  difficulty: number;
}

export interface PresetPack {
  version: 1;
  name: string;
  levels: PresetLevel[];
}

const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const integer = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const requiredString = (v: unknown, field: string): string => {
  if (typeof v !== 'string' || !v.trim() || v.length > 160) throw new Error(`invalid ${field}`);
  return v.trim();
};

const SHAPE_KEY_RE = /^\d+,\d+(?:;\d+,\d+)*$/;
const validShapeKey = (v: unknown): v is string => typeof v === 'string' && SHAPE_KEY_RE.test(v);

function validateClue(c: Record<string, unknown>, cellCount: number, width: number): boolean {
  const cell = integer(c.cell) && c.cell >= 0 && c.cell < cellCount;
  const material = c.material === 'etched' || c.material === 'pristine';
  switch (c.type) {
    case 'replicas':
      return cell && integer(c.symbol) && c.symbol >= 0;
    case 'calipers':
      return cell && (c.aspect === 'tall' || c.aspect === 'wide' || c.aspect === 'equal');
    case 'anchor':
    case 'balloon':
      return cell && (c.side === 'up' || c.side === 'down' || c.side === 'left' || c.side === 'right');
    case 'balance':
      return cell && (c.lean === 'equal' || c.lean === 'etched' || c.lean === 'pristine');
    case 'sectioned':
    case 'etchedPrecision':
      return integer(c.count) && c.count >= 1 && c.count <= cellCount;
    case 'areaAffinity':
      return cell && material && integer(c.value) && c.value >= 0 && c.value <= cellCount;
    case 'polyominoAffinity':
      return cell && material && validShapeKey(c.shape) &&
        (c.separate === undefined || typeof c.separate === 'boolean');
    case 'crossbridge':
      return integer(c.x) && c.x > 0 && c.x < width && integer(c.y) && c.y > 0 &&
        c.y < cellCount / width && (c.pair === 'main' || c.pair === 'anti');
    case 'submatch':
    case 'meticulous':
    case 'etchedBoxy':
    case 'etchedNonBoxy':
    case 'pristineBoxy':
    case 'pristineNonBoxy':
      return true;
    case 'areaNumber':
      return integer(c.cell) && integer(c.value) && c.value >= 1;
    case 'etchedRange':
    case 'pristineRange':
    case 'range': {
      const floor = c.type === 'range' ? 1 : 0;
      const { min, max } = c;
      if (min === undefined && max === undefined) return false;
      if (min !== undefined && (!integer(min) || min < floor)) return false;
      if (max !== undefined && (!integer(max) || max < floor)) return false;
      return min === undefined || max === undefined || min <= max;
    }
    case 'shapeBank':
      return Array.isArray(c.shapes) && c.shapes.length > 0 && c.shapes.every(validShapeKey);
    case 'polyomino':
      return integer(c.cell) && validShapeKey(c.shape);
    case 'rose':
      return integer(c.symbolCount) && c.symbolCount >= 1 && c.symbolCount <= 6 &&
        Array.isArray(c.symbols) && c.symbols.every((s) =>
          record(s) && integer(s.cell) && integer(s.symbol) && s.symbol >= 0 && s.symbol < (c.symbolCount as number));
    case 'gemini':
    case 'delta':
      return record(c.edge) && integer(c.edge.a) && integer(c.edge.b);
    case 'inequality':
      return record(c.edge) && integer(c.edge.a) && integer(c.edge.b) && (c.larger === 'a' || c.larger === 'b');
    case 'difference':
      return record(c.edge) && integer(c.edge.a) && integer(c.edge.b) && integer(c.value) && c.value >= 0;
    case 'palisade':
    case 'fenceShape':
      return integer(c.cell) && integer(c.sides) && c.sides >= 0 && c.sides <= 15;
    case 'compass':
      return integer(c.cell) &&
        integer(c.up) && c.up >= -1 && c.up <= cellCount &&
        integer(c.down) && c.down >= -1 && c.down <= cellCount &&
        integer(c.left) && c.left >= -1 && c.left <= cellCount &&
        integer(c.right) && c.right >= -1 && c.right <= cellCount;
    case 'watchtower':
      return integer(c.x) && integer(c.y) && integer(c.count) && c.count >= 1 && c.count <= 4;
    default:
      return true;
  }
}

/** Validates untrusted imported data before handing it to the engine or saving it. */
export function parsePresetPack(
  data: unknown,
  fallbackName = '个人关卡',
  options?: { verifySolutions?: boolean },
): PresetPack {
  const verifySolutions = options?.verifySolutions !== false;
  let rows: unknown[];
  let name = (typeof fallbackName === 'string' ? fallbackName.trim().slice(0, 160) : '') || '个人关卡';
  if (Array.isArray(data)) {
    // Also accept the array written by `node src/cli.ts gen --json out.json`.
    rows = data;
  } else if (record(data) && data.version === 1 && Array.isArray(data.levels)) {
    rows = data.levels;
    name = requiredString(data.name, 'pack name');
  } else if (record(data) && record(data.puzzle)) {
    rows = [data];
  } else {
    throw new Error('Expected {version:1,name,levels:[...]} or an array of generated puzzles');
  }
  if (!rows.length) throw new Error('Pack contains no puzzles');
  if (rows.length > 3000) throw new Error('Too many puzzles (max 3000 per pack)');

  const ids = new Set<string>();
  const levels = rows.map((raw, i): PresetLevel => {
    if (!record(raw) || !record(raw.puzzle) || !Array.isArray(raw.solution)) {
      throw new Error(`Level ${i + 1}: puzzle and solution are required`);
    }
    const p = raw.puzzle;
    if (!integer(p.width) || !integer(p.height) || p.width < 2 || p.height < 2 ||
        p.width > 20 || p.height > 20 || !Array.isArray(p.clues)) {
      throw new Error(`Level ${i + 1}: invalid board dimensions or clues`);
    }
    const width = p.width;
    const cellCount = p.width * p.height;
    if (p.clues.length > 600 || p.clues.some((c) => !record(c) || !RULE_KINDS.includes(c.type as never) || !validateClue(c, cellCount, width))) {
      throw new Error(`Level ${i + 1}: unknown or malformed clue`);
    }
    if (p.etched !== undefined && (!Array.isArray(p.etched) ||
        p.etched.some((n) => !integer(n) || n < 0 || n >= cellCount))) {
      throw new Error(`Level ${i + 1}: invalid etched cells`);
    }
    if (p.holes !== undefined && (!Array.isArray(p.holes) ||
        p.holes.some((n) => !integer(n) || n < 0 || n >= cellCount))) {
      throw new Error(`Level ${i + 1}: invalid holes`);
    }
    if (p.walls !== undefined && (!Array.isArray(p.walls) ||
        p.walls.some((edge) => !record(edge) || !integer(edge.a) || !integer(edge.b) ||
            Math.abs((edge.a % width) - (edge.b % width)) +
              Math.abs(Math.floor(edge.a / width) - Math.floor(edge.b / width)) !== 1))) {
      throw new Error(`Level ${i + 1}: invalid walls`);
    }
    if (p.cornerBridges !== undefined && (!Array.isArray(p.cornerBridges) ||
        p.cornerBridges.some((edge) => !record(edge) ||
          !integer(edge.a) || edge.a < 0 || edge.a >= cellCount ||
          !integer(edge.b) || edge.b < 0 || edge.b >= cellCount ||
          Math.abs((edge.a % width) - (edge.b % width)) !== 1 ||
          Math.abs(Math.floor(edge.a / width) - Math.floor(edge.b / width)) !== 1))) {
      throw new Error(`Level ${i + 1}: invalid corner bridges`);
    }
    const id = requiredString(raw.id ?? `local-${i + 1}`, `level ${i + 1} ID`);
    if (ids.has(id)) throw new Error(`Duplicate puzzle ID: ${id}`);
    ids.add(id);
    const solution = raw.solution;
    if (solution.length !== cellCount || solution.some((n) => !integer(n) || n < -1 || n > 399)) {
      throw new Error(`Level ${id}: invalid solution labels`);
    }
    // Canonicalize region labels to dense 0..k-1 in scan order (keeping -1 for holes).
    const remap = new Map<number, number>();
    const normalizedSolution = (solution as number[]).map((n) => {
      if (n < 0) return -1;
      let next = remap.get(n);
      if (next === undefined) {
        next = remap.size;
        remap.set(n, next);
      }
      return next;
    });
    const puzzle = p as unknown as Puzzle;
    if (verifySolutions) {
      try {
        if (!verify(createEngine(puzzle), Int32Array.from(normalizedSolution))) {
          throw new Error('solution does not satisfy board rules');
        }
      } catch (err) {
        throw new Error(`Level ${id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if ((raw.stars !== undefined && typeof raw.stars !== 'number') ||
        (raw.difficulty !== undefined && typeof raw.difficulty !== 'number')) {
      throw new Error(`Level ${id}: invalid difficulty`);
    }
    const stars = raw.stars === undefined ? 0 : raw.stars;
    const difficulty = raw.difficulty === undefined ? 0 : raw.difficulty;
    if (!integer(stars) || stars < 0 ||
        !Number.isFinite(difficulty) || difficulty < 0) {
      throw new Error(`Level ${id}: invalid difficulty`);
    }
    return {
      id,
      title: requiredString(raw.title ?? `#${id}`, `level ${id} title`),
      ...(typeof raw.chapter === 'string' && raw.chapter.trim() ? { chapter: raw.chapter.trim().slice(0, 100) } : {}),
      ...(typeof raw.source === 'string' && raw.source.trim() ? { source: raw.source.trim().slice(0, 160) } : {}),
      puzzle,
      solution: normalizedSolution,
      stars,
      difficulty,
    };
  });
  return { version: 1, name, levels };
}

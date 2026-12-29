import { canonical, parseKey } from '../engine/shape.ts';
import type { Clue, RangeClue, ShapeBankClue } from '../engine/types.ts';

/**
 * Help explains each rule once. Cell/edge clues are instances of a rule, not
 * separate rules: a puzzle may have dozens of Palisade or Compass symbols.
 * Multiple `range` or `shapeBank` clues are intersected at their first
 * occurrence so both the goal dialog and goal strip reflect the effective rule.
 */
export function uniqueRuleClues(clues: readonly Clue[]): Clue[] {
  const out: Clue[] = [];
  const seen = new Map<Clue['type'], number>();
  for (const clue of clues) {
    const idx = seen.get(clue.type);
    if (idx === undefined) {
      seen.set(clue.type, out.length);
      out.push(clue);
      continue;
    }
    if (clue.type === 'range' || clue.type === 'etchedRange' || clue.type === 'pristineRange') {
      const prev = out[idx] as RangeClue;
      const min = prev.min === undefined ? clue.min : clue.min === undefined ? prev.min : Math.max(prev.min, clue.min);
      const max = prev.max === undefined ? clue.max : clue.max === undefined ? prev.max : Math.min(prev.max, clue.max);
      out[idx] = { type: clue.type, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) };
    } else if (clue.type === 'shapeBank') {
      const prev = out[idx] as ShapeBankClue;
      const nextSet = new Set(clue.shapes.map((k) => canonical(parseKey(k))));
      out[idx] = { type: 'shapeBank', shapes: prev.shapes.filter((k) => nextSet.has(canonical(parseKey(k)))) };
    }
  }
  return out;
}

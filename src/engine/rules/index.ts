import type { Grid } from '../grid.ts';
import type { Clue, Puzzle } from '../types.ts';
import { BoxyRule, NonBoxyRule } from './boxy.ts';
import { DifferenceRule, InequalityRule } from './compare.ts';
import { CoreRule } from './core.ts';
import { RoseRule } from './rose.ts';
import { SolitudeRule, symbolCells } from './solitude.ts';
import type { Rule } from './rule.ts';
import { MatchRule, MingleRule, MismatchRule, PairShapeRule, PolyominoRule, ShapeBankRule } from './shapes.ts';
import { BrickyRule, LoopyRule, PalisadeRule, WatchtowerRule } from './topo.ts';
import { AreaNumberRule, RangeRule, SizeSeparationRule } from './size.ts';
import { TwoRegionRule, detectTwoRegionPair, isTwoRegionPuzzle } from './twoRegion.ts';
import { FixedWallsRule } from './walls.ts';
import { FenceShapeRule, CompassRule } from './foreign.ts';
import {
  AnchorRule,
  DlcReachRule,
  AreaAffinityRule,
  BalanceRule,
  BalloonRule,
  CalipersRule,
  CrossbridgeRule,
  ForcedBridgesRule,
  EtchedBoxyRule,
  EtchedNonBoxyRule,
  EtchedPrecisionRule,
  MaterialRangeRule,
  MeticulousRule,
  PolyominoAffinityRule,
  PristineBoxyRule,
  PristineNonBoxyRule,
  ReplicasRule,
  SectionedRule,
  SubmatchRule,
  buildEtchedMask,
  materialContacts,
} from './dlc.ts';

export type { Deduction, Rule } from './rule.ts';

function ofType<T extends Clue['type']>(clues: Clue[], t: T): Extract<Clue, { type: T }>[] {
  return clues.filter((c): c is Extract<Clue, { type: T }> => c.type === t);
}

/** Build rule objects for a puzzle. The core propagator is always last. */
export function buildRules(puzzle: Puzzle, grid: Grid): Rule[] {
  const rules: Rule[] = [];
  if (grid.extraEdges?.length) rules.push(new ForcedBridgesRule());
  if (puzzle.walls?.length) rules.push(new FixedWallsRule(puzzle.walls, grid));
  const an = ofType(puzzle.clues, 'areaNumber');
  if (an.length) rules.push(new AreaNumberRule(an));
  const rg = ofType(puzzle.clues, 'range');
  let rangeRule: RangeRule | null = null;
  if (rg.length) {
    rangeRule = new RangeRule(rg, grid);
    rules.push(rangeRule);
  }
  const sb = ofType(puzzle.clues, 'shapeBank');
  let sbRule: ShapeBankRule | null = null;
  if (sb.length) {
    sbRule = new ShapeBankRule(sb);
    rules.push(sbRule);
  }
  const po = ofType(puzzle.clues, 'polyomino');
  if (po.length) rules.push(new PolyominoRule(po));
  const ge = ofType(puzzle.clues, 'gemini');
  const de = ofType(puzzle.clues, 'delta');
  const hasMeticulous = ofType(puzzle.clues, 'meticulous').length > 0;
  if (ge.length && !hasMeticulous) rules.push(new PairShapeRule('gemini', ge, grid, de));
  if (de.length && !hasMeticulous) rules.push(new PairShapeRule('delta', de, grid));
  const ro = ofType(puzzle.clues, 'rose');
  if (ro.length > 1) throw new Error('only one rose clue per puzzle');
  const roseRule = ro.length ? new RoseRule(ro[0], grid) : null;
  if (roseRule) rules.push(roseRule);
  const hasSizeSep = ofType(puzzle.clues, 'sizeSeparation').length > 0;
  if (hasSizeSep) rules.push(new SizeSeparationRule());
  const hasSolitude = ofType(puzzle.clues, 'solitude').length > 0;
  const solitudeRule = hasSolitude ? new SolitudeRule(puzzle.clues, grid) : null;
  if (solitudeRule) rules.push(solitudeRule);
  const boxy = ofType(puzzle.clues, 'boxy').length > 0;
  const nonBoxy = ofType(puzzle.clues, 'nonBoxy').length > 0;
  if (boxy && nonBoxy) throw new Error('boxy and nonBoxy contradict each other');

  const ineq = ofType(puzzle.clues, 'inequality');
  const hasMingle = ofType(puzzle.clues, 'mingle').length > 0;
  const match = ofType(puzzle.clues, 'match').length > 0;
  const mismatch = ofType(puzzle.clues, 'mismatch').length > 0;
  if (match && mismatch) throw new Error('match and mismatch contradict each other');
  const hasShapeRule = match || mismatch || hasMingle || ge.length > 0 || de.length > 0;

  let ownerCells: number[] | null = null;
  if (boxy) {
    if (hasSolitude) ownerCells = symbolCells(puzzle.clues);
    else if (ro.length) ownerCells = ro[0].symbols.filter((s) => s.symbol === 0).map((s) => s.cell);
  }
  const boxyRule = boxy ? new BoxyRule(ownerCells, hasShapeRule) : null;
  if (boxyRule) rules.push(boxyRule);
  if (nonBoxy) rules.push(new NonBoxyRule(!!grid.extraEdges?.length));
  if (ineq.length) rules.push(new InequalityRule(ineq, grid));
  if (hasMingle && !hasMeticulous) rules.push(new MingleRule());
  if (match && !hasMeticulous) {
    const owners = roseRule ?? solitudeRule;
    const count = owners ? owners.symbolOf.reduce((n, symbol) => n + Number(symbol === 0), 0) : undefined;
    rules.push(new MatchRule(count));
  }
  const mismatchRule = mismatch && !hasMeticulous ? new MismatchRule(boxy, nonBoxy) : null;
  if (mismatchRule) rules.push(mismatchRule);
  const fences = ofType(puzzle.clues, 'fenceShape');
  const fenceRule = fences.length ? new FenceShapeRule(fences) : null;
  if (fenceRule) rules.push(fenceRule);
  const compasses = ofType(puzzle.clues, 'compass');
  const compassRule = compasses.length ? new CompassRule(compasses) : null;
  if (compassRule) rules.push(compassRule);
  const pal = ofType(puzzle.clues, 'palisade');
  if (pal.length) rules.push(new PalisadeRule(pal));

  const etched = buildEtchedMask(grid, puzzle.etched);
  const sectioned = ofType(puzzle.clues, 'sectioned');
  const k = sectioned[0]?.count ?? 0;
  const twoRegion = !grid.extraEdges?.length && (isTwoRegionPuzzle(puzzle.clues, grid) ||
    (k > 1 && materialContacts(grid, etched).length < 3 * (k - 1)));
  let twoSizes = twoRegion;
  if (!twoSizes && (rangeRule || sbRule)) {
    let lo = rangeRule ? rangeRule.min : 1;
    let hi = rangeRule ? rangeRule.max : grid.activeCount;
    if (nonBoxy) lo = Math.max(lo, grid.extraEdges?.length ? 2 : 3);
    const sbSizes = sbRule ? sbRule.regionSizes().sizes ?? null : null;
    if (sbSizes) {
      const allowed = sbSizes.filter((s) => s >= lo && s <= hi);
      if (allowed.length <= 2) twoSizes = true;
    } else if (hi - lo <= 1) {
      twoSizes = true;
    }
  }

  const hasBricky = ofType(puzzle.clues, 'bricky').length > 0;
  const brickyRule = hasBricky ? new BrickyRule({ hasSizeSep, twoSizes }) : null;
  if (brickyRule) rules.push(brickyRule);
  if (ofType(puzzle.clues, 'loopy').length) rules.push(new LoopyRule({ noCross: hasBricky || twoRegion, fences }));
  const wt = ofType(puzzle.clues, 'watchtower');
  const watchtowerRule = wt.length ? new WatchtowerRule(wt, grid) : null;
  if (watchtowerRule) rules.push(watchtowerRule);
  const diff = ofType(puzzle.clues, 'difference');
  if (diff.length) rules.push(new DifferenceRule(diff, grid, hasSizeSep));
  if (twoRegion) rules.push(new TwoRegionRule(detectTwoRegionPair(puzzle.clues, grid), puzzle.clues));

  // Lunar Lights DLC rules
  const replicas = ofType(puzzle.clues, 'replicas');
  if (replicas.length && !hasMeticulous) rules.push(new ReplicasRule(replicas, null, hasMingle || hasSizeSep));
  const calipers = ofType(puzzle.clues, 'calipers');
  if (calipers.length) {
    const rule = new CalipersRule(calipers);
    rules.push(rule);
    if (boxyRule) boxyRule.calipers = rule;
  }
  const anchors = ofType(puzzle.clues, 'anchor');
  const balloons = ofType(puzzle.clues, 'balloon');
  const balloon = balloons.length ? new BalloonRule(balloons) : undefined;
  if (anchors.length) rules.push(new AnchorRule(anchors, balloon));
  if (balloon) rules.push(balloon);
  const balances = ofType(puzzle.clues, 'balance');
  if (balances.length) rules.push(new BalanceRule(balances, etched));
  if (sectioned.length) rules.push(new SectionedRule(sectioned, etched, balances,
    !!ofType(puzzle.clues, 'etchedNonBoxy').length, !!ofType(puzzle.clues, 'pristineNonBoxy').length));
  const submatch = ofType(puzzle.clues, 'submatch');
  if (submatch.length) rules.push(new SubmatchRule(etched, sectioned[0]?.count,
    !!ofType(puzzle.clues, 'etchedNonBoxy').length || !!ofType(puzzle.clues, 'pristineNonBoxy').length));
  const areaAff = ofType(puzzle.clues, 'areaAffinity');
  if (areaAff.length) rules.push(new AreaAffinityRule(areaAff, etched));
  const polyAff = ofType(puzzle.clues, 'polyominoAffinity');
  if (polyAff.length) rules.push(new PolyominoAffinityRule(polyAff, etched));
  const etchedPrec = ofType(puzzle.clues, 'etchedPrecision');
  if (etchedPrec.length) rules.push(new EtchedPrecisionRule(etchedPrec, etched, balances, an));
  const etchedRange = ofType(puzzle.clues, 'etchedRange');
  if (etchedRange.length) rules.push(new MaterialRangeRule('etchedRange', etchedRange, etched, grid));
  const pristineRange = ofType(puzzle.clues, 'pristineRange');
  if (pristineRange.length) rules.push(new MaterialRangeRule('pristineRange', pristineRange, etched, grid));
  if (hasMeticulous) rules.push(new MeticulousRule(etched, replicas, { mismatch, match, mingle: hasMingle, sizeSeparation: hasSizeSep, gemini: ge, delta: de }));
  const cbs = ofType(puzzle.clues, 'crossbridge');
  if (cbs.length) rules.push(new CrossbridgeRule(cbs, grid));
  if (ofType(puzzle.clues, 'etchedBoxy').length) rules.push(new EtchedBoxyRule(etched));
  if (ofType(puzzle.clues, 'etchedNonBoxy').length) rules.push(new EtchedNonBoxyRule(etched));
  if (ofType(puzzle.clues, 'pristineBoxy').length) rules.push(new PristineBoxyRule(etched));
  if (ofType(puzzle.clues, 'pristineNonBoxy').length) rules.push(new PristineNonBoxyRule(etched));

  const baseRules = rules.slice();
  for (const rule of baseRules) if (rule instanceof DlcReachRule) rule.setConflictRules(baseRules);
  if (roseRule) roseRule.setConflictRules(baseRules);
  if (solitudeRule) solitudeRule.setConflictRules(baseRules);
  if (brickyRule) brickyRule.setConflictRules(baseRules);
  if (watchtowerRule) watchtowerRule.setConflictRules(baseRules);
  if (fenceRule) fenceRule.setConflictRules(baseRules);
  if (compassRule) compassRule.setConflictRules(baseRules);
  if (boxyRule) boxyRule.setConflictRules(baseRules);
  if (mismatchRule) mismatchRule.setConflictRules(baseRules);

  rules.push(new CoreRule(baseRules));
  return rules;
}

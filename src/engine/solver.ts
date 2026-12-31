import { seamProof } from './seamProof.ts';
import { terminalProof } from './terminalProof.ts';
import { twinProof } from './twinProof.ts';
import { pairedFrontier } from './pairedFrontier.ts';
import { tileProof, rectangleProof } from './materialProof.ts';
import { seedProof } from './seedProof.ts';
import { routeProof } from './routeProof.ts';
import { proofOrder, proofSearch } from './proofSearch.ts';
import { RoseRule } from './rules/rose.ts';
import type { Deduction } from './rules/rule.ts';
import { completeRegions } from './rules/regionOptions.ts';
import { selectiveRoot } from './rootDeductions.ts';
import { dlcCover, completeSections, namedQuotaProof } from './dlcCover.ts';
import { sectionTrees } from './sectionTrees.ts';
import { replicaCaliperWitnesses } from './replicaCaliperWitnesses.ts';
import { finalWitness } from './finalWitnesses.ts';
import { affinityPaths } from './affinityPaths.ts';
import { replicaPaths } from './replicaPaths.ts';
import { anchorPaths } from './anchorPaths.ts';
import { TwoRegionRule } from './rules/twoRegion.ts';
import { compassSections, connected, cutoff } from './sectionCover.ts';
import { regionKey } from './shape.ts';
import { SectionedRule, buildEtchedMask, materialContacts, materialSections, touchesFrameSide } from './rules/dlc.ts';
import { createEngine, initialState, propagate, verify, type Engine } from './engine.ts';
import { JOIN, WALL, type Comp, type State } from './state.ts';
import { DLC_RULE_KINDS, type Labels, type Puzzle } from './types.ts';

const dlcKinds = new Set<string>([...DLC_RULE_KINDS, 'forcedBridges']);

/**
 * Solver A: complete search. Its only job is to answer "how many solutions?"
 * (we stop at `limit`, normally 2). It uses the same propagators as the
 * logical solver but branches freely on edges.
 */
export interface SolveOptions {
  /** stop after this many solutions (default 2 = uniqueness check) */
  limit?: number;
  /** give up after this many search nodes */
  nodeLimit?: number;
  /** optional wall-clock deadline (Date.now() ms) */
  deadlineMs?: number;
  /** Search this partition's branch first, still verifying every solution. */
  prefer?: Labels;
}

export interface SolveResult {
  solutions: Labels[];
  nodes: number;
  /** true if nodeLimit or deadlineMs was hit; the count is then a lower bound */
  aborted: boolean;
}

export function solve(puzzle: Puzzle | Engine, opts: SolveOptions = {}): SolveResult {
  const deadline = opts.deadlineMs ?? Infinity;
  if ((opts.nodeLimit ?? Infinity) <= 0 || Date.now() >= deadline)
    return { solutions: [], nodes: 0, aborted: true };
  const result = solveWithinBudget(puzzle, opts);
  if (result.solutions.length < (opts.limit ?? 2) && Date.now() >= deadline) result.aborted = true;
  return result;
}

function solveWithinBudget(puzzle: Puzzle | Engine, opts: SolveOptions): SolveResult {
  const engine = 'rules' in puzzle ? puzzle : createEngine(puzzle);
  const start = initialState(engine);
  if (!start) return { solutions: [], nodes: 0, aborted: false };
  const section = engine.rules.find((r): r is SectionedRule => r instanceof SectionedRule);
  const k = engine.puzzle.clues.find(c => c.type === 'sectioned')?.count ?? 0;
  const g = engine.grid;
  if (section && k > 1 && !g.extraEdges?.length && engine.puzzle.clues.length === 1) {
    const etched = buildEtchedMask(g, engine.puzzle.etched);
    const contacts = materialContacts(g, etched).filter(e => start.edge[e] !== WALL);
    const wall = start.edge.indexOf(WALL);
    if (Math.floor(contacts.length / (k - 1)) === 3 &&
        (wall >= 0 || materialSections(g, Array.from(g.active.keys()).filter(c => g.active[c]), etched).length !== k)) {
      const result: SolveResult = { solutions: [], nodes: 0, aborted: false };
      const limit = opts.limit ?? 2;
      // Settle both roots before sharing the deadline. Parity alone can
      // refute a two-region case even when the contact case is expensive.
      const branches: { engine: Engine; state: State; tight: boolean }[] = [];
      for (const count of [3, 2]) {
        const state = start.clone();
        const tight = count === 3 && contacts.length === 3 * (k - 1);
        if (tight && contacts.some(e => !state.edge[e] && !state.setEdge(e, JOIN))) continue;
        const parity = count === 2 ? new TwoRegionRule(wall < 0 ? null : [g.edgeA[wall], g.edgeB[wall]]) : undefined;
        const branch: Engine = { ...engine, rules: [...engine.rules, {
          kind: 'section-count',
          init: () => true,
          propagate: (s, out) => parity ? parity.propagate(s, out) : !tight || section.checkContactTrees(s, out, contacts),
          check: (_g, _labels, regions) => regions.length === count,
        }] };
        if (propagate(branch, state)) branches.push({ engine: branch, state, tight });
      }
      for (const { engine: branch, state, tight } of branches) {
        // The counts partition the solution space, so witnesses from
        // different branches are distinct even under label renaming.
        // Reserve time for parity even if the contact-tree search stalls.
        // A locally expired deadline still makes the overall result incomplete.
        const now = Date.now();
        const deadlineMs = branch === branches[0].engine && branches.length === 2 && opts.deadlineMs !== undefined
          ? now + Math.floor((opts.deadlineMs - now) / 2) : opts.deadlineMs;
        const remaining = (deadlineMs ?? Infinity) - now;
        const budget = (opts.nodeLimit ?? 500_000) - result.nodes;
        const seeds: Labels[] = [];
        if (tight && remaining >= 200 && budget >= 1000) {
          const route = sectionTrees(branch, state, contacts, k, now + Math.min(750, remaining / 2),
            Math.min(12_000, Math.floor(budget / 2)), labels => {
              seeds.push(labels);
              return result.solutions.length + seeds.length >= limit;
            });
          result.nodes += route.nodes;
          if (route.exhausted || result.solutions.length + seeds.length >= limit) {
            result.solutions.push(...seeds);
            if (result.solutions.length >= limit) { result.aborted = false; break; }
            continue;
          }
        }
        const part = searchFrom(branch, state, { ...opts, deadlineMs, limit: limit - result.solutions.length,
          nodeLimit: (opts.nodeLimit ?? 500_000) - result.nodes }, true, seeds);
        result.nodes += part.nodes;
        result.solutions.push(...part.solutions);
        result.aborted ||= part.aborted;
        if (result.solutions.length >= limit) { result.aborted = false; break; }
        if (part.aborted && (result.nodes >= (opts.nodeLimit ?? 500_000) || Date.now() >= (opts.deadlineMs ?? Infinity))) break;
      }
      return result;
    }
  }
  return searchFrom(engine, start, opts, false);
}

function searchFrom(engine: Engine, start: State, opts: SolveOptions, sectionBranch: boolean,
  seedSolutions: Labels[] = []): SolveResult {
  const limit = opts.limit ?? 2;
  const nodeLimit = opts.nodeLimit ?? 500_000;
  const deadlineMs = opts.deadlineMs;
  const res: SolveResult = { solutions: [], nodes: 0, aborted: false };
  const dlc = engine.rules.some(r => dlcKinds.has(r.kind));
  const rose = dlc ? engine.rules.find((r): r is RoseRule => r instanceof RoseRule && r.k > 1) : undefined;
  // Signed immediate refutations per edge across sibling subtrees.
  const failures = dlc && !opts.prefer ? new Int32Array(engine.grid.edges) : undefined;
  const clues = dlc ? new Uint8Array(engine.grid.cells) : undefined;
  if (clues) for (const c of engine.puzzle.clues) {
    if ('cell' in c) clues[c.cell]++;
    if ('symbols' in c) for (const s of c.symbols) clues[s.cell]++;
  }

  const material = clues && engine.puzzle.etched?.length &&
    engine.puzzle.clues.some(c => ['sectioned', 'submatch', 'etchedBoxy', 'etchedNonBoxy', 'pristineBoxy', 'pristineNonBoxy'].includes(c.type)) &&
    clues.reduce((n, v) => n + Number(v > 0), 0) * 4 <= engine.grid.activeCount
    ? buildEtchedMask(engine.grid, engine.puzzle.etched) : undefined;

  // Large, loosely bounded regions benefit more from a broad root
  // sweep than from constructing catalogs at every descendant.
  const broad = dlc && engine.puzzle.clues.some(c =>
    ['compass', 'crossbridge', 'sectioned', 'submatch', 'match'].includes(c.type)) &&
    engine.grid.activeCount >= 30;
  // Paired outlines already constrain both sides of their marker.
  const compass = broad && engine.rules.some(r => r.kind === 'compass') &&
    !engine.puzzle.clues.some(c => c.type === 'gemini' || c.type === 'delta');
  const sparseAnchors = dlc && !opts.prefer && engine.rules.some(r => r.kind === 'anchor') &&
    engine.rules.some(r => r.kind === 'solitude');
  const recorded = new Set<string>();
  // These are only witnesses. Never infer a border from a failed route
  // or from an incomplete list of regions. Search the unchanged root.
  function remember(labels: Labels) {
    const grid = engine.grid;
    const edges = grid.edgeA.map((a, e) => labels[a] === labels[grid.edgeB[e]] ? JOIN : WALL);
    const key = edges.join('');
    if (!recorded.has(key)) {
      recorded.add(key);
      res.solutions.push(labels);
    }
  }
  for (const labels of seedSolutions) remember(labels);
  if (res.solutions.length >= limit) return res;
  if (!sectionBranch && dlc && limit >= 2 && nodeLimit >= 50_000 && start.unknownCount >= 12) {
    const now = Date.now(), remaining = (deadlineMs ?? Infinity) - now;
    if (remaining >= 500) {
      const accept = (labels: Labels) => {
        remember(labels);
        return res.solutions.length >= limit;
      };
      const order = proofOrder(engine);
      const has = (kind: string) => engine.puzzle.clues.some((c) => c.type === kind);
      const stop = now + Math.min(3200, remaining * 0.65),
        cap = Math.floor(nodeLimit / 2);
      function structural() {
        const only = (...kinds: string[]) => engine.puzzle.clues.every(c => kinds.includes(c.type));
        const proofEnd = now + Math.min(4200, remaining * 0.85);
        if (has('sectioned') && has('compass') && only('sectioned', 'compass') &&
            engine.puzzle.clues.some(c => c.type === 'sectioned' && c.count === 3))
          return compassSections(engine, start, stop, cap, opts.prefer, accept);
        if (has('etchedBoxy') && only('etchedBoxy', 'rose') &&
            engine.puzzle.clues.some(c => c.type === 'rose' && c.symbolCount > 1))
          return seedProof(engine, start, stop, cap, opts.prefer, accept);
        if (has('gemini') && (
            only('gemini', 'anchor') ||
            only('gemini', 'replicas', 'crossbridge') ||
            only('gemini', 'delta', 'etchedRange', 'crossbridge') ||
            only('gemini', 'meticulous', 'areaAffinity')))
          return twinProof(engine, start, proofEnd, cap, opts.prefer, accept);
        if (has('etchedPrecision') && has('areaNumber') && has('compass'))
          return namedQuotaProof(engine, start, proofEnd, cap, opts.prefer, accept);
        if (has('watchtower') && has('areaAffinity') && only('areaAffinity', 'watchtower'))
          return seamProof(engine, start, stop, cap, opts.prefer, accept);
        if ((has('rose') && has('crossbridge') && only('rose', 'crossbridge')) ||
            (has('polyominoAffinity') && has('areaAffinity') && only('polyominoAffinity', 'areaAffinity')))
          return terminalProof(engine, start, proofEnd, cap, opts.prefer, accept);
        if (only('anchor') || (has('etchedPrecision') && has('anchor') && has('calipers')) ||
            (has('rose') && has('submatch') && only('rose', 'submatch')))
          return seedProof(engine, start, now + Math.min(1500, remaining / 3), cap, opts.prefer, accept);
        if (
          has('sectioned') &&
          ((has('meticulous') && has('gemini')) ||
            (has('etchedBoxy') && has('balance') && has('pristineNonBoxy')))
        ) {
          const r = completeSections(engine, start, stop, limit, cap);
          if (r) {
            for (const l of r.solutions) accept(l);
            return { nodes: r.nodes, exhausted: !r.aborted };
          }
        }
        if (has('sectioned') && has('etchedBoxy') && has('areaAffinity')) {
          const r = rectangleProof(engine, start, stop, cap, opts.prefer, accept);
          if (r) return r;
        }
        if (has('meticulous') && has('match') && has('replicas'))
          return tileProof(engine, start, stop, cap, opts.prefer, accept);
        if (has('replicas') && has('mismatch') && engine.grid.activeCount >= 60)
          return pairedFrontier(engine, start, stop, cap, opts.prefer, accept);
        if (
          (has('sectioned') && has('areaAffinity')) ||
          (has('polyominoAffinity') && !has('areaAffinity')) ||
          (has('balance') &&
            has('rose') &&
            !has('crossbridge') &&
            engine.puzzle.clues.some((c) => c.type === 'balance' && c.lean === 'equal'))
        )
          return seedProof(engine, start, now + Math.min(700, remaining / 5), cap, opts.prefer, accept);
        if (has('solitude') && has('anchor') && has('crossbridge'))
          return routeProof(
            engine,
            start,
            now + Math.min(3900, remaining * 0.8),
            Math.floor(nodeLimit * 0.95),
            opts.prefer,
            accept
          );
      }
      const trial =
        structural() ??
        (order
          ? proofSearch(
              engine,
              start,
              order,
              now + Math.min(4550, remaining * 0.92),
              Math.floor(nodeLimit / 2),
              opts.prefer,
              accept,
              deadlineMs
            )
          : routeProof(
              engine,
              start,
              now + Math.min(900, remaining / 4),
              Math.floor(nodeLimit / 5),
              opts.prefer,
              accept
            ));
      if (trial) {
        res.nodes += trial.nodes;
        if (trial.exhausted || res.solutions.length >= limit) return res;
        if (res.solutions.length) opts = { ...opts, prefer: res.solutions[0] };
      }
    }
  }
  // With one etched owner per region, full root probes can compare
  // remote compass reservations before committing to a local frontier.
  const ownerCompass = compass && engine.rules.some(r => r instanceof SectionedRule && r.hasSingletonOwners);
  let seededFinal = false;
  if (!sectionBranch && dlc && !opts.prefer && nodeLimit >= 50_000) {
    const now = Date.now(), remaining = (deadlineMs ?? Infinity) - now;
    if (remaining >= 500) {
      res.nodes += finalWitness(engine, start, deadlineMs ?? Infinity,
        Math.min(12_000, Math.floor((nodeLimit - res.nodes) / 2)), remember);
      if (res.solutions.length >= limit) return res;
      seededFinal = res.solutions.length > 0;
      const has = (kind: string) => engine.puzzle.clues.some(c => c.type === kind);
      if (engine.grid.cells <= 128 && has('submatch') && has('anchor') && has('balloon') &&
          !has('sectioned') && !has('range') && !has('solitude')) {
        const route = submatchWitnesses(engine, start, now + Math.min(1000, remaining / 4), 12_000, labels => {
          remember(labels);
          return res.solutions.length >= limit;
        });
        res.nodes += route.nodes;
        if (res.solutions.length >= limit) return res;
      }
    }
  }
  if (!sectionBranch && dlc && !opts.prefer && nodeLimit >= 50_000 && !seededFinal && start.unknownCount >= 12) {
    const now = Date.now();
    const remaining = (deadlineMs ?? Infinity) - now;
    if (remaining >= 500) {
      // Try a rule-directed order before the general search. Defer the
      // sibling until needed, so an early solution pays for one path only.
      if (engine.puzzle.clues.some(c => c.type === 'polyominoAffinity')) {
        const route = affinityPaths(engine, now + Math.min(3000, remaining * 0.65), nodeLimit - res.nodes);
        res.nodes += route.nodes;
        if (route.labels) remember(route.labels);
        if (res.solutions.length >= limit) return res;
      }
      const witness = replicaCaliperWitnesses(engine, start, deadlineMs ?? Infinity, nodeLimit - res.nodes);
      res.nodes += witness.nodes;
      if (witness.labels) remember(witness.labels);
      if (res.solutions.length >= limit) return res;
      const sweep = sweepPolicy(engine, compass);
      const config = !sweep && frontierOrder(engine, compass);
      if ((config || sweep) && clues) {
        const has = (kind: string) => engine.rules.some(r => r.kind === kind);
        const probeAfter = (has('etchedPrecision') && has('pristineNonBoxy') && has('anchor') && has('balloon')) ||
          (has('loopy') && has('calipers')) ||
          (has('sectioned') && has('polyominoAffinity') && !has('balloon')) ||
          (has('anchor') && has('rose') && has('crossbridge'));
        const preferAfter = (has('sectioned') && has('balance')) || (has('etchedBoxy') && has('rose'));
        const frontierLimit = Math.min(nodeLimit, res.nodes + 20000);
        const frontier = config ? makeFrontier(engine, config) : undefined;
        let stop = now + (config && config.history ? Math.min(4900, remaining * 0.98) : Math.min(ownerCompass ? 300 : 2400, remaining / 2));
        const splitFirst = sweep === 'columns' || sweep === 'split' || sweep === 'separateCopies';

        type Trial = { state: State; edge: number; value: typeof JOIN | typeof WALL };
        const pending: Trial[] = [{ state: start.clone(), edge: -1, value: JOIN }];
        while (pending.length && Date.now() < stop && res.nodes < frontierLimit) {
          const { state, edge, value } = pending.pop()!;
          // The pivot is fixed below this branch. Its history only
          // affects ordering once we backtrack to a state where it is open.
          if (edge >= 0 && frontier?.history) frontier.history[edge]++;
          if (edge >= 0 && (!state.setEdge(edge, value) || !propagate(engine, state, { small: true }))) continue;
          res.nodes++;
          if (state.isComplete()) {
            record(state);
            if (res.solutions.length >= limit) return res;
            // A bounded sweep can finish its pending siblings instead of
            // restarting the proof once discovery has succeeded.
            if (sweep === 'bounds' && res.solutions.length && deadlineMs !== undefined) stop = deadlineMs;
            if (limit >= 2 && res.solutions.length && (probeAfter || preferAfter) && pending.length) {
              opts = { ...opts, prefer: res.solutions[0] };
              if (probeAfter) {
                const trial = proofSearch(engine, start, 'probe', deadlineMs ?? Infinity,
                  nodeLimit - res.nodes, opts.prefer, labels => {
                    remember(labels);
                    return res.solutions.length >= limit;
                  });
                res.nodes += trial.nodes;
                res.aborted = !trial.exhausted && res.solutions.length < limit;
                return res;
              }
              break;
            }
            continue;
          }
          const pivot = frontier ? frontier.edge(state) : sweepEdge(state, sweep!, clues);
          const first = (frontier ? frontier.split(state, pivot) : splitFirst) ? WALL : JOIN;
          const second = first === WALL ? JOIN : WALL;
          // Process the clone first. The original stays untouched until
          // the clone and all its copy-on-write descendants are finished.
          pending.push({ state, edge: pivot, value: second }, { state: state.clone(), edge: pivot, value: first });
        }
        if (pending.length && res.nodes >= nodeLimit) { res.aborted = true; return res; }
        if (!pending.length) return res;
      }
      const end = now + Math.min(3800, remaining * 0.78);
      const cover = res.solutions.length ? undefined : dlcCover(engine, start, end, limit, nodeLimit - res.nodes);
      if (cover) {
        cover.nodes += res.nodes;
        if (!cover.aborted) return cover;
        if (cover.nodes > nodeLimit) return cover;
        res.nodes = cover.nodes;
        for (const labels of cover.solutions) remember(labels);
      } else if (!res.solutions.length && nodeLimit >= 200_000 && engine.grid.activeCount >= 30 && engine.rules.some(r => r.kind === 'anchor' || r.kind === 'replicas')) {
        if (engine.rules.some(r => r.kind === 'replicas')) {
          const route = replicaPaths(engine, Math.min(end, Date.now() + 1700), nodeLimit - res.nodes);
          res.nodes += route.nodes;
          if (route.labels) remember(route.labels);
          if (res.solutions.length >= limit) return res;
        }
        const path = res.solutions.length ? { nodes: 0, labels: undefined } : anchorPaths(engine, start, Math.min(end, Date.now() + (sparseAnchors && engine.grid.extraEdges?.length ? 2600 : 900)), nodeLimit - res.nodes);
        res.nodes += path.nodes;
        if (path.labels) remember(path.labels);
        if (res.solutions.length >= limit) return res;
      }
    }
  }
  // A logical witness can now come from a complete placement table.
  if (
    !sectionBranch &&
    dlc &&
    limit >= 2 &&
    res.solutions.length &&
    engine.puzzle.walls?.length &&
    engine.puzzle.clues.some((c) => c.type === 'submatch') &&
    engine.puzzle.clues.some((c) => c.type === 'rose')
  ) {
    const r = proofSearch(
      engine,
      start,
      'scan',
      deadlineMs ?? Infinity,
      nodeLimit - res.nodes,
      res.solutions[0],
      (l) => {
        remember(l);
        return res.solutions.length >= limit;
      }
    );
    res.nodes += r.nodes;
    res.aborted = !r.exhausted && res.solutions.length < limit;
    return res;
  }
  // Keep the exact cover proof available even when preferred labels
  // bypassed the witness searches above. Rebuild from the unchanged root.
  if (!sectionBranch && dlc && opts.prefer && limit >= 2 && !res.solutions.length &&
      start.unknownCount >= 44 && nodeLimit - res.nodes >= 50_000) {
    const now = Date.now(), remaining = (deadlineMs ?? Infinity) - now;
    if (remaining >= 500) {
      const cover = dlcCover(engine, start, now + Math.min(650, remaining / 5), limit, nodeLimit - res.nodes);
      if (cover) {
        cover.nodes += res.nodes;
        if (!cover.aborted || cover.nodes > nodeLimit) return cover;
        res.nodes = cover.nodes;
        for (const labels of cover.solutions) remember(labels);
        if (res.solutions.length >= limit) return res;
      }
    }
  }
  // initialState already ran full propagation.
  if (clues && nodeLimit >= 200 && start.unknownCount > 0) {
    const now = Date.now();
    // Cutting a section sweep short can leave a much larger DFS tree.
    // Allow both passes more time when a partition is already available.
    const seededSections = (opts.prefer || res.solutions.length) && engine.rules.some(r => r instanceof SectionedRule);
    const end = deadlineMs === undefined ? now + 250
      : Math.min(deadlineMs, now + (ownerCompass || seededSections ? Math.min(1900, (deadlineMs - now) / 2)
        : Math.min(600, Math.floor((deadlineMs - now) / 4))));
    if (!selectiveRoot(engine, start, end)) return res;
    if (broad && start.unknownCount >= 16 && !probeRoot(engine, start, clues, end,
      child => record(child) && res.solutions.length >= limit)) return res;
  }

  // Iterative DFS avoids deep call-stack growth on large grids (up to 20x20).

  type Branch = { state: State; depth: number } & (
    { kind: 'ready' } | { kind: 'edge'; edge: number; value: typeof JOIN | typeof WALL }
    | { kind: 'region'; cells: number[] });
  const stack: Branch[] = [{ kind: 'ready', state: start, depth: 0 }];
  const g = engine.grid;
  // Probes can rediscover a solution in a different pivot's subtree.
  function record(state: State): boolean {
    const labels = state.labels();
    if (!verify(engine, labels)) return false;
    if (dlc) {
      const key = state.edge.join('');
      if (recorded.has(key)) return true;
      recorded.add(key);
    }
    res.solutions.push(labels);
    return true;
  }
  search: while (stack.length) {
    const task = stack.pop()!;
    const { state } = task;
    const depth = task.depth + 1;
    if (dlc && Date.now() >= (deadlineMs ?? Infinity)) { res.aborted = true; break; }
    if (task.kind === 'edge' && (!state.setEdge(task.edge, task.value) ||
        !propagate(engine, state, { small: true }))) {
      if (failures) failures[task.edge] += task.value === WALL ? 1 : -1;
      continue;
    }
    if (task.kind === 'region') {
      const inside = new Set(task.cells);
      for (const c of task.cells) for (let j = 0; j < g.adj[c].length; j++) {
        if (!state.setEdge(g.adjEdge[c][j], inside.has(g.adj[c][j]) ? JOIN : WALL)) continue search;
      }
      if (!propagate(engine, state, { small: true })) continue;
    }
    // initialState already runs full Rose refinement at the root.
    if (rose && task.depth === 1 && state.unknownCount <= 160 && !state.isComplete()) {
      const marks: Deduction[] = [];
      const end = Math.min(deadlineMs ?? Infinity, Date.now() + 4);
      if (!rose.refine(state, marks, false, end, 80)) continue;
      for (const d of marks) if (!state.setEdge(d.edge, d.value)) continue search;
      if (marks.length && !propagate(engine, state, { small: true })) continue;
    }
    if (res.nodes >= nodeLimit || (deadlineMs !== undefined && Date.now() >= deadlineMs)) {
      res.aborted = true;
      break;
    }
    res.nodes++;
    if (state.isComplete()) {
      record(state);
      if (res.solutions.length >= limit) break;
      continue;
    }
    let edge = chooseEdge(state, clues, material, sparseAnchors);
    const wallFirst = (e: number) => opts.prefer ? opts.prefer[g.edgeA[e]] !== opts.prefer[g.edgeB[e]]
      : dlc && (Number(preferWall(state.comp(g.edgeA[e]), state.comp(g.edgeB[e]),
          sparseAnchors || compass ? 2 : 4)) - failures![e] > 0);
    if (clues && (compass ? task.depth <= 2 : !broad && (!sparseAnchors || task.depth <= 1))) {
      const ranked = rankedEdges(state, clues, edge);
      edge = ranked[0];
      const end = Math.min(deadlineMs ?? Infinity, Date.now() + (task.depth ? 12 : 40));
      let best: { children: State[]; min: number; sum: number } | undefined;
      if (nodeLimit >= 200 && task.depth <= 2 && state.unknownCount >= 16) {
        probes: for (const e of ranked.slice(0, 4)) {
          const children: State[] = [];
          for (const v of wallFirst(e) ? [WALL, JOIN] as const : [JOIN, WALL] as const) {
            if (Date.now() >= end) break probes;
            const child = state.clone();
            if (!child.setEdge(e, v) || !propagate(engine, child, { small: true }) ||
                (child.isComplete() && !record(child))) {
              if (children.length) stack.push({ kind: 'ready', state: children[0], depth });
              else stack.push({ kind: 'edge', state, depth, edge: e, value: v === WALL ? JOIN : WALL });
              continue search;
            }
            if (res.solutions.length >= limit) break search;
            children.push(child);
          }
          const [a, b] = children;
          const n = state.unknownCount;
          for (let i = 0; i < g.edges; i++) {
            if (!state.edge[i] && a.edge[i] && a.edge[i] === b.edge[i] &&
                !state.setEdge(i, a.edge[i] as 1 | 2)) continue search;
          }
          if (n !== state.unknownCount) {
            if (propagate(engine, state, { small: true })) stack.push({ kind: 'ready', state, depth });
            continue search;
          }
          const min = n - Math.max(a.unknownCount, b.unknownCount);
          const sum = 2 * n - a.unknownCount - b.unknownCount;
          if (!best || min > best.min || (min === best.min && sum > best.sum)) best = { children, min, sum };
        }
      }
      if (best) {
        for (const child of best.children.reverse()) if (!child.isComplete()) stack.push({ kind: 'ready', state: child, depth });
        continue;
      }
      for (const id of new Set([state.compOf[g.edgeA[edge]], state.compOf[g.edgeB[edge]]])) {
        const catalog = completeRegions(state, engine.rules, id, end, 8, 160);
        if (!catalog || catalog.length < 2) continue;
        const options = [...new Map(catalog.map(c => [c.slice().sort((a,b) => a-b).join(','), c])).values()];
        if (options.length < 2) continue;
        const pref = opts.prefer;
        if (pref) {
          const label = pref[state.compById[id]!.cells[0]];
          const score = (cells: number[]) => cells.reduce((n,c) => n + (pref[c] === label ? 1 : -1), 0);
          options.sort((a,b) => score(b) - score(a));
        }
        // Copy-on-write requires the parent to run last, after all clones.
        for (let i = options.length - 1; i >= 0; i--) {
          stack.push({ kind: 'region', cells: options[i], state: i === options.length - 1 ? state : state.clone(), depth });
        }
        continue search;
      }
    }
    const first = wallFirst(edge) ? WALL : JOIN;
    stack.push({ kind: 'edge', state, depth, edge, value: first === WALL ? JOIN : WALL },
      { kind: 'edge', state: state.clone(), depth, edge, value: first });
  }
  return res;
}

/** Incomplete by design. Only verified witnesses can leave this search.
 * A node here is a batch of 256 tile/row visits, including failed extensions. */
export function submatchWitnesses(engine: Engine, start: State, deadline: number, cap: number,
  accept: (labels: Labels) => boolean) {
  const g = engine.grid, clues = engine.puzzle.clues;
  const cells = Array.from(g.active.keys()).filter(c => g.active[c]);
  const bit = Array.from(g.active.keys(), c => 1n << BigInt(c));
  const mask = (xs: readonly number[]) => xs.reduce((m, c) => m | bit[c], 0n);
  const anchors = clues.filter(c => c.type === 'anchor');
  const sides = (side: typeof anchors[number]['side']) => mask(cells.filter(c => touchesFrameSide(g, c, side)));
  const targets = anchors.map(a => sides(a.side));
  const balloons = clues.filter(c => c.type === 'balloon').map(c => [bit[c.cell], sides(c.side)]);
  const walls: bigint[] = [], joins: bigint[] = [];
  for (let e = 0; e < g.edges; e++) if (start.edge[e])
    (start.edge[e] === WALL ? walls : joins).push(bit[g.edgeA[e]] | bit[g.edgeB[e]]);
  const valid = (m: bigint) => !walls.some(w => (w & m) === w) &&
    !balloons.some(([cell, side]) => (cell & m) && (side & m));
  const splits = (m: bigint) => joins.some(j => (j & m) && (j & m) !== j);
  const etched = buildEtchedMask(g, engine.puzzle.etched);
  const adj = g.adj.map((ns, c) => ns.filter(n => etched[c] === etched[n]));
  type Tile = { m: bigint; key: string; around: bigint; ban: bigint; size: number };
  const by = bit.map(() => [] as Tile[]);
  const matching = bit.map(() => new Map<string, Tile[]>());
  const rows = anchors.map(() => [] as bigint[]), all = new Set<bigint>();
  const labels = Int32Array.from(bit, (_, c) => g.active[c] ? c : -1);
  let visits = 0, stage: 'tiles' | 'rows' = 'tiles';
  function tick() {
    if (visits >= cap * 256 || Date.now() >= deadline) throw cutoff;
    visits++;
  }
  function search(used: bigint): boolean {
    tick();
    const i = anchors.findIndex(a => !(bit[a.cell] & used));
    if (i < 0) {
      // The remaining cells are singletons, so no JOIN may be left over.
      if (joins.some(j => (j & used) !== j)) return false;
      return verify(engine, labels) && accept(labels.slice());
    }
    for (const row of rows[i]) {
      tick();
      if (row & used) continue;
      const next = used | row;
      if (anchors.some((a, j) => !(bit[a.cell] & next) && !rows[j].some(r => !(r & next)))) continue;
      for (const c of cells) if (row & bit[c]) labels[c] = anchors[i].cell;
      if (search(used | row)) return true;
      for (const c of cells) if (row & bit[c]) labels[c] = c;
    }
    return false;
  }
  try {
    connected(cells, adj, g.active, xs => {
      tick();
      const m = mask(xs);
      if (!valid(m)) return false;
      if (!splits(m)) {
        const tile = { m, key: regionKey(g.w, xs), size: xs.length,
          around: mask(xs.flatMap(c => g.adj[c])), ban: m | mask(xs.flatMap(c => adj[c])) };
        for (const c of xs) {
          by[c].push(tile);
          const list = matching[c].get(tile.key);
          if (list) list.push(tile); else matching[c].set(tile.key, [tile]);
        }
      }
      return xs.length < 8;
    });
    stage = 'rows';
    for (const max of [12, 16, 20, 24, 28, 32, 40]) {
      for (const anchor of anchors) {
        const seen = new Set<bigint>();
        function grow(m: bigint, tile: Tile, around: bigint, ban: bigint, n: number) {
          tick();
          if (seen.has(m) || !valid(m)) return;
          seen.add(m);
          if (anchors.every((a, i) => !(bit[a.cell] & m) || (m & targets[i]))) {
            if (!all.has(m)) {
              all.add(m);
              anchors.forEach((a, i) => { if (bit[a.cell] & m) rows[i].push(m); });
            }
            return;
          }
          if (n + tile.size > max) return;
          for (const c of cells) if (bit[c] & around & ~ban) for (const b of matching[c].get(tile.key) ?? []) {
            if (!(b.m & ban)) grow(m | b.m, tile, around | b.around, ban | b.ban, n + tile.size);
          }
        }
        for (const b of by[anchor.cell]) grow(b.m, b, b.around, b.ban, b.size);
      }
      if (search(0n)) break;
    }
  } catch (error) {
    if (error !== cutoff) throw error;
    return { aborted: true, nodes: Math.ceil(visits / 256), stage };
  }
  return { aborted: false, nodes: Math.ceil(visits / 256), stage };
}

/** A short first pass can prefer large components, marked components,
 * or scarce exits. These weights affect ordering only. Both edge values
 * remain on the stack, and every completed partition is verified. */
interface FrontierOrder {
  degree?: number;
  size: number;
  marks?: number;
  deficit?: number;
  smaller?: number;
  history?: number;
  fixed?: number;
  tight?: number;
  columns?: boolean;
  reverseX?: boolean;
  reverseY?: boolean;
  horizontal?: number;
  transition?: number;
  split?: boolean | 'transition';
  splitAbove?: number;
}

function frontierOrder(engine: Engine, compass: boolean): FrontierOrder | undefined {
  const has = (kind: string) => engine.puzzle.clues.some(c => c.type === kind);
  // Keep connected section searches local to constrained pieces.
  // These orders only select the next edge; they never remove a branch.
  if (has('anchor') && has('rose') && has('crossbridge'))
    return { degree: -1, size: 0, marks: -1, deficit: -2, fixed: -1, history: 3, columns: true, horizontal: 1 };
  if (has('replicas') && has('crossbridge') && has('gemini'))
    return { degree: 1, size: 0, marks: 2, smaller: -1, tight: -8, history: 0.05, columns: true, horizontal: 1 };
  if (has('sectioned') && has('crossbridge') && !has('anchor'))
    return { degree: 1, size: -3, marks: -1, deficit: -6, fixed: -5, tight: -8, smaller: -1, history: 0.05, reverseX: true, transition: 2 };
  if (has('sectioned') && has('polyominoAffinity'))
    return { size: 0, smaller: 3, marks: -1, columns: true, splitAbove: 14, horizontal: -1 };
  if (has('sectioned') && has('watchtower') && has('difference'))
    return { size: -3, marks: 2, fixed: -5, tight: -2, history: 0.25, reverseX: true, horizontal: -1 };
  if (has('sectioned') && has('bricky') && has('loopy'))
    return { degree: 1, size: -3, marks: -4, fixed: -5, tight: -2, history: 1, reverseX: true, reverseY: true, transition: -2, split: 'transition' };
  if (has('sectioned') && has('areaNumber') && !has('submatch'))
    return { degree: 1, size: -1, marks: -1, deficit: -2, smaller: -1, fixed: -1, transition: -2 };
  if (has('anchor') && has('pristineRange') && has('submatch'))
    return { size: -1, marks: -1, deficit: -2, fixed: -5, tight: 2, history: 0.25, columns: true, reverseY: true, transition: 2, split: true, horizontal: -1 };
  if (has('boxy') && has('calipers') && has('replicas'))
    return { size: -3, fixed: 2, tight: -8, reverseX: true, horizontal: 1, history: 0.25 };
  if (has('loopy') && has('bricky') && has('calipers'))
    return { size: 0, fixed: -1, tight: -8, smaller: -1, deficit: -2, columns: true, transition: 2, history: 3, splitAbove: 5 };
  if (has('etchedBoxy') && has('rose'))
    return { degree: 1, size: -3, deficit: -2, tight: -2, columns: true, reverseX: true, reverseY: true, transition: -2, history: 3, horizontal: 1 };
  if (has('balance') && has('replicas') && has('crossbridge'))
    return { degree: 1, size: -1, marks: -1, fixed: -5, deficit: -2, smaller: 3, columns: true, reverseX: true, reverseY: true, horizontal: -1, history: 3 };
  if (has('replicas') && has('meticulous') && has('calipers'))
    return { size: 1, marks: -4, fixed: -1, columns: true, reverseX: true, reverseY: true, history: 0.25 };
  if (has('submatch') && has('solitude') && has('areaNumber'))
    return { degree: 1, size: -3, marks: -4, columns: true, reverseX: true, transition: 2, horizontal: -1 };
  if (has('areaAffinity') && has('calipers') && !has('sectioned'))
    return { size: 1, columns: true, transition: -2 };
  if (has('balance') && has('fenceShape') && has('rose'))
    return { size: 0, tight: -2, smaller: 1, deficit: -2, columns: true, reverseX: true, reverseY: true, transition: 2, split: true, horizontal: -1 };
  if (has('balance') && has('rose'))
    return { degree: 1, size: 0, marks: -1, reverseY: true, transition: 2, split: true };
  if (has('balloon') && has('anchor') && has('etchedPrecision'))
    return { degree: 1, size: 0, marks: -1, deficit: -6, tight: -8, columns: true, reverseX: true, reverseY: true, transition: -2 };
  if ((has('meticulous') && has('areaAffinity') && has('gemini')) ||
      (has('submatch') && has('anchor') && has('balloon')))
    return { size: -1, deficit: -2, columns: true, reverseY: true, split: true };
  if (has('meticulous') && has('sectioned') && has('gemini'))
    return { degree: -1, size: -3, marks: -4, fixed: -5, tight: -2, smaller: 3, horizontal: -1 };
  if (has('etchedBoxy') && has('areaAffinity') && has('sectioned'))
    return { degree: 1, size: 0, marks: -4, deficit: -6, transition: -2, split: 'transition', horizontal: 1 };
  if (has('areaAffinity') && has('sectioned') && engine.puzzle.clues.every(c => c.type === 'areaAffinity' || c.type === 'sectioned'))
    return engine.puzzle.clues.some(c => c.type === 'areaAffinity' && c.material === 'pristine')
      ? { degree: -1, size: 0, marks: -1, smaller: 3, columns: true, reverseX: true }
      : { degree: 1, size: 0, marks: -4, smaller: -1, split: true };
  if (has('submatch') && engine.puzzle.clues.some(c => c.type === 'rose' && c.symbols.length >= 4 * c.symbolCount))
    return { size: -3, fixed: 2, tight: -8, reverseX: true, horizontal: 1, history: 0.25 };
  if (has('submatch') && has('rose'))
    return { degree: 1, size: -3, marks: -4, deficit: -2, reverseX: true, reverseY: true, horizontal: -1 };
  if (has('anchor') && has('balance'))
    return { degree: -1, size: -3, marks: -4, deficit: -6, columns: true, reverseY: true, split: true };
  if (has('anchor') && has('gemini') && !has('sectioned'))
    return { size: -3, marks: -4, deficit: -2, reverseX: true, reverseY: true, transition: 2 };
  if (has('polyominoAffinity') && has('solitude') && has('pristineRange'))
    return { degree: 1, size: -3, reverseX: true, reverseY: true, horizontal: -1, transition: 2, split: 'transition' };
  if (has('meticulous') && has('replicas') && !has('calipers'))
    return { degree: 1, size: -1, deficit: -2, columns: true, reverseX: true, reverseY: true };
  if (compass && has('sectioned') && !has('submatch'))
    return { size: -1, marks: -4, deficit: -2, columns: true, reverseY: true };
  if (has('etchedRange') && has('crossbridge') && has('gemini'))
    return { size: -1, marks: 2, columns: true, reverseX: true, reverseY: true, split: true, horizontal: 1 };
  if (has('crossbridge') && has('rose') && !has('anchor'))
    return { size: -3, marks: 2, columns: true, reverseX: true, transition: 2, split: true };
}

function makeFrontier(engine: Engine, config: FrontierOrder) {
  const g = engine.grid;
  // Count cell-specific constraints only. Rose symbols already guide
  // propagation through the rule's reachability and component counts.
  const clues = new Uint8Array(g.cells);
  for (const c of engine.puzzle.clues) if ('cell' in c) clues[c.cell]++;
  const etched = buildEtchedMask(g, engine.puzzle.etched ?? []);
  const costs = new Float64Array(g.cells);
  const history = config.history ? new Int32Array(g.edges) : undefined;
  const crosses = (i: number) => etched[g.edgeA[i]] !== etched[g.edgeB[i]];
  const rank = Float64Array.from(g.edgeA, (a, i) => {
    const x = (a % g.w) * (config.reverseX ? -1 : 1);
    const y = Math.floor(a / g.w) * (config.reverseY ? -1 : 1);
    return (config.columns ? x * g.h + y : y * g.w + x) * 0.0001 +
      (g.edgeB[i] === a + 1 ? (config.horizontal ?? 0) * 0.01 : 0) +
      (crosses(i) ? config.transition ?? 0 : 0);
  });
  return {
    history,
    split: (state: State, i: number) => config.splitAbove !== undefined
      ? state.comp(g.edgeA[i]).cells.length + state.comp(g.edgeB[i]).cells.length > config.splitAbove
      : config.split === 'transition' ? crosses(i) :
      !!config.split,
    edge(state: State) {
      for (const c of state.comps.values()) {
        costs[c.id] = config.size * c.cells.length +
          (config.degree ? config.degree * state.openEdges(c).length : 0) +
          (config.marks ? config.marks * c.cells.reduce((n,i) => n + clues[i], 0) : 0) +
          (c.cells.length < c.lo ? config.deficit ?? 0 : 0) +
          (c.lo === c.hi ? config.fixed ?? 0 : 0) +
          (config.tight ? config.tight / (c.hi - c.cells.length + 1) : 0);
      }
      let best = Infinity, edge = -1;
      for (let i = 0; i < g.edges; i++) if (!state.edge[i]) {
        const score = rank[i] - (history ? history[i] * config.history! : 0) +
          (config.smaller ? config.smaller * Math.min(state.comp(g.edgeA[i]).cells.length, state.comp(g.edgeB[i]).cells.length) : 0) +
          costs[state.compOf[g.edgeA[i]]] + costs[state.compOf[g.edgeB[i]]];
        if (score < best) { best = score; edge = i; }
      }
      return edge;
    }
  };
}

type Sweep = 'corner' | 'exits' | 'bounds' | 'growth' | 'columns' | 'split' | 'separateCopies';

function sweepPolicy(engine: Engine, compass: boolean): Sweep | undefined {
  const clues = engine.puzzle.clues;
  const has = (kind: string) => clues.some(c => c.type === kind);
  if (has('balance') && has('fenceShape') && clues.some(c => c.type === 'rose' && c.symbols.length === 2 * c.symbolCount)) return 'columns';
  if (has('areaAffinity') && has('watchtower')) return 'split';
  if (has('replicas') && has('sectioned')) return 'separateCopies';
  if (has('sectioned') && has('polyominoAffinity') && has('balloon')) return 'growth';
  if (has('submatch') && has('pristineRange') && has('etchedRange') && has('calipers')) return 'bounds';
  if (compass && has('submatch')) return 'exits';
  const quota = clues.find(c => c.type === 'etchedPrecision');
  if (quota && quota.count <= 2 && (compass || has('anchor'))) {
    return has('areaNumber') ? 'growth' : 'corner';
  }
}

function sweepEdge(state: State, sweep: Sweep, clues: Uint8Array): number {
  const g = state.grid;
  if (sweep === 'split') return chooseEdge(state, clues);
  if (sweep === 'corner') {
    const last = state.edge.lastIndexOf(0);
    let edge = last;
    while (edge > 0 && g.edgeA[edge - 1] === g.edgeA[last]) edge--;
    while (state.edge[edge]) edge++;
    return edge;
  }
  // Score one component once, then sum costs across each open edge.
  const costs = new Float64Array(g.cells);
  for (const c of state.comps.values()) {
    if (sweep === 'bounds') {
      costs[c.id] = -Number(c.cells.length < c.lo) - 1 / (1 + c.hi - c.cells.length);
      continue;
    }
    const marks = c.cells.reduce((n, i) => n + clues[i], 0);
    const degree = state.openEdges(c).length;
    costs[c.id] = sweep === 'growth' || sweep === 'separateCopies'
      ? degree * 0.3 - c.cells.length - marks : degree - 0.05 * marks;
  }
  let best = Infinity, edge = -1;
  for (let i = 0; i < g.edges; i++) if (!state.edge[i]) {
    const a = g.edgeA[i], column = (a % g.w) * g.h + Math.floor(a / g.w);
    const priority = sweep === 'separateCopies' ? -column : a;
    const value = sweep === 'columns' ? column :
      costs[state.compOf[a]] + costs[state.compOf[g.edgeB[i]]] + priority * 0.0001;
    if (value < best) { best = value; edge = i; }
  }
  return edge;
}

function probeRoot(engine: Engine, root: State, clues: Uint8Array, end: number, enough: (child: State) => boolean): boolean {
  const g = engine.grid;
  const priority = new Int32Array(g.cells);
  for (let pass = 0; pass < 2 && Date.now() < end; pass++) {
    const before = root.unknownCount;
    for (const c of root.comps.values()) {
      priority[c.id] = (c.cells.some(x => clues[x]) ? 4 : 0) +
        (c.lo === c.hi || c.shapes ? 2 : 0) + Number(c.cells.length < c.lo);
    }
    const score = (e: number) => priority[root.compOf[g.edgeA[e]]] + priority[root.compOf[g.edgeB[e]]];
    const edges: number[] = [];
    for (let e = 0; e < g.edges; e++) if (!root.edge[e]) edges.push(e);
    edges.sort((a, b) => score(b) - score(a));
    for (const e of edges) {
      if (root.edge[e]) continue;
      if (Date.now() >= end) return true;
      const wall = root.clone();
      if (!wall.setEdge(e, WALL) || !propagate(engine, wall, { small: true })) {
        if (!root.setEdge(e, JOIN)) return false;
      } else {
        if (wall.isComplete() && enough(wall)) return false;
        if (Date.now() >= end) return true;
        const join = root.clone();
        if (!join.setEdge(e, JOIN) || !propagate(engine, join, { small: true })) {
          if (!root.setEdge(e, WALL)) return false;
        } else {
          if (join.isComplete() && enough(join)) return false;
          const count = root.unknownCount;
          for (const i of edges) {
            const v = wall.edge[i];
            if (!root.edge[i] && (v === JOIN || v === WALL) && v === join.edge[i] && !root.setEdge(i, v)) return false;
          }
          if (root.unknownCount === count) continue;
        }
      }
      if (!propagate(engine, root)) return false;
      if (root.isComplete()) return true;
    }
    if (before === root.unknownCount) break;
  }
  return true;
}

export function rankedEdges(state: State, clues: Uint8Array, seed = -1): number[] {
  const g = state.grid, pressure = new Float64Array(g.cells);
  for (const c of state.comps.values()) {
    const marks = c.cells.reduce((n,x) => n + clues[x], 0);
    pressure[c.id] = 6 / (1 + state.openEdges(c).length) + 4 * Number(c.lo > c.cells.length)
      + 3 * c.cells.length / c.hi + 3 * Math.min(2, marks) + Number(c.lo === c.hi)
      + 5 / (1 + (c.plc?.length ?? c.shapes?.size ?? Infinity));
  }
  const score = (e: number) => pressure[state.compOf[g.edgeA[e]]] + pressure[state.compOf[g.edgeB[e]]] + Number(e === seed);
  const edges: number[] = [];
  for (let e = 0; e < g.edges; e++) if (!state.edge[e]) edges.push(e);
  return edges.sort((a,b) => score(b) - score(a));
}

/** Pick the unknown edge on the most constrained open component. */
export function chooseEdge(state: State, clues?: Uint8Array, material?: Uint8Array, reverse = false): number {
  let bestScore = Infinity;
  let bestEdge = -1;
  for (const id of state.compIds) {
    const comp = state.compById[id]!;
    let count = 0, first = -1, marks = 0;
    for (const cell of comp.cells) {
      if (clues) marks += clues[cell];
      for (const edge of state.grid.adjEdge[cell]) {
        if (state.edge[edge]) continue;
        if (!count++ || reverse) first = edge;
      }
    }
    if (!count) continue;
    // fewer exits first; then components with tight facts; then bigger ones
    const tight = (comp.shapes ? 0 : 1) + (comp.lo === comp.hi ? 0 : 1);
    let score = count * 4 + tight - Math.min(comp.cells.length, 3) * 0.1;
    if (clues) {
      if (material && comp.cells.length > 1) {
        const firstMaterial = material[comp.cells[0]];
        if (comp.cells.some(cell => material[cell] !== firstMaterial)) score -= 0.35;
      }
      // Resolve forced growth and clue-bearing components before free cells.
      score -= (comp.cells.length < comp.lo ? 5 : 0) + 5 * Math.min(marks, 2)
        + 3 * comp.cells.length / comp.hi;
    }
    if (score < bestScore || (reverse && score === bestScore)) {
      bestScore = score;
      bestEdge = first;
    }
  }
  if (bestEdge < 0) throw new Error('no open edge on incomplete state');
  return bestEdge;
}

function preferWall(a: Comp, b: Comp, threshold: number): boolean {
  const size = a.cells.length + b.cells.length;
  return a.cells.length >= a.lo && b.cells.length >= b.lo &&
    (size >= Math.min(a.hi, b.hi) || size > threshold);
}

export function countSolutions(puzzle: Puzzle | Engine, limit = 2): number {
  return solve(puzzle, { limit }).solutions.length;
}

export function isUnique(puzzle: Puzzle | Engine): boolean {
  const r = solve(puzzle, { limit: 2 });
  return !r.aborted && r.solutions.length === 1;
}


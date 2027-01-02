import { RoseRule } from './rose.ts';
import type { CalipersRule } from './dlc.ts';
interface Owner { id: number; anchor?: Comp; lo: number; hi: number }
import { CompassRule } from './foreign.ts';
import { WatchtowerRule } from './topo.ts';
import { conflictList, hookConflict } from './rule.ts';
import type { Grid } from '../grid.ts';
import { otherCell } from '../grid.ts';
import { JOIN, UNKNOWN, WALL, type Comp, type Placement, type State } from '../state.ts';
import { keyOrientations, shapeSize, type ShapeKey } from '../shape.ts';
import type { Deduction, Rule } from './rule.ts';

interface PlacementWitness {
  parts: Pick<Comp, 'id' | 'cells' | 'lo' | 'hi' | 'shapes' | 'notShapes' | 'areaMask'>[];
  edges: number[];
  values: number[];
}

/**
 * Deductions shared by every rule. They only look at component facts
 * (bounds, shape candidates) plus the rules' conflict hooks, so any rule that
 * narrows facts gets these for free.
 *
 * Tiers:
 *   1 size-full        component reached its max area → remaining edges are walls
 *   1 closed-shape     closed component's shape is now a fact (feeds Gemini/Delta)
 *   2 merge-conflict   two touching components can never be one region → wall
 *   2 forced-exit      component must grow and has a single way out → join
 *   3 reach            component cannot reach enough cells (contradiction), or
 *                      exactly enough → everything reachable joins
 *   3 shape-place      enumerate placements of allowed shapes; cells in every
 *                      placement join, cells in none are walled off
 *   1-2 pocket-count   a wall here would cut off a pocket whose cell count no
 *                      whole regions could fill (Precision N: not a multiple of
 *                      N, tier 1; Range / Shape Bank sizes: tier 2) → join.
 *                      The original's players lean on this arithmetic in most
 *                      Precision boards.
 */
export class CoreRule implements Rule {
  private witnesses = new WeakMap<readonly Placement[], PlacementWitness>();
  private localPlacements = false;
  private requireUnpinned = false;
  private witnessVersion = -1;
  readonly kind = 'core';
  // Non-reentrant work space. No buffer escapes into a State.
  private scratchCache = new WeakMap<Grid, Scratch>();
  private rules: Rule[];
  private conflictRules: Rule[] | null = null;
  private exactRules: (Rule & { currentExactSize(): number | null })[] = [];
  private placementRules: Rule[] | null = null;
  /** Temporary flag set by logical.ts during JOIN lookahead (pockets only reads WALL edges). */
  skipPocketsOnce = false;
  skipOwnerClosureOnce = false;
  /** Optional subset of component IDs to inspect during fixpoint lookahead. */
  dirtyCompIdsOnce: readonly number[] | null = null;
  constructor(rules: Rule[]) {
    this.rules = rules;
  }

  /**
   * Build reverse witness map `deps[compId] -> list of comps whose reachability
   * or viable-placement region depends on `compId`, once at fixpoint before lookahead.
   */
  buildLookaheadDeps(state: State): number[][] {
    this.ensureRuleHooks();
    const g = state.grid;
    const scratch = scratchFor(g, this.scratchCache);
    if (scratch.cStamp >= 0x3fffffff) {
      scratch.conflictStamp.fill(0);
      scratch.cStamp = 0;
    }
    const cStamp = ++scratch.cStamp;
    const deps: number[][] = Array.from({ length: g.cells }, () => []);
    const compOf = state.compOf;
    const added = new Int32Array(g.cells);
    let mark = 0;
    for (const comp of state.comps.values()) {
      mark++;
      const cid = comp.id;
      if (comp.cells.length < comp.lo) {
        this.reachable(state, comp, comp.lo, scratch, cStamp);
        const rComps = scratch.reachedComps;
        for (let i = 0; i < scratch.reachedCompCount; i++) {
          const wid = rComps[i];
          if (added[wid] !== mark) {
            added[wid] = mark;
            deps[wid].push(cid);
          }
        }
      }
      if (comp.shapes && comp.plc) {
        const plc = comp.plc;
        for (let pi = 0; pi < plc.length; pi++) {
          const cells = plc[pi].cells;
          for (let ci = 0; ci < cells.length; ci++) {
            const c = cells[ci];
            const wid = compOf[c];
            if (added[wid] !== mark) {
              added[wid] = mark;
              deps[wid].push(cid);
            }
            const nbs = g.adj[c];
            for (let ni = 0; ni < nbs.length; ni++) {
              const nid = compOf[nbs[ni]];
              if (added[nid] !== mark) {
                added[nid] = mark;
                deps[nid].push(cid);
              }
            }
          }
        }
      }
    }
    return deps;
  }

  private ensureRuleHooks(): void {
    if (this.conflictRules === null) {
      this.conflictRules = conflictList(this.rules);
      this.exactRules = this.rules.filter((r): r is typeof this.exactRules[number] => 'currentExactSize' in r);
      this.placementRules = this.rules.filter((r) => r.placementConflict !== undefined);
      this.localPlacements = this.conflictRules.every(r => r.kind === 'replicas' || r.kind === 'shapeBank' ||
        r.kind === 'meticulous') && this.placementRules.every(r => r.kind === 'replicas' ||
          r.kind === 'mismatch' || (r.kind === 'meticulous' && (r as Rule & { localPlacement?: boolean }).localPlacement));
      this.requireUnpinned = this.placementRules.some(r => r.kind === 'mismatch');
    }
  }

  init(): boolean {
    return true;
  }

  check(): boolean {
    return true;
  }

  /** composable[s] = a pocket of s cells can be filled by whole regions; null when nothing bounds region areas */
  private composable: Uint8Array | null | undefined;
  private canSplit: Uint8Array | null = null;
  private globalMinSize = 1;
  private singleSize = false;
  private exactModCache = new Map<number, Uint8Array>();

  private exactModTable(cells: number, sz: number): Uint8Array {
    let ok = this.exactModCache.get(sz);
    if (!ok || ok.length !== cells + 1) {
      ok = new Uint8Array(cells + 1);
      for (let s = 0; s <= cells; s += sz) ok[s] = 1;
      this.exactModCache.set(sz, ok);
    }
    return ok;
  }

  private buildComposable(cells: number): void {
    let lo = 1;
    let hi = cells;
    const sizeSets: number[][] = [];
    let any = false;
    for (const r of this.rules) {
      const s = r.regionSizes?.();
      if (!s) continue;
      if (s.lo !== undefined) {
        lo = Math.max(lo, s.lo);
        any = true;
      }
      if (s.hi !== undefined) {
        hi = Math.min(hi, s.hi);
        any = true;
      }
      if (s.sizes) {
        sizeSets.push(s.sizes);
        any = true;
      }
    }
    if (!any) {
      this.composable = null;
      this.canSplit = null;
      this.globalMinSize = 1;
      return;
    }
    const allowed: number[] = [];
    for (let x = lo; x <= hi; x++) if (sizeSets.every((set) => set.includes(x))) allowed.push(x);
    this.singleSize = allowed.length === 1;
    this.globalMinSize = allowed.length ? allowed[0] : cells + 1;
    const ok = new Uint8Array(cells + 1);
    const split = new Uint8Array(cells + 1);
    ok[0] = 1;
    let allOk = true;
    for (let s = 1; s <= cells; s++) {
      for (let i = 0; i < allowed.length; i++) {
        const a = allowed[i];
        if (a <= s && ok[s - a]) {
          ok[s] = 1;
          if (a < s) {
            split[s] = 1;
            break;
          }
        }
      }
      if (!ok[s]) allOk = false;
    }
    this.composable = allOk ? null : ok;
    this.canSplit = split;
  }

  /**
   * Pocket topology & size analysis on connected components of non-WALL edges:
   *  - `pocket-count`: bridge whose cut leaves an un-fillable pocket side -> join
   *  - `pocket-indivisible`: pocket that cannot split into >=2 legal regions (e.g.
   *    pocket size N where every region must have area > floor(N/2)) -> join all internal edges
   *  - `pocket-exit`: single-exit pocket/subtree of size s <= minRequiredArea -> join interior
   *    (and exit bridge when s < minRequiredArea).
   */
  private pockets(state: State, push: (e: number, v: 1 | 2, t: string, tier: number, count?: number) => void): boolean {
    if (this.composable === undefined) this.buildComposable(state.grid.cells);
    let ok = this.composable;
    let canSplit = this.canSplit;
    let globalMin = this.globalMinSize;
    let tier = this.singleSize ? 1 : 2;
    for (const rule of this.exactRules) {
      const exact = rule.currentExactSize();
      if (exact && exact > 1) {
        const modOk = this.exactModTable(state.grid.cells, exact);
        if (!ok) {
          ok = modOk;
        } else {
          const combined = new Uint8Array(ok.length);
          for (let s = 0; s < ok.length; s++) combined[s] = ok[s] & modOk[s];
          ok = combined;
        }
        if (exact > globalMin) globalMin = exact;
        const modSplit = new Uint8Array(state.grid.cells + 1);
        for (let s = 2 * exact; s <= state.grid.cells; s += exact) {
          if (!canSplit || canSplit[s]) modSplit[s] = 1;
        }
        canSplit = modSplit;
        tier = 2;
      }
    }
    const g = state.grid;
    if (!ok && globalMin === 1 && state.unknownCount === g.edges && g.activeCount === g.cells &&
        !state.compIds.some(id => state.compById[id]!.lo > 1)) return true;
    const scratch = scratchFor(g, this.scratchCache);
    const disc = scratch.pDisc;
    const low = scratch.pLow;
    const sub = scratch.pSub;
    const stackU = scratch.pStackU;
    const stackI = scratch.pStackI;
    const stackPE = scratch.pStackPE;
    const bridgeE = scratch.pBridgeE;
    const bridgeChild = scratch.pBridgeChild;
    const tin = scratch.pTin;
    const tout = scratch.pTout;
    const subMinLo = scratch.pSubMinLo;
    const pocketOrder = scratch.pOrder;
    const inPocket = scratch.pInPocket;
    disc.fill(-1);
    let time = 0;
    let pocketStamp = scratch.pStamp;
    const compById = state.compById;
    const compOf = state.compOf;

    for (let root = 0; root < g.cells; root++) {
      if (!g.active[root] || disc[root] >= 0) continue;
      if (pocketStamp >= 0x7fffffff) {
        inPocket.fill(0);
        pocketStamp = 0;
      }
      pocketStamp++;
      scratch.pStamp = pocketStamp;

      let pLen = 0;
      const rootLo = compById[compOf[root]]!.lo;
      const rootHi = compById[compOf[root]]!.hi;
      let minLoInPocket = rootLo;
      let maxLoInPocket = rootLo;
      let minHiInPocket = rootHi;
      let hasUnknownInPocket = false;

      let sp = 0;
      stackU[0] = root;
      stackI[0] = 0;
      stackPE[0] = -1;
      sp = 1;
      const rootDisc = time;
      disc[root] = low[root] = time++;
      tin[root] = pLen;
      pocketOrder[pLen++] = root;
      inPocket[root] = pocketStamp;
      sub[root] = 1;
      subMinLo[root] = rootLo;
      let bc = 0;

      while (sp > 0) {
        const top = sp - 1;
        const u = stackU[top];
        const es = g.adjEdge[u];
        const ei = stackI[top];
        if (ei < es.length) {
          stackI[top] = ei + 1;
          const e = es[ei];
          if (e === stackPE[top] || state.edge[e] === WALL) continue;
          if (state.edge[e] === UNKNOWN) hasUnknownInPocket = true;
          const v = otherCell(g, e, u);
          if (disc[v] < 0) {
            disc[v] = low[v] = time++;
            tin[v] = pLen;
            pocketOrder[pLen++] = v;
            inPocket[v] = pocketStamp;
            const vComp = compById[compOf[v]]!;
            if (vComp.lo < minLoInPocket) minLoInPocket = vComp.lo;
            if (vComp.lo > maxLoInPocket) maxLoInPocket = vComp.lo;
            if (vComp.hi < minHiInPocket) minHiInPocket = vComp.hi;
            sub[v] = 1;
            subMinLo[v] = vComp.lo;
            stackU[sp] = v;
            stackI[sp] = 0;
            stackPE[sp] = e;
            sp++;
          } else if (disc[v] < low[u]) low[u] = disc[v];
          continue;
        }
        tout[u] = pLen;
        sp--;
        if (sp === 0) break;
        const p = stackU[sp - 1];
        if (low[u] < low[p]) low[p] = low[u];
        sub[p] += sub[u];
        if (subMinLo[u] < subMinLo[p]) subMinLo[p] = subMinLo[u];
        if (low[u] > disc[p]) {
          bridgeE[bc] = stackPE[top];
          bridgeChild[bc] = u;
          bc++;
        }
      }
      void rootDisc;

      const total = sub[root];
      if (ok && !ok[total]) return false;
      if (total < g.cells) {
        for (let i = 0; i < pLen; i++) {
          const c = compById[compOf[pocketOrder[i]]]!;
          if (c.hi > total && !state.narrow(c, c.lo, total)) return false;
        }
      }

      // 1. Indivisible pocket (`pocket-indivisible`):
      // Either `total` cannot be formed by >=2 allowed sizes, OR every region inside the
      // pocket must have area > floor(total / 2), so no cut can leave two valid pieces.
      const effMin = Math.max(globalMin, minLoInPocket);
      const indivisible =
        (ok !== null && canSplit !== null && !canSplit[total]) ||
        (total >= 2 && effMin > Math.floor(total / 2));
      if (indivisible) {
        if (minHiInPocket < total) return false;
        if (hasUnknownInPocket) {
          for (let pi = 0; pi < pLen; pi++) {
            const c = pocketOrder[pi];
            const es = g.adjEdge[c];
            for (let j = 0; j < es.length; j++) {
              const e = es[j];
              if (state.edge[e] !== UNKNOWN) continue;
              const o = otherCell(g, e, c);
              if (o > c && inPocket[o] === pocketStamp) {
                push(e, JOIN, 'pocket-indivisible', tier, total);
              }
            }
          }
        }
        continue;
      }

      // 2. Cut-bridge arithmetic (`pocket-count`) & single-exit pocket lemma (`pocket-exit`)
      for (let i = 0; i < bc; i++) {
        const e = bridgeE[i];
        const u = bridgeChild[i];
        const s1 = sub[u];
        const s2 = total - s1;
        if (state.edge[e] === UNKNOWN && ok && (!ok[s1] || !ok[s2])) {
          push(e, JOIN, 'pocket-count', tier, !ok[s1] ? s1 : s2);
        }

        const effSubMin = Math.max(globalMin, subMinLo[u]);
        if (s1 >= 2 && s1 <= effSubMin && hasUnknownInPocket) {
          const uTin = tin[u];
          const uTout = tout[u];
          for (let pi = uTin; pi < uTout; pi++) {
            const c = pocketOrder[pi];
            const es = g.adjEdge[c];
            for (let j = 0; j < es.length; j++) {
              const ie = es[j];
              if (state.edge[ie] !== UNKNOWN) continue;
              const o = otherCell(g, ie, c);
              if (o > c && inPocket[o] === pocketStamp && tin[o] >= uTin && tin[o] < uTout) {
                push(ie, JOIN, 'pocket-exit', 2);
              }
            }
          }
        }
        if (s1 < effSubMin && state.edge[e] === UNKNOWN) {
          push(e, JOIN, 'pocket-exit', 2);
        }

        if (s2 <= Math.max(globalMin, maxLoInPocket)) {
          const uTin = tin[u];
          const uTout = tout[u];
          let parentMin = compById[compOf[root]]!.lo;
          for (let pi = 0; pi < pLen; pi++) {
            if (pi >= uTin && pi < uTout) continue;
            const lo = compById[compOf[pocketOrder[pi]]]!.lo;
            if (lo < parentMin) parentMin = lo;
          }
          const effParentMin = Math.max(globalMin, parentMin);
          if (s2 >= 2 && s2 <= effParentMin && hasUnknownInPocket) {
            for (let pi = 0; pi < pLen; pi++) {
              if (pi >= uTin && pi < uTout) continue;
              const c = pocketOrder[pi];
              const es = g.adjEdge[c];
              for (let j = 0; j < es.length; j++) {
                const ie = es[j];
                if (state.edge[ie] !== UNKNOWN) continue;
                const o = otherCell(g, ie, c);
                if (o > c && inPocket[o] === pocketStamp && (tin[o] < uTin || tin[o] >= uTout)) {
                  push(ie, JOIN, 'pocket-exit', 2);
                }
              }
            }
          }
          if (s2 < effParentMin && state.edge[e] === UNKNOWN) {
            push(e, JOIN, 'pocket-exit', 2);
          }
        }
      }
    }
    return true;
  }

  private conflict(state: State, A: Comp, B: Comp, scratch: Scratch, cStamp: number, knownOpenEdge = false): boolean {
    const cells = state.grid.cells;
    const key = A.id < B.id ? A.id * cells + B.id : B.id * cells + A.id;
    const cached = scratch.conflictStamp[key];
    if ((cached >>> 1) === cStamp) return (cached & 1) === 1;
    const c = state.mergeConflict(A, B, knownOpenEdge) || hookConflict(state, A, B, this.conflictRules!);
    scratch.conflictStamp[key] = (cStamp << 1) | (c ? 1 : 0);
    return c;
  }

  propagate(state: State, out: Deduction[], failure?: { cell?: number; reachable?: number; budget?: number[]; technique?: string }): boolean {
    this.ensureRuleHooks();
    const skipPockets = this.skipPocketsOnce;
    this.skipPocketsOnce = false;
    const skipOwner = this.skipOwnerClosureOnce;
    this.skipOwnerClosureOnce = false;
    const dirtyIds = this.dirtyCompIdsOnce;
    this.dirtyCompIdsOnce = null;
    const g = state.grid;
    const scratch = scratchFor(g, this.scratchCache);
    if (scratch.cStamp >= 0x3fffffff) {
      scratch.conflictStamp.fill(0);
      scratch.cStamp = 0;
    }
    const cStamp = ++scratch.cStamp;
    if (scratch.seenStamp >= 0x7fffffff) {
      scratch.seenStampArr.fill(0);
      scratch.seenStamp = 0;
    }
    scratch.incidentReady = false;
    // In the absence of closed templates or pinned Mismatch shapes, these
    // hooks only inspect the placement itself. Recheck on any fact change.
    this.witnessVersion = -1;
    if (this.localPlacements && state.compIds.some(id => (state.compById[id]!.plc?.length ?? 0) >= 8) &&
        !state.compIds.some(id => {
          const c = state.compById[id]!;
          return (this.requireUnpinned && c.shapes?.size === 1) || state.isClosed(c);
        })) this.witnessVersion = state.version;
    const sStamp = ++scratch.seenStamp;
    const seenStampArr = scratch.seenStampArr;
    const seenIdx = scratch.seenIdx;
    let source: number | undefined;
    const push = (edge: number, value: 1 | 2, technique: string, tier: number, count?: number) => {
      if (seenStampArr[edge] === sStamp) {
        const idx = seenIdx[edge];
        if (out[idx].value !== value) {
          out.push({ edge, value, technique, tier, source, count });
        } else if (tier < out[idx].tier) {
          out[idx] = { edge, value, technique, tier, source, count };
        }
        return;
      }
      seenStampArr[edge] = sStamp;
      seenIdx[edge] = out.length;
      out.push({ edge, value, technique, tier, source, count });
    };

    const open = scratch.open;
    open.length = 0;
    const compById = state.compById;
    const checkComp = (comp: Comp): boolean => {
      source = comp.cells[0];
      if (failure) failure.cell = comp.cells[0];
      const size = comp.cells.length;
      // An already closed region cannot reopen under monotone edge writes.
      if (comp.closedChecked) return size >= comp.lo && size <= comp.hi;
      open.length = 0;
      for (let ci = 0; ci < size; ci++) {
        const es = g.adjEdge[comp.cells[ci]];
        for (let ei = 0; ei < es.length; ei++) {
          const e = es[ei];
          if (state.edge[e] === UNKNOWN) open.push(e);
        }
      }
      const closed = open.length === 0;

      if (closed) {
        if (size < comp.lo || size > comp.hi) return false;
        // Already verified closed and pinned in an earlier round: nothing more to deduce or recompute.
        if (comp.closedChecked) return true;
        const k = state.shapeOf(comp);
        if (comp.notShapes.has(k)) return false;
        if (!state.restrictShapes(comp, [k])) return false;
        if (!state.narrow(comp, size, size)) return false;
        state.setCompClosedChecked(comp);
        return true;
      }

      // Area bounds implied by `comp.shapes` are now maintained eagerly in
      // `State.restrictShapes()` / `State.excludeShape()` / `State.merge()`.
      if (size === comp.hi) {
        for (let i = 0; i < open.length; i++) push(open[i], WALL, 'size-full', 1);
        return true;
      }

      // Walls to components we can never join + 1-hop reachability short-circuit.
      let exits = 0;
      let lastExit = -1;
      let compatNeighborCount = 0;
      let soleCompatNeighborId = -1;
      let directReach = size;
      if (scratch.oneHopStamp >= 0x7fffffff) {
        scratch.oneHopSeen.fill(0);
        scratch.oneHopStamp = 0;
      }
      const hopStamp = ++scratch.oneHopStamp;
      const hopSeen = scratch.oneHopSeen;
      hopSeen[comp.id] = hopStamp;
      for (let i = 0; i < open.length; i++) {
        const e = open[i];
        const a = g.edgeA[e];
        const oid = state.compOf[a] === comp.id ? state.compOf[g.edgeB[e]] : state.compOf[a];
        const other = compById[oid]!;
        if (this.conflict(state, comp, other, scratch, cStamp, true)) {
          push(e, WALL, 'merge-conflict', 2);
        } else {
          exits++;
          lastExit = e;
          if (hopSeen[oid] !== hopStamp) {
            hopSeen[oid] = hopStamp;
            scratch.hopMultiplicity[oid] = 0;
            compatNeighborCount++;
            soleCompatNeighborId = oid;
            directReach += other.cells.length;
          }
          scratch.hopMultiplicity[oid]++;
        }
      }

      let mustGrow = size < comp.lo;
      if (!mustGrow && comp.notShapes.size && comp.notShapes.has(state.shapeOf(comp))) mustGrow = true;
      if (!mustGrow && comp.shapes !== null) {
        let sameSize = false;
        for (const k of comp.shapes) if (shapeSize(k) === size) { sameSize = true; break; }
        mustGrow = !sameSize || !comp.shapes.has(state.shapeOf(comp));
      }
      if (mustGrow) {
        if (exits === 0) {
          if (failure) failure.reachable = size;
          return false;
        }
        if (exits === 1) {
          push(lastExit, JOIN, 'forced-exit', 2);
        } else if (compatNeighborCount === 1 && soleCompatNeighborId >= 0) {
          for (let i = 0; i < open.length; i++) {
            const e = open[i];
            const oid = state.compOf[g.edgeA[e]] === comp.id ? state.compOf[g.edgeB[e]] : state.compOf[g.edgeA[e]];
            if (oid === soleCompatNeighborId) push(e, JOIN, 'forced-exit', 2);
          }
        }
      }

      if (state.proofCap === 0) return true;
      // Reachability: how many cells could this component possibly absorb?
      // If non-conflicting immediate neighbours already exceed `comp.lo`, skip Dijkstra.
      const checkBridges = size < comp.lo && !dirtyIds && exits >= 2 && exits <= 6 && compatNeighborCount >= 2;
      let witness = -1;
      if (size < comp.lo && directReach <= comp.lo) {
        if (checkBridges) for (const e of open) scratch.exitWeight[e] = 0;
        const reachCount = this.reachable(state, comp, comp.lo, scratch, cStamp, -1, checkBridges);
        if (checkBridges) witness = reachCount;
        if (reachCount < comp.lo) {
          if (failure) failure.reachable = reachCount;
          return false;
        }
        if (reachCount === comp.lo) {
          const rStamp = scratch.reachStamp;
          const rSeen = scratch.reachSeen;
          const rComps = scratch.reachedComps;
          for (let ri = 0; ri < scratch.reachedCompCount; ri++) {
            const rc = compById[rComps[ri]]!;
            const cells = rc.cells;
            for (let ci = 0; ci < cells.length; ci++) {
              const c = cells[ci];
              const es = g.adjEdge[c];
              for (let ei = 0; ei < es.length; ei++) {
                const e = es[ei];
                if (state.edge[e] === UNKNOWN && rSeen[state.compOf[otherCell(g, e, c)]] === rStamp) {
                  push(e, JOIN, 'reach-exact', 3);
                }
              }
            }
          }
        }
      }

      // Single-edge bottleneck reachability (`reach-bridge`, tier 3): if blocking one
      // compatible open edge leaves reachable area < comp.lo, that edge must join.
      if (checkBridges && witness !== comp.lo) {
        for (let i = 0; i < open.length; i++) {
          const e = open[i];
          if (state.edge[e] !== UNKNOWN) continue;
          const oid = state.compOf[g.edgeA[e]] === comp.id ? state.compOf[g.edgeB[e]] : state.compOf[g.edgeA[e]];
          const other = compById[oid]!;
          if (this.conflict(state, comp, other, scratch, cStamp, true)) continue;
          const lost = scratch.hopMultiplicity[oid] === 1 ? other.cells.length : 0;
          if (directReach - lost >= comp.lo) continue;
          if (witness < 0) {
            for (const exit of open) scratch.exitWeight[exit] = 0;
            witness = this.reachable(state, comp, comp.lo, scratch, cStamp, -1, true);
          }
          // Paths starting at a different exit still witness that much area after blocking e.
          if (witness - scratch.exitWeight[e] >= comp.lo) continue;
          const remaining = this.reachable(state, comp, comp.lo, scratch, cStamp, e);
          if (remaining < comp.lo) {
            push(e, JOIN, 'reach-bridge', 3, remaining);
          }
        }
      }

      if (comp.shapes) {
        if (!this.placements(state, comp, push, scratch, cStamp)) return false;
      }
      return true;
    };

    if (dirtyIds) {
      let fellBackAfter = -1;
      for (let i = 0; i < dirtyIds.length; i++) {
        const cid = dirtyIds[i];
        const comp = compById[cid];
        if (!comp) continue;
        const vBefore = state.version;
        if (!checkComp(comp)) return false;
        if (state.version !== vBefore) {
          // Comp narrowed its bounds/shapes; scan remaining ids in order to preserve exact fixpoint semantics.
          fellBackAfter = cid;
          break;
        }
      }
      if (fellBackAfter >= 0) {
        const ids = state.compIds;
        for (let i = 0; i < ids.length; i++) {
          const cid = ids[i];
          if (cid <= fellBackAfter) continue;
          const comp = compById[cid];
          if (comp && !checkComp(comp)) return false;
        }
      }
    } else {
      const ids = state.compIds;
      for (let i = 0; i < ids.length; i++) {
        const comp = compById[ids[i]];
        if (comp && !checkComp(comp)) return false;
      }
      if (failure) failure.cell = undefined;
      source = undefined;
      if ((state.proofCap ?? 2) >= 2 && !this.areaBudget(state, push, scratch, cStamp, failure, skipOwner)) return false;
    }
    if (failure) failure.cell = undefined;
    source = undefined;
    return skipPockets ? true : this.pockets(state, push);
  }

  // The cap-1 fixpoint already indexed walls and settled the local checks.
  budgetDelta(state: State, out: Deduction[], failure?: { technique?: string }): boolean {
    this.ensureRuleHooks();
    if (state.proofCap !== 2 || state.skipOwnerClosureOnce) return true;
    const scratch = scratchFor(state.grid, this.scratchCache);
    if (scratch.cStamp >= 0x3fffffff) {
      scratch.conflictStamp.fill(0);
      scratch.cStamp = 0;
    }
    return this.areaBudget(state, (edge, value, technique, tier, count) => {
      out.push({ edge, value, technique, tier, count });
    }, scratch, ++scratch.cStamp, failure);
  }

  /**
   * area-budget (tier 3): if a clique of pairwise-conflicting components already
   * accounts for all `grid.activeCount` cells via `sum(lo)`, every member is pinned
   * to `hi = lo`, and any remaining component `u` can only merge into clique members
   * compatible with it within remaining capacity.
   */
  private ownerClosure(state: State, owners: Owner[], conflict: (m: Comp, u: Comp) => boolean,
    push: (e: number, v: 1 | 2, t: string, tier: number) => void, failure?: { technique?: string }): boolean {
    const g = state.grid, ids = state.compIds, by = state.compById, at = state.compOf;
    const domains: Set<number>[] = [];
    const records = new Map(owners.map(m => [m.id, m]));
    const ownerIds = new Set(records.keys());
    const glass = this.rules.filter(r => r.materialBounds);
    const mask = glass[0]?.glassMask?.();
    const calipers = this.rules.find(r => r.kind === 'calipers') as CalipersRule | undefined;
    const solitude = this.rules.some(r => r instanceof RoseRule && r.k === 1);
    let technique = 'area-budget', changed = false;
    const fail = () => { if (failure) failure.technique = technique; return false; };
    for (const id of ids) {
      const u = by[id]!;
      const d = domains[id] = new Set<number>();
      if (ownerIds.has(id)) d.add(id);
      else for (const m of owners) if (u.lo <= m.hi && u.hi >= m.lo &&
          (!m.anchor || (m.anchor.cells.length + u.cells.length <= m.hi && !conflict(m.anchor, u)))) d.add(m.id);
      if (!d.size) return fail();
    }
    const remove = (id: number, m: number) => {
      if (domains[id].delete(m)) changed = true;
      return domains[id].size > 0;
    };
    const force = (id: number, m: number) => {
      if (!domains[id].has(m)) return false;
      for (const j of domains[id]) if (j !== m) remove(id, j);
      return true;
    };
    const size = (i: number) => by[i]!.cells.length;
    function quota(m: number, target: number, weight: (i: number) => number) {
      return intervalQuota(m, target, target, weight);
    }
    function intervalQuota(m: number, lo: number, hi: number, weight: (i: number) => number) {
      let forced = 0, possible = 0;
      for (const i of ids) if (domains[i].has(m)) {
        possible += weight(i);
        if (domains[i].size === 1) forced += weight(i);
      }
      if (lo > hi || forced > hi || possible < lo) return false;
      for (const i of ids) if (domains[i].size > 1 && domains[i].has(m)) {
        const w = weight(i);
        if (forced + w > hi && !remove(i, m)) return false;
        if (possible - w < lo && !force(i, m)) return false;
      }
      return true;
    }

    // Singletons are already paid for, even when reached via another singleton.
    // Keep physical edges in the predecessor tree (including parallel strips).
    function paths(m: number, blocked = -1) {
      let budget = records.get(m)!.hi;
      for (const id of ids) if (domains[id].size === 1 && domains[id].has(m)) budget -= size(id);
      if (budget < 0) return null;
      const dist = new Int32Array(g.cells).fill(budget + 1);
      const parent = new Int32Array(g.cells).fill(-1), edge = new Int32Array(g.cells);
      const buckets: number[][] = [[m]];
      dist[m] = 0;
      for (let d = 0; d <= budget; d++) {
        if (!buckets[d]) continue;
        for (const i of buckets[d]) {
          if (dist[i] !== d) continue;
          for (const c of by[i]!.cells) for (const e of g.adjEdge[c]) {
            if (e === blocked || state.edge[e] === WALL) continue;
            const j = at[otherCell(g, e, c)];
            if (!domains[j].has(m)) continue;
            const next = d + (domains[j].size === 1 ? 0 : size(j));
            if (next >= dist[j]) continue;
            dist[j] = next;
            parent[j] = i;
            edge[j] = e;
            (buckets[next] ??= []).push(j);
          }
        }
      }
      return { parent, edge, reaches: (i: number) => dist[i] <= budget };
    }
    const compasses = this.rules.flatMap(r => r instanceof CompassRule ? r.clues : []);
    const towers = this.rules.flatMap(r => r instanceof WatchtowerRule ? r.ownerTowers : []);
    const emitted = new Set<number>();
    const mark = (e: number, value: 1 | 2) => {
      if (!state.edge[e] && !emitted.has(e)) {
        emitted.add(e);
        push(e, value, technique, 3);
      }
    };
    const lineClues = compasses.filter(c => Math.min(c.left, c.right, c.up, c.down) >= 0);
    const bounds = (m: number, weight: (id: number) => number) => {
      let lo = 0, hi = 0;
      for (const i of ids) if (domains[i].has(m)) {
        hi += weight(i);
        if (domains[i].size === 1) lo += weight(i);
      }
      return { lo, hi };
    };
    const tighten = (o: { lo: number; hi: number }, lo: number, hi: number) => {
      if (lo > o.lo || hi < o.hi) changed = true;
      o.lo = Math.max(o.lo, lo); o.hi = Math.min(o.hi, hi);
      return o.lo <= o.hi;
    };
    function distribute(rows: { lo: number; hi: number }[], total: number) {
      const lo = rows.reduce((a,b) => a + b.lo, 0), hi = rows.reduce((a,b) => a + b.hi, 0);
      if (lo > total || hi < total) return false;
      for (const r of rows) {
        const oldLo = r.lo;
        r.lo = Math.max(oldLo, total - hi + r.hi);
        r.hi = Math.min(r.hi, total - lo + oldLo);
      }
      return true;
    }
    for (let phase = 0; phase <= 5; phase++) {
      if (phase === 1 && !compasses.length || phase === 2 && !towers.length ||
          phase === 3 && !lineClues.length || phase === 4 && !mask || phase === 5 && !calipers) continue;
      technique = ['area-budget', 'compass-complement', 'watchtower-owner', solitude ? 'compass-solitude' : 'compass-axis-balance',
        'material-budget', 'calipers-owner'][phase];
      do {
        changed = false;
        const targets = new Map<number, number[][]>();
        const areas = owners.map(o => bounds(o.id, size));
        for (const [j,o] of owners.entries()) {
          const a = areas[j];
          a.lo = Math.max(a.lo, o.lo); a.hi = Math.min(a.hi, o.hi);
          for (const i of ids) if (domains[i].size === 1 && domains[i].has(o.id)) {
            a.lo = Math.max(a.lo, by[i]!.lo); a.hi = Math.min(a.hi, by[i]!.hi);
          }
        }
        if (!distribute(areas, g.activeCount)) return fail();
        for (const [j,o] of owners.entries()) {
          if (!tighten(o, areas[j].lo, areas[j].hi)) return fail();
          const { id: m, lo, hi } = o;
          if (!(lo === hi ? quota(m, lo, size) : intervalQuota(m, lo, hi, size))) return fail();
          for (const i of ids) if (domains[i].has(m) && (by[i]!.hi < lo || by[i]!.lo > hi) && !remove(i,m)) return fail();
          if (!o.anchor) continue;
          const tree = paths(m);
          if (!tree) return fail();
          for (const i of ids) if (domains[i].has(m) && !tree.reaches(i) && !remove(i, m)) return fail();
        }
        if (phase >= 1) for (const c of compasses) {
          const d = domains[at[c.cell]];
          if (d.size !== 1) continue;
          const m = d.values().next().value!, { lo, hi } = records.get(m)!;
          const x = c.cell % g.w, y = Math.floor(c.cell / g.w);
          const halves: [number, (i: number) => boolean][] = [
            [c.up, i => i < y * g.w], [c.down, i => i >= (y + 1) * g.w],
            [c.left, i => i % g.w < x], [c.right, i => i % g.w > x],
          ];
          for (const [n, inside] of halves) if (n >= 0) {
            const w = new Int32Array(g.cells);
            for (const i of ids) for (const cell of by[i]!.cells) if (inside(cell)) w[i]++;
            if (n > hi || !quota(m, n, i => w[i]) || !intervalQuota(m, lo - n, hi - n, i => size(i) - w[i])) return fail();
          }
        }
        if (phase >= 3) for (const clue of lineClues) {
          const d = domains[at[clue.cell]];
          if (d.size !== 1) continue;
          const m = d.values().next().value!, o = records.get(m)!;
          for (const vertical of [false, true]) {
            const target = vertical ? clue.cell % g.w : Math.floor(clue.cell / g.w);
            const off = vertical ? clue.left + clue.right : clue.up + clue.down;
            const counts = new Int32Array(g.cells);
            let lineTotal = 0;
            for (const i of ids) {
              let cnt = 0;
              for (const c of by[i]!.cells) if ((vertical ? c % g.w : Math.floor(c / g.w)) === target) cnt++;
              counts[i] = cnt;
              lineTotal += cnt;
            }
            const w = (i: number) => counts[i];
            const lines = owners.map(a => bounds(a.id, w)), line = lines[owners.indexOf(o)];
            line.lo = Math.max(line.lo, o.lo - off); line.hi = Math.min(line.hi, o.hi - off);
            if (solitude && !distribute(lines, lineTotal)) return fail();
            if (!tighten(o, off + line.lo, off + line.hi)) return fail();
            for (const [j,a] of owners.entries())
              if (!intervalQuota(a.id, lines[j].lo, lines[j].hi, w)) return fail();
          }
        }
        if (phase >= 4 && mask) {
          const e = (i: number) => by[i]!.cells.reduce((n,c) => n + mask[c], 0);
          const p = (i: number) => size(i) - e(i);
          const es = owners.map(o => bounds(o.id, e)), ps = owners.map(o => bounds(o.id, p));
          const total = ids.reduce((n,i) => n + e(i), 0);
          for (let pass = 0; pass < 3; pass++) {
            for (const [j,o] of owners.entries()) {
              const cells = ids.flatMap(i => domains[i].size === 1 && domains[i].has(o.id) ? by[i]!.cells : []);
              const E = es[j], P = ps[j];
              for (const r of glass) {
                const b = r.materialBounds!(state, cells, o.lo, o.hi);
                E.lo = Math.max(E.lo,b.eLo); E.hi = Math.min(E.hi,b.eHi);
                P.lo = Math.max(P.lo,b.pLo); P.hi = Math.min(P.hi,b.pHi);
              }
              E.lo = Math.max(E.lo,o.lo-P.hi); E.hi = Math.min(E.hi,o.hi-P.lo);
              P.lo = Math.max(P.lo,o.lo-E.hi); P.hi = Math.min(P.hi,o.hi-E.lo);
              if (!tighten(o,E.lo+P.lo,E.hi+P.hi)) return fail();
            }
            if (!distribute(es,total) || !distribute(ps,g.activeCount-total)) return fail();
          }
          for (const [j,o] of owners.entries()) {
            const E = es[j], P = ps[j];
            if (!intervalQuota(o.id,E.lo,E.hi,e) || !intervalQuota(o.id,P.lo,P.hi,p)) return fail();
            for (const i of ids) if (domains[i].size > 1 && domains[i].has(o.id))
              for (const r of glass) {
                const b = r.materialBounds!(state, by[i]!.cells, o.lo, o.hi);
                if ((b.eLo > E.hi || b.eHi < E.lo || b.pLo > P.hi || b.pHi < P.lo) && !remove(i,o.id)) return fail();
              }
          }
        }
        if (phase === 5 && calipers && !g.extraEdges?.length) for (const i of ids) {
          const aspect = calipers.componentAspect(by[i]!);
          if (!aspect) continue;
          for (const m of domains[i]) {
            const o = records.get(m)!;
            const cells = [...by[i]!.cells, ...o.anchor?.cells ?? []];
            const x = cells.map(c => c % g.w), y = cells.map(c => Math.floor(c/g.w));
            let w = Math.max(...x)-Math.min(...x)+1, h = Math.max(...y)-Math.min(...y)+1;
            if (aspect === 'equal') w = h = Math.max(w,h);
            else if (aspect === 'wide') w = Math.max(w,h+1);
            else h = Math.max(h,w+1);
            if (w+h-1 > o.hi && !remove(i,m)) return fail();
          }
        }
        if (phase >= 2) for (const t of towers) {
          const q = [...new Set(t.cells.map(c => at[c]))];
          const fixed = new Set(q.flatMap(i => domains[i].size === 1 ? [...domains[i]] : []));
          if (fixed.size > t.count) return fail();
          if (fixed.size === t.count) for (const i of q) for (const m of domains[i])
            if (!fixed.has(m) && !remove(i, m)) return fail();
          const union = new Set(q.flatMap(i => [...domains[i]]));
          if (union.size < t.count) return fail();
          if (union.size === t.count) for (const m of union) {
            const options = q.filter(i => domains[i].has(m));
            if (options.length === 1 && !force(options[0], m)) return fail();
            if (!targets.has(m)) targets.set(m, []);
            targets.get(m)!.push(options);
          }
        }
        if (changed) continue;
        for (const { id: m, anchor } of owners) {
          if (!anchor) continue;
          const groups = targets.get(m) ?? [];
          for (const i of ids) if (i !== m && domains[i].size === 1 && domains[i].has(m)) groups.push([i]);
          if (!groups.length) continue;
          const tree = paths(m)!;
          const cuts = new Map<number, ReturnType<typeof paths>>();
          for (const group of groups) {
            let i = group.find(tree.reaches);
            if (i === undefined) return fail();
            while (i !== m) {
              const e = tree.edge[i];
              i = tree.parent[i];
              if (state.edge[e] || emitted.has(e)) continue;
              if (!cuts.has(e)) cuts.set(e, paths(m, e));
              if (!group.some(cuts.get(e)!.reaches)) mark(e, JOIN);
            }
          }
        }
      } while (changed);
      for (let e = 0; e < g.edges; e++) if (!state.edge[e]) {
        const a = domains[at[g.edgeA[e]]], b = domains[at[g.edgeB[e]]];
        if (![...a].some(m => b.has(m))) mark(e, WALL);
        else if (a.size === 1 && b.size === 1) mark(e, JOIN);
      }
    }

    technique = 'area-budget';
    for (const i of ids) {
      const possible = [...domains[i]].map(m => records.get(m)!);
      if (!state.narrow(by[i]!, Math.min(...possible.map(o => o.lo)), Math.max(...possible.map(o => o.hi)))) return fail();
    }
    return true;
  }

  private areaBudget(
    state: State,
    push: (e: number, v: 1 | 2, t: string, tier: number, count?: number) => void,
    scratch: Scratch,
    cStamp: number,
    failure?: { cell?: number; budget?: number[]; technique?: string },
    skipOwner = false,
  ): boolean {
    const g = state.grid;
    const enhanced = state.proofCap === 2 && !skipOwner && !state.skipOwnerClosureOnce;
    const rose = enhanced && this.rules.find(r => r instanceof RoseRule && r.k === 1) as RoseRule | undefined;
    const glass = enhanced ? this.rules.filter(r => r.materialBounds) : [];
    const mask = glass[0]?.glassMask?.();
    const N = g.activeCount;
    let min = 1, max = N, kLo = 1, kHi = N;
    if (enhanced) {
      for (const r of this.rules) {
        const b = r.regionSizes?.();
        min = Math.max(min, b?.lo ?? 1);
        max = Math.min(max, b?.hi ?? N);
      }
      kLo = Math.ceil(N/max); kHi = Math.floor(N/min);
      if (mask) {
        const total = state.compIds.reduce((n,i) => n + state.compById[i]!.cells.reduce((a,c) => a + mask[c],0),0);
        for (const r of glass) {
          const b = r.materialBounds!(state, [], min, max);
          for (const [n,l,h] of [[total,b.eLo,b.eHi],[N-total,b.pLo,b.pHi]]) {
            if (h) kLo = Math.max(kLo, Math.ceil(n/h));
            else if (n) { if (failure) failure.technique = 'material-budget'; return false; }
            if (l) kHi = Math.min(kHi, Math.floor(n/l));
          }
        }
        if (kLo > kHi) { if (failure) failure.technique = 'material-budget'; return false; }
        for (const id of state.compIds) {
          const u = state.compById[id]!;
          let lo = u.lo, hi = Math.min(u.hi,N-(kLo-1)*min);
          let el = u.cells.reduce((n,c) => n+mask[c],0), pl = u.cells.length-el, eh = hi, ph = hi;
          for (const r of glass) {
            const b = r.materialBounds!(state,u.cells,lo,hi);
            el = Math.max(el,b.eLo); pl = Math.max(pl,b.pLo);
            eh = Math.min(eh,b.eHi); ph = Math.min(ph,b.pHi);
          }
          if (el > eh || pl > ph || !state.narrow(u,Math.max(lo,el+pl),Math.min(hi,eh+ph))) {
            if (failure) failure.technique = 'material-budget';
            return false;
          }
        }
        if (scratch.cStamp >= 0x3fffffff) { scratch.conflictStamp.fill(0); scratch.cStamp = 0; }
        cStamp = ++scratch.cStamp;
      }
    }
    const comps = scratch.comps;
    comps.length = 0;
    for (const comp of state.comps.values()) {
      if (rose ? comp.cells.some(c => rose.symbolOf[c] === 0) : comp.lo >= 2 || comp.hi === 1) comps.push(comp);
    }
    if (comps.length < 2 && !enhanced) return true;
    comps.sort((a, b) => ((b.lo === b.hi ? 1000 : 0) + b.lo) - ((a.lo === a.hi ? 1000 : 0) + a.lo));

    const clique = scratch.clique;
    clique.length = 0;
    let sumLo = 0;
    for (let i = 0; i < comps.length; i++) {
      const c = comps[i];
      let ok = true;
      for (let j = 0; j < clique.length; j++) {
        if (!this.conflict(state, c, clique[j], scratch, cStamp)) { ok = false; break; }
      }
      if (ok) {
        clique.push(c);
        sumLo += c.lo;
        if (sumLo > g.activeCount) {
          if (failure) failure.budget = clique.map(c => c.lo);
          return false;
        }
      }
    }
    if (enhanced && clique.length && sumLo < N) {
      const owners: Owner[] = clique.map(anchor => ({ anchor, id: anchor.id, lo: anchor.lo, hi: anchor.hi }));
      const k = rose ? rose.symbolOf.reduce((a,s) => a + Number(s === 0),0) : kLo === kHi ? kLo : undefined;
      if (k !== clique.length) {
        if (!clique.every(c => c.lo === c.hi)) return true;
        const r = N - sumLo;
        if (r < min || (r >= 2*min && k !== clique.length+1)) return true;
        if (this.composable === undefined) this.buildComposable(N);
        if (this.rules.some(rule => rule.regionSizes?.().sizes) && this.canSplit?.[r]) return true;
        if (r > max) return false;
        owners.push({ id: g.cells, lo: r, hi: r });
      }
      return this.ownerClosure(state, owners, (a,b) => this.conflict(state,a,b,scratch,cStamp,false), push, failure);
    }
    if (clique.length < 2 || sumLo !== g.activeCount) return true;

    if (enhanced) {
      for (const m of clique) {
        if (m.hi > m.lo && !state.narrow(m, m.lo, m.lo)) {
          if (failure) failure.technique = 'area-budget';
          return false;
        }
      }
      if (scratch.cStamp >= 0x3fffffff) {
        scratch.conflictStamp.fill(0);
        scratch.cStamp = 0;
      }
      cStamp = ++scratch.cStamp;
      return this.ownerClosure(state, clique.map(m => ({ id: m.id, anchor: state.compById[m.id]!, lo: m.lo, hi: m.lo })),
        (m, u) => this.conflict(state, m, u, scratch, cStamp, false), push, failure);
    }
    const inClique = scratch.inClique;
    inClique.fill(0);
    for (let i = 0; i < clique.length; i++) {
      const m = clique[i];
      inClique[m.id] = 1;
      if (m.hi > m.lo && !state.narrow(m, m.lo, m.lo)) return false;
    }

    const compById = state.compById;
    const compOf = state.compOf;
    const ids = state.compIds;
    for (let i = 0; i < ids.length; i++) {
      const u = compById[ids[i]]!;
      if (inClique[u.id]) continue;
      let feasibleCount = 0;
      let sole: Comp | null = null;
      for (let j = 0; j < clique.length; j++) {
        const m = compById[clique[j].id] ?? clique[j];
        if (m.cells.length + u.cells.length > m.lo) continue;
        if (this.conflict(state, m, u, scratch, cStamp)) continue;
        feasibleCount++;
        sole = m;
        if (feasibleCount > 1) break;
      }
      if (feasibleCount === 0) {
        if (failure) { failure.cell = u.cells[0]; failure.budget = clique.map(c => c.lo); }
        return false;
      }
      if (feasibleCount === 1 && sole) {
        if (!state.narrow(u, u.lo, sole.lo)) return false;
        const uCells = u.cells;
        for (let ci = 0; ci < uCells.length; ci++) {
          const c = uCells[ci];
          const es = g.adjEdge[c];
          for (let ei = 0; ei < es.length; ei++) {
            const e = es[ei];
            if (state.edge[e] !== UNKNOWN) continue;
            const o = otherCell(g, e, c);
            const vid = compOf[o];
            if (vid === u.id || vid === sole.id) continue;
            const v = compById[vid]!;
            if (this.conflict(state, sole, v, scratch, cStamp)) {
              push(e, WALL, 'area-budget', 3);
            }
          }
        }
      }
    }
    return true;
  }

  /**
   * Cells `comp` could still absorb: reachable through non-WALL edges via
   * compatible components, within the area budget. Absorbing a component
   * costs its whole size, so a cell that needs a long path is out of reach
   * of a small region (Dijkstra over components with cost = component size).
   * Returns total reachable cell count (capped once > `enough`). When equal to
   * `enough`, `scratch.reachSeen[compId] === scratch.reachStamp` marks reached comps.
   */
  private reachable(state: State, comp: Comp, enough: number, scratch: Scratch, cStamp: number, blockedEdge = -1, witness = false): number {
    const g = state.grid;
    if (scratch.reachStamp >= 0x7fffffff) {
      scratch.reachSeen.fill(0);
      scratch.reachDone.fill(0);
      scratch.reachStamp = 0;
    }
    const stamp = ++scratch.reachStamp;
    const seenStamp = scratch.reachSeen;
    const doneStamp = scratch.reachDone;
    const costArr = scratch.reachCost;
    const reachedComps = scratch.reachedComps;
    const budget = comp.hi - comp.cells.length;
    const compById = state.compById;
    seenStamp[comp.id] = stamp;
    costArr[comp.id] = 0;
    let rCount = 0;
    reachedComps[rCount++] = comp.id;

    // Bucket queue indexed by integer cost 0..budget (avoids O(Q^2) min scan).
    const buckets = scratch.buckets;
    let minBucket = 0;
    let maxBucket = 0;
    buckets[0].length = 0;
    buckets[0].push(comp.id);
    let queued = 1;
    let count = comp.cells.length;
    let maxWeight = 0;

    while (queued > 0) {
      while (minBucket <= maxBucket && buckets[minBucket].length === 0) minBucket++;
      if (minBucket > maxBucket) break;
      const curId = buckets[minBucket].pop()!;
      queued--;
      if (doneStamp[curId] === stamp) continue;
      doneStamp[curId] = stamp;
      const cur = compById[curId]!;
      const base = costArr[curId];
      const curCells = cur.cells;
      for (let ci = 0; ci < curCells.length; ci++) {
        const c = curCells[ci];
        const es = g.adjEdge[c];
        for (let i = 0; i < es.length; i++) {
          const e = es[i];
          if (e === blockedEdge || state.edge[e] === WALL) continue;
          const oid = state.compOf[otherCell(g, e, c)];
          if (oid === curId || doneStamp[oid] === stamp) continue;
          const oc = compById[oid]!;
          const nc = base + oc.cells.length;
          if (nc > budget) continue;
          const seen = seenStamp[oid] === stamp;
          if (seen && costArr[oid] <= nc) continue;
          if (!seen) {
            if (this.conflict(state, comp, oc, scratch, cStamp)) {
              doneStamp[oid] = stamp;
              continue;
            }
            reachedComps[rCount++] = oid;
            count += oc.cells.length;
            if (witness) {
              // Entering oc always costs its size, so the first settled predecessor
              // to discover it already gives a shortest path.
              const first = curId === comp.id ? e : scratch.firstExit[curId];
              scratch.firstExit[oid] = first;
              scratch.exitWeight[first] += oc.cells.length;
              maxWeight = Math.max(maxWeight, scratch.exitWeight[first]);
            }
            if (witness ? count - maxWeight >= enough : count > enough) {
              // Clean used buckets before early exit.
              for (let b = minBucket; b <= maxBucket; b++) buckets[b].length = 0;
              scratch.reachedCompCount = rCount;
              return count;
            }
          }
          seenStamp[oid] = stamp;
          costArr[oid] = nc;
          if (nc > maxBucket) {
            for (let b = maxBucket + 1; b <= nc; b++) buckets[b].length = 0;
            maxBucket = nc;
          }
          buckets[nc].push(oid);
          queued++;
        }
      }
    }
    scratch.reachedCompCount = rCount;
    return count;
  }

  /**
   * Enumerate every placement of every allowed shape that could be the final
   * region of `comp`. Deduce joins/walls from the intersection/union.
   * The viable list is cached on the component and only filtered afterwards.
   */
  private unchanged(state: State, witness: PlacementWitness): boolean {
    for (const f of witness.parts) {
      const c = state.compById[f.id];
      if (!c || c.cells !== f.cells || c.lo !== f.lo || c.hi !== f.hi || c.shapes !== f.shapes ||
          c.notShapes !== f.notShapes || c.areaMask !== f.areaMask) return false;
    }
    for (let i = 0; i < witness.edges.length; i++) if (state.edge[witness.edges[i]] !== witness.values[i]) return false;
    return true;
  }

  private placements(
    state: State,
    comp: Comp,
    push: (e: number, v: 1 | 2, t: string, tier: number, count?: number) => void,
    scratch: Scratch,
    cStamp: number,
  ): boolean {
    const g = state.grid;
    const cacheable = this.witnessVersion === state.version && (comp.plc?.length ?? 0) >= 8;
    const witness = cacheable ? this.witnesses.get(comp.plc!) : undefined;
    if (witness && this.unchanged(state, witness)) return true;
    if (scratch.plcStamp >= 0x7fffffff) {
      scratch.inCompStamp.fill(0);
      scratch.unionStamp.fill(0);
      scratch.plcStamp = 0;
    }
    const pStamp = ++scratch.plcStamp;
    const inCompStamp = scratch.inCompStamp;
    const unionStamp = scratch.unionStamp;
    const interCount = scratch.interCount;
    const inside = scratch.inside;
    for (let i = 0; i < comp.cells.length; i++) inCompStamp[comp.cells[i]] = pStamp;

    // No edges change inside a Core pass. If a cell touches no known
    // edge, it cannot violate an internal wall or a perimeter join.
    if (!scratch.incidentReady) {
      scratch.incidentReady = true;
      scratch.incident.fill(0);
      for (let e = 0; e < g.edges; e++) if (state.edge[e]) {
        scratch.incident[g.edgeA[e]] = scratch.incident[g.edgeB[e]] = 1;
      }
    }
    const prior = comp.plc;
    let viable: Placement[] | undefined;
    let count = 0;
    const candBuf = scratch.candBuf;

    const acceptPlacement = (key: ShapeKey, cells: readonly number[], existing?: Placement) => {
      if (scratch.stamp >= 0x7fffffff) {
        inside.fill(0);
        scratch.stamp = 0;
      }
      const stamp = ++scratch.stamp;
      if (!this.placementOk(state, comp, cells, key, inCompStamp, pStamp, inside, stamp, scratch, cStamp, existing)) return;
      if (!prior || prior[count] !== existing) {
        viable ??= prior?.slice(0, count) ?? [];
        viable.push(existing ?? { key, cells: cells.slice() });
      }
      count++;
      for (let i = 0; i < cells.length; i++) {
        const c = cells[i];
        if (unionStamp[c] !== pStamp) {
          unionStamp[c] = pStamp;
          interCount[c] = 1;
        } else {
          interCount[c]++;
        }
      }
    };

    if (comp.plc) {
      const plc = comp.plc;
      for (let i = 0; i < plc.length; i++) {
        const p = plc[i];
        if (p.cells.length < comp.lo || p.cells.length > comp.hi) continue;
        if (!comp.shapes!.has(p.key) || comp.notShapes.has(p.key)) continue;
        acceptPlacement(p.key, p.cells, p);
      }
    } else {
      const anchor = comp.cells[0];
      const ax = anchor % g.w;
      const ay = (anchor - ax) / g.w;
      for (const key of comp.shapes!) {
        if (comp.notShapes.has(key)) continue;
        const n = shapeSize(key);
        if (n < comp.lo || n > comp.hi) continue;
        const table = placementTable(g, key);
        for (let ti = 0; ti < table.length; ti++) {
          const t = table[ti];
          if (ax + t.minDx < 0 || ax + t.maxDx >= g.w || ay + t.minDy < 0 || ay + t.maxDy >= g.h) continue;
          const offsets = t.offsets;
          candBuf.length = offsets.length;
          for (let oi = 0; oi < offsets.length; oi++) candBuf[oi] = offsets[oi] + anchor;
          acceptPlacement(key, candBuf);
        }
      }
    }
    let marked = false;
    if (count === 0) return false;
    if (!prior || count !== prior.length) {
      viable ??= prior!.slice(0, count);
      comp = state.setCompPlc(comp, viable);
      const viableShapes = new Set<ShapeKey>();
      for (const p of viable) viableShapes.add(p.key);
      if (viableShapes.size !== comp.shapes!.size && !state.restrictShapes(comp, viableShapes)) return false;
    }

    for (let ci = 0; ci < comp.cells.length; ci++) {
      const c = comp.cells[ci];
      const es = g.adjEdge[c];
      for (let i = 0; i < es.length; i++) {
        const e = es[i];
        if (state.edge[e] !== UNKNOWN) continue;
        const o = otherCell(g, e, c);
        if (unionStamp[o] !== pStamp) { marked = true; push(e, WALL, 'shape-place', 3, count); }
        else if (interCount[o] === count) { marked = true; push(e, JOIN, 'shape-place', 3, count); }
      }
    }
    // Cells in every placement must be inside viable[0].cells: check only their edges.
    const firstCells = comp.plc![0].cells;
    for (let i = 0; i < firstCells.length; i++) {
      const c = firstCells[i];
      if (unionStamp[c] !== pStamp || interCount[c] !== count) continue;
      const es = g.adjEdge[c];
      for (let ei = 0; ei < es.length; ei++) {
        const e = es[ei];
        if (state.edge[e] !== UNKNOWN) continue;
        const o = otherCell(g, e, c);
        if (unionStamp[o] === pStamp && interCount[o] === count) { marked = true; push(e, JOIN, 'shape-place', 3, count); }
      }
    }
    // Record a no-op only for an already filtered immutable list. Every
    // covered component lies entirely in the union (JOIN closure), so
    // incident edges include every possible wall between these components.
    if (!marked && cacheable && !witness && prior === comp.plc && state.version === this.witnessVersion) {
      const parts: PlacementWitness['parts'] = [], edges: number[] = [], values: number[] = [];
      for (let c = 0; c < g.cells; c++) if (unionStamp[c] === pStamp) {
        const f = state.comp(c);
        if (c === f.cells[0]) parts.push({ id: f.id, cells: f.cells, lo: f.lo, hi: f.hi,
          shapes: f.shapes, notShapes: f.notShapes, areaMask: f.areaMask });
        for (const e of g.adjEdge[c]) { edges.push(e); values.push(state.edge[e]); }
      }
      this.witnesses.set(prior!, { parts, edges, values });
    }
    return true;
  }

  private placementOk(
    state: State,
    comp: Comp,
    cells: readonly number[],
    key: ShapeKey,
    inCompStamp: Int32Array,
    pStamp: number,
    inside: Int32Array,
    stamp: number,
    scratch: Scratch,
    cStamp: number,
    existing?: Placement,
  ): boolean {
    const g = state.grid;
    const n = cells.length;
    let covered = 0;
    for (let k = 0; k < n; k++) {
      const c = cells[k];
      if (g.activeCount !== g.cells && !g.active[c]) return false;
      inside[c] = stamp;
      if (inCompStamp[c] === pStamp) covered++;
    }
    if (covered !== comp.cells.length) return false;
    for (let k = 0; k < n; k++) {
      const c = cells[k];
      if (!scratch.incident[c]) continue;
      const es = g.adjEdge[c];
      for (let i = 0; i < es.length; i++) {
        const e = es[i];
        const v = state.edge[e];
        if (v === UNKNOWN) continue;
        const o = g.adj[c][i];
        if (inside[o] === stamp) {
          if (o > c && v === WALL) return false;
        } else if (v === JOIN) return false;
      }
    }
    const compById = state.compById;
    const touchedStamp = scratch.touchedCompStamp;
    for (let k = 0; k < n; k++) {
      const c = cells[k];
      const oc = state.compOf[c];
      if (oc === comp.id || touchedStamp[oc] === stamp) continue;
      touchedStamp[oc] = stamp;
      const other = compById[oc]!;
      if (n < other.lo || n > other.hi) return false;
      if (this.conflict(state, comp, other, scratch, cStamp)) return false;
    }
    const pHooks = this.placementRules!;
    for (let i = 0; i < pHooks.length; i++) {
      if (pHooks[i].placementConflict!(state, comp, cells, inside, stamp, key, existing)) return false;
    }
    return true;
  }
}

/** Per-grid scratch buffers for placement, reachability, conflict cache, and pockets. */
interface Scratch {
  incident: Uint8Array;
  incidentReady: boolean;
  inClique: Uint8Array;
  comps: Comp[];
  clique: Comp[];
  open: number[];
  inCompStamp: Int32Array;
  unionStamp: Int32Array;
  plcStamp: number;
  inside: Int32Array;
  interCount: Int32Array;
  touchedCompStamp: Int32Array;
  candBuf: number[];
  stamp: number;
  reachSeen: Int32Array;
  reachDone: Int32Array;
  reachCost: Int32Array;
  reachedComps: Int32Array;
  reachedCompCount: number;
  buckets: number[][];
  reachStamp: number;
  hopMultiplicity: Int32Array;
  firstExit: Int32Array;
  exitWeight: Int32Array;
  oneHopSeen: Int32Array;
  oneHopStamp: number;
  conflictStamp: Int32Array;
  cStamp: number;
  seenStampArr: Int32Array;
  seenIdx: Int32Array;
  seenStamp: number;
  pDisc: Int32Array;
  pLow: Int32Array;
  pSub: Int32Array;
  pStackU: Int32Array;
  pStackI: Int32Array;
  pStackPE: Int32Array;
  pBridgeE: Int32Array;
  pBridgeChild: Int32Array;
  pTin: Int32Array;
  pTout: Int32Array;
  pSubMinLo: Int32Array;
  pOrder: Int32Array;
  pInPocket: Int32Array;
  pStamp: number;
}
function scratchFor(g: Grid, scratchCache: WeakMap<Grid, Scratch>): Scratch {
  let s = scratchCache.get(g);
  if (!s) {
    const cells = g.cells;
    const edges = g.edges;
    s = {
      incident: new Uint8Array(cells), incidentReady: false,
      inClique: new Uint8Array(cells), comps: [], clique: [], open: [],
      inCompStamp: new Int32Array(cells),
      unionStamp: new Int32Array(cells),
      plcStamp: 0,
      inside: new Int32Array(cells),
      interCount: new Int32Array(cells),
      touchedCompStamp: new Int32Array(cells),
      candBuf: [],
      stamp: 0,
      reachSeen: new Int32Array(cells),
      reachDone: new Int32Array(cells),
      reachCost: new Int32Array(cells),
      reachedComps: new Int32Array(cells),
      reachedCompCount: 0,
      buckets: Array.from({ length: cells + 1 }, () => []),
      reachStamp: 0,
      hopMultiplicity: new Int32Array(cells),
      firstExit: new Int32Array(cells),
      exitWeight: new Int32Array(edges),
      oneHopSeen: new Int32Array(cells),
      oneHopStamp: 0,
      conflictStamp: new Int32Array(cells * cells),
      cStamp: 0,
      seenStampArr: new Int32Array(edges),
      seenIdx: new Int32Array(edges),
      seenStamp: 0,
      pDisc: new Int32Array(cells),
      pLow: new Int32Array(cells),
      pSub: new Int32Array(cells),
      pStackU: new Int32Array(cells),
      pStackI: new Int32Array(cells),
      pStackPE: new Int32Array(cells),
      pBridgeE: new Int32Array(cells),
      pBridgeChild: new Int32Array(cells),
      pTin: new Int32Array(cells),
      pTout: new Int32Array(cells),
      pSubMinLo: new Int32Array(cells),
      pOrder: new Int32Array(cells),
      pInPocket: new Int32Array(cells),
      pStamp: 0,
    };
    scratchCache.set(g, s);
  }
  return s;
}

/**
 * Every way to place a shape so that one of its cells lands on the anchor:
 * cell offsets (relative to the anchor index) plus the bounding box needed
 * for the bounds check.
 */
interface PlacementTemplate {
  offsets: number[];
  minDx: number;
  maxDx: number;
  minDy: number;
  maxDy: number;
}
const tableCache = new WeakMap<Grid, Map<ShapeKey, PlacementTemplate[]>>();
function placementTable(g: Grid, key: ShapeKey): PlacementTemplate[] {
  let byKey = tableCache.get(g);
  if (!byKey) {
    byKey = new Map();
    tableCache.set(g, byKey);
  }
  let t = byKey.get(key);
  if (t) return t;
  t = [];
  for (const orient of keyOrientations(key)) {
    for (let i = 0; i < orient.length; i++) {
      const [ox, oy] = orient[i];
      let minDx = 0;
      let maxDx = 0;
      let minDy = 0;
      let maxDy = 0;
      const offsets: number[] = [];
      for (const [x, y] of orient) {
        const dx = x - ox;
        const dy = y - oy;
        offsets.push(dy * g.w + dx);
        if (dx < minDx) minDx = dx;
        if (dx > maxDx) maxDx = dx;
        if (dy < minDy) minDy = dy;
        if (dy > maxDy) maxDy = dy;
      }
      t.push({ offsets, minDx, maxDx, minDy, maxDy });
    }
  }
  byKey.set(key, t);
  return t;
}

function otherEnd(state: State, e: number, comp: Comp): number {
  const g = state.grid;
  return state.compOf[g.edgeA[e]] === comp.id ? g.edgeA[e] : g.edgeB[e];
}

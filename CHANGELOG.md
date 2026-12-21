# Changelog

## v1.7.1 · 21 December 2026

### True Random

- Added a dedicated Boxy family (`Boxy + Area Number`, `Boxy + Mismatch`, and `Boxy + Range + Inequality`) and retired the low-yield `Boxy + Solitude + Fence Shape` combination so Boxy appears reliably in 6–7★ draws.
- Scaled Boxy maximum rectangle size with board dimensions (`6` on 6×6, `8` on 7–8×8) and kept `Boxy + Mismatch` compact on flexible size bands.
- Switched the compact exact-6★ retry fallback from `Polyomino + Range` to `Polyomino`, preventing frequent 7★ overshoots and improving exact-6★ hit rate and speed.

### Walkthroughs and solver

- Added early cell-mask pruning to `regionOptions` for area-budget cover tables and raised the unbounded `areaSweep` safety cap from `1650ms` to `6000ms` (caller deadlines remain unchanged and incomplete covers still return empty). This stabilizes the `cross-rule walkthrough` check on puzzle `0262` under load.

### Downloads

- [Play in your browser](https://lsolol.github.io/pane-by-pane/)
- **Windows** — Extract `pane-by-pane-windows-exe.zip` and run `Pane by Pane.exe`.
- **Offline website** — Extract `pane-by-pane-website.zip` and run `Start Website.bat` with Node.js or Python installed, or serve the `website/` folder with a static server.

## v1.7.0 · 21 December 2026

### True Random

- Choose Small (4–6), Medium (7–11), Large (12–20), or any exact square size from 4×4 to 20×20. Auto is still available. Manual dimensions are independent.
- Hard draws rotate through rule families for each size and difficulty setting. Workers try different seeds for the chosen family before switching rules on a retry. Loopy and Bricky now appear in 6–7★ generation.
- Large boards can be built from smaller sections. The generator removes borders between sections and checks the combined puzzle before returning it. Some sizes and exact difficulty targets can still miss.

### Walkthroughs

- Long walkthroughs run in a background worker. Closing the panel cancels the work, and stepping back and forth reuses previous cards.
- Watchtower, Rose and Compass contradictions now identify more of the cells, routes and counts behind a deduction. Steps also explain additional shape conflicts and area restrictions in English, Simplified Chinese and Korean.

### Downloads

- [Play in your browser](https://lsolol.github.io/pane-by-pane/)
- **Windows** — Extract `pane-by-pane-windows-exe.zip` and run `Pane by Pane.exe`.
- **Offline website** — Extract `pane-by-pane-website.zip` and run `Start Website.bat` with Node.js or Python installed, or serve the `website/` folder with a static server.

## v1.6.0 · 20 December 2026

### Walkthroughs

- Follow deductions in order. A move that depends on an earlier mark now gets a later step, even if both use the same technique. The walkthrough lists all changed edges and identifies joins made automatically inside a connected region.
- Difference and Compass steps show area choices and directional counts. Watchtower steps identify the vertex and possible groupings. Fence steps show the rotations that fit.
- Contradictions can show the unreachable area, blocked exit, duplicate shape or conflicting marks. Placement and case comparisons now include examples, tested edges and rejected alternatives where available. Explanations are available in English, Simplified Chinese and Korean.

### Generation and difficulty

- True Random adds Auto, Small (4–6), Medium (7–8) and Large (9–11 cells per side). The choice persists across restarts and retries. Manual generation retains its own width and height.
- Seven-star draws vary between Compass, Fence Shape, Rose and Polyomino. Automatically sized polyomino clues are limited to six tiles when the requested range includes five stars or above.
- Generated boards check whether each visible cell, vertex and edge clue is necessary, including individual Rose symbols. Global rules and fixed walls remain in place. A timeout does not establish necessity. Tight settings can take longer or miss the target.
- Ratings give more weight to the hardest deduction and cap the contribution from size and routine repetition. Existing saved ratings and authored level ratings stay intact.
- The solver shares component-view methods and defers unused search branches. Generation reuses the grid and skips repeated clue-removal checks.

### Play and controls

- Restoring a generated puzzle retains its seed and export identity, including seed zero.
- The rotate button sits beside the rules, away from playable cells. Narrow screens keep the toolbar and help text within view. The solving guide removes a repeated caption and clarifies area and shape deductions.
- No Lunar Lights rules or puzzles are included.

### Downloads

- **Windows** — Extract `pane-by-pane-windows-exe.zip` and run `Pane by Pane.exe`.
- **Offline website** — Extract `pane-by-pane-website.zip` and run `Start Website.bat` with Node.js or Python installed, or serve the `website/` folder with a static server.

## v1.5.0 (since commit `6bb889a`)

### Logical solver and walkthroughs

- The logical solver solved **all 1,229 official Betaller puzzles** in a local benchmark, up from 1,168 in v1.4.0. Direct deductions alone solved 586, up from 566. Every partition matched the reference, with no timeouts or false contradictions.
- The benchmark kept the 2.5-second limit per puzzle and averaged 78.85 ms per logical solve. Timing depends on machine load. The slowest puzzle, #0374, took 2.40 seconds on the test machine.
- When two Compass clues require the same region size and too few cells are reachable for separate regions, the solver now places both clues in one region. Comparing paths between the clues solved #1395b. On Solitude boards, the solver also checks which symbols can reach each cell without exceeding directional or area limits.
- Rose puzzles now use disjoint paths between symbol types and diagonal sweeps around holes. Gemini pairs can grow together under rotations and reflections. Walkthroughs for #1434, #0850 and #1395b reproduced every reference edge without search fallback, with explanations in English, Chinese and Korean.
- Mixed-rule deductions now account for space left by fixed shapes, connected space needed by large regions, and how repeated shapes fit across the board. They also check shared area limits, rotating fences, Watchtower coverage and inequalities.

### Player and generator

- Hints now count rows and columns from the visible board, including after rotation. Empty outer rows and columns no longer make the puzzle jump when rotated.
- Reloading a puzzle restores elapsed time and pause state alongside the saved marks. Sapphire paint is easier to distinguish from empty glass in Dark mode.
- New generated puzzle links include the selected board and solution so different generation times cannot change the puzzle. Opening another link in the same tab now switches boards. Older seed-only links still regenerate the puzzle.
- When True Random misses the requested difficulty, the message now suggests retrying or widening the difficulty range.
- Fixed iOS touch input, taps passing through overlays, and lost edits when a stroke is interrupted. Corrected completion tracking after revealing a solution, error display during play, and borders in the area budget example. Thanks to [MagicalCarrot](https://github.com/lsolol/pane-by-pane/pull/1) for these fixes.

### CLI and documentation

- The CLI accepts the help flag (`--help`) and renders inequality clues correctly when their endpoints are reversed.
- Both READMEs now link to this fork’s playable build.

## v1.4.0 (since commit `05e8e93`)

### Walkthrough, playback, and 90%+ rule-group logical solver (since `f065a6a`)

#### Fixed

- Opening a walkthrough freezes the timer before the first calculation. Closing it resumes an unfinished puzzle and leaves a completed puzzle stopped. Rewinding marks later steps as upcoming. An incomplete trace ends with an explicit notice.
- Contradiction chains distinguish the assumed edge from the failing clue. In #0618, joining R7C2 to R7C3 connects R7C3 and R6C2. The two sides facing them at R6C3 must agree, but every fence rotation requires exactly one of those sides to be a wall. The walkthrough highlights both sides.

#### Added and changed

- Match walkthroughs start with the playable area, list its divisors and explain exclusions from the clues. #0254 illustrates 20 cells with area 4. #0960 shows how two Rose symbols divide 92 cells into two pieces of 46, then follows the coordinate mapping between pieces. Shape overlaps and congruent halves show one target edge per explanation. Unresolved areas stay visible as candidates.
- Added linked edge implications (`edge-links`), forced Watchtower paths (`tower-path`), comparison of connected fragments across a cut (`strip-support`) and combinations of compatible outlines (`cover-table`). The tables only use complete comparisons. Added technique weights, guide links and English, Simplified Chinese and Korean walkthrough text.
- Strengthened two-region constraints, Gemini area bounds and Match template checks. Rose uses cycle membership to skip impossible two-edge cuts and checks remaining candidates for bridges. The walkthrough reuses nearby deductions from the same proven mapping.

#### Verification

Ran `node scripts/benchmark-solver.ts` on all 1,229 official Betaller puzzles in both modes. Each puzzle kept the 2.5-second limit and the existing search depth. The benchmark checks answers against the rules and reference partitions after solving. Rule groups overlap.

| Metric | f065a6a | This pass |
| --- | ---: | ---: |
| Logical solves | 1,127 (91.7%) | **1,168 (95.0%)** |
| Direct-only solves | 538 (43.8%) | 566 (46.1%) |
| False contradictions / incorrect answers | 0 / 0 | 0 / 0 |
| Logical timeouts | 34 | 20 |
| Mean logical time | 191.00 ms | 164.18 ms |
| Mean direct-only time | 17.25 ms | 16.44 ms |
| Exact star matches | 517 (42.1%) | 522 (42.5%) |
| Within one star | 1,080 (87.9%) | 1,082 (88.0%) |
| Mean absolute star error | 0.721 | 0.714 |

| Rule | Previous logical | Current logical | Current timeouts |
| --- | ---: | ---: | ---: |
| `areaNumber` | 193/218 (88.5%) | 201/218 (92.2%) | 1 |
| `boxy` | 57/65 (87.7%) | 62/65 (95.4%) | 0 |
| `bricky` | 92/96 (95.8%) | 92/96 (95.8%) | 1 |
| `compass` | 104/129 (80.6%) | 117/129 (90.7%) | 6 |
| `delta` | 93/99 (93.9%) | 97/99 (98.0%) | 1 |
| `difference` | 67/70 (95.7%) | 67/70 (95.7%) | 2 |
| `fenceShape` | 161/170 (94.7%) | 165/170 (97.1%) | 1 |
| `gemini` | 103/117 (88.0%) | 109/117 (93.2%) | 3 |
| `inequality` | 66/72 (91.7%) | 68/72 (94.4%) | 2 |
| `loopy` | 70/78 (89.7%) | 73/78 (93.6%) | 2 |
| `match` | 33/40 (82.5%) | 36/40 (90.0%) | 1 |
| `mingle` | 96/98 (98.0%) | 97/98 (99.0%) | 1 |
| `mismatch` | 88/99 (88.9%) | 92/99 (92.9%) | 4 |
| `nonBoxy` | 67/70 (95.7%) | 68/70 (97.1%) | 0 |
| `polyomino` | 160/171 (93.6%) | 161/171 (94.2%) | 4 |
| `range` | 269/292 (92.1%) | 275/292 (94.2%) | 7 |
| `rose` | 156/182 (85.7%) | 168/182 (92.3%) | 8 |
| `shapeBank` | 236/236 (100.0%) | 236/236 (100.0%) | 0 |
| `sizeSeparation` | 81/90 (90.0%) | 82/90 (91.1%) | 2 |
| `solitude` | 71/87 (81.6%) | 82/87 (94.3%) | 4 |
| `watchtower` | 70/85 (82.4%) | 80/85 (94.1%) | 1 |

All 21 official groups reached 90%. The final run retained all prior solves and added 41, including Match #0383, #0763 and #1001. Of 61 unresolved puzzles, 41 stalled and 20 timed out. Match and Compass have no spare solves above the minimum needed. Timing varies with load. An earlier run alongside the test suite timed out on Compass #1067. After deferring Rose cut checks when simpler marks were available, #1067 took 1.81 seconds in the final run. Rating thresholds stayed unchanged.

The separate synthetic fixed-orientation Palisade sample (`--fixed-fences`) solved 136/170 directly and 166/170 logically, with zero wrong answers, false contradictions or timeouts. This sample adds orientation information from the reference partitions and is excluded from official totals.

All 205 automated tests passed, including regression cases for the fence explanation, Match reasoning in three languages and exhaustive small-board comparisons in eight sweep directions. Typechecking, production builds and isolated Electron checks passed. The desktop checks verified rewind labels, timer behavior and preservation of player progress.

### Cross-rule solver improvements & Settings attribution

#### Added

- **Settings** shows the fork maintainer alongside the original author, with separate GitHub profile and repository links for each.
- **Connected outlines** (`region-options`) grow a region one joined block at a time. Area, wall, shape and Compass constraints prune candidates. Only complete lists can narrow the area or force common edges.
- **Symbol ownership** (`owner-quota`) reserves cells for Solitude and single-symbol Rose regions. It checks reachability, Compass quotas and the area left after accounting for every other owner.
- **Large Match templates** test whether congruent copies can cover each remaining cell. A successful coverage check leaves the shape possible. It does not prove the copies fit together.
- **Shared consequences** (`both-ways`) keep edges forced by both a join and a wall. When simpler deductions stall, `region-cases`, `match-cases` and `junction-cases` compare complete lists of outlines, common areas or edge patterns at one or two adjacent junctions. Each case uses direct propagation with no nested split. Incomplete comparisons produce no marks.
- **Walkthroughs** include technique weights, tiers, guide links and explanations in English, Chinese and Korean. The workspace guide `glimmith-deduction-skills.md` explains when and how to apply the deductions, with practice puzzles.

#### Solver and rating results

The official Betaller pack ran in both modes with the same 2.5-second deadline per puzzle, unchanged puzzle rules and unchanged search depth. Reference partitions were used only for verification. All 21 represented rule groups reached 80% in full logical mode. Groups overlap.

| Metric | Earlier pass | Cross-rule pass |
| --- | ---: | ---: |
| Logical solves | 1020/1229 (83.0%) | **1127/1229 (91.7%)** |
| Direct solves without lookahead or bifurcation | 428/1229 (34.8%) | **538/1229 (43.8%)** |
| False contradictions / incorrect solutions | 0 / 0 | 0 / 0 |
| Logical timeouts | 35 | 34 |
| Mean logical time | 202.97 ms | 191.00 ms |
| Mean direct-only time | 6.44 ms | 17.25 ms |
| Exact star matches | 510 (41.5%) | 517 (42.1%) |
| Within one star | 1,080 (87.9%) | 1,080 (87.9%) |
| Mean absolute star error | 0.730 | 0.721 |

The solver gained 108 logical solves and lost one to the deadline (`Zone3/5-inequality/0910`). Of the 102 puzzles still unsolved, 68 stalled before the deadline. Direct checks cost more time but solved 110 additional puzzles without hypothetical steps. The five-fold threshold experiment placed 1,077 ratings within one star on held-out folds. Rating thresholds stayed unchanged.

| Rule | Earlier pass logical | Cross-rule logical | Current timeouts |
| --- | ---: | ---: | ---: |
| `areaNumber` | 163/218 (74.8%) | 193/218 (88.5%) | 4 |
| `boxy` | 51/65 (78.5%) | 57/65 (87.7%) | 3 |
| `bricky` | 81/96 (84.4%) | 92/96 (95.8%) | 1 |
| `compass` | 83/129 (64.3%) | 104/129 (80.6%) | 12 |
| `delta` | 84/99 (84.8%) | 93/99 (93.9%) | 2 |
| `difference` | 57/70 (81.4%) | 67/70 (95.7%) | 2 |
| `fenceShape` | 150/170 (88.2%) | 161/170 (94.7%) | 5 |
| `gemini` | 89/117 (76.1%) | 103/117 (88.0%) | 4 |
| `inequality` | 62/72 (86.1%) | 66/72 (91.7%) | 3 |
| `loopy` | 61/78 (78.2%) | 70/78 (89.7%) | 4 |
| `match` | 25/40 (62.5%) | 33/40 (82.5%) | 1 |
| `mingle` | 83/98 (84.7%) | 96/98 (98.0%) | 1 |
| `mismatch` | 84/99 (84.8%) | 88/99 (88.9%) | 5 |
| `nonBoxy` | 60/70 (85.7%) | 67/70 (95.7%) | 1 |
| `polyomino` | 147/171 (86.0%) | 160/171 (93.6%) | 4 |
| `range` | 241/292 (82.5%) | 269/292 (92.1%) | 8 |
| `rose` | 138/182 (75.8%) | 156/182 (85.7%) | 13 |
| `shapeBank` | 234/236 (99.2%) | 236/236 (100.0%) | 0 |
| `sizeSeparation` | 61/90 (67.8%) | 81/90 (90.0%) | 2 |
| `solitude` | 60/87 (69.0%) | 71/87 (81.6%) | 12 |
| `watchtower` | 64/85 (75.3%) | 70/85 (82.4%) | 3 |

#### Verification and limitations

- All 202 tests passed, including five Android signing fixtures. Typechecking, the benchmark script checks and the production web build passed.
- Exhaustive 3×2 checks test direct propagation on every subset of every valid completion for 18 clue combinations. Additional tests cover ambiguous boards, hypothetical limits and six walkthrough replays. Newly solved examples include Match 0372, Watchtower 0662, Gemini/Delta 1025 and Mingle 0276.
- The pack has no fixed Palisade puzzles. A separate `node scripts/benchmark-solver.ts --fixed-fences` run replaced rotatable fences with fixed sides derived from reference partitions. These more constrained variants yielded 165/170 logical solves and 136/170 direct solves with one logical timeout and no errors. They are excluded from the official results.
- Deadline-sensitive counts can vary with system load. Compass is one lost solve away from falling below 80%.

### Earlier v1.4.0 pass — Match, Mismatch, Difference & difficulty calibration

#### Added

- **Mismatch** now tracks how many distinct shapes of each area remain. It joins pockets that cannot split, prevents a region from closing in an already used shape, and reserves sets of three or four shapes for components that cannot merge. Placement checks eliminate choices that strand a cell or force a duplicate.
- **Match** derives region area from Rose or Solitude counts and checks checkerboard balance in each pocket. It compares placements across the board, transfers features between large partial shapes, and tests rotations, translations and reflections for two congruent halves.
- **Difference** retains non-contiguous area choices across merges and hypothetical branches. It checks signed sums along paths and cycles, reserves space for distinct regions, and tests which cells are reachable at each possible area. The chain cache tracks the state, fact version and remaining edge count.
- **Hints and walkthroughs** explain six new tier-3 techniques in English, Chinese and Korean, with links to the corresponding Solving Guide lessons. The more expensive checks run only when simpler rules stall. Work limits leave untested possibilities open.
- **Benchmark tools** run from the repository root with the local Betaller pack. Use `node scripts/benchmark-solver.ts --json=results.json` with a new output filename, then `node scripts/calibrate-solver.ts results.json` for the five-fold comparison. The benchmark also accepts a rule name or `--direct-only`.

#### Solver and rating results

The same 1,229 puzzles ran on Node 24.21.0 with a 2.5-second deadline per puzzle per mode and unchanged search depth. The solver received no reference solutions. Completed partitions were verified against the rules and compared with the reference by edge. The v1.3.0 rerun solved 947 puzzles with 39 timeouts, compared with 946 and 40 in the release handoff.

| Metric | v1.3.0 rerun | v1.4.0 |
| --- | ---: | ---: |
| Logical solves | 947 (77.1%) | **1,020 (83.0%)** |
| Direct solves without lookahead or bifurcation | 379 (30.8%) | **428 (34.8%)** |
| False contradictions / incorrect solutions | 0 / 0 | 0 / 0 |
| Timeouts | 39 | 35 |
| Mean logical solve time | 211.74 ms | 202.97 ms |
| Mean direct-only time | 6.00 ms | 6.44 ms |
| Exact star matches | 518 (42.1%) | 510 (41.5%) |
| Within one star | 1,053 (85.7%) | 1,080 (87.9%) |
| Mean absolute star error | 0.747 | 0.730 |

The full run gained 75 solves and lost two to the deadline. Both `Zone3/1-tatami/0508` and `Zone3/8-endgame/0233` matched their references on separate retries under the same limit (1.92 s and 2.47 s). The table excludes those retries. Of 209 puzzles left unsolved, 35 reached the deadline. Timings and borderline results vary with system load.

Direct solves rose from 7 to 30 for Mismatch, 6 to 22 for Match, and 7 to 14 for Difference. The focused runs after phases A, B and C solved 84/99, 25/40 and 57/70 respectively in full logical mode. Puzzles can have several rules, so rows overlap.

| Rule | v1.3.0 logical | v1.4.0 logical | v1.4.0 timeouts |
| --- | ---: | ---: | ---: |
| `mismatch` | 45/99 (45.5%) | 84/99 (84.8%) | 4 |
| `match` | 16/40 (40.0%) | 25/40 (62.5%) | 2 |
| `difference` | 35/70 (50.0%) | 57/70 (81.4%) | 2 |
| `areaNumber` | 157/218 (72.0%) | 163/218 (74.8%) | 7 |
| `boxy` | 44/65 (67.7%) | 51/65 (78.5%) | 4 |
| `bricky` | 77/96 (80.2%) | 81/96 (84.4%) | 4 |
| `compass` | 81/129 (62.8%) | 83/129 (64.3%) | 10 |
| `delta` | 80/99 (80.8%) | 84/99 (84.8%) | 1 |
| `fenceShape` | 135/170 (79.4%) | 150/170 (88.2%) | 7 |
| `gemini` | 85/117 (72.6%) | 89/117 (76.1%) | 1 |
| `inequality` | 55/72 (76.4%) | 62/72 (86.1%) | 2 |
| `loopy` | 56/78 (71.8%) | 61/78 (78.2%) | 3 |
| `mingle` | 78/98 (79.6%) | 83/98 (84.7%) | 2 |
| `nonBoxy` | 57/70 (81.4%) | 60/70 (85.7%) | 1 |
| `polyomino` | 143/171 (83.6%) | 147/171 (86.0%) | 5 |
| `range` | 227/292 (77.7%) | 241/292 (82.5%) | 10 |
| `rose` | 127/182 (69.8%) | 138/182 (75.8%) | 12 |
| `shapeBank` | 234/236 (99.2%) | 234/236 (99.2%) | 2 |
| `sizeSeparation` | 59/90 (65.6%) | 61/90 (67.8%) | 3 |
| `solitude` | 57/87 (65.5%) | 60/87 (69.0%) | 11 |
| `watchtower` | 61/85 (71.8%) | 64/85 (75.3%) | 3 |

#### Difficulty calibration

With the new deductions and previous scoring, 1,045 puzzles were within one star. Five-fold validation stratified by official rating favored a one-time cost for global placement comparison, a Mismatch inventory cost and revised star thresholds. On the calibration run, 1,070/1,229 held-out predictions were within one star (87.1%). Exact matches fell, a tradeoff for better within-one-star accuracy. Scoring uses puzzle structure and deduction work only. The generator's early star cap includes the same costs.

#### Verification

- All 200 tests passed, including five Android signing fixtures run separately with Git Bash. TypeScript checks and the production web build passed.
- Ten new tests cover placement support, shape reservations, large congruent regions, discrete domains, signed paths, reachability and cache isolation. The small-board test independently enumerates every valid partition and every subset of its edges on 3×2 boards across ten rule combinations.
- The old 2×2 Difference fixture required at least five cells. It now tests early rejection, alongside a solvable 4×2 case for domain and forced-exit deductions.
- Seven newly solved walkthroughs matched every reference edge without complete search. Examples include `0349` (distinct shape coverage), `1177` (congruent halves), `0915` (reachable areas) and `0929` (difference paths).

## v1.3.0 (since commit `9c9d5b7`)

### Added
- **Expanded Solving Guide (51 techniques across 19 rule groups)**: Added 31 new deduction techniques from the Glimmith deduction compendium (covering Cross-rule, Loopy, Bricky, Palisade, Rose Window, Gemini/Delta, Shape Bank/Polyomino, Area/Range/Precision, Mingle, Mismatch, Match, Solitude, Boxy, Non-Boxy, Size Separation, Inequality, Difference, Watchtower, and Compass) with 3-stage interactive diagrams in ZH/EN/KO while preserving the 20 existing tips unchanged.
- **Rule-grouped navigation & cross-skill jump buttons**: Grouped the Solving Guide into collapsible sections per rule with rule-group filter pills and clickable **Related skills** jump buttons inside each card to navigate directly between linked techniques.
- **Deduction-skill logical solver propagators (`src/engine/rules/*`, `src/engine/logical.ts`)**:
  - Added `TwoRegionRule` (`src/engine/rules/twoRegion.ts`) enforcing `two-region-diagonal` (2×2 checkerboard ban) and facial boundary cycle `two-region-boundary` (single arc per region on each boundary component) when clues force ≤2 regions.
  - Added `LoopyRule` 2-coloring parity DSU (`loopy-parity`), exterior-frame & internal hole anchoring, concave-corner transfer (`loopy-corner`), no-crossing 2×2 transfer (`loopy-no-cross`), and fence parity coupling (`loopy-fence`).
  - Added `BrickyRule` concave-corner 4-border prohibition (fixing frame/hole corners in both `BrickyRule` and `analysis.ts`), `bricky-size-sep` diagonal equal-area join, and `bricky-loopy` degree-0/2 propagation under Size Separation + two allowed sizes.
  - Added `WatchtowerRule` `watchtower-local` partition filtering (excluding 2-dot planar `[0,1,1,0]` checkerboards via the Jordan Curve Theorem), `FenceShapeRule` area/rotation/pairwise-conflict filtering (`fence-comp`) and adjacent 3-side `fence-deadend`, and `CompassRule` half-plane Manhattan span bounds, multi-compass strip compatibility, and bottleneck propagation (`compass-reach`).
  - Added `RoseRule`/`SolitudeRule` conflict-aware reachability, cut-edge `rose-bridge`, 2-edge-cut `rose-narrow-exit`, and `solitude-owner` unique-owner claiming; `DifferenceRule` discrete size-domain bitmasks (`difference-domain`), signed-offset chains, and parity DSU; `InequalityRule` transitive cycle prevention and chain area budgets; `BoxyRule` finite rectangle sets & `boxy-unique-owner`; `NonBoxyRule` size-3/4 shape pinning & Tarjan 3..5-cell rectangular `nonboxy-cavity`; `MatchRule` divisor/parity filtering & dynamic `CoreRule.pockets()` exact multiples; `MismatchRule` exact-size shape census & generalized naked-pair reservation; `MingleRule` small-shape sets & `mingle-merge`; and `CoreRule` `area-budget` clique deduction.
- **Skill-weighted difficulty rating (`SKILL_WEIGHT`, `difficultyScore`, `STAR_THRESHOLDS`)**: Reworked `difficultyScore()` and monotonic `overStarCap()` in `src/engine/logical.ts` using explicit per-skill complexity weights (`fixed-wall` 0.05 → `loopy-parity` 0.55 → `compass-reach` 1.10 → `lookahead` 1.50 → `bifurcation` 2.20–5.0) calibrated with 5-fold stratified cross-validation across all 1,229 official puzzles in `public/presets/betaller.json`:
  - **Logical solve rate**: 59.2% (727/1229) → **74.5% (916/1229)** (`Broken=0`, `WrongSol=0`), including `Zone3 / 1-tatami` (37% → 84%), `Zone3 / 3-vertex-radar` (24% → 76%), `Zone1 / 10-same-shape-no-touch` → 95%, and `Zone3 / 6-compass-main` (18% → 48%).
  - **1–7★ rating accuracy**: Exact star match **23.8% → 43.1%** (`40.8%` 5-fold CV); within ±1★ **57.0% → 85.4%** (`85.4%` 5-fold CV).
- Added unit tests for all new deduction skills and skill-weight monotonicity in `tests/deduction-skills.test.ts`.
- **Post-Completion Step-by-Step Logical Walkthrough (`src/engine/walkthrough.ts`, `src/web/walkthroughUi.ts`, `src/web/board.ts`)**:
  - Added `Logical Solution` (`#done-walkthrough`) option upon puzzle completion to inspect the full verified solution step by step (`buildWalkthrough` with localized explanations in `zh`/`en`/`ko`, search fallback when direct local deductions exhaust, and `TECHNIQUE_TO_LESSON` guide links).
  - Added canvas highlights in `Board.draw()` (`WalkthroughOverlay`) showing focused cells/components, supporting amber context borders/clue edges, target crimson borders, emerald join dashes + perpendicular bridges, and target vertex rings.
  - Added the Sudoku.coach-style interactive chatbox panel (`#walkthrough-panel`) with two-beat **Explain → Apply → Next** cycling, `Prev`/`|<`/`>|`/`Back to Board` navigation, clickable chat step history, keyboard shortcuts (`ArrowRight`/`Space`/`ArrowLeft`/`Escape`), and **"Open in Guide →"** links jumping directly to the matching lesson.
  - Added unit tests for technique-to-lesson coverage, step transition soundness across 21 official rule sets, stained-glass edge rendering (`playerStateFromEdges`), and HTML/UI wiring in `tests/walkthrough.test.ts`.
- **Walkthrough UX & Solving Guide Refinements (`src/engine/walkthrough.ts`, `src/web/walkthroughUi.ts`, `src/web/board.ts`, `src/web/tipCatalog.ts`, `src/web/tipScenes.ts`, `src/web/tipGallery.ts`)**:
  - Updated walkthrough apply phase (`phase === 'applied'`) to clear deduction overlays (`board.walkthrough = null`) so players see the clean board after each step.
  - Added full causal `ContradictionChain` tracing (`traceContradictionChain`, `explainContradictionChain`) and an interactive **Visualize Chain** (`wt-chain-btn`) frame stepper in `walkthroughUi.ts` highlighting hypothetical purple assumptions, intermediate deduced steps, and red rule conflicts in `Board.draw()`.
  - Batched consecutive same-skill simple deductions (`SIMPLE_BATCH_TECHNIQUES`) into single walkthrough steps instead of splitting repeated trivial moves.
  - Deduplicated the Solving Guide down to **43 unique lessons** (removing 8 overlapping entries including `combinedArea`, `pocketMerge`, `sizeChain`, `brickyCorner`, `voidCheck`, `loopyPending`, `loopyNoCross`, `rangeBounds`), stripped `01 ·`..`05 ·` title prefixes, and replaced all placeholder characters with authentic game clue canvas icons (`roseSymbolIcon`, `compassIcon`, `fenceDiamondIcon`, `palisadeIcon`, `inequalityBadgeIcon`, `differenceBadgeIcon`, `watchtowerBadgeIcon`, `edgeBadgeIcon`, `shapeIcon`).
- **Humanlike guide-first solver skills (`src/engine/rules/core.ts`, `shapes.ts`, `foreign.ts`, `index.ts`, `src/engine/logical.ts`, `src/engine/walkthrough.ts`)**: The solver now exhausts more Solving Guide techniques before falling back to if-else chains (lookahead/bifurcation):
  - `pocket-indivisible`: a sealed N-cell pocket that cannot hold two regions (every region must have area > ⌊N/2⌋, or no two allowed sizes sum to N) is filled by a single region, joining all its internal borders.
  - `pocket-exit`: a single-exit side of a pocket smaller than or equal to the minimum region area is joined (and its exit bridge joined when strictly smaller).
  - `reach-bridge` and sole-neighbor `forced-exit`: an open border whose wall would leave a region unable to reach its required area is joined; a region with only one compatible neighbor merges through all its open borders.
  - `shape-bank-geom`: Shape Bank boards without 2×2-containing shapes wall off the 4th corner of a 2×2, and straight runs are capped by the longest bank shape; Shape Bank and Gemini/Delta now reject merges that would violate markers (`mergeConflict`), including transitive `A ~gemini B ≠delta C` triangles, with tighter Gemini twin area caps.
  - Match: closed components of any size pin all regions, candidate sizes are restricted to divisors of the pocket GCD, and shapes are enumerated up to size 6. Mismatch + Non-Boxy pocket counting fixed. Compass: 4-way/axis upper bounds on region area and non-tight bottleneck `compass-reach`.
  - Added new skill weights to `SKILL_WEIGHT` (43 solver techniques), walkthrough names/reasons (ZH/EN/KO), simple-skill batching, guide links, and unit tests.
  - **1,229-puzzle official benchmark (2.5 s/puzzle)**: logical solve rate **74.7% → 77.0% (946/1229)**, `Broken=0`, `WrongSol=0`; difficulty within ±1★ **85.7%** (exact 42.1%). Biggest gains: Gemini 62.4% → 72.6%, Delta 70.7% → 80.8%, Inequality 69.4% → 76.4%, Range 73.3% → 77.7%, Non-Boxy 77.1% → 81.4%.

## v1.2.0 (since commit `f858172`)

### Fixed
- **Non-stacking border markers**: Prevented `gemini`/`delta` and `inequality`/`difference` clues from stacking on the same edge (`usedEdges`), alternating `inequality`/`difference` across edges when both are active.
- **Guaranteed requested cell-clue coverage**: Ensured every requested cell-clue kind appears at least once when there are enough regions (`clues.ts`), and deduplicated per-region watchtower candidate vertices.
- **Constraint-aware partitioning**: Enforced `noCross` (diagonal margins), `noRectangles`, `sizeSeparation`, `distinctNeighbours`, and `distinctShapes` in `loopyPartition`; enforced active constraints during small-region merging in `growPartition` and in `pairPartition`; fixed `hasBrickyCrossAt` 4-wall vertex detection, `tileWithHoles` `noCross` handling, `catalogBank` rectangle/random fallbacks, `shapeBank + mismatch` hole punching (`punchToAtMost`), and avoided forcing `distinctSizes` when `gemini` is active.

### Performance & Large-Board Generation
- **Faster core generator primitives**: Added O(|region|) Tarjan `findTips` for `roseSymbolCells`/`tipCount`, dead-pocket pruning and reusable shuffle buffers in `tilePartition`/`tileWithHoles`, reusable stamp/DFS buffers with incremental `isNiceAfterRemoval` in `mask.ts`, and lazily compiled fast checkers in `WitnessStore` (also filtering weakened clue candidates).
- **Large-board (`>= 12×12`) high-difficulty improvements**: Enabled `distinctSizes` up front for large non-`boxy`/non-`gemini` `areaNumber` boards, scaled per-attempt `minDeadline` with board area and `maxMs`, skipped doomed Stage 2 multi-clue/multi-wall chunks after Stage 1 direct pruning, prioritized 2+-clue regions first in Stage 2, and added a 24-node `probeAltSolution` DFS pre-check before the first `lookahead()` round (`logical.ts`).
- **Non-`areaNumber` large-board improvements**: Added a bounded solution-guided `checkPinned()` fast-path (`maxBifurcations: 2`, 400 ms), relaxed default `maxClues` to `0.62×` active cells on large `fenceShape` boards, and added an adjacent-distinct-shape fallback (`distinctShapesAdj`) for large `shapeBank`/`compass` boards.

## v1.1.0 (since commit `1a94530`)

### Added
- **Compass rule in puzzle generator & solver**: Added full constraint propagation (`CompassRule`), clue derivation (including partial-direction weakening and Solitude support), Generator UI checkbox, True Random support, and localized hints (ZH/EN/KO).
- **Puzzle timer & pause cover**: Added a top-left solve timer and **Stop** button; stopping the timer pauses the clock and covers the board with an opaque **"Timer stopped"** overlay and a **"Click to resume"** button (automatically stops when the puzzle is solved).
- **JSON puzzle export**: Replaced the broken link-copy share action on puzzle completion with a direct `.json` file export compatible with **Import local JSON pack**.
- **Rose Window limit raised to 5**: Increased the maximum Rose Window symbol count from 4 to 5 (`○ △ □ ☆ ◇`) and adjusted automatic region size bands for 5-symbol boards.

### Fixed
- **Fixed borders on edge-marker clues**: Every `difference`, `inequality`, `gemini`, and `delta` clue edge now always displays a fixed border across generated puzzles, official Betaller presets, and custom JSON imports.
- **`match` + `shapeBank` decoy shapes**: Generating with both Match and Shape Bank now always includes at least 2 shapes in the bank (adding decoy shapes) so the Match rule remains meaningful.
- **`match` + `non-boxy` allowed**: Removed the false contradiction between Match and Non-Boxy so puzzles can generate identical non-rectangular regions.
- **`match`-only generation guard**: Added a clear rule check requiring a companion rule when Match is selected alone (preventing trivial all-`1×1` non-unique boards) and stopped True Random from picking Match solo.

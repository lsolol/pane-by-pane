import type { Lang } from './i18n.ts';
import type { RuleKind } from '../engine/types.ts';

export type TipGroup = 'basics' | 'rules' | 'advanced';
export type RuleGroup =
  | 'general'
  | 'loopy'
  | 'bricky'
  | 'palisade'
  | 'rose'
  | 'geminiDelta'
  | 'shapeBank'
  | 'areaRange'
  | 'mingle'
  | 'mismatch'
  | 'match'
  | 'solitude'
  | 'boxy'
  | 'nonBoxy'
  | 'sizeSeparation'
  | 'inequality'
  | 'difference'
  | 'watchtower'
  | 'compass';

export type OriginalTipId = 'vertex' | 'parity' | 'exit' | 'border' | 'diagonal';
export type ExtraTipId =
  | 'path' | 'areaFull' | 'areaRemainder' | 'fenceRotate' | 'fenceOpen'
  | 'brickyThree' | 'boxyBounds' | 'shapeFilter'
  | 'towerExtreme' | 'compassCount' | 'roseSeparate'
  | 'parityFence'
  | 'sealContradiction' | 'commonOverlap' | 'areaBudget'
  | 'loopyCorner'
  | 'brickySizeSep'
  | 'fenceSameComp' | 'fenceCombo' | 'fenceDeadEnd'
  | 'roseNarrowExit' | 'rosePlanarity'
  | 'geminiDeltaChain' | 'geminiAreaParity'
  | 'bankGeometry'
  | 'reachEnvelope'
  | 'mingleExclude'
  | 'mismatchInventory'
  | 'matchDivisorParity' | 'matchFeature'
  | 'solitudeEmpty'
  | 'boxyFactorOwner'
  | 'nonBoxyBend'
  | 'sizeSepNeighbor'
  | 'ineqNoCycle'
  | 'diffParityBounds'
  | 'towerMid'
  | 'compassShare';

export type AnyLessonId = OriginalTipId | ExtraTipId;

export type TipCopy = { title: string; idea: string; premise: string; deduction: string; warning: string };
export type ExtraTip = {
  id: ExtraTipId;
  group: TipGroup;
  ruleGroup: RuleGroup;
  rules: readonly RuleKind[];
  related: readonly AnyLessonId[];
  copy: Record<Lang, TipCopy>;
};

type CopyTuple = readonly [string, string, string, string, string];
function unpack([title, idea, premise, deduction, warning]: CopyTuple): TipCopy {
  return { title, idea, premise, deduction, warning };
}
function add(
  id: ExtraTipId,
  group: TipGroup,
  ruleGroup: RuleGroup,
  rules: RuleKind[],
  related: AnyLessonId[],
  zh: CopyTuple,
  en: CopyTuple,
  ko: CopyTuple,
): ExtraTip {
  return { id, group, ruleGroup, rules, related, copy: { zh: unpack(zh), en: unpack(en), ko: unpack(ko) } };
}

/** Optional deductions, never uniqueness arguments. A per-tip prerequisite must be proved first. */
export const EXTRA_TIPS: readonly ExtraTip[] = [
  add('path', 'basics', 'general', ['rose', 'solitude', 'areaNumber', 'boxy'], ['commonOverlap', 'exit'],
    ['必经通道', '若同一区域的两块确定格之间只有一条可行通道，路径上的格必须同区。', '已经证明 A 两端同属一区，且其他路线都被已知边界或规则排除。', '沿唯一通道逐格连通，若通道不可用则原假设矛盾。', '只知道两个格带有相同装饰颜色还不够；必须证明它们属于同一个区域。'],
    ['Forced connecting path', 'If two confirmed pieces of one region have only one viable corridor, that corridor belongs to the region.', 'Both A endpoints belong to the same region and every alternative path is excluded.', 'Join all cells on the sole corridor; if it is blocked, the assumptions conflict.', 'Matching decorative colors do not prove region identity.'],
    ['필수 연결 통로', '같은 구역으로 확정된 두 부분 사이에 가능한 길이 하나라면 그 길의 칸도 같은 구역입니다.', '양끝이 같은 구역임을 증명했고 다른 길은 모두 막혀야 합니다.', '유일한 통로를 따라 연결합니다. 막혀 있다면 가정이 모순됩니다.', '장식 색이 같다고 같은 구역인 것은 아닙니다.']),
  add('areaFull', 'basics', 'general', ['areaNumber', 'range', 'polyomino'], ['areaBudget', 'reachEnvelope', 'exit'],
    ['面积饱和', '区域已经达到精确面积或最大面积，就不能再接纳其他格。', 'A 的上限确定为 4，已知 A 有 4 格且这些格连通。', '把 A 与其它未确定格相接的边全部画为边界。', '“至少 4 格”只是下界，不能据此封边。'],
    ['Area saturation', 'Once a region reaches its exact size or maximum size, it cannot grow.', 'The known connected A region has four cells and its upper bound is four.', 'Mark every remaining neighboring edge of A as a border.', 'A minimum of four is not a maximum; do not close the region in that case.'],
    ['넓이 포화', '구역이 정확한 넓이나 최대 넓이에 도달하면 더 커질 수 없습니다.', 'A의 최대 넓이가 4이고 이어진 네 칸이 A로 확정됐습니다.', 'A 주변의 남은 경계선을 모두 긋습니다.', '최소 4칸만 알려졌다면 닫을 수 없습니다.']),
  add('areaRemainder', 'basics', 'general', ['range', 'shapeBank', 'match'], ['matchDivisorParity', 'sealContradiction', 'bankGeometry'],
    ['封闭口袋的面积与形状余数', '完全封闭的一块棋盘或孤立空腔，必须能被允许的区域面积与形状组合填满。', '每区恰好 3 格。一个 8 格的口袋只剩一条可能的出口。', '试着封住出口。分成两区只用掉 6 格，还剩 2 格；分成三区却需要 9 格。因此这条出口必须连通。', '只有全盘统一的固定面积（或已证明口袋的所有区域面积/形状集合）时才能使用；普通数字题不能直接按 3 整除。'],
    ['Sealed-pocket remainder & unfillable voids', 'A completely sealed pocket must be tileable by the permitted region sizes and shapes.', 'Every region needs exactly three cells. Eight cells have only one possible exit.', 'Try sealing the last exit. Two groups of three fill six cells and leave two. A third needs nine in total. The eight cells cannot stand alone, so keep the exit open.', 'A numbered region does not mean every region has the same size. Prove the global size or shape restriction first.'],
    ['닫힌 공간의 넓이·모양 나머지', '완전히 닫힌 공간이나 틈은 허용된 구역 넓이와 도형 조합으로 채울 수 있어야 합니다.', '각 구역은 정확히 3칸입니다. 8칸 공간에 출구가 하나 남았습니다.', '출구를 막으면 두 구역은 6칸이라 2칸이 남고 세 구역은 9칸이 필요합니다. 따라서 출구를 열어야 합니다.', '숫자 하나만 보고 모든 구역이 3칸이라고 가정하지 마세요.']),
  add('fenceRotate', 'rules', 'palisade', ['fenceShape'], ['fenceOpen', 'fenceSameComp', 'fenceCombo'],
    ['围栏旋转与镜像排除', '逐个列出围栏符号可旋转或镜像的边界形态，利用已知边筛选。', '围栏形状符号给出同一种四边界图案；外框和缺口一律视为边界。', '假设 L 形边界恰好两条相邻边；若北侧已确认连通，删去所有含北边界的方向，继续用东侧等信息锁定唯一朝向。', '官方围栏图案允许旋转/镜像，且只有形状匹配才成立；不要误用在固定朝向的“定向围栏”。'],
    ['Rotate / reflect a palisade', 'Try every rotated or reflected boundary pattern and discard candidates inconsistent with known edges.', 'The Palisade diamond specifies the boundary pattern around its cell; outer frame and holes count as borders.', 'For an L-shaped palisade, a known open north edge excludes every north-facing boundary candidate. Other edges narrow it to one.', 'This applies to the rotatable Palisade rule, not the Fixed Palisade clue.'],
    ['울타리 회전·대칭 제거', '울타리 무늬를 회전·반사시킨 후보 중 알려진 변과 맞지 않는 것을 제외합니다.', '외곽과 구멍도 경계선이며 울타리는 중심 칸의 경계 형태를 정합니다.', 'L자 울타리에서 북쪽이 연결이라면 북쪽 경계가 있는 후보는 제외합니다.', '고정 방향 울타리와 혼동하지 마세요.']),
  add('fenceOpen', 'rules', 'palisade', ['fenceShape', 'palisade'], ['fenceRotate', 'fenceSameComp', 'parityFence'],
    ['围栏的非边界信息', '围栏规定“有线”的边，也同时规定“无线”的边。', '某围栏只要求相对两边为边界，另两边无边界。', '若确定南北两侧是分界线，那么东西两侧必须连通；反过来，若北侧已连通，只能采用东西为边界的方向。', '若遇棋盘外框，外框天然是边界，候选方向还要额外满足它。'],
    ['Open edges of fences', 'A fence tells you where borders are absent as well as where they are present.', 'Its pattern has two opposite boundary edges and two open edges.', 'Known north/south borders force open east/west edges; a known open north edge forces an east/west border orientation.', 'A board-frame edge is always a border and further restricts possibilities.'],
    ['울타리의 열린 변', '울타리 기호는 경계선뿐 아니라 연결되는 변도 알려 줍니다.', '서로 마주 보는 두 변만 경계선인 무늬입니다.', '남북이 경계선이면 동서는 연결이고, 북쪽이 연결이면 동서가 경계선입니다.', '보드의 바깥 변은 언제나 경계선입니다.']),
  add('brickyThree', 'rules', 'bricky', ['bricky'], ['brickySizeSep', 'vertex', 'diagonal'],
    ['砖纹：三边定式与禁十字交界', '砖纹禁止某个内部顶点四条分界线同时汇聚，由此阻止一切会凑出四线十字的角接触画法。', '一个内部顶点已有三条确定的分界线、第四边待定。', '剩余第四条必须连通，而不是画边界（与环纹的“3 推 4”恰好相反）；同时淘汰会在同一内部顶点凑满四条分界线的局部角接触画法。', '只讨论有四条内部格边的顶点；两个不同区域只在对角相接若未在顶点凑出四条分界线并不违反砖纹。'],
    ['Bricky: three-edge rule & no 4-way corner', 'Bricky forbids a vertex from having four meeting borders, rejecting any corner-to-corner border configuration that would close a 4-way crossing.', 'At an interior vertex three borders are confirmed, one edge unknown.', 'The last edge must be open — the opposite of the Loopy deduction — and any tentative border completing four segments at one vertex is rejected.', 'Count only actual interior cell-to-cell edges, not frame lines; diagonal touching itself is not illegal unless all four borders meet.'],
    ['벽돌: 세 경계선 및 네 선 교차 방지', '벽돌 규칙은 한 꼭짓점에 경계선 네 개가 만나는 것을 금지하므로 이미 세 경계가 모이면 네 번째는 연결되고 네 선 모서리 배치도 배제됩니다.', '내부 꼭짓점에서 세 변이 이미 경계선입니다.', '나머지 하나는 반드시 연결입니다(고리 규칙과 반대). 세 경계가 고정된 꼭짓점을 닫는 후보 변은 즉시 제외합니다.', '바깥 테두리를 네 변에 세지 마세요.']),
  add('boxyBounds', 'rules', 'boxy', ['boxy'], ['boxyFactorOwner', 'commonOverlap', 'nonBoxyBend'],
    ['矩形外接框补全', '确定两个格同属一个矩形区域后，两点之间的轴对齐矩形也都属于该区域。', '本关要求每个区域是矩形，A 两格已被证明属于同一区。', '把两格的行列范围构成最小矩形，将其内部所有格标为 A。若穿过已知分界线，则假设矛盾。', '若两格只是颜色一样但未证明连通，不能强行补成矩形。'],
    ['Boxy: bounding rectangle', 'Two known cells in one rectangular region force every cell of their minimum bounding rectangle.', 'Boxy is active and both A cells belong to one region.', 'Fill the entire axis-aligned rectangle between them with A. A known wall inside disproves the assumption.', 'Matching colors alone do not prove the cells share a region.'],
    ['사각형: 바깥 사각형 채우기', '같은 직사각형 구역의 두 칸을 알면 두 칸을 감싸는 최소 직사각형이 모두 같은 구역입니다.', '사각형 규칙이며 두 A가 같은 구역으로 확정됐습니다.', '두 칸 사이의 직사각형을 A로 채웁니다.', '색이 같다는 이유만으로 같은 구역이라고 할 수는 없습니다.']),
  add('shapeFilter', 'rules', 'shapeBank', ['shapeBank', 'polyomino', 'match', 'mismatch', 'gemini', 'delta'], ['commonOverlap', 'bankGeometry', 'mismatchInventory'],
    ['形状池候选排除', '用面积、外接框、固定边界和已知连通格逐步筛掉形状。', '已知某区域必须从指定形状池选择，形状允许按该规则旋转和翻转。', '逐一尝试位置、旋转和镜像。只保留覆盖所有 A 格且不跨墙的摆法。只有每种摆法都包含的邻格，才能确定连通。', '不能只按屏幕上的形状朝向比较；要考虑规则允许的旋转和镜像。'],
    ['Shape-bank elimination', 'Filter candidate shapes by area, bounding box, fixed borders, and known joined cells.', 'The region is restricted to a shape bank; rotations/reflections are allowed by the shape rule.', 'Try every position, turn and reflection. Keep placements covering all A cells without crossing walls. Join a neighbour only if every remaining placement includes it.', 'Do not assume the on-screen orientation is fixed.'],
    ['도형 후보 제거', '넓이·외접 사각형·경계·연결 칸으로 후보 도형을 제거합니다.', '구역에 허용된 도형 목록이 있으며 회전과 반사를 고려합니다.', '위치와 회전, 반사를 모두 시도하세요. 벽을 넘지 않고 모든 A 칸을 덮는 배치마다 공통인 이웃만 연결합니다.', '화면에 보이는 방향만 비교하지 마세요.']),
  add('towerExtreme', 'rules', 'watchtower', ['watchtower'], ['towerMid', 'brickyThree', 'vertex'],
    ['望塔的 1 点与最大值', '望塔旁围着的有效格中，1 个点要求全都同区；点数等于有效格数则要求全都不同区。', '望塔标在格点上，只统计该格点周围实际存在的格子。', '内部望塔 1 点 → 四格全连通；内部望塔 4 点 → 四格互不同区，交汇内边均为分界线。', '靠边或挖空时不足四格，最大值是实际有效格数；只沿角相碰不代表连通。'],
    ['Watchtower extremes', 'A 1-dot watchtower means all incident cells share one region; the maximum dot count means all distinct regions.', 'Count only active cells touching that vertex.', 'Interior 1-dot watchtower joins all four cells; interior 4-dot watchtower separates each pair of neighbors.', 'On borders or holes fewer than four cells may touch the tower.'],
    ['감시탑의 최솟값과 최댓값', '꼭짓점 주위 점 1개는 모든 칸이 같은 구역, 최댓값은 모두 다른 구역을 뜻합니다.', '실제로 꼭짓점에 닿는 유효 칸만 세세요.', '내부의 점 1개는 네 칸 연결, 점 4개는 네 칸 모두 다른 구역입니다.', '가장자리나 구멍 근처에는 네 칸보다 적을 수 있습니다.']),
  add('compassCount', 'rules', 'compass', ['compass'], ['compassShare', 'areaFull', 'reachEnvelope'],
    ['罗盘：四向计数分解', '罗盘计算整个区域里位于标记格上/下/左/右的格数，而非仅统计相邻格。', '已确定某些格与罗盘格同区，并且对应方向数字非负。', '分别统计各方向，同一对角格可同时计入竖向和横向；方向为 0 就不能再有该方向的同区格。', '不要把四个数字相加当作区域面积减一，因为斜向格可能重复计数。'],
    ['Compass: directional counts', 'Compass clues count every cell in the same region above/below/left/right of the clue, not just neighbors.', 'You know the compass cell’s region and a nonnegative constraint for a direction.', 'Count across all rows/columns; diagonal-offset cells can count once vertically and once horizontally. A zero forbids that direction.', 'Do not sum all four arrows to get area minus one: some cells contribute to two directions.'],
    ['나침반: 네 방향 개수', '나침반은 인접한 칸뿐 아니라 같은 구역의 모든 위·아래·왼쪽·오른쪽 칸을 셉니다.', '같은 구역의 칸과 해당 방향의 제한을 알고 있습니다.', '대각 위치의 칸은 세로와 가로에 동시에 셀 수 있습니다. 0인 방향은 같은 구역 칸이 없습니다.', '네 수의 합을 구역 넓이보다 하나 적은 값으로 보지 마세요.']),
  add('roseSeparate', 'rules', 'rose', ['rose'], ['roseNarrowExit', 'rosePlanarity', 'solitudeEmpty'],
    ['玫瑰窗符号分离', '同一个玫瑰窗符号不能重复出现在同一区域；一个区域缺必需符号就不能封闭。', '玫瑰窗要求每个区域都恰好收集每种符号各一个。', '相邻的同种玫瑰窗符号之间必须有边界；缺少所需符号的区域必须保持可通达。', '不同符号在玫瑰窗中往往必须同区配齐，但在独居规则下不能同区；先看当前是哪种规则。'],
    ['Rose symbol separation', 'A Rose region cannot repeat a symbol, nor close before collecting each required symbol.', 'Rose requires exactly one cell of each symbol kind in every region.', 'Separate adjacent identical Rose symbols and keep missing symbol kinds reachable.', 'Rose combines distinct symbol kinds, while Solitude separates counted clues: they are different rules.'],
    ['장미창 기호 분리', '장미창 구역에는 같은 기호가 두 번 들어갈 수 없으며 필요한 기호를 모두 모으기 전에는 닫힐 수 없습니다.', '장미창은 각 구역이 모든 종류의 기호를 하나씩 갖도록 요구합니다.', '인접한 같은 장미창 기호 사이는 분리하고 부족한 기호로 향하는 길은 열어 둡니다.', '서로 다른 기호를 모으는 장미창과 기호를 분리하는 유일 규칙을 혼동하지 마세요.']),
  add('parityFence', 'advanced', 'loopy', ['loopy', 'fenceShape'], ['parity', 'fenceOpen', 'diagonal'],
    ['环纹染色与围栏联动', '把环纹的奇偶标记和围栏四边形状结合，可以远距离锁定围栏朝向。', '环纹与可旋转围栏规则同时成立，某围栏格的奇偶组已知。', '假设中心是 0，若围栏在南北两侧要求边界，则南北邻格为 1、东西邻格为 0；已知任一邻格的奇偶可筛去不匹配的旋转候选。', '围栏方向必须先由图案形状允许；只有“染色已确定”的格子才可传播。'],
    ['Loopy parity + palisade', 'Combine Loopy parity labels with Palisade edge patterns to constrain possible orientations.', 'Both Loopy and rotatable Palisade are active, and the center parity is established.', 'Center 0 with north/south borders forces north/south neighbors to 1 and east/west to 0; compare with known neighbor parity.', 'Check the pattern supports that orientation; do not guess unknown parity.'],
    ['고리 홀짝과 울타리 결합', '고리의 홀짝 색칠과 울타리 무늬를 결합해 방향을 결정합니다.', '고리와 회전 가능한 울타리가 함께 있고 중심 칸의 홀짝이 결정됐습니다.', '중심 0에 남북 경계가 있으면 남북은 1, 동서는 0입니다. 이로써 후보를 제거합니다.', '가능한 울타리 방향과 이미 확정된 홀짝만 사용하세요.']),

  // -- New skills extracted from glimmith-deduction-skills.md --
  add('sealContradiction', 'advanced', 'general', ['nonBoxy', 'mismatch', 'shapeBank', 'bricky'], ['exit', 'nonBoxyBend', 'mismatchInventory'],
    ['故意封边反证法', '假定某条边是分界线；若由此造出的单出口口袋会逼出禁用形状、重复拼块或非法矩形，则该边必连通。', '某待定边一旦封闭，会让一侧形成唯一出口或受限口袋，并触发已知规则限制。', '先假设该边画上边界；若口袋面积/形状在非方块、相异或形状池下无合法解，反推出该边不能封死，必须连通。', '排除单一口袋时，别忘了区域仍可能通过其他未封出口逃出；只有所有其他出口也已封死时才成立。'],
    ['Deliberate sealing contradiction', 'Assume a candidate edge is a border; if that forms a pocket forcing a forbidden shape, duplicate, or rectangle, the cells must join.', 'Closing one candidate edge creates a tight pocket whose only completion violates an active shape or area rule.', 'Test the border hypothetically; if the enclosed pocket forces an illegal 2×2, used Mismatch shape, or dead void, mark the edge joined.', 'Verify no other unsealed exit remains on that pocket before concluding the edge must join.'],
    ['의도적 봉쇄 모순법', '후보 변을 경계선으로 가정했을 때 닫힌 공간이 금지된 모양·중복 도형·직사각형을 강제하면 그 변은 연결입니다.', '해당 변을 닫으면 단일 출구나 좁은 공간이 생겨 활성 규칙을 위반하게 됩니다.', '가정으로 경계선을 그어 보고 금지된 2×2, 이미 쓰인 불일치 도형, 고립 칸이 생기면 연결로 확정합니다.', '다른 열린 출구가 남아 있지 않은지 먼저 확인하세요.']),
  add('commonOverlap', 'basics', 'general', ['shapeBank', 'polyomino', 'match', 'boxy'], ['shapeFilter', 'boxyFactorOwner', 'path'],
    ['摆放枚举与公共部分法', '先列出满足某格的所有合法摆放，所有方案都占用的格和都封闭的边直接确定。', '受限格或已定块只有有限几种合法形状/矩形放置位置，且每一种都不阻挡其余区域。', '取全部存活方案的交集：共同经过的邻格立即连通，所有方案都不跨越的边立即画线。', '枚举前不要漏掉规则允许的旋转与镜像；也不能只保留“看起来对称”的方案。'],
    ['Placement enumeration & common overlap', 'List all valid placements covering a constrained cell; cells present in every surviving placement join.', 'A cell or partial component has only a small set of legal shape or rectangle placements.', 'Intersect all surviving placements: common internal edges must join, and edges that are borders in every placement must be walls.', 'Include every rotation and reflection allowed by the rules before intersecting.'],
    ['배치 열거와 공통 부분', '한 칸을 포함하는 가능한 모든 배치를 나열해 모든 배치에 공통으로 들어가는 칸과 경계를 확정합니다.', '제약이 큰 칸이나 부분 구역의 가능한 도형·직사각형 배치가 몇 가지로 좁혀졌습니다.', '남은 모든 배치의 교집합에서 항상 같은 구역인 변은 연결, 모든 배치에서 경계인 변은 경계선으로 긋습니다.', '규칙이 허용하는 회전과 대칭을 빠뜨리지 마세요.']),
  add('areaBudget', 'basics', 'areaRange', ['areaNumber', 'range', 'solitude'], ['areaFull', 'exit', 'reachEnvelope'],
    ['全局面积预算与上下界算术', '同时利用全局最小/最大面积与总格数算术：把最小需求相加或按上下界除总格数，往往立刻锁死区域数与必经扩张。', '已知各区域（或范围 [L, U] 与独居符号）的面积下界/上界接近或约束全盘总格数。', '总格数减去固定面积即剩余预算，Slack 归零时所有下界收紧；按 L、U 与总格数相除还能上下界定区域个数，任何面积未满 L 的分支或小口袋必向外合并生长。', '必须确认棋盘上不存在未计入的“无标记自由区域”（或确认范围约束全盘所有区域），才能直接用总格数锁死预算。'],
    ['Global area budget & range arithmetic', 'Compare total active cells against min/max bounds and required-area sums; when slack tightens or pockets fall below the minimum size, bounds lock and pockets must merge.', 'Global Range bounds [L, U] or region/Solitude minima constrain total active cells across the board.', 'Subtract fixed regions from board area (slack = 0 leaves zero detour), and compare board area against multiples of L and U to bound region count and force pockets smaller than L to expand.', 'Ensure global bounds apply to every region and unnumbered free regions are impossible before equating sums to total area.'],
    ['전역 넓이 예산과 상하한 산술', '전체 유효 칸 수와 최소·최대 넓이 합을 비교해 여유가 0이 되면 모든 하한이 고정되고, 최소 넓이 미만의 주머니는 밖으로 연결됩니다.', '전역 범위 [L, U] 또는 구역·유일 기호들의 넓이 합이 보드의 유효 칸 수를 제한합니다.', '고정 구역을 뺀 나머지 칸 수와 최소 필요 합을 비교하고, L·U로 전체 칸 수를 나누어 구역 개수를 좁히며 L보다 작은 주머니는 이웃과 합칩니다.', '숫자가 없는 별도 자유 구역이 허용되는지 먼저 확인하세요.']),
  add('loopyCorner', 'rules', 'loopy', ['loopy'], ['vertex', 'parity', 'diagonal'],
    ['环纹外框锚定与凹角传色', '外框外侧视作同一外部环境，因此贴外框格同组为 0；凹角两斜对格在环纹下必同色。', '环纹规则生效；外框边天然属于边界，内部存在凹拐角（三格有效、一角为外框或洞）。', '将贴外框格全标 0；在凹角顶点处外框占 2 条边，为保持偶数度，两条内部边只能同画或同不画，故对角两格必同色。', '内部孤立孔洞周围未必与外框同为 0，只能固定孔洞旁各格的相对奇偶，不可直接标 0。'],
    ['Loopy outer frame & concave corners', 'Cells touching the outer frame share parity 0; across a concave outer/hole corner, the two diagonal cells share parity.', 'Loopy is active and a vertex meets two frame edges and two interior edges.', 'Anchor outer-frame cells to 0. Because a vertex needs even degree (0, 2, or 4), both interior edges at a concave corner must match, forcing equal parity diagonally.', 'Cells around an internal hole cannot automatically be labeled 0—only their relative parity is linked.'],
    ['고리 외곽 고정과 오목 모서리 전이', '바깥 테두리에 닿는 칸은 모두 0으로 고정되며, 오목 모서리 맞은편 대각 두 칸은 항상 같은 홀짝입니다.', '고리 규칙에서 테두리 선 2개와 내부 변 2개가 만나는 오목 꼭짓점이 있습니다.', '꼭짓점의 경계선 수가 짝수여야 하므로 내부 두 변은 둘 다 경계이거나 둘 다 연결이어서 대각 두 칸의 색이 같습니다.', '내부 구멍 주위는 외곽과 같은 0으로 단정할 수 없고 상대적 같음/다름만 정해집니다.']),
  add('brickySizeSep', 'advanced', 'bricky', ['bricky', 'sizeSeparation'], ['brickyThree', 'sizeSepNeighbor', 'parity'],
    ['砖纹 + 差异化联动', '两者同开时，已知同面积的对角邻格必同区；若全局仅两种面积，内部只剩环纹。', '同时启用砖纹与差异化（相邻不同面积）；两格斜向相邻且面积相等，或全盘只有两种允许面积。', '若斜向同面积两格不同区，差异化逼出另两格也不同面积从而凑成四线十字，故它们必同区；若仅两种面积，3 边顶点必有两个邻区面积相等，从而全盘内部度数只能为 0 或 2。', '仅在差异化与砖纹同时启用时成立；差异化仅限制相邻区域面积，不禁止非邻区同面积。'],
    ['Bricky + Size Separation', 'Together, diagonally adjacent equal-area cells must share one region; with only two allowed sizes, interior vertices behave like Loopy.', 'Both Bricky and Size Separation are active.', 'Diagonal equal-area neighbors separated at a vertex would force 4 borders (Bricky violation). With only two global sizes, 3-border T-junctions force two adjacent equal regions—leaving only degree 0 or 2.', 'Requires both Bricky and Size Separation; non-adjacent regions can still share an area.'],
    ['벽돌 + 넓이 구분 연동', '두 규칙이 함께 있을 때 넓이가 같은 대각 칸은 같은 구역이며, 허용 넓이가 둘뿐이면 내부가 고리처럼 됩니다.', '벽돌과 넓이 구분 규칙이 모두 활성화되어 있습니다.', '대각의 같은 넓이 두 칸이 다르면 꼭짓점에 4경계 교차가 강제됩니다. 넓이가 둘뿐이면 세 갈래 경계가 불가능해 내부 꼭짓점 차수는 0 또는 2만 됩니다.', '두 규칙이 모두 켜진 퍼즐에서만 사용하세요.']),
  add('fenceSameComp', 'rules', 'palisade', ['fenceShape', 'palisade'], ['fenceRotate', 'fenceOpen', 'fenceDeadEnd'],
    ['单边与三边围栏的区域邻格法', '1 边围栏若有两个邻格已同区，它必并入该区；3 边围栏若有两个邻格同区，它必与该区隔开。', '围栏为 1 边（3 开口 1 边界）或 3 边（1 开口 3 边界），且其四邻中已有两格属于同一区域 R。', '1 边只有一条边界，挡不住两个 R 格，所以围栏格必连入 R 并找出第三开口；3 边只有一个出口，不可能连向两处 R 格（若连同一侧也会隔离另一侧或违背已知分界），故不属 R 时优先封向两处同区格。', '若两个相邻的已知区域 R 尚未证明是“同一连通区域”（只是同面积或同奇偶），不可直接套用。'],
    ['1-side & 3-side fence neighbor identity', 'If two neighbors of a 1-side fence share a region R, the clue joins R; if two neighbors of a 3-side fence share R and cannot both sit behind its one exit, it separates from R.', 'A 1-side or 3-side fence clue borders two cells already proven to belong to the same region R.', 'A 1-side fence has only one border so it cannot block two R neighbors—it joins R. A 3-side fence has only one open exit, sealing off neighbors of incompatible regions.', 'Two cells with equal area or parity are not guaranteed to be the same connected region.'],
    ['1변·3변 울타리의 인접 구역 판별', '1변 울타리 주변 두 칸이 같은 구역 R이면 울타리도 R에 속하며, 3변 울타리는 유일한 출구 하나로만 연결됩니다.', '1변 또는 3변 울타리 주위 네 칸 중 두 칸이 이미 같은 구역 R임이 확정됐습니다.', '1변은 경계가 하나뿐이라 두 R을 모두 막을 수 없으므로 R과 이어집니다. 3변은 출구가 하나뿐이라 양쪽이 다른 구역이어야 하는 경우를 즉시 거릅니다.', '단순히 색이나 넓이가 같은 것이 아니라 실제로 같은 구역인지 먼저 확인하세요.']),
  add('fenceCombo', 'advanced', 'palisade', ['fenceShape'], ['fenceRotate', 'fenceSameComp', 'exit'],
    ['围栏组合定式与隐含面积', '平行直线围栏只有全横或全竖两种状态；阶梯 L 围栏会连锁传递开口，且每枚围栏都有保底额外面积。', '出现相邻的平行/L 形围栏组，或某已知连通块试图并入一个围栏格。', '并入 1 边/L·直线/3 边围栏至少分别增加 2 / 1 / 1 格必需邻格，超出面积上限即封边；相邻直线围栏整体测试“全横/全竖”两态，L 链逐格传导出必封对边。', '计算“隐含额外面积”时别重复计算已经算在该连通块内的共享邻格。'],
    ['Palisade templates & hidden area cost', 'Parallel straight fences share one axis; chained L-fences propagate turns, and joining a fence adds mandatory neighbor cells.', 'Adjacent straight/L fences interact, or a component considers joining a fence clue under a size cap.', 'Joining a 1-side / 2-side / 3-side fence forces at least 3 / 2 / 1 extra open-side neighbors (avoiding already-owned cells); reject joins exceeding comp.hi.', 'Subtract neighbors already inside the component so you do not double-count mandatory area.'],
    ['울타리 조합 정식과 숨은 넓이 비용', '나란한 직선 울타리는 모두 가로 또는 모두 세로로 맞추고, 연쇄 L자 울타리는 방향을 차례로 결정합니다.', '인접한 직선·L자 울타리들이 맞물리거나, 넓이 상한이 있는 구역이 울타리 칸과 합쳐지려 합니다.', '1변·2변·3변 울타리에 합류할 때 필요한 최소 추가 칸 수를 더해 상한을 넘으면 경계선을 긋습니다.', '이미 같은 구역에 들어 있는 이웃 칸을 중복으로 더하지 않도록 주의하세요.']),
  add('fenceDeadEnd', 'rules', 'palisade', ['fenceShape', 'palisade'], ['fenceSameComp', 'exit', 'areaFull'],
    ['三边死胡同与可达上限', '3 边围栏只有一个出口，相当于死胡同；当最小面积 ≥ 3 时，两个相邻的 3 边围栏不能相连。', '存在 3 边围栏，或若干死胡同围住某个需要达到面积下界的中心区域。', '相邻两枚 3 边围栏若互相打开出口就形成 2 格封闭区，在最小面积 ≥ 3 时必违例（须各自朝外）；同时用可达死胡同分支总数核对面积需求。', '仅在区域最小面积 ≥ 3 时才禁止相邻三边围栏互连；若允许 2 格区域，它们可以拼成 1×2。'],
    ['3-side dead ends & adjacency', 'A 3-side fence is a dead end with one exit; two adjacent 3-side fences cannot join when minimum area is ≥ 3.', 'Two 3-side fences sit side by side, or a component expands only into dead-end fence arms.', 'Joining two adjacent 3-side fences forms a closed 2-cell region—impossible if minSize ≥ 3, forcing their shared edge to be a border.', 'If 2-cell regions are permitted, two adjacent 3-side fences can legally form a domino.'],
    ['3변 막다른 길과 인접 금지', '3변 울타리는 출구가 하나인 막다른 끝이므로 최소 넓이 ≥ 3일 때 이웃한 두 3변 울타리는 연결될 수 없습니다.', '두 3변 울타리가 인접해 있거나 구역의 확장이 막다른 길들로 제한되어 있습니다.', '서로를 향해 열리면 2칸짜리 닫힌 구역이 되어 최소 넓이 3 이상 조건에 어긋나므로 사이 변은 반드시 경계선입니다.', '2칸 구역이 허용되는 문제에서는 둘이 만나 1×2 구역을 이룰 수 있습니다.']),
  add('roseNarrowExit', 'rules', 'rose', ['rose'], ['roseSeparate', 'rosePlanarity', 'exit'],
    ['玫瑰窗窄口计数', '若口袋里含有 k 个同种玫瑰窗符号，口袋出口至少要有 k 格宽，否则无法全部带出。', '某口袋内部有 k 个同种符号（无法共处一区），且与外部相连的出口宽度 w 有限。', '每条区域必须独占至少一格出口，因此必有 w ≥ k；当 w = k 时，每个出口格分属不同区域并各自带出对应的内部符号，出口格之间立刻画墙。', '若口袋内存在本身已配齐全部所需符号的完整独立区域，则那一个区域不需要穿过出口。'],
    ['Rose Window narrow-exit counting', 'If a pocket holds k copies of one symbol that must exit, the exit bottleneck must be at least k cells wide.', 'A pocket contains k symbols of the same kind needing outside symbols, behind an exit of width w.', 'Each copy needs its own region through the bottleneck, so w ≥ k; when w = k, every exit cell belongs to a distinct region and adjacent exit cells are walled apart.', 'Any region that already contains every required symbol inside the pocket does not need an exit cell.'],
    ['장미창 좁은 출구 세기', '주머니 안에 바깥 기호가 필요한 같은 종류 기호가 k개 있으면 출구 폭 w는 최소 k칸이어야 합니다.', '주머니 내부에 같은 기호 k개가 있고 바깥과 이어진 출구 폭이 w입니다.', '각 기호는 서로 다른 구역으로 빠져나가야 하므로 w = k일 때는 출구의 각 칸이 모두 다른 구역이 되어 서로 분리됩니다.', '주머니 안에서 이미 모든 종류의 기호를 다 모은 구역은 출구를 지나갈 필요가 없습니다.']),
  add('rosePlanarity', 'advanced', 'rose', ['rose'], ['roseSeparate', 'roseNarrowExit', 'border'],
    ['玫瑰窗非交叉连线与符号可达', '同一平面内两块区域不能交叉穿越；某块缺少符号的区域若只剩唯一可达的对应符号，必连向它。', '玫瑰窗区域在平面内分属不同符号配对，某连线方案会导致另一区域与它所需的全部符号彻底隔断。', '排除会阻断其它区域或形成空口袋的连线方向；对唯一可达符号的必经通道直接连通。', '注意多符号玫瑰窗允许一条细长区域绕过另一区域的背后，只要平面上不真正交叉且不留孤立无符号空洞。'],
    ['Planar routing & unique symbol reach', 'Regions cannot cross in the plane; if a partial region can reach only one valid copy of a needed symbol, that path is forced.', 'An incomplete Rose region lacks a symbol type, and alternative routes either cross or strand another region.', 'Reject pairings that force crossing paths or leave an empty/starved pocket; join bridges along the sole remaining route to a missing symbol.', 'A region may still wrap around another as long as paths do not cross and no unsymboled void is left behind.'],
    ['장미창 평면 비교차와 유일 도달', '두 구역은 평면에서 교차할 수 없으며 부족한 기호로 가는 길이 하나뿐이면 그 경로가 확정됩니다.', '기호가 부족한 구역이 있고 한쪽 연결을 택하면 다른 구역이 교차하거나 필요한 기호와 단절됩니다.', '경로를 끊거나 빈 주머니를 만드는 연결을 배제하고, 남은 유일한 기호로의 외길을 연결합니다.', '교차하지 않고 돌아가는 우회 경로가 남아 있는지 확인한 뒤 확정하세요.']),
  add('geminiDeltaChain', 'rules', 'geminiDelta', ['gemini', 'delta'], ['shapeFilter', 'geminiAreaParity', 'mingleExclude'],
    ['双生与异生标记链传播', '双生传播“候选形状交集”，异生在已知一侧唯一形状后从对侧排除它；同时挨着双生和异生的两邻区必异形。', '棋盘上有双生（=）或异生（≠）边标记，且相邻区域的面积或形状集合已缩小。', '沿双生链合并可行形状与面积区间，沿异生剔除对侧已定形状；若同一区域同时连接双生到 A 和异生到 B，则 A 与 B 形状必不同。', '双生允许旋转和镜像全等，不只是朝向平移；别把异生当成“面积不同”，异生只要求形状不同。'],
    ['Gemini & Delta chain propagation', 'Gemini intersects candidate shape sets across the border; Delta removes a pinned shape from its neighbor.', 'Gemini (=) or Delta (≠) markers link regions with narrowed shape pools or bounds.', 'Propagate equal shape/area bounds across Gemini chains, exclude pinned shapes across Delta, and note that regions linked to one center via Gemini and Delta must differ.', 'Gemini allows rotation and reflection, and Delta only forbids identical shape—same area with different shapes is allowed.'],
    ['쌍둥이 & 닮지 않은 둘 연쇄 전파', '쌍둥이(=)는 가능한 도형·넓이 집합의 교집합을 공유하고, 닮지 않은 둘(≠)은 확정된 한쪽 도형을 반대쪽에서 제외합니다.', '쌍둥이 또는 닮지 않은 둘 경계 표식이 있는 구역들의 후보가 좁혀졌습니다.', '쌍둥이 사슬을 따라 모양과 넓이 범위를 맞추고, 한 구역에 쌍둥이와 닮지 않은 둘이 함께 닿으면 두 상대 구역은 서로 다른 모양이 됩니다.', '회전·반사를 같은 도형으로 보며, 닮지 않은 둘은 넓이가 같더라도 모양만 다르면 허용됩니다.']),
  add('geminiAreaParity', 'advanced', 'geminiDelta', ['gemini', 'areaNumber', 'range'], ['geminiDeltaChain', 'areaBudget', 'commonOverlap'],
    ['双生面积奇偶与轮廓凸起匹配', '一对双生区域贡献偶数总面积；一侧已确定的突出角或臂长，其双生伙伴也必须能放下同样结构。', '已知封闭局部区域全部由双生对组成，或双生一侧出现了明确的宽 5 边、L 拐角等几何特征。', '若仅由双生对构成的封闭空间总格数为奇数则直接矛盾；同时检查对侧可用空间能否容纳相同的最小外接轮廓，放不下即淘汰该划分。', '别忘了双生伙伴可以旋转 90°/180° 或镜像翻转来容纳同一突出特征。'],
    ['Twin area parity & silhouette matching', 'A Gemini pair has an even combined area, and any forced protrusion or run length in one twin must fit in its partner.', 'One side of a Gemini edge has a fixed arm/protrusion, or a closed block contains only Gemini pairs.', 'Reject closed twin-only pockets of odd area, and prune placements on one twin whose bounding feature cannot fit in the partner’s space.', 'Remember the partner twin may rotate or reflect to fit the matching silhouette.'],
    ['쌍둥이 넓이 짝수성과 돌출부 대칭', '쌍둥이 한 쌍의 넓이 합은 항상 짝수이며 한쪽의 확정된 돌출 구조는 반대쪽 공간에도 들어갈 수 있어야 합니다.', '쌍둥이 한쪽의 형태 특징이 정해졌거나 쌍둥이 쌍만으로 채워지는 닫힌 영역이 있습니다.', '쌍둥이만으로 채울 영역이 홀수 칸이면 모순이며, 상대 공간이 회전·반사 포함해 같은 외곽 특징을 수용 못하면 배제합니다.', '쌍둥이 상대는 90° 회전하거나 뒤집어 놓일 수 있음을 잊지 마세요.']),
  add('bankGeometry', 'rules', 'shapeBank', ['shapeBank', 'polyomino'], ['shapeFilter', 'commonOverlap', 'areaRemainder'],
    ['形状池共性先读法', '动手摆块前先看整个形状池的共同几何限制，如“都不含直连 3 格”或“都有 T 型核”。', '启用了形状池规则，池内所有允许形状共享某种跨度、臂长或拐弯限制。', '若全池都没有直连 3 格，则任何已连成 2 格直线的两端立刻封边；若所有形状最大跨度为 3，靠近边界延展 3 格后必拐弯或封口。', '只在池中“所有”形状都满足该限制时才可无条件封边；哪怕有一个长条例外都不能提前封死。'],
    ['Common geometry of a shape bank', 'Before placing specific pieces, check constraints shared by every shape in the bank (e.g., max straight run < 3).', 'Every shape in the active bank shares a structural limit such as no 3-in-a-row or a max width.', 'If no shape has three collinear cells, seal both ends of every confirmed 2-cell straight run immediately.', 'Only seal globally when every shape in the bank obeys that constraint without exception.'],
    ['도형 창고 공통 기하 제한', '개별 도형을 놓기 전에 도형 목록 전체가 공유하는 구조적 한계(예: 직선 3칸 없음)를 먼저 읽습니다.', '활성 도형 창고의 모든 도형이 최대 직선 길이나 폭 등의 공통 제약을 가집니다.', '창고에 일자 3칸이 전혀 없다면 확정된 직선 2칸의 양끝을 즉시 경계선으로 닫습니다.', '창고의 모든 도형에 예외 없이 적용되는 성질일 때만 바로 경계를 그으세요.']),
  add('reachEnvelope', 'rules', 'areaRange', ['areaNumber', 'range', 'sizeSeparation'], ['areaFull', 'areaBudget', 'exit'],
    ['可达包络与必经外延', '数出区域在被墙、已知他区或差异化等面积区挡住前最多能到达多少格；若恰好等于所需下界，全部必吃下。', '某区域至少需要 m 格，受边界与互斥区域限制，当前连通分支最多能到达 R 格。', '若 R < m 则无解（推翻前序假设）；若 R = m，则这 R 格内的全部未定格边必须连通。', '注意把“可能合并过来的相邻分支”算进可达包络时，别遗漏它们自身附带的冲突条件（如不同数字或形状冲突）。'],
    ['Reachability envelope', 'Count the maximum cells a component can legally reach; if that count equals its minimum required size m, every reachable cell must join.', 'A component needs at least m cells, and walls or conflicting neighbors cap its reachable count at R.', 'If R < m, the branch contradicts; if R = m, join all reachable cells into the region.', 'Include merge-conflict rules when counting which neighbor cells are genuinely reachable.'],
    ['도달 가능 범위와 필수 흡수', '경계와 충돌 구역에 막히기 전까지 도달할 수 있는 최대 칸 수 R이 최소 필요 넓이 m과 같으면 도달 가능한 모든 칸을 흡수합니다.', '구역이 최소 m칸 필요한데 현재 닿을 수 있는 칸이 최대 R칸입니다.', 'R < m이면 모순이고, R = m이면 도달 가능한 R칸 전체가 반드시 이 구역입니다.', '이웃 구역과 합칠 때 생기는 규칙 충돌 여부도 도달 판정에 반영하세요.']),
  add('mingleExclude', 'rules', 'mingle', ['mingle'], ['shapeFilter', 'geminiDeltaChain', 'areaRemainder'],
    ['混合：邻形排除与迫并', '相邻区域不能同形；若两块已知同形块紧挨着，它们要么合并为一区，要么根本不能这样摆。', '启用混合（同形不邻）规则，某格紧挨已知形状块，或两个同形区域共享一条待定边。', '挨着已知形状 X 和 Y 的格不能再停留在 X 或 Y；两个相同形状紧邻时，若合并后的图形不合法则共享边必为墙（若必须紧邻且合法则必合并）。', '混合只禁止“共边相邻”的同形，不禁止隔着另一区域或仅对角相碰的同形。'],
    ['Mingle: exclusion & forced merge', 'Adjacent regions cannot share a shape: a growing cell touching shape X must avoid X, and two adjacent same-shape pieces must either merge or be impossible.', 'Mingle is active, and a component borders a pinned shape or two identical pinned shapes meet at an edge.', 'Exclude neighbors’ pinned shapes from a component’s candidates; if two adjacent components already share a pinned shape and merging violates another rule, reject the branch.', 'Mingle only forbids edge-adjacent identical shapes, not remote or diagonal ones.'],
    ['어우러진 모양: 인접 도형 배제 및 강제 병합', '이웃한 구역은 모양이 달라야 하므로 이미 확정된 이웃 모양은 후보에서 빼고, 같은 모양 둘이 맞닿으면 합치거나 모순을 찾습니다.', '어우러진 모양 규칙에서 구역이 확정 모양 X와 맞닿아 있습니다.', '이웃의 확정 모양을 후보에서 제외합니다. 둘 다 같은 모양으로 확정된 인접 구역은 합칠 수 없으면 모순입니다.', '변을 맞대지 않고 떨어져 있거나 대각선으로만 닿은 같은 모양은 허용됩니다.']),
  add('mismatchInventory', 'rules', 'mismatch', ['mismatch', 'shapeBank', 'polyomino', 'boxy'], ['shapeFilter', 'sealContradiction', 'boxyFactorOwner'],
    ['相异：全局形状清单与占槽', '全盘任意两区形状都不同；一旦某种特征（或小形状总数）已用完，其余区域与口袋都不得再出现它。', '启用相异规则；已知某些固定区域形状，或某两处只可能二选一使用小形状（如多米诺和 L3）。', '实时登记已用形状并全局剔除；若所有至多 m 格的小拼块都已被占满，则任何 ≤ 2m+1 格的口袋都不可再拆，必须整体连通。', '注意旋转与镜像算作同一种形状（例如 1×2 和 2×1 是同一种），不可重复使用。'],
    ['Mismatch: global census & slot reservation', 'Every region has a globally unique shape; once small shapes or key features are claimed, remaining pockets cannot split into them.', 'Mismatch is active, and several shapes (or a small-shape pool up to size m) are already taken or reserved.', 'Exclude every closed region’s shape globally; once all shapes up to size m are used, any pocket of size ≤ 2m+1 cannot split and must join.', 'Rotations and reflections count as the same shape anywhere on the board.'],
    ['불일치: 전역 도형 목록과 자리 예약', '보드 전체에서 같은 모양은 한 번만 쓸 수 있으므로 이미 쓰인 모양이나 다 찬 크기대 도형은 어디서도 다시 만들 수 없습니다.', '불일치 규칙에서 일부 모양들이 이미 확정됐거나 크기 m 이하 모든 도형이 소진됐습니다.', '확정된 모양을 전역 후보에서 제외하고, m 이하 도형이 모두 쓰였다면 2m+1 이하 주머니는 나눌 수 없으므로 내부를 모두 연결합니다.', '회전·반사는 같은 모양으로 취급합니다.']),
  add('matchDivisorParity', 'rules', 'match', ['match'], ['areaRemainder', 'matchFeature', 'commonOverlap'],
    ['相同：整除面积与棋盘染色配额', '所有区域全等，故单片面积 A 必整除有效总格数；黑白棋盘染色失衡时，每片所含黑白差也受总差限制。', '启用相同规则，已知总有效格数或各区域面积上下界；棋盘染成黑白两色。', '先用总格数约数与上下界交集缩窄单片面积 A；再统计总黑白差 Δ，全等单片数为 N，则每片的黑白格差至少/至多需满足 N·d = Δ，从而直接淘汰不平衡图形。', '棋盘出现挖空或不规则边框时，务必按实际有效格重算总格数与黑白格差。'],
    ['Match: divisor squeeze & parity quota', 'All congruent regions share an area A dividing the active cell count, and their checkerboard color imbalance must sum to the board’s imbalance.', 'Match is active on an active grid of size T (with checkerboard +/− imbalance Δ).', 'Restrict A to divisors of T within [lo, hi]; if T/A regions must sum to Δ, prune candidate shapes whose +/− difference cannot sum to Δ.', 'Recompute active cells and +/− parity after accounting for holes.'],
    ['일치: 넓이 약수와 체스판 색 차', '모든 구역이 합동이므로 한 구역 넓이 A는 전체 유효 칸 수의 약수여야 하며, 체스판 흑백 차도 전체 차를 구역 수로 나눈 값이어야 합니다.', '일치 규칙에서 전체 유효 칸 수 T와 흑백 칸 차 Δ를 계산했습니다.', 'A를 T의 약수로 좁히고, T/A개의 합동 도형으로 전체 흑백 차 Δ를 맞출 수 없는 도형 후보를 제거합니다.', '구멍이 있는 보드에서는 유효 칸만 세어 약수와 흑백 차를 구하세요.']),
  add('matchFeature', 'advanced', 'match', ['match', 'fenceShape'], ['matchDivisorParity', 'commonOverlap', 'shapeFilter'],
    ['相同：特征长度与几何指纹匹配', '若某区已确定包含 5 连直条、V 型或无边围栏等特征，则全盘每个全等区域都必须能摆出同一特征。', '启用相同规则；某已知区域已固定长臂、最大跨度或围栏特征，而另一区域空间受限。', '提取已确定区域的必含子结构（如最长直段、拐角类型、围栏无边格相对位置），排除无法容纳该特征的候选方向或分割线。', '不要忘记对比全等特征时允许旋转与镜像；直段只看最大连续格数是否能同时在每片内出现。'],
    ['Match: feature & span fingerprint', 'Congruence preserves straight-run lengths, bounding spans, and distinctive sub-features across every region.', 'Match is active and one region already forces a long straight run, corner, or fence pattern.', 'Check whether every other open region can still contain a rotated/reflected copy of that feature; reject cuts or orientations that destroy it.', 'Always test all rotated and reflected copies of the required feature.'],
    ['일치: 특징 길이와 기하 지문 일치', '한 구역에 긴 직선이나 특정 꺾임·울타리 배치가 확정되면 다른 모든 구역도 회전·반사를 포함해 같은 특징을 담을 수 있어야 합니다.', '일치 규칙에서 한 구역의 긴 팔이나 특이 구조가 드러났습니다.', '다른 구역의 남은 공간이 해당 특징을 수용할 수 있는지 확인해 수용 불가능한 경계나 방향을 배제합니다.', '회전과 반사를 모두 허용한 상태에서 특징 수용 가능성을 판단하세요.']),
  add('solitudeEmpty', 'rules', 'solitude', ['solitude'], ['roseSeparate', 'areaBudget', 'fenceDeadEnd'],
    ['独居：禁空区与唯一归属', '每个区域必须恰好包含 1 个标记符号；既不能让两个符号连起来，也不能把空白格关进没有符号的孤立口袋。', '启用独居规则；两个带符号格相邻，或一块纯空白口袋快要被围墙封死。', '相邻符号格间立即画墙；若一片空白格若封边就会失去通往任何符号的路径（或唯一可达符号面积已满），则那条脱逃边必须连通。', '独居计入所有带格子线索的符号（数字、拼块、围栏、罗盘、玫瑰符号）；不要漏算其它规则留在格里的标记。'],
    ['Solitude: no empty pockets', 'Every region must hold exactly one clue symbol: separate adjacent symbols, and never seal blank cells away from all symbols.', 'Solitude is active; two clue cells touch, or blank cells sit in a nearly closed pocket.', 'Place walls between all adjacent clue cells; if walling an edge strands blank cells with zero reachable clue cells, that edge must join.', 'In Solitude, every cell clue (number, polyomino, fence, compass) counts as an occupied symbol.'],
    ['유일: 빈 주머니 금지와 유일 귀속', '각 구역에는 기호가 정확히 하나 있어야 하므로 기호끼리 분리할 뿐 아니라 빈칸들만 따로 갇히지 않게 막아야 합니다.', '유일 규칙에서 인접한 두 기호가 있거나 빈칸 주머니가 고립될 위기에 있습니다.', '인접 기호 사이는 모두 경계선으로 긋고, 어떤 빈칸 주머니가 기호와 단절될 변은 반드시 연결합니다.', '유일 규칙에서는 숫자·도형·울타리·나침반 등 모든 칸 단서가 기호로 취급됩니다.']),
  add('boxyFactorOwner', 'rules', 'boxy', ['boxy', 'areaNumber', 'compass'], ['boxyBounds', 'commonOverlap', 'compassShare'],
    ['方块：因数拆解与格点唯一归属', '已知面积的矩形只能取有限组长宽因数；同时统计空格还能被哪几个矩形覆盖，仅剩唯一归属即并入。', '方块规则配合面积、范围或罗盘；某未定格只落在唯一一个已知矩形线索的可达范围内。', '先按长×宽因数分解及行列边界淘汰越界矩形（如 12 只能是 1×12、2×6 或 3×4）；再对每个空格检查合法覆盖源，唯一源时直接将外接矩形连通。', '注意无数字区域也可能自己形成新矩形，只有先证明全盘所有矩形归属都已固定时才能直接用“唯一覆盖源”。'],
    ['Boxy: factor pairs & unique ownership', 'Use area factor pairs against row/column bounds, and check if an empty cell is reachable by only one fixed rectangle owner.', 'Boxy is active with area/compass clues; an unowned cell cannot start a new region or is inside only one clue’s legal rectangles.', 'Filter each clue’s w×h factorizations against walls and other clues, then intersect legal rectangles or assign cells with a single feasible owner.', 'Do not assume every cell belongs to a numbered clue unless unnumbered rectangles are ruled out.'],
    ['사각형: 인수 분해와 유일 소유 칸', '넓이의 가로×세로 인수 쌍으로 가능한 직사각형을 추리고, 빈칸에 도달 가능한 직사각형 주인이 하나뿐이면 그쪽으로 흡수합니다.', '사각형 규칙과 넓이·나침반 단서가 함께 있습니다.', '벽과 보드 크기에 맞지 않는 w×h 인수를 제거한 뒤, 남은 합법 직사각형들의 교집합을 연결합니다.', '단서 없는 새 직사각형 구역이 생길 수 있는 경우에는 유일 소유를 단정하지 마세요.']),
  add('nonBoxyBend', 'rules', 'nonBoxy', ['nonBoxy'], ['sealContradiction', 'areaRemainder', 'shapeFilter'],
    ['非方块：窄端必拐与禁 2 格孤腔', '任何区域都不能是矩形；因此封不出 2 格小口袋（1×2 必为矩形），3 格区必是 L 形，窄端受阻时必须向另侧拐弯。', '启用非方块规则；某区域上限为 3 或 4，或待定边一旦封闭就会切出 2 格或 2×2 口袋。', '直接封死会切出 2 格/2×2 矩形口袋的边改为连通；上限为 3 时锁定为 L3，上限为 4 时剔除 O4 与 I4 只留 L4/T4/S4。', '注意 1×3、1×4 和 2×2 都是矩形，不要误以为只有正方形或大块面才算矩形。'],
    ['Non-Boxy: forced bends & no 2-cell voids', 'No region may be a rectangle: 2-cell isolated pockets are impossible, size-3 regions must be L3, and straight tips must bend.', 'Non-Boxy is active; a bridge could isolate 2 cells, or a component has upper bound 3 or 4.', 'Join any bridge isolating a 2-cell (1×2) or 2×2 rectangular pocket; restrict size-3 to L3 and size-4 to {L4, T4, S4}.', '1×N straight bars are rectangles too—a straight region must extend and turn before closing.'],
    ['사각틀 금지: 꺾임 강제와 2칸 주머니 금지', '어떤 구역도 직사각형이 될 수 없으므로 2칸짜리 1×2 고립은 불가능하고, 3칸 구역은 L3, 4칸은 {L4, T4, S4}만 가능합니다.', '사각틀 금지 규칙에서 2칸 주머니를 가두는 다리 변이 있거나 상한이 3·4칸입니다.', '2칸 또는 2×2 직사각형 주머니가 생기는 경계는 연결하고, 직선 막대 끝이 막히면 반드시 꺾이도록 확장합니다.', '1×N 직선 막대도 직사각형이므로 막대 끝에서 꺾이지 않고 닫히면 위배됩니다.']),
  add('sizeSepNeighbor', 'rules', 'sizeSeparation', ['sizeSeparation'], ['brickySizeSep', 'reachEnvelope', 'ineqNoCycle'],
    ['差异化：邻值排除与双值禁 T', '共边区域面积不能相等；当全盘只允许两种面积时，内部顶点不可能出现三叉 T 形边界。', '启用差异化（同大不邻）规则；已知一区域邻近多个确定面积区，或全盘仅两种面积（如 {3,4}）。', '若仅允许 {2,3,4} 且某区已邻接 2 和 3，则必为 4；若全盘仅两种面积，3 条边交于内部顶点会迫使三区两两相邻从而必有两区面积相等，因此内部 T 形分界不可能。', '若仅知道某个数字在边界旁而未画分界线，先检查是否其实可以同区合并，不要误判成邻居。'],
    ['Size Separation: neighbor exclusion & 2-size lemma', 'Touching regions must have different areas; if only two sizes are allowed globally, interior 3-way T-junctions are impossible.', 'Size Separation is active, and a component borders known-size regions or only two sizes exist.', 'Exclude exact neighbor sizes from a region’s bounds; with only 2 global sizes, any 3-border T-junction forces two touching equal areas, so forbid degree-3 vertices.', 'Adjacent equal numbers are legal only if they merge into one region without a border.'],
    ['넓이 구분: 이웃 크기 배제와 2크기 T자 금지', '인접 구역끼리는 넓이가 달라야 하며, 허용된 넓이가 2종류뿐이면 내부 꼭짓점에 세 갈래 T자 경계가 생길 수 없습니다.', '넓이 구분 규칙에서 확정 넓이 구역과 맞닿아 있거나 전체 허용 크기가 두 가지뿐입니다.', '이웃한 확정 넓이를 후보에서 빼고, 두 크기만 허용될 때 T자 꼭짓점이 만들어지지 않도록 네 번째 변을 좁힙니다.', '서로 다른 구역일 때만 크기가 달라야 하므로 아직 경계가 없는 같은 숫자끼리는 합쳐질 수도 있습니다.']),
  add('ineqNoCycle', 'rules', 'inequality', ['inequality'], ['areaBudget', 'diffParityBounds', 'sizeSepNeighbor'],
    ['不等号禁环路与链式总和下界', '不等号严格传递，若合并两区会形成 A > … > A 环路则必为边界；沿箭头链 A > B > C 递增递推得出 ≥1、≥2、≥3 硬下界并与余面积对照。', '存在多枚不等号箭头，或某两块待合并区域之间已存在不等号路径。', '禁止任何能把某区连回其严格大于/小于祖先的合并；顺着长度 k 的箭头链标出 ≥1、≥2、…、≥k 并把总和拿去对照棋盘剩余格数。', '使用不等号下界时，注意链条中两个端头是否可能属于同一第三大区域，避免重复计算；“差异化/差值0”本身不构成严格大小箭头。'],
    ['Inequality: no cycles & summed chain minima', 'Strict inequalities are transitive: any merge creating a cycle A > … > A is forbidden, and chains impose cascading bounds (C ≥ 1 ⇒ B ≥ 2 ⇒ A ≥ 3) and summed minima.', 'Inequality arrows form chains or link two components considering a merge.', 'Mark a border between any components ordered by a transitive inequality path; chain lower bounds (1, 2, 3, …) along arrows and sum them against remaining board area.', 'Check whether two arrows point from or to the same shared region before summing bounds; Size Separation alone does not orient greater-than.'],
    ['부등호: 순환 금지와 연쇄 하한 합', '부등호는 추이적이므로 합쳤을 때 A > … > A 순환이 생기는 변은 반드시 경계선이며, 화살표 사슬(A > B > C)을 따라 1, 2, 3… 최소 넓이와 그 합을 도출합니다.', '부등호 기호가 여러 구역을 잇거나 두 후보 구역 사이에 크기 경로가 있습니다.', '추이적 크기 순서가 있는 두 구역은 합병할 수 없으며, 사슬의 연쇄 하한 1+2+3…을 남은 보드 칸 수와 비교합니다.', '같은 구역을 중복 합산하지 않도록 사슬의 양쪽 구역이 서로 다른 구역인지 확인하세요.']),
  add('diffParityBounds', 'rules', 'difference', ['difference'], ['ineqNoCycle', 'areaBudget', 'sizeSepNeighbor'],
    ['差值：保底上界与奇偶翻转', '差值 D 使大侧至少 D+1、差值 0 强制两侧面积完全相等；奇数 D 翻转奇偶性，偶数 D 保持奇偶性。', '存在差值标记 D；尤其当一侧被限制在小口袋或已确定面积为 a 时。', '立即要求至少一侧上限 ≥ D+1；若已知一侧面积为 a，另一侧只能是 a−D 或 a+D（而非区间内任意整数）；沿奇数/偶数差值链传播奇偶性以消灭矛盾分支。', '差值方向未知，不可把差值 D 当成已知谁大谁小；只有另一端 ≤ D 时才能确定大小方向。'],
    ['Difference: immediate bounds, 0-diff & parity', 'A difference D forces max(A,B) ≥ D+1 and narrows a known size a to {a−D, a+D}; odd D flips area parity while even D preserves it.', 'Difference markers link regions, especially with D=0, tight pockets, or a known-size neighbor.', 'Enforce D=0 exact equality, propagate odd/even area parity along chains, and when one side is bounded below D+1, force the other side to be the larger one.', 'Difference has no arrow direction—only eliminate a−D when it falls below 1 or out of bounds.'],
    ['넓이의 차이: 즉시 하한·0차 일치·홀짝 반전', '차이 D는 큰 쪽 최소 D+1을 요구하고 D=0은 두 넓이가 같음을 뜻하며, 홀수 D는 홀짝을 뒤집고 짝수 D는 유지합니다.', '차이 표식이 놓여 있고 한쪽 넓이 범위가 좁거나 D=0·홀짝 사슬이 있습니다.', '한쪽이 확정값 a면 다른 쪽을 {a−D, a+D}로 좁히고, D 사슬을 따라 면적 홀짝과 한쪽의 작은 공간 상한을 비교합니다.', '방향이 정해지지 않았으므로 작은 쪽이 큰 쪽보다 D만큼 작다고 단정하기 전 양쪽 범위를 모두 확인하세요.']),
  add('towerMid', 'rules', 'watchtower', ['watchtower'], ['towerExtreme', 'vertex', 'brickyThree'],
    ['望塔 2 与 3 点的局部筛选', '当望塔旁四格已有若干已知连通或隔离时，枚举顶点 4 条边的开关即可直接锁定唯一满足点数的走法。', '内部或边界望塔点数值为 2 或 3，且周围四条内边或对角已有部分确定状态。', '把 2 点看作“四格恰好分成 2 块”（允许 1+3，也允许同区斜对角绕行成 2 块）；把 3 点看作“四格分成 3 块，至多合并一对邻格”，排除会产生过多或过少区域数的边状态。', '2 点不一定必须是相邻 2+2 分法，一个大区在角上包住三格、另一格占一角同样合法！'],
    ['Watchtower 2 & 3 neighborhood splits', 'Enumerate consistent edge assignments around a 2 or 3 watchtower to force edges whose opposite choice breaks the region count.', 'A 2-dot or 3-dot watchtower has partial edges, known components, or merge conflicts around its vertex.', 'Keep only valid local edge patterns yielding exactly `count` distinct regions; any edge shared by all surviving patterns is forced.', 'A 2-dot tower does not require a 2+2 split—a 3+1 L-wrap around one corner also produces two regions.'],
    ['감시탑 2·3점의 국소 경우 거르기', '2점·3점 감시탑 주변 네 변의 가능한 조합 중 구역 수와 충돌 조건을 만족하는 것만 남겨 공통 변을 확정합니다.', '2점 또는 3점 감시탑 주위에 일부 경계·연결이나 이웃 구역 정보가 주어졌습니다.', '꼭짓점 주위 네 변의 상태 중 정확히 count개 구역이 되는 경우만 남겨 모두 일치하는 변을 경계 또는 연결로 확정합니다.', '2점 감시탑이 반드시 2+2로 나뉘는 것은 아니며 한 구역이 3칸을 감싸는 3+1 배치도 가능합니다.']),
  add('compassShare', 'advanced', 'compass', ['compass', 'boxy'], ['compassCount', 'boxyFactorOwner', 'reachEnvelope'],
    ['多罗盘同区相容性与共享象限陷阱', '两枚罗盘只有在扣除彼此及中间条带格数后计数完全自洽时才可同区；邻接互相冲突则直接画壁。', '棋盘上有多个罗盘，或罗盘与方块规则同时生效。', '检查同排/同列两罗盘的同向计数差是否能被中间条带格容纳（如左格写右 1、右格写右 2 绝不可能同区）；结合方块时，方向计数即切出的子矩形面积（下 9 为 1×9 或 3×3）。', '垂直方向的计数会在斜对角共享象限重复计算，切勿把两方向计数简单相加当作独立格数。'],
    ['Multi-compass compatibility & Boxy slices', 'Two compass clues can merge only if their directional counts remain consistent with each other and the strip between them.', 'Two compass clues consider merging, or Compass combines with Boxy rectangles.', 'For two clues in the same row/col, their count difference must match cells in the intervening strip plus the other clue; if incompatible, draw a wall. Under Boxy, counts equal sub-rectangle areas.', 'Remember diagonal cells count toward both perpendicular axes—do not reject a merge by summing them naively.'],
    ['다중 나침반 호환성과 사각형 직사각형 분할', '두 나침반 단서는 서로의 위치와 사이 띠 칸 수를 반영해도 방향 개수가 모순 없을 때만 같은 구역이 될 수 있습니다.', '두 나침반이 합쳐지려 하거나 나침반과 사각형 규칙이 함께 적용됩니다.', '같은 행/열의 두 나침반 개수 차가 사이 칸과 맞지 않으면 경계를 긋고, 사각형 규칙에서는 방향 수를 부분 직사각형 넓이로 해석합니다.', '대각 위치 칸은 가로와 세로에 동시에 세어지므로 두 방향 숫자를 단순 합산해 판단하지 마세요.']),
];

export const ORIGINAL_METADATA = {
  vertex: { group: 'basics', ruleGroup: 'loopy', rules: ['loopy'], related: ['parity', 'loopyCorner', 'brickyThree'] },
  parity: { group: 'basics', ruleGroup: 'loopy', rules: ['loopy'], related: ['loopyCorner', 'parityFence', 'diagonal'] },
  exit: { group: 'basics', ruleGroup: 'general', rules: ['areaNumber', 'range', 'rose'], related: ['areaBudget', 'areaFull', 'reachEnvelope'] },
  border: { group: 'advanced', ruleGroup: 'general', rules: ['rose', 'solitude', 'loopy'], related: ['diagonal', 'rosePlanarity', 'parity'] },
  diagonal: { group: 'advanced', ruleGroup: 'general', rules: ['rose', 'solitude'], related: ['border', 'brickyThree', 'parity'] },
} as const satisfies Record<OriginalTipId, { group: TipGroup; ruleGroup: RuleGroup; rules: readonly RuleKind[]; related: readonly AnyLessonId[] }>;

export const GROUPS: Record<Lang, Record<TipGroup, string>> = {
  zh: { basics: '基础技巧', rules: '规则专题', advanced: '进阶组合' },
  en: { basics: 'Foundations', rules: 'Rule-specific', advanced: 'Advanced combinations' },
  ko: { basics: '기초 추론', rules: '규칙별 요령', advanced: '심화 조합' },
};

export const RULE_GROUP_ORDER: readonly RuleGroup[] = [
  'general', 'loopy', 'bricky', 'palisade', 'rose', 'geminiDelta', 'shapeBank',
  'areaRange', 'mingle', 'mismatch', 'match', 'solitude', 'boxy', 'nonBoxy',
  'sizeSeparation', 'inequality', 'difference', 'watchtower', 'compass',
];

export const RULE_GROUPS: Record<Lang, Record<RuleGroup, string>> = {
  zh: {
    general: '通用基础',
    loopy: '环纹',
    bricky: '砖纹',
    palisade: '围栏',
    rose: '玫瑰窗',
    geminiDelta: '双生 / 异生',
    shapeBank: '形状池 / 拼块',
    areaRange: '面积 / 范围 / 精确',
    mingle: '混合',
    mismatch: '相异',
    match: '相同',
    solitude: '独居',
    boxy: '方块',
    nonBoxy: '非方块',
    sizeSeparation: '差异化',
    inequality: '不等号',
    difference: '差值',
    watchtower: '瞭望塔',
    compass: '罗盘',
  },
  en: {
    general: 'Cross-rule',
    loopy: 'Loopy',
    bricky: 'Bricky',
    palisade: 'Palisade',
    rose: 'Rose Window',
    geminiDelta: 'Gemini / Delta',
    shapeBank: 'Shape Bank / Polyomino',
    areaRange: 'Area / Range / Precision',
    mingle: 'Mingle',
    mismatch: 'Mismatch',
    match: 'Match',
    solitude: 'Solitude',
    boxy: 'Boxy',
    nonBoxy: 'Non-Boxy',
    sizeSeparation: 'Size Separation',
    inequality: 'Inequality',
    difference: 'Difference',
    watchtower: 'Watchtower',
    compass: 'Compass',
  },
  ko: {
    general: '공통 기초',
    loopy: '질긴 고리',
    bricky: '벽돌 무늬',
    palisade: '울타리',
    rose: '장미창',
    geminiDelta: '쌍둥이 / 닮지 않은 둘',
    shapeBank: '도형 창고 / 폴리오미노',
    areaRange: '넓이 / 범위 / 정밀',
    mingle: '어우러진 모양',
    mismatch: '불일치',
    match: '일치',
    solitude: '유일',
    boxy: '사각틀',
    nonBoxy: '사각틀 금지',
    sizeSeparation: '넓이 구분',
    inequality: '불평등',
    difference: '넓이의 차이',
    watchtower: '감시탑',
    compass: '나침반',
  },
};

export const TOOL_LABELS: Record<
  Lang,
  { all: string; relevant: string; allRules: string; related: string; next: string; previous: string; step: string; note: string; empty: string }
> = {
  zh: {
    all: '全部技巧',
    relevant: '适用本关',
    allRules: '全部规则',
    related: '相关技巧',
    next: '下一步 →',
    previous: '← 上一步',
    step: '步骤',
    note: '只在已证明前提时使用，不以“题目只有唯一解”为理由推理。',
    empty: '本关没有直接对应的专题；可切换“全部技巧”。',
  },
  en: {
    all: 'All tips',
    relevant: 'For this level',
    allRules: 'All rules',
    related: 'Related skills',
    next: 'Next step →',
    previous: '← Previous',
    step: 'Step',
    note: 'Use deductions only after proving their premises; never assume uniqueness as a shortcut.',
    empty: 'No directly matching techniques. Switch to All tips.',
  },
  ko: {
    all: '전체 요령',
    relevant: '현재 퍼즐에 맞게',
    allRules: '모든 규칙',
    related: '관련 요령',
    next: '다음 단계 →',
    previous: '← 이전 단계',
    step: '단계',
    note: '전제를 증명한 뒤 적용하고 유일해 보인다는 이유만으로 추론하지 마세요.',
    empty: '직접 연결되는 팁이 없습니다. 전체 요령을 확인하세요.',
  },
};

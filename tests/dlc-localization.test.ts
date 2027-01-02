import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DLC_RULE_KINDS, type DlcRuleKind } from '../src/engine/types.ts';
import { lang, M, setLang, type Lang } from '../src/web/i18n.ts';

type RangeKey = 'etchedRange' | 'pristineRange';
type Rules = Record<Exclude<DlcRuleKind, RangeKey>, [name: string, description: string, chip?: string]>;
const rules: Record<Lang, Rules> = {
  zh: {
    replicas: ['复制体', '带有相同符号的区域在形状与朝向上相符。不同复制体之间不相符。'],
    calipers: ['卡尺', '无论形状如何，显示区域的外围尺寸是偏高、偏宽还是宽高相等。'],
    anchor: ['锚点', '表示区域从上方、下方、左侧或右侧与玻璃边缘接触。'],
    balloon: ['热气球', '表示该区域无法触及玻璃边缘的方向。'],
    balance: ['平衡', '显示某区域是蚀刻玻璃更多、净面玻璃更多，还是两者达到完美平衡。'],
    sectioned: ['分区', '每个区域恰好由 3 个蚀刻玻璃或净面玻璃区块组成。', '分区 (3)'],
    submatch: ['子区匹配', '在每个区域内，蚀刻玻璃或净面玻璃的所有区块形状相同。'],
    areaAffinity: ['区域亲和力', '表示该区域内蚀刻或净面玻璃格的总数量。'],
    polyominoAffinity: ['拼块亲和力', '显示其所在区域中蚀刻部分或净面部分的形状。'],
    etchedPrecision: ['蚀刻精确值', '每个区域内的蚀刻玻璃格数量恰好为 3。', '蚀刻精确值 (3)'],
    meticulous: ['细致', '只有当区域内的蚀刻玻璃格也相符时，这些区域才视为相同形状。'],
    crossbridge: ['交叉桥', '桥的两对对角格各自连通，两条通路互不合并。桥旁的四条共边都是固定边界。'],
    etchedBoxy: ['蚀刻方块', '所有蚀刻区块均呈矩形。'],
    etchedNonBoxy: ['蚀刻非方块', '没有蚀刻区块呈矩形。'],
    pristineBoxy: ['净面方块', '所有净面区块均呈矩形。'],
    pristineNonBoxy: ['净面非方块', '没有净面区块呈矩形。'],
  },
  en: {
    replicas: ['Replicas', 'Regions with the same symbol match in shape and orientation. Different Replicas do not match.'],
    calipers: ['Calipers', 'Show whether the outer dimensions of a region are tall, wide, or equal, regardless of shape.'],
    anchor: ['Anchor', 'Indicates that a region touches the edge of the glass from the top, bottom, left, or right.'],
    balloon: ['Balloon', 'Indicates a direction where the region cannot touch the edge of the glass.'],
    balance: ['Balance', 'Shows whether a region has more etched glass, more pristine glass, or a perfect balance of both.'],
    sectioned: ['Sectioned', 'Each region is made of exactly 3 sections of etched or pristine glass.', 'Sectioned (3)'],
    submatch: ['Submatch', 'Within each region, all sections of etched or pristine glass have the same shape.'],
    areaAffinity: ['Area Affinity', 'Indicates the total number of etched or pristine cells in the region.'],
    polyominoAffinity: ['Polyomino Affinity', 'Depicts the shape of the etched or pristine part of its region.'],
    etchedPrecision: ['Etched Precision', 'The number of etched cells in each region is exactly 3.', 'Etched Precision (3)'],
    meticulous: ['Meticulous', 'Regions are only considered the same shape if their etched cells also match.'],
    crossbridge: ['Crossbridges', 'Each diagonal pair at a bridge is connected. The two routes cross without merging. The four shared sides around the bridge are fixed borders.'],
    etchedBoxy: ['Etched Boxy', 'All etched sections are rectangular.'],
    etchedNonBoxy: ['Etched Non-Boxy', 'No etched sections are rectangular.'],
    pristineBoxy: ['Pristine Boxy', 'All pristine sections are rectangular.'],
    pristineNonBoxy: ['Pristine Non-Boxy', 'No pristine sections are rectangular.'],
  },
  ko: {
    replicas: ['레플리카', '같은 글자는 한 구역에 있어도 됩니다. 따로 있다면 회전이나 반전 없이 평행 이동으로 겹쳐야 합니다. 다른 글자는 서로 다른 구역에 있고 평행 이동으로 겹칠 수 없습니다.', '레플리카 = 동형·동방향'],
    calipers: ['캘리퍼스', '구역의 최소 외접 직사각형이 세로로 긴지(tall), 가로로 긴지(wide), 정사각형인지(equal) 나타냅니다.', '캘리퍼스 = 가로·세로 비율'],
    anchor: ['닻', '닻이 가리키는 방향의 창 테두리(또는 구멍 가장자리)에 구역이 닿아야 합니다.', '닻 = 테두리에 닿기'],
    balloon: ['풍선', '풍선이 가리키는 방향의 창 테두리(또는 구멍 가장자리)에 구역이 닿아서는 안 됩니다.', '풍선 = 테두리 금지'],
    balance: ['균형', '어두운 부분이 크면 식각 칸이 더 많아야 합니다. 밝은 부분이 크면 민유리 칸이 더 많아야 합니다. 반달은 두 수가 같습니다.', '균형 = 재질 비교'],
    sectioned: ['구역 분할', '각 구역은 연결된 같은 재질의 조각 정확히 3개로 이루어져야 합니다.', '재질 조각 = 3'],
    submatch: ['동형 구역', '각 구역 안의 모든 같은 재질 연결 조각은 같은 모양이어야 합니다.', '재질 조각 같은 모양'],
    areaAffinity: ['재질 넓이', '지정된 재질(투명 흰색 / 식각 어두움) 칸의 총 개수와 같아야 합니다.', '재질 칸 수'],
    polyominoAffinity: ['재질 도형', '구역 안의 지정된 재질(투명 흰색 / 식각 어두움) 칸들의 전체 모양과 일치해야 합니다.'],
    etchedPrecision: ['식각 정밀 (할당)', '각 구역의 식각 유리 칸 수는 정확히 3개여야 합니다.', '식각 = 3'],
    meticulous: ['세심함', '식각 유리 칸 위치까지 일치해야 같은 모양으로 인정됩니다.', '식각까지 동일'],
    crossbridge: ['교차 다리', '다리의 두 대각선은 각각 마주 보는 칸을 연결합니다. 두 길은 합쳐지지 않으며 꼭짓점의 네 변은 고정 경계입니다.', '다리는 대각선끼리 연결'],
    etchedBoxy: ['식각 사각틀', '모든 연결된 식각 유리 조각은 꽉 찬 직사각형이어야 합니다.', '식각 조각 직사각형'],
    etchedNonBoxy: ['식각 사각틀 금지', '연결된 식각 유리 조각은 직사각형이 될 수 없습니다.', '식각 조각 직사각형 금지'],
    pristineBoxy: ['민유리 사각틀', '각 민유리 조각은 외접 직사각형을 빈틈없이 채워야 합니다.'],
    pristineNonBoxy: ['민유리 사각틀 금지', '각 민유리 조각은 직사각형이 될 수 없습니다.'],
  },
};

const bounds = [[2, 2], [0, undefined], [undefined, 3], [2, 4]] as const;
type Range = [name: string, ...cases: [chip: string, description: string][]];
const ranges: Record<Lang, Record<RangeKey, Range>> = {
  zh: {
    etchedRange: ['蚀刻范围',
      ['蚀刻精确值 (2)', '每个区域内的蚀刻玻璃格数量恰好为 2。'],
      ['蚀刻下限 (0)', '每个区域内的蚀刻玻璃格数量至少为 0。'],
      ['蚀刻上限 (3)', '每个区域内的蚀刻玻璃格数量至多为 3。'],
      ['蚀刻范围 (2-4)', '每个区域内的蚀刻玻璃格数量在 2 到 4 之间。'],
    ],
    pristineRange: ['净面范围',
      ['净面精确度 (2)', '每个区域内的净面玻璃格数量恰好为 2。'],
      ['净面下限 (0)', '每个区域内的净面玻璃格数量至少为 0。'],
      ['净面上限 (3)', '每个区域内的净面玻璃格数量至多为 3。'],
      ['净面范围 (2-4)', '每个区域内的净面玻璃格数量在 2 到 4 之间。'],
    ],
  },
  en: {
    etchedRange: ['Etched Range',
      ['Etched Precision (2)', 'The number of etched cells in each region is exactly 2.'],
      ['Etched Minimum (0)', 'The number of etched cells in each region is at least 0.'],
      ['Etched Maximum (3)', 'The number of etched cells in each region is at most 3.'],
      ['Etched Range (2-4)', 'The number of etched cells in each region is between 2 and 4.'],
    ],
    pristineRange: ['Pristine Range',
      ['Pristine Precision (2)', 'The number of pristine cells in each region is exactly 2.'],
      ['Pristine Minimum (0)', 'The number of pristine cells in each region is at least 0.'],
      ['Pristine Maximum (3)', 'The number of pristine cells in each region is at most 3.'],
      ['Pristine Range (2-4)', 'The number of pristine cells in each region is between 2 and 4.'],
    ],
  },
  ko: {
    etchedRange: ['식각 범위',
      ['식각 정밀 (2)', '각 구역의 식각 칸 수는 정확히 2개여야 합니다.'],
      ['식각 최소 (0)', '각 구역의 식각 칸 수는 최소 0개여야 합니다.'],
      ['식각 최대 (3)', '각 구역의 식각 칸 수는 최대 3개여야 합니다.'],
      ['식각 범위 (2-4)', '각 구역의 식각 칸 수는 2개 이상 4개 이하여야 합니다.'],
    ],
    pristineRange: ['민유리 범위',
      ['민유리 정밀 (2)', '각 구역의 민유리 칸 수는 정확히 2개여야 합니다.'],
      ['민유리 최소 (0)', '각 구역의 민유리 칸 수는 최소 0개여야 합니다.'],
      ['민유리 최대 (3)', '각 구역의 민유리 칸 수는 최대 3개여야 합니다.'],
      ['민유리 범위 (2-4)', '각 구역의 민유리 칸 수는 2개 이상 4개 이하여야 합니다.'],
    ],
  },
};

for (const locale of ['zh', 'en', 'ko'] as const) {
  test(locale + ' DLC names, descriptions and chips match the reference text', (t) => {
    const previous = lang;
    t.after(() => setLang(previous));
    setLang(locale);
    for (const key of DLC_RULE_KINDS) {
      if (key === 'etchedRange' || key === 'pristineRange') {
        const [name, ...cases] = ranges[locale][key];
        assert.equal(M.rule[key], name);
        assert.equal(cases.length, bounds.length);
        bounds.forEach(([lo, hi], i) => {
          assert.deepEqual([M.chip[key](lo, hi), M.desc[key](lo, hi)], cases[i], key);
        });
      } else {
        const [name, description, chip = name] = rules[locale][key];
        const content = M.desc[key];
        const label = M.chip[key];
        assert.equal(M.rule[key], name, key);
        assert.equal(typeof content === 'function' ? content(3) : content, description, key);
        assert.equal(typeof label === 'function' ? label(3) : label, chip, key);
      }
    }
  });
}

test('DLC tips, chapters and walkthroughs use current terminology', () => {
  for (const path of ['web/zh.ts', 'web/main.ts', 'web/tipCatalog.ts', 'engine/walkthrough.ts']) {
    const source = readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /素面|复刻|铁锚|一丝不苟|天平|(?<!热)气球/, path);
    if (path === 'web/tipCatalog.ts') assert.doesNotMatch(source, /\bplain (glass|cell|pane|neighbor|section)/i);
  }
});

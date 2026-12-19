import { buildItems, type StageDelta } from "../types.js";
import { E28S57_META } from "./meta.js";

const MINERAL_ROAD: ReadonlyArray<readonly [number, number]> = [
  [22, 34],
  [21, 35],
  [20, 36],
  [19, 37],
  [18, 38],
  [17, 39],
  [16, 40],
  [15, 41],
  [14, 42],
  [13, 43],
  [12, 44],
  [11, 44],
  [10, 44],
  [9, 44],
  [8, 44],
  [7, 44],
  [6, 44],
  [5, 44],
  [4, 43],
];

/** E28S57 RCL6 增量：退役内部双箱、2 座中枢旧 Extension 与东门旧墙 (37,37)，补齐 40 Extension、Terminal、中央/控制器双 Link、氧气提取器与矿箱、3 座 Lab 反应起手阵及核心/东门 Rampart。 */
export const E28S57_RCL6: StageDelta = {
  rcl: 6,
  retire: [
    ...buildItems("container", [E28S57_META.hub, E28S57_META.northBox!]),
    ...buildItems("extension", [
      [28, 33],
      [29, 32],
    ]),
    ...buildItems("constructedWall", [[37, 37]]),
  ],
  add: [
    // 先补 12 座紧贴现成道路的 Extension（补齐 40 座上限，同时置换 2 座旧中枢 Extension）。
    ...buildItems("extension", [
      [31, 30],
      [32, 31],
      [28, 29],
      [30, 29],
      [33, 32],
      [33, 33],
      [33, 36],
      [32, 37],
      [27, 28],
      [29, 28],
      [34, 35],
      [31, 38],
    ]),
    ...buildItems("terminal", [[28, 33]]),
    ...buildItems("link", [E28S57_META.centerLink!, E28S57_META.controllerLink!]),
    ...buildItems("extractor", [E28S57_META.mineral!.mineral]),
    ...buildItems("container", [E28S57_META.mineral!.box]),
    ...buildItems("road", [[24, 37], [25, 36], ...MINERAL_ROAD]),
    ...buildItems("lab", [...E28S57_META.labs!]),
    ...buildItems("rampart", [
      [29, 33],
      [28, 33],
      [29, 32],
      [28, 32],
      [37, 37],
    ]),
  ],
};

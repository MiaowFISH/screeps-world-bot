import { buildItems, type StageDelta } from "../types.js";
import { E28S55_META } from "./meta.js";

/** E28S55 RCL6 增量：退役中央旧箱（Storage 接管）、建 Terminal、氢气提取器与矿箱、前 3 座 Lab、第 3 座 Link、第 31 至第 40 座 Extension 与第三批 8 格 Rampart。 */
export const E28S55_RCL6: StageDelta = {
  rcl: 6,
  retire: [...buildItems("container", [E28S55_META.hub])],
  add: [
    ...buildItems("terminal", [[34, 21]]),
    ...buildItems("extractor", [E28S55_META.mineral!.mineral]),
    ...buildItems("container", [E28S55_META.mineral!.box]),
    ...buildItems("road", [E28S55_META.mineral!.box]),
    ...buildItems("lab", E28S55_META.labs!.slice(0, 3)),
    ...buildItems("link", [[33, 46]]),
    ...buildItems("extension", [
      [28, 22],
      [29, 23],
      [32, 24],
      [31, 14],
      [33, 14],
      [27, 18],
      [37, 18],
      [27, 20],
      [31, 24],
      [30, 13],
    ]),
    // 第三批 Rampart（8 格）：保护 Terminal 与核心过渡格。
    ...buildItems("rampart", [
      [34, 21],
      [35, 20],
      [35, 21],
      [35, 18],
      [30, 18],
      [30, 20],
      [32, 17],
      [32, 21],
    ]),
  ],
};

import { buildItems, type StageDelta } from "../types.js";
import { E28S55_META } from "./meta.js";

/** E28S55 RCL7 增量：第二座 Spawn、Factory、第三座防御塔、第 4 至第 6 座 Lab、第 4 座 Link、第 41 至第 50 座 Extension 与第四批 10 格 Rampart（闭合 6×6 核心装甲块）。 */
export const E28S55_RCL7: StageDelta = {
  rcl: 7,
  add: [
    ...buildItems("spawn", [[32, 21]]),
    ...buildItems("factory", [[35, 20]]),
    ...buildItems("tower", [[32, 20]]),
    ...buildItems("lab", E28S55_META.labs!.slice(3, 6)),
    ...buildItems("link", [[6, 4]]),
    ...buildItems("extension", [
      [34, 13],
      [26, 17],
      [38, 17],
      [26, 21],
      [30, 25],
      [28, 14],
      [36, 14],
      [27, 15],
      [37, 15],
      [27, 23],
    ]),
    // 第四批 Rampart（10 格）：补齐 6×6 核心装甲块全部 36 格。
    ...buildItems("rampart", [
      [30, 17],
      [34, 17],
      [35, 17],
      [30, 21],
      [30, 22],
      [31, 22],
      [32, 22],
      [33, 22],
      [34, 22],
      [35, 22],
    ]),
  ],
};

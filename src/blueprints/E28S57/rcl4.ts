import { buildItems, type StageDelta } from "../types.js";
import { E28S57_META } from "./meta.js";

/** E28S57 RCL4 增量：退役 3 座旧 Extension 与 4 格旧路，补齐 20 Extension、Storage、北箱与中枢路网。 */
export const E28S57_RCL4: StageDelta = {
  rcl: 4,
  retire: [
    ...buildItems("extension", [
      [28, 29],
      [29, 30],
      [30, 31],
    ]),
    ...buildItems("road", [
      [30, 35],
      [31, 34],
      [29, 33],
      [27, 31],
    ]),
  ],
  add: [
    ...buildItems("extension", [
      [27, 31],
      [31, 34],
      [30, 35],
      [32, 35],
      [31, 35],
      [31, 36],
      [25, 32],
      [26, 33],
      [27, 34],
      [28, 35],
      [29, 36],
      [32, 33],
      [33, 34],
    ]),
    ...buildItems("storage", [E28S57_META.storage]),
    ...buildItems("container", [E28S57_META.northBox!]),
    ...buildItems("road", [
      [32, 32],
      [25, 31],
      [26, 32],
      [27, 33],
      [28, 34],
      [29, 35],
      [32, 36],
      [31, 37],
    ]),
  ],
};

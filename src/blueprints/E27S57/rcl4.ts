import { buildItems, type StageDelta } from "../types.js";
import { E27S57_META } from "./meta.js";

/** E27S57 RCL4 增量：第 11 至第 20 座 Extension、Storage 与东入口通道。 */
export const E27S57_RCL4: StageDelta = {
  rcl: 4,
  add: [
    ...buildItems("extension", [
      [24, 20],
      [23, 21],
      [25, 21],
      [23, 25],
      [24, 22],
      [24, 24],
      [24, 21],
      [24, 25],
      [21, 21],
      [21, 25],
    ]),
    ...buildItems("storage", [E27S57_META.storage]),
    ...buildItems("road", [
      [48, 7],
      [47, 7],
      [46, 7],
      [45, 7],
      [44, 7],
      [43, 7],
      [42, 7],
      [41, 7],
      [40, 7],
      [39, 7],
      [38, 7],
      [37, 8],
      [36, 9],
      [35, 10],
      [34, 11],
      [33, 12],
      [32, 13],
      [31, 14],
      [30, 15],
      [29, 16],
      [28, 17],
      [27, 18],
      [26, 19],
    ]),
  ],
};

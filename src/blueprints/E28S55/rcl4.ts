import { buildItems, type StageDelta } from "../types.js";
import { E28S55_META } from "./meta.js";

/** E28S55 RCL4 增量：Storage、第 11 至第 20 座 Extension、堡垒外圈路网与首批 10 格核心 Rampart。 */
export const E28S55_RCL4: StageDelta = {
  rcl: 4,
  add: [
    ...buildItems("storage", [E28S55_META.storage]),
    ...buildItems("extension", [
      [29, 21],
      [30, 22],
      [28, 19],
      [36, 19],
      [32, 23],
      [29, 16],
      [35, 16],
      [29, 22],
      [30, 15],
      [34, 15],
    ]),
    ...buildItems("road", [
      [31, 13],
      [32, 13],
      [33, 13],
      [37, 13],
      [38, 14],
      [38, 15],
      [38, 18],
      [38, 19],
      [37, 20],
      [38, 21],
      [38, 22],
      [38, 23],
      [36, 25],
      [32, 25],
      [31, 25],
      [28, 25],
      [27, 25],
      [26, 20],
      [26, 19],
      [26, 18],
      [26, 15],
    ]),
    // 第一批 Rampart（10 格）：优先保护 Storage、Spawn #1、Tower #1 与最核心环格。
    ...buildItems("rampart", [
      [32, 19],
      [34, 19],
      [32, 18],
      [31, 19],
      [32, 20],
      [33, 19],
      [31, 18],
      [33, 18],
      [31, 20],
      [33, 20],
    ]),
  ],
};

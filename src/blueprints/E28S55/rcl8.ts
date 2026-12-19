import { buildItems, type StageDelta } from "../types.js";
import { E28S55_META } from "./meta.js";

/** E28S55 RCL8 增量：第三座 Spawn、第 4 至第 6 座防御塔、补齐 10 座 Lab、第 5/6 座 Link、第 51 至第 60 座 Extension、Observer/PowerSpawn/Nuker 与最后 2 格 Rampart（总计 38 格）。 */
export const E28S55_RCL8: StageDelta = {
  rcl: 8,
  add: [
    ...buildItems("spawn", [[30, 19]]),
    ...buildItems("tower", [
      [34, 17],
      [30, 17],
      [30, 21],
    ]),
    ...buildItems("lab", E28S55_META.labs!.slice(6, 10)),
    ...buildItems("link", [
      [38, 20],
      [33, 25],
    ]),
    ...buildItems("extension", [
      [28, 24],
      [29, 13],
      [35, 13],
      [26, 16],
      [38, 16],
      [26, 22],
      [29, 25],
      [27, 14],
      [37, 14],
      [27, 24],
    ]),
    ...buildItems("observer", [[32, 15]]),
    ...buildItems("powerSpawn", [[32, 17]]),
    ...buildItems("nuker", [[32, 14]]),
    // 第五批 Rampart（2 格）：覆盖 Nuker 与 Observer，与定稿 E28S55.json 的 38 格完全一致。
    ...buildItems("rampart", [
      [32, 14],
      [32, 15],
    ]),
  ],
};

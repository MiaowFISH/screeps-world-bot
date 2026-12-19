import { buildItems, type StageDelta } from "../types.js";
import { E28S55_META } from "./meta.js";

/** E28S55 RCL5 增量：退役控制器箱换装中央/控制器双 Link、第二座防御塔、第 21 至第 30 座 Extension 与第二批 8 格核心 Rampart。 */
export const E28S55_RCL5: StageDelta = {
  rcl: 5,
  retire: [...buildItems("container", [E28S55_META.controllerBox])],
  add: [
    ...buildItems("tower", [[31, 19]]),
    ...buildItems("link", [E28S55_META.centerLink!, E28S55_META.controllerLink!]),
    ...buildItems("extension", [
      [28, 17],
      [36, 17],
      [28, 21],
      [30, 23],
      [29, 15],
      [35, 15],
      [28, 16],
      [36, 16],
      [27, 19],
      [37, 19],
    ]),
    // 第二批 Rampart（8 格）：扩大核心中轴保护圈。
    ...buildItems("rampart", [
      [34, 18],
      [34, 20],
      [35, 19],
      [33, 17],
      [33, 21],
      [31, 17],
      [31, 21],
      [30, 19],
    ]),
  ],
};

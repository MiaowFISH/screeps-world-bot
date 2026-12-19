import { buildItems, type StageDelta } from "../types.js";
import { E28S55_CAT_ART_WALLS, E28S55_META } from "./meta.js";

/** E28S55 RCL2 增量：前 5 座内圈 Extension、控制器箱、控制器支路、核心环路与猫猫补全装饰墙。 */
export const E28S55_RCL2: StageDelta = {
  rcl: 2,
  add: [
    ...buildItems("extension", [
      [31, 16],
      [33, 16],
      [29, 18],
      [35, 18],
      [29, 20],
    ]),
    ...buildItems("container", [E28S55_META.controllerBox]),
    ...buildItems("road", [
      // 核心环路与控制器支路 (33,18) -> (42,7)
      [33, 15],
      [34, 14],
      [35, 14],
      [36, 13],
      [37, 12],
      [38, 11],
      [39, 10],
      [40, 9],
      [41, 8],
      [42, 7],
      [31, 18],
      [31, 17],
      [30, 18],
      [29, 19],
      [30, 20],
      [31, 20],
      [31, 21],
      [33, 20],
    ]),
    ...buildItems("constructedWall", E28S55_CAT_ART_WALLS),
  ],
};

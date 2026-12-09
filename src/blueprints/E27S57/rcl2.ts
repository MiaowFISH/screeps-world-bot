import { buildItems, type StageDelta } from "../types.js";
import { E27S57_META } from "./meta.js";

/** E27S57 RCL2 增量：前 5 座 Extension、控制器箱、生产区路网与控制器通道。 */
export const E27S57_RCL2: StageDelta = {
  rcl: 2,
  add: [
    ...buildItems("extension", [
      [26, 22],
      [26, 24],
      [27, 23],
      [26, 23],
      [25, 25],
    ]),
    ...buildItems("container", [E27S57_META.controllerBox]),
    ...buildItems("road", [
      [25, 22],
      [25, 24],
      [23, 24],
      [22, 25],
      [21, 24],
      [23, 26],
      [22, 21],
      [23, 20],
      [21, 22],
      [23, 22],
      [23, 23],
      [25, 23],
      [25, 26],
      [24, 27],
      [23, 28],
      [22, 29],
      [21, 30],
      [20, 31],
      [19, 32],
      E27S57_META.controllerUnload,
      E27S57_META.controllerBox,
      [16, 35],
      [15, 36],
    ]),
  ],
};

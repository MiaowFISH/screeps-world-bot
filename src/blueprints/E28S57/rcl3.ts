import { buildItems, type StageDelta } from "../types.js";
import { E28S57_META } from "./meta.js";

/** E28S57 RCL3 增量：新增 5 Extension、北侧 5 格斜路、两座矿箱。 */
export const E28S57_RCL3: StageDelta = {
  rcl: 3,
  add: [
    ...buildItems("extension", [
      [28, 29],
      [29, 30],
      [30, 31],
      [29, 34],
      [30, 33],
    ]),
    ...buildItems("road", [
      [27, 27],
      [28, 28],
      [29, 29],
      [30, 30],
      [31, 31],
    ]),
    ...buildItems("container", [E28S57_META.mines["mine-east"].box, E28S57_META.mines["mine-west"].box]),
  ],
};

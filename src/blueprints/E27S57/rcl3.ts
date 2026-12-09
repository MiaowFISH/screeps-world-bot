import { buildItems, type StageDelta } from "../types.js";

/** E27S57 RCL3 增量：第一座防御塔与第 6 至第 10 座 Extension。 */
export const E27S57_RCL3: StageDelta = {
  rcl: 3,
  add: [
    ...buildItems("tower", [[23, 27]]),
    ...buildItems("extension", [
      [24, 26],
      [22, 24],
      [22, 23],
      [21, 23],
      [22, 22],
    ]),
  ],
};

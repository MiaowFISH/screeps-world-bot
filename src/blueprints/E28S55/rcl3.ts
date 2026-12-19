import { buildItems, type StageDelta } from "../types.js";

/** E28S55 RCL3 增量：首座防御塔、第 6 至第 10 座 Extension 与堡垒内圈路网。 */
export const E28S55_RCL3: StageDelta = {
  rcl: 3,
  add: [
    ...buildItems("tower", [[32, 18]]),
    ...buildItems("extension", [
      [31, 22],
      [30, 16],
      [34, 16],
      [29, 17],
      [35, 17],
    ]),
    ...buildItems("road", [
      [36, 15],
      [37, 16],
      [37, 17],
      [36, 18],
      [36, 20],
      [35, 21],
      [34, 22],
      [35, 22],
      [36, 23],
      [37, 24],
      [31, 23],
      [30, 24],
      [29, 24],
      [28, 23],
      [27, 22],
      [27, 21],
      [28, 20],
      [28, 18],
      [27, 17],
      [27, 16],
      [28, 15],
    ]),
  ],
};

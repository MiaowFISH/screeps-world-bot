import { buildItems, type StageDelta } from "../types.js";
import { E27S57_META } from "./meta.js";

export const E27S57_RCL5: StageDelta = {
  rcl: 5,
  add: [
    ...buildItems("road", [
      [23, 29],
      [24, 30],
      [25, 31],
    ]),
    ...buildItems("tower", [[23, 19]]),
    ...buildItems("extension", [
      [24, 28],
      [25, 29],
      [26, 30],
      [24, 29],
      [25, 30],
      [23, 30],
      [24, 31],
      [22, 30],
      [23, 31],
      [24, 32],
    ]),
    ...buildItems("rampart", [[23, 19], E27S57_META.spawn, [23, 27]]),
  ],
};

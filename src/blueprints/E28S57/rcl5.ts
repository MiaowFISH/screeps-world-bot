import { buildItems, type StageDelta } from "../types.js";

const WEST_GATE: readonly [number, number] = [18, 24];
const WEST_CORRIDOR = Array.from({ length: 17 }, (_, i): [number, number] => [17 - i, 23 - i]);

/** E28S57 RCL5 增量：退役 3 格旧路与旧塔，补齐围内路网、西门通道、10 座新 Extension、双塔与 6 座 Rampart。 */
export const E28S57_RCL5: StageDelta = {
  rcl: 5,
  retire: [
    ...buildItems("road", [
      [30, 37],
      [35, 39],
      [30, 40],
    ]),
    ...buildItems("tower", [[25, 22]]),
  ],
  add: [
    ...buildItems("road", [
      [24, 32],
      [23, 33],
      [24, 34],
      [25, 35],
      [26, 34],
      [26, 36],
      [27, 37],
      [28, 36],
      [28, 38],
      [29, 39],
      [24, 30],
      [23, 29],
      [22, 28],
      [21, 27],
      [20, 26],
      [19, 25],
      ...WEST_CORRIDOR,
    ]),
    ...buildItems("extension", [
      [25, 33],
      [24, 33],
      [25, 34],
      [27, 35],
      [26, 35],
      [27, 36],
      [28, 37],
      [29, 37],
      [29, 38],
      [30, 37],
    ]),
    ...buildItems("tower", [
      [25, 21],
      [29, 30],
    ]),
    ...buildItems("rampart", [
      [25, 21],
      [29, 30],
      [27, 32],
      [26, 24],
      [26, 17],
    ]),
    ...buildItems("road", [WEST_GATE], { waitUntilClear: true }),
    ...buildItems("rampart", [WEST_GATE], { afterRoad: true }),
  ],
};

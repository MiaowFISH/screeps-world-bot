import type { RoomBlueprint } from "../types.js";
import { E27S57_META } from "./meta.js";
import { E27S57_RCL1 } from "./rcl1.js";
import { E27S57_RCL2 } from "./rcl2.js";
import { E27S57_RCL3 } from "./rcl3.js";
import { E27S57_RCL4 } from "./rcl4.js";

export const E27S57_BLUEPRINT: RoomBlueprint = {
  ...E27S57_META,
  stages: [E27S57_RCL1, E27S57_RCL2, E27S57_RCL3, E27S57_RCL4],
};

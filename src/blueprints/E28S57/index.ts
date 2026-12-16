import type { RoomBlueprint } from "../types.js";
import { E28S57_META } from "./meta.js";
import { E28S57_RCL2 } from "./rcl2.js";
import { E28S57_RCL3 } from "./rcl3.js";
import { E28S57_RCL4 } from "./rcl4.js";
import { E28S57_RCL5 } from "./rcl5.js";
import { E28S57_RCL6 } from "./rcl6.js";

export const E28S57_BLUEPRINT: RoomBlueprint = {
  ...E28S57_META,
  stages: [E28S57_RCL2, E28S57_RCL3, E28S57_RCL4, E28S57_RCL5, E28S57_RCL6],
};

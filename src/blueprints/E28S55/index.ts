import type { RoomBlueprint } from "../types.js";
import { E28S55_META } from "./meta.js";
import { E28S55_RCL1 } from "./rcl1.js";
import { E28S55_RCL2 } from "./rcl2.js";
import { E28S55_RCL3 } from "./rcl3.js";
import { E28S55_RCL4 } from "./rcl4.js";
import { E28S55_RCL5 } from "./rcl5.js";
import { E28S55_RCL6 } from "./rcl6.js";
import { E28S55_RCL7 } from "./rcl7.js";
import { E28S55_RCL8 } from "./rcl8.js";

export const E28S55_BLUEPRINT: RoomBlueprint = {
  ...E28S55_META,
  stages: [E28S55_RCL1, E28S55_RCL2, E28S55_RCL3, E28S55_RCL4, E28S55_RCL5, E28S55_RCL6, E28S55_RCL7, E28S55_RCL8],
};

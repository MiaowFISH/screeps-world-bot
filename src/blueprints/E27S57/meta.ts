import type { RoomBlueprint } from "../types.js";

export const E27S57_META: Omit<RoomBlueprint, "stages"> = {
  room: "E27S57",
  spawn: { x: 24, y: 23 },
  hub: { x: 25, y: 19 },
  storage: { x: 22, y: 26 },
  controllerBox: { x: 17, y: 34 },
  controllerLoad: { x: 25, y: 20 },
  controllerUnload: { x: 18, y: 33 },
  carrierWait: { x: 26, y: 19 },
  separateHubCarrier: true,
  mineCarrierCarry: 14,
  upgradeStands: {
    "upgrade-west": { x: 16, y: 34 },
    "upgrade-east": { x: 17, y: 35 },
  },
  mines: {
    "mine-west": {
      source: { x: 8, y: 21 },
      box: { x: 7, y: 20 },
      load: { x: 8, y: 19 },
      unload: { x: 24, y: 19 },
    },
    "mine-east": {
      source: { x: 40, y: 26 },
      box: { x: 39, y: 25 },
      load: { x: 38, y: 24 },
      unload: { x: 25, y: 20 },
    },
  },
};

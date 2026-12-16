import type { RoomBlueprint } from "../types.js";

export const E28S57_META: Omit<RoomBlueprint, "stages"> = {
  room: "E28S57",
  spawn: { x: 27, y: 32 },
  hub: { x: 31, y: 32 },
  storage: { x: 29, y: 33 },
  controllerBox: { x: 25, y: 14 },
  controllerLoad: { x: 31, y: 31 },
  controllerUnload: { x: 26, y: 15 },
  carrierWait: { x: 33, y: 33 },
  builderWait: { x: 32, y: 31 },
  hubWait: { x: 28, y: 32 },
  towerLoad: { x: 32, y: 32 },
  towerUnload: { x: 25, y: 22 },
  controllerTower: { x: 25, y: 21 },
  mineTower: { x: 29, y: 30 },
  separateHubCarrier: false,
  mineCarrierCarry: 12,
  northBox: { x: 30, y: 31 },
  northLoad: { x: 30, y: 30 },
  centerLink: { x: 29, y: 32 },
  controllerLink: { x: 24, y: 14 },
  mineral: {
    mineral: { x: 2, y: 41 },
    box: { x: 3, y: 42 },
    load: { x: 4, y: 43 },
  },
  labs: [
    { x: 24, y: 36 },
    { x: 25, y: 37 },
    { x: 24, y: 35 },
  ],
  upgradeStands: {
    "upgrade-west": { x: 24, y: 13 },
    "upgrade-east": { x: 25, y: 13 },
  },
  mines: {
    "mine-east": {
      source: { x: 34, y: 39 },
      box: { x: 35, y: 38 },
      load: { x: 35, y: 37 },
      unload: { x: 31, y: 33 },
      storageDock: { x: 30, y: 32 },
    },
    "mine-west": {
      source: { x: 31, y: 40 },
      box: { x: 30, y: 39 },
      load: { x: 30, y: 38 },
      unload: { x: 31, y: 33 },
      storageDock: { x: 28, y: 34 },
    },
  },
};

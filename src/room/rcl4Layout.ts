import type { Coord } from "./build.js";

export const RCL4_ROOM = "E28S57";
export const RCL4_STORAGE = { x: 29, y: 33 };
export const RCL4_OLD_STORAGE = { x: 25, y: 32 };
export const RCL4_NORTH_BOX = { x: 30, y: 31 };
export const RCL4_NORTH_LOAD = { x: 30, y: 30 };
export const RCL4_STORAGE_DOCKS = {
  "mine-west": { x: 28, y: 34 },
  "mine-east": { x: 30, y: 32 },
};
export const RCL4_CARRIER_WAIT = { x: 33, y: 33 };

// E28S57-RAW 的建筑坐标。道路另保留三格已铺的北侧斜路。
export const RCL4_EXTENSIONS: readonly Coord[] = [
  { x: 29, y: 32 },
  { x: 28, y: 31 },
  { x: 27, y: 30 },
  { x: 26, y: 31 },
  { x: 28, y: 33 },
  { x: 29, y: 34 },
  { x: 30, y: 33 },
  { x: 27, y: 31 },
  { x: 31, y: 34 },
  { x: 30, y: 35 },
  { x: 32, y: 35 },
  { x: 31, y: 35 },
  { x: 31, y: 36 },
  RCL4_OLD_STORAGE,
  { x: 26, y: 33 },
  { x: 27, y: 34 },
  { x: 28, y: 35 },
  { x: 29, y: 36 },
  { x: 32, y: 33 },
  { x: 33, y: 34 },
];

export const RCL4_ROADS: readonly Coord[] = [
  { x: 30, y: 39 },
  { x: 35, y: 38 },
  { x: 30, y: 38 },
  { x: 30, y: 37 },
  { x: 35, y: 37 },
  { x: 30, y: 36 },
  { x: 34, y: 36 },
  { x: 35, y: 39 },
  { x: 30, y: 40 },
  { x: 33, y: 35 },
  { x: 32, y: 34 },
  { x: 30, y: 34 },
  { x: 25, y: 11 },
  { x: 26, y: 12 },
  { x: 26, y: 13 },
  { x: 26, y: 14 },
  { x: 26, y: 15 },
  { x: 26, y: 16 },
  { x: 26, y: 17 },
  { x: 26, y: 18 },
  { x: 26, y: 19 },
  { x: 26, y: 20 },
  { x: 26, y: 21 },
  { x: 26, y: 22 },
  { x: 26, y: 23 },
  { x: 26, y: 24 },
  { x: 28, y: 32 },
  { x: 26, y: 30 },
  { x: 26, y: 29 },
  { x: 26, y: 28 },
  { x: 26, y: 27 },
  { x: 26, y: 26 },
  { x: 26, y: 25 },
  { x: 31, y: 33 },
  { x: 30, y: 32 },
  { x: 29, y: 31 },
  { x: 28, y: 30 },
  { x: 27, y: 29 },
  { x: 30, y: 30 },
  { x: 32, y: 32 },
  { x: 25, y: 31 },
  { x: 26, y: 32 },
  { x: 27, y: 33 },
  { x: 28, y: 34 },
  { x: 29, y: 35 },
  { x: 31, y: 31 },
  { x: 32, y: 36 },
  { x: 31, y: 37 },
  { x: 27, y: 27 },
  { x: 28, y: 28 },
  { x: 29, y: 29 },
];

export const RCL4_ROAD_KEYS: ReadonlySet<string> = new Set(RCL4_ROADS.map(({ x, y }) => `${x},${y}`));

import type { Coord } from "./build.js";
import { RCL4_EXTENSIONS, RCL4_ROADS } from "./rcl4Layout.js";

export const RCL5_EXTENSIONS: readonly Coord[] = [
  ...RCL4_EXTENSIONS,
  { x: 25, y: 33 },
  { x: 24, y: 33 },
  { x: 25, y: 34 },
  { x: 27, y: 35 },
  { x: 26, y: 35 },
  { x: 27, y: 36 },
  { x: 28, y: 37 },
  { x: 29, y: 37 },
  { x: 29, y: 38 },
  { x: 30, y: 37 },
];

export const RCL5_WEST_GATE = { x: 18, y: 24 };
export const RCL5_SOUTH_TOWER = { x: 29, y: 30 };
export const RCL5_TOWERS: readonly Coord[] = [{ x: 25, y: 21 }, RCL5_SOUTH_TOWER];
export const RCL5_RETIRED_TOWER = { x: 25, y: 22 };
export const RCL5_RAMPARTS: readonly Coord[] = [...RCL5_TOWERS, { x: 27, y: 32 }, { x: 26, y: 24 }, { x: 26, y: 17 }, RCL5_WEST_GATE];

export const layoutTileKey = ({ x, y }: Coord): string => `${x},${y}`;
const retiredRoads = new Set(["30,37", "35,39", "30,40"]);
export const RCL5_ROADS: readonly Coord[] = [
  ...RCL4_ROADS.filter((point) => !retiredRoads.has(layoutTileKey(point))),
  { x: 24, y: 32 },
  { x: 23, y: 33 },
  { x: 24, y: 34 },
  { x: 25, y: 35 },
  { x: 26, y: 34 },
  { x: 26, y: 36 },
  { x: 27, y: 37 },
  { x: 28, y: 36 },
  { x: 28, y: 38 },
  { x: 29, y: 39 },
  { x: 24, y: 30 },
  { x: 23, y: 29 },
  { x: 22, y: 28 },
  { x: 21, y: 27 },
  { x: 20, y: 26 },
  { x: 19, y: 25 },
  ...Array.from({ length: 17 }, (_, index) => ({ x: 17 - index, y: 23 - index })),
  RCL5_WEST_GATE,
];

export const RCL5_ROAD_KEYS: ReadonlySet<string> = new Set(RCL5_ROADS.map(layoutTileKey));
export const RCL5_EXTENSION_KEYS: ReadonlySet<string> = new Set(RCL5_EXTENSIONS.map(layoutTileKey));

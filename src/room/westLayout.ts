import type { Coord } from "./build.js";
import type { MineJob } from "./logisticsLayout.js";

export const WEST_ROOM = "E27S57";
export const WEST_HOME = "E28S57";
export const WEST_HOME_GATE = { x: 1, y: 7 };
export const WEST_GATE = { x: 48, y: 7 };
export const WEST_STAGING = { x: 27, y: 20 };
export const WEST_SPAWN = { x: 24, y: 23 };
export const WEST_HUB = { x: 25, y: 19 };
export const WEST_CONTROLLER = { x: 14, y: 37 };
export const WEST_CONTROLLER_BOX = { x: 17, y: 34 };
export const WEST_CONTROLLER_DOCK = { x: 18, y: 33 };
export const WEST_UPGRADE_STANDS: readonly Coord[] = [
  { x: 16, y: 34 },
  { x: 17, y: 35 },
];
export const WEST_MINE_JOBS: readonly MineJob[] = ["mine-west", "mine-east"];

export const WEST_MINES = {
  "mine-west": { source: { x: 8, y: 21 }, box: { x: 7, y: 20 }, load: { x: 8, y: 19 }, unload: { x: 24, y: 19 } },
  "mine-east": { source: { x: 40, y: 26 }, box: { x: 39, y: 25 }, load: { x: 38, y: 24 }, unload: { x: 25, y: 20 } },
};

/** keeper 在东矿西侧采能，避开矿工使用的箱子格 (39,25)。 */
export const WEST_KEEPER_HARVEST = { x: 39, y: 26 };

/** keeper 的专用升级站位；在控制器 range 3 内，且不与现有 upgrader 站位重合。 */
export const WEST_KEEPER_UPGRADE = { x: 17, y: 36 };

export interface WestProject extends Coord {
  type: BuildableStructureConstant;
}

export function westTileKey({ x, y }: Coord): string {
  return `${x},${y}`;
}

function projects(type: BuildableStructureConstant, coords: readonly Coord[]): WestProject[] {
  return coords.map((point) => ({ ...point, type }));
}

const westMineRoads: readonly Coord[] = [
  WEST_MINES["mine-west"].load,
  { x: 9, y: 18 },
  { x: 10, y: 17 },
  { x: 11, y: 16 },
  { x: 12, y: 16 },
  { x: 13, y: 16 },
  { x: 14, y: 16 },
  { x: 15, y: 16 },
  { x: 16, y: 16 },
  { x: 17, y: 16 },
  { x: 18, y: 16 },
  { x: 19, y: 16 },
  { x: 20, y: 16 },
  { x: 21, y: 16 },
  { x: 22, y: 17 },
  { x: 23, y: 18 },
  WEST_MINES["mine-west"].unload,
];

const eastMineRoads: readonly Coord[] = [
  WEST_MINES["mine-east"].load,
  { x: 37, y: 24 },
  { x: 36, y: 24 },
  { x: 35, y: 24 },
  { x: 34, y: 24 },
  { x: 33, y: 24 },
  { x: 32, y: 24 },
  { x: 31, y: 24 },
  { x: 30, y: 24 },
  { x: 29, y: 24 },
  { x: 28, y: 23 },
  { x: 27, y: 22 },
  { x: 26, y: 21 },
  WEST_MINES["mine-east"].unload,
  { x: 27, y: 24 },
  { x: 26, y: 25 },
];

export const WEST_MINE_ROADS: Readonly<Record<MineJob, readonly Coord[]>> = {
  "mine-west": westMineRoads,
  "mine-east": eastMineRoads,
};
/** 矿点到中央的主通路；东矿尾部两格属于控制器支线。 */
export const WEST_MINE_CORRIDORS: Readonly<Record<MineJob, readonly Coord[]>> = {
  "mine-west": westMineRoads,
  "mine-east": eastMineRoads.slice(0, -2),
};
const mineRoads = [...westMineRoads, ...eastMineRoads];

export const WEST_CONTROLLER_ROADS: readonly Coord[] = [
  { x: 24, y: 27 },
  { x: 23, y: 28 },
  { x: 22, y: 29 },
  { x: 21, y: 30 },
  { x: 20, y: 31 },
  { x: 19, y: 32 },
  WEST_CONTROLLER_DOCK,
  WEST_CONTROLLER_BOX,
  { x: 16, y: 35 },
  { x: 15, y: 36 },
];

const productionRoads: readonly Coord[] = [
  { x: 25, y: 22 },
  { x: 25, y: 24 },
  { x: 23, y: 24 },
  { x: 22, y: 25 },
  { x: 21, y: 24 },
  { x: 23, y: 26 },
  { x: 22, y: 21 },
  { x: 23, y: 20 },
  { x: 21, y: 22 },
  { x: 23, y: 22 },
  { x: 23, y: 23 },
  { x: 25, y: 23 },
  { x: 25, y: 26 },
];

/** 从母房东门进入西房后，沿东北边缘接到中央箱的通道；按近端到远端排序。 */
export const WEST_ENTRANCE_ROADS: readonly Coord[] = [
  WEST_GATE,
  { x: 47, y: 7 },
  { x: 46, y: 7 },
  { x: 45, y: 7 },
  { x: 44, y: 7 },
  { x: 43, y: 7 },
  { x: 42, y: 7 },
  { x: 41, y: 7 },
  { x: 40, y: 7 },
  { x: 39, y: 7 },
  { x: 38, y: 7 },
  { x: 37, y: 8 },
  { x: 36, y: 9 },
  { x: 35, y: 10 },
  { x: 34, y: 11 },
  { x: 33, y: 12 },
  { x: 32, y: 13 },
  { x: 31, y: 14 },
  { x: 30, y: 15 },
  { x: 29, y: 16 },
  { x: 28, y: 17 },
  { x: 27, y: 18 },
  { x: 26, y: 19 },
];

/** 东北入口与控制器运输面的优先接入段；母房 Builder 先完成这 5 格。 */
export const WEST_CONTROLLER_ACCESS_ROADS: readonly Coord[] = [
  { x: 33, y: 12 },
  { x: 32, y: 13 },
  { x: 31, y: 14 },
  { x: 30, y: 15 },
  { x: 29, y: 16 },
];

const extensions: readonly Coord[] = [
  { x: 26, y: 22 },
  { x: 26, y: 24 },
  { x: 27, y: 23 },
  { x: 26, y: 23 },
  { x: 25, y: 25 },
  { x: 24, y: 26 },
  { x: 22, y: 24 },
  { x: 22, y: 23 },
  { x: 21, y: 23 },
  { x: 22, y: 22 },
  { x: 24, y: 20 },
  { x: 23, y: 21 },
  { x: 25, y: 21 },
  { x: 23, y: 25 },
  { x: 24, y: 22 },
  { x: 24, y: 24 },
  { x: 24, y: 21 },
  { x: 24, y: 25 },
  { x: 21, y: 21 },
  { x: 21, y: 25 },
];

export const WEST_PRODUCTION_ROADS: readonly Coord[] = productionRoads;
export const WEST_EXTENSIONS: readonly Coord[] = extensions;
export const WEST_TOWER: Coord = { x: 23, y: 27 };
export const WEST_STORAGE: Coord = { x: 22, y: 26 };

export const WEST_ROAD_KEYS = new Set([...mineRoads, ...WEST_CONTROLLER_ROADS, ...productionRoads, ...WEST_ENTRANCE_ROADS].map(westTileKey));
export const WEST_ENTRANCE_ROAD_KEYS = new Set(WEST_ENTRANCE_ROADS.map(westTileKey));

const phases = [
  [
    ...projects("container", [WEST_MINES["mine-west"].box, WEST_MINES["mine-east"].box]),
    ...projects("road", mineRoads),
    ...projects("container", [WEST_HUB]),
    ...projects("spawn", [WEST_SPAWN]),
  ],
  [
    ...projects("extension", extensions.slice(0, 5)),
    ...projects("container", [WEST_CONTROLLER_BOX]),
    ...projects("road", productionRoads),
    ...projects("road", WEST_CONTROLLER_ROADS),
  ],
  [...projects("tower", [WEST_TOWER]), ...projects("extension", extensions.slice(5, 10))],
  [...projects("extension", extensions.slice(10)), ...projects("storage", [WEST_STORAGE]), ...projects("road", WEST_ENTRANCE_ROADS)],
];

export function westProjectKey(type: string, point: Coord): string {
  return `${type}:${westTileKey(point)}`;
}

export function nextWestProject(rcl: number, built: ReadonlySet<string>): WestProject | undefined {
  for (const phase of phases.slice(0, rcl)) {
    const project = phase.find((item) => !built.has(westProjectKey(item.type, item)));
    if (project) return project;
  }
}

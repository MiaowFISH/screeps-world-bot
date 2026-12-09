import type { Coord } from "./build.js";

export type MineJob = "mine-east" | "mine-west";
export type UpgradeJob = "upgrade-west" | "upgrade-east";
export type LogisticsJob =
  | MineJob
  | UpgradeJob
  | "controller-carrier"
  | "mine-carrier"
  | "mine-relief-carrier"
  | "builder-carrier"
  | "tower-carrier"
  | "recovery-carrier";

interface MineLayout {
  source: Coord;
  box: Coord;
  dock: Coord;
}

export interface LogisticsLayout {
  hub: Coord;
  controllerBox: Coord;
  longLoad: Coord;
  longApproach?: readonly Coord[];
  longUnload: Coord;
  shortUnload: Coord;
  towerLoad: Coord;
  towerUnload: Coord;
  builderStand: Coord;
  builderWait: Coord;
  assemblyStand: Coord;
  carrierWait: Coord;
  upgrades: Record<UpgradeJob, Coord>;
  mines: Record<MineJob, MineLayout>;
}

export const E28S57_NORTH_ROAD = [
  { x: 27, y: 27 },
  { x: 28, y: 28 },
  { x: 29, y: 29 },
  { x: 30, y: 30 },
  { x: 31, y: 31 },
] as const;

export const E28S57_LOGISTICS: LogisticsLayout = {
  hub: { x: 31, y: 32 },
  controllerBox: { x: 25, y: 14 },
  longLoad: { x: 30, y: 32 },
  longApproach: E28S57_NORTH_ROAD,
  longUnload: { x: 26, y: 15 },
  shortUnload: { x: 31, y: 33 },
  towerLoad: { x: 32, y: 32 },
  towerUnload: { x: 25, y: 22 },
  builderStand: { x: 31, y: 32 },
  builderWait: { x: 32, y: 31 },
  assemblyStand: { x: 26, y: 14 },
  carrierWait: { x: 32, y: 33 },
  upgrades: {
    "upgrade-west": { x: 24, y: 13 },
    "upgrade-east": { x: 25, y: 13 },
  },
  mines: {
    "mine-east": { source: { x: 34, y: 39 }, box: { x: 35, y: 38 }, dock: { x: 35, y: 37 } },
    "mine-west": { source: { x: 31, y: 40 }, box: { x: 30, y: 39 }, dock: { x: 30, y: 38 } },
  },
};

export function selectLongLoad(layout: LogisticsLayout, roads: ReadonlyArray<{ pos: Coord }>): Coord {
  const approach = layout.longApproach;
  const dock = approach?.at(-1);
  if (dock && approach?.every(({ x, y }) => roads.some(({ pos }) => x === pos.x && y === pos.y))) return dock;
  return layout.longLoad;
}

export const LOGISTICS_LAYOUTS: Readonly<Partial<Record<string, LogisticsLayout>>> = { E28S57: E28S57_LOGISTICS };
export const MINE_JOBS: readonly MineJob[] = ["mine-east", "mine-west"];
export const UPGRADE_JOBS: readonly UpgradeJob[] = ["upgrade-west", "upgrade-east"];

export function sameTile(first: Coord, second: Coord): boolean {
  return first.x === second.x && first.y === second.y;
}

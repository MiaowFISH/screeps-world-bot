import type { Coord } from "./build.js";
import type { RoomState } from "./roomState.js";
import { nextWestEntranceProject, westEntranceSites } from "./westEntrance.js";
import {
  WEST_CONTROLLER_ACCESS_ROADS,
  WEST_CONTROLLER_ROADS,
  WEST_ENTRANCE_ROADS,
  WEST_HUB,
  WEST_MINE_ROADS,
  WEST_ROAD_KEYS,
  WEST_SPAWN,
  westTileKey,
  type WestProject,
} from "./westLayout.js";
import { westMineTransportReady } from "./westMining.js";

export interface WestRoadWork {
  phase: "entrance" | "controller" | "hub" | "spawn";
  roads: readonly Coord[];
  /** 从跨房落点到当前施工分支的连续单线，供往返车辆换位。 */
  lane: readonly Coord[];
}

const entranceLane = [{ x: 49, y: 7 }, ...WEST_ENTRANCE_ROADS];
const hubLane = [...entranceLane, WEST_HUB];
const hubWork: WestRoadWork = { phase: "hub", roads: [], lane: hubLane };
const spawnWork: WestRoadWork = { phase: "spawn", roads: [], lane: hubLane };
const eastRoads = WEST_MINE_ROADS["mine-east"].slice(0, -2).reverse();
const controllerRoads = [...WEST_MINE_ROADS["mine-east"].slice(-2), { x: 25, y: 26 }, ...WEST_CONTROLLER_ROADS];
const priorityEntranceRoads = [
  ...WEST_CONTROLLER_ACCESS_ROADS,
  ...WEST_ENTRANCE_ROADS.filter((tile) => !WEST_CONTROLLER_ACCESS_ROADS.some((priority) => westTileKey(priority) === westTileKey(tile))),
];

export const WEST_ROAD_WORKS: readonly WestRoadWork[] = [
  { phase: "entrance", roads: priorityEntranceRoads, lane: entranceLane },
  { phase: "controller", roads: controllerRoads, lane: [...hubLane, ...eastRoads.slice(0, 4), ...controllerRoads] },
];

export const WEST_SUPPORT_ROADS: readonly Coord[] = WEST_ROAD_WORKS.flatMap(({ roads }) => roads);
export const WEST_SUPPORT_ROAD_KEYS: ReadonlySet<string> = new Set(WEST_SUPPORT_ROADS.map(westTileKey));

/** 每 tick 从已建道路推导分段；换路段沿用整支班组和供能状态。 */
export function nextWestRoadWork(built: ReadonlySet<string>): WestRoadWork | undefined {
  return WEST_ROAD_WORKS.find(({ roads }) => roads.some((tile) => !built.has(westTileKey(tile))));
}

export function collectWestRoadWork(state: RoomState): WestRoadWork | undefined {
  return nextWestRoadWork(new Set((state.roads ?? []).map(({ pos }) => westTileKey(pos))));
}

export function collectWestSupportWork(state: RoomState): WestRoadWork | undefined {
  const roads = collectWestRoadWork(state);
  if (roads) return roads;
  if (!westMineTransportReady(state)) return;
  if (!state.containers.some(({ pos }) => pos.x === WEST_HUB.x && pos.y === WEST_HUB.y)) return hubWork;
  if (!state.spawns.some(({ pos }) => pos.x === WEST_SPAWN.x && pos.y === WEST_SPAWN.y)) return spawnWork;
}

function constructionSitesAt(state: RoomState, point: Coord, type: BuildableStructureConstant): boolean {
  return state.constructionSites.some(({ pos, structureType }) => westTileKey(pos) === westTileKey(point) && structureType === type);
}

/** 当前母房施工阶段的下一个工地；组中央容器和本地 Spawn 与道路共用一套班组成员。 */
export function nextWestSupportProject(state: RoomState, work: WestRoadWork): WestProject | undefined {
  if (work.phase !== "hub" && work.phase !== "spawn") {
    const built = new Set((state.roads ?? []).map(({ pos }) => westTileKey(pos)));
    const sites = new Set(state.constructionSites.filter(({ structureType }) => structureType === STRUCTURE_ROAD).map(({ pos }) => westTileKey(pos)));
    return nextWestEntranceProject(built, sites, work.roads);
  }

  if (work.phase === "hub") {
    const built = state.containers.some(({ pos }) => westTileKey(pos) === westTileKey(WEST_HUB));
    if (built || constructionSitesAt(state, WEST_HUB, STRUCTURE_CONTAINER)) return;
    return { ...WEST_HUB, type: STRUCTURE_CONTAINER };
  }

  const built = state.spawns.some(({ pos }) => westTileKey(pos) === westTileKey(WEST_SPAWN));
  if (built || constructionSitesAt(state, WEST_SPAWN, STRUCTURE_SPAWN)) return;
  return { ...WEST_SPAWN, type: STRUCTURE_SPAWN };
}

export function westSupportSites(state: RoomState, work: WestRoadWork): ConstructionSite[] {
  if (work.phase !== "hub" && work.phase !== "spawn") return westEntranceSites(state, work.roads);
  const point = work.phase === "hub" ? WEST_HUB : WEST_SPAWN;
  const type = work.phase === "hub" ? STRUCTURE_CONTAINER : STRUCTURE_SPAWN;
  return state.constructionSites.filter((site) => site.my && site.structureType === type && westTileKey(site.pos) === westTileKey(point));
}

export function westSupportComplete(state: RoomState): boolean {
  return collectWestSupportWork(state) === undefined;
}

/** 在供能线旁施工，给分支切换和空重车换位留出道路。 */
export function westRoadBuilderStand(work: WestRoadWork, target: Coord, state: RoomState): Coord {
  const index = work.lane.findIndex((tile) => tile.x === target.x && tile.y === target.y);
  const anchor = work.lane[Math.max(1, index - 2)];
  const terrain = state.room.getTerrain();
  const occupied = new Set([...state.structures, ...state.containers, ...state.constructionSites].map(({ pos }) => westTileKey(pos)));
  const candidates: Coord[] = [];
  for (let y = anchor.y - 1; y <= anchor.y + 1; y += 1) {
    for (let x = anchor.x - 1; x <= anchor.x + 1; x += 1) {
      const point = { x, y };
      if (x < 1 || x > 48 || y < 1 || y > 48 || terrain.get(x, y) & TERRAIN_MASK_WALL) continue;
      if (Math.max(Math.abs(x - target.x), Math.abs(y - target.y)) > 3) continue;
      if (WEST_ROAD_KEYS.has(westTileKey(point)) || occupied.has(westTileKey(point))) continue;
      candidates.push(point);
    }
  }
  const stand = candidates[0];
  if (!stand) throw new Error(`No roadside builder stand for ${work.phase} at ${westTileKey(target)}`);
  return stand;
}

import type { Coord } from "./build.js";
import type { RoomState } from "./roomState.js";
import { WEST_ENTRANCE_ROADS, westTileKey, type WestProject } from "./westLayout.js";

/**
 * 按已建能量分批补车：起步 3 辆，5% 加 2 辆，10% 加 2 辆，20% 加 1 辆。
 * 8 辆是一轮真实地形模拟的拐点：再少会明显拖慢，再多只省十几 tick 却多花 1300 能量。
 */
export const WEST_ENTRANCE_CARRIER_PLAN = [
  { progress: 0, target: 3 },
  { progress: 0.05, target: 5 },
  { progress: 0.1, target: 7 },
  { progress: 0.2, target: 8 },
] as const;

export const WEST_ENTRANCE_CARRIER_MAX = 8;

/** 8W2C8M：1300 能量满编，8 个 MOVE 在已铺道路上满速。 */
export function getWestEntranceBuilderBody(capacity: number): BodyPartConstant[] {
  for (let work = 8; work >= 3; work -= 1) {
    const move = Math.min(8, Math.floor((capacity - work * 100 - 100) / 50));
    if (move < 3) continue;
    return [...Array.from({ length: work }, () => WORK), CARRY, CARRY, ...Array.from({ length: move }, () => MOVE)];
  }
  return [];
}

/** 13C13M：1300 能量满编，650 载重；入口深段的往返吞吐最高。 */
export function getWestEntranceCarrierBody(capacity: number): BodyPartConstant[] {
  const pairs = Math.min(13, Math.floor(capacity / 100));
  if (pairs < 2) return [];
  return [...Array.from({ length: pairs }, () => CARRY), ...Array.from({ length: pairs }, () => MOVE)];
}

/** 当前施工进度对应的 Carrier 目标数量；进度只增不减，目标也单调增加。 */
export function westEntranceCarrierTarget(progress: number): number {
  let target = 0;
  for (const step of WEST_ENTRANCE_CARRIER_PLAN) {
    if (progress < step.progress) break;
    target = step.target;
  }
  return target;
}

/** 先出唯一 Builder，再按施工进度分批补 Carrier；达到当前目标后停止下单。 */
export function nextWestEntranceDispatch(builders: number, carriers: number, progress: number): "entrance-builder" | "entrance-carrier" | undefined {
  if (builders < 1) return "entrance-builder";
  if (carriers < westEntranceCarrierTarget(progress)) return "entrance-carrier";
}

export function westEntranceBuiltKeys(state: RoomState, roads: readonly Coord[] = WEST_ENTRANCE_ROADS): Set<string> {
  return new Set((state.roads ?? []).filter(({ pos }) => roads.some((tile) => tile.x === pos.x && tile.y === pos.y)).map(({ pos }) => westTileKey(pos)));
}

/** 入口路上尚未建成的 road 工地，按蓝图近端到远端排序。 */
export function westEntranceSites(state: RoomState, roads: readonly Coord[] = WEST_ENTRANCE_ROADS): ConstructionSite[] {
  const order = new Map(roads.map((tile, index) => [westTileKey(tile), index]));
  return state.constructionSites
    .filter((site) => site.my && site.structureType === STRUCTURE_ROAD && order.has(westTileKey(site.pos)))
    .sort((left, right) => (order.get(westTileKey(left.pos)) ?? 0) - (order.get(westTileKey(right.pos)) ?? 0));
}

/** 已建 road 与当前工地进度折算成 0..1；用于按施工深度触发增援。 */
export function westEntranceProgress(state: RoomState, roads: readonly Coord[] = WEST_ENTRANCE_ROADS): number {
  const built = westEntranceBuiltKeys(state, roads);
  const sites = new Map(westEntranceSites(state, roads).map((site) => [westTileKey(site.pos), site]));
  const terrain = state.room.getTerrain();
  let total = 0;
  let done = 0;
  for (const tile of roads) {
    const key = westTileKey(tile);
    const cost = terrain.get(tile.x, tile.y) & TERRAIN_MASK_SWAMP ? 1500 : 300;
    total += cost;
    if (built.has(key)) done += cost;
    else {
      const site = sites.get(key);
      if (site) done += Math.min(site.progress, cost);
    }
  }
  return total > 0 ? Math.min(1, done / total) : 1;
}

/** 下一格还没建、也还没有 road 工地的入口路格。 */
export function nextWestEntranceProject(
  built: ReadonlySet<string>,
  roadSites: ReadonlySet<string>,
  roads: readonly Coord[] = WEST_ENTRANCE_ROADS,
): WestProject | undefined {
  const tile = roads.find((point) => !built.has(westTileKey(point)) && !roadSites.has(westTileKey(point)));
  return tile && { ...tile, type: STRUCTURE_ROAD };
}

export function westEntranceComplete(state: RoomState): boolean {
  const built = westEntranceBuiltKeys(state);
  return WEST_ENTRANCE_ROADS.every((tile) => built.has(westTileKey(tile)));
}

export function westEntranceRoadSiteKeys(state: RoomState): Set<string> {
  return new Set(state.constructionSites.filter((site) => site.structureType === STRUCTURE_ROAD).map((site) => westTileKey(site.pos)));
}

export function isWestEntranceTile(point: Coord): boolean {
  return WEST_ENTRANCE_ROADS.some((tile) => tile.x === point.x && tile.y === point.y);
}

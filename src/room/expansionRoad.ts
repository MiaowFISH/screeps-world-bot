import type { Coord } from "./build.js";
import type { RoomState } from "./roomState.js";

/** 母房到新房的跨房增援路，按从 spawn 近端到远端的顺序排列。 */
export const E28S57_EXPANSION_ROAD: readonly Coord[] = [
  { x: 26, y: 30 },
  { x: 25, y: 29 },
  { x: 24, y: 28 },
  { x: 23, y: 27 },
  { x: 22, y: 26 },
  { x: 21, y: 25 },
  { x: 20, y: 24 },
  { x: 19, y: 23 },
  { x: 18, y: 23 },
  { x: 17, y: 23 },
  { x: 16, y: 22 },
  { x: 15, y: 21 },
  { x: 14, y: 20 },
  { x: 13, y: 19 },
  { x: 12, y: 18 },
  { x: 11, y: 17 },
  { x: 10, y: 16 },
  { x: 9, y: 15 },
  { x: 8, y: 14 },
  { x: 7, y: 13 },
  { x: 6, y: 12 },
  { x: 5, y: 11 },
  { x: 4, y: 10 },
  { x: 3, y: 9 },
  { x: 2, y: 8 },
  { x: 1, y: 7 },
];

export const EXPANSION_ROADS: Readonly<Record<string, readonly Coord[]>> = {
  E28S57: E28S57_EXPANSION_ROAD,
};

/** 两个高 WORK 低 CARRY/MOVE 的专用 builder。 */
export const EXPANSION_BUILDER_COUNT = 2;
/** 两个高 CARRY/MOVE 的补货 carrier。 */
export const EXPANSION_CARRIER_COUNT = 2;

/** 先恢复缺员的首组，再按组补第二只补货车与工人。 */
export function nextExpansionCrew(builders: number, carriers: number): "carrier" | "builder" | undefined {
  if (carriers === 0) return "carrier";
  if (builders === 0) return "builder";
  if (carriers < EXPANSION_CARRIER_COUNT) return "carrier";
  if (builders < EXPANSION_BUILDER_COUNT) return "builder";
}

const expansionRoadKeyCache = new Map<string, ReadonlySet<string>>();

function pointKey(point: Coord): string {
  return `${point.x},${point.y}`;
}

/** 房间增援路的全部格子；没有规划时返回空集合。 */
export function expansionRoadKeys(roomName: string): ReadonlySet<string> {
  const cached = expansionRoadKeyCache.get(roomName);
  if (cached) return cached;
  const keys = new Set((EXPANSION_ROADS[roomName] ?? []).map(pointKey));
  expansionRoadKeyCache.set(roomName, keys);
  return keys;
}

function body(parts: ReadonlyArray<readonly [BodyPartConstant, number]>): BodyPartConstant[] {
  const result: BodyPartConstant[] = [];
  for (const [part, count] of parts) {
    for (let index = 0; index < count; index += 1) result.push(part);
  }
  return result;
}

/** 高 WORK、低 CARRY/MOVE：把 spawn 能量尽量换成 build 力量，补货交给 carrier。 */
export function getExpansionBuilderBody(capacity: number): BodyPartConstant[] {
  if (capacity >= 850)
    return body([
      [WORK, 6],
      [CARRY, 2],
      [MOVE, 3],
    ]);
  if (capacity >= 700)
    return body([
      [WORK, 5],
      [CARRY, 2],
      [MOVE, 2],
    ]);
  if (capacity >= 550)
    return body([
      [WORK, 4],
      [CARRY, 1],
      [MOVE, 2],
    ]);
  if (capacity >= 450)
    return body([
      [WORK, 3],
      [CARRY, 1],
      [MOVE, 2],
    ]);
  if (capacity >= 300)
    return body([
      [WORK, 2],
      [CARRY, 1],
      [MOVE, 1],
    ]);
  return [];
}

/** 高 CARRY/MOVE：在未铺路的平地上也能满速，往返 Storage 和远端工地。 */
export function getExpansionCarrierBody(capacity: number): BodyPartConstant[] {
  if (capacity >= 800)
    return body([
      [CARRY, 8],
      [MOVE, 8],
    ]);
  if (capacity >= 600)
    return body([
      [CARRY, 6],
      [MOVE, 6],
    ]);
  if (capacity >= 400)
    return body([
      [CARRY, 4],
      [MOVE, 4],
    ]);
  if (capacity >= 200)
    return body([
      [CARRY, 2],
      [MOVE, 2],
    ]);
  return [];
}

/** 增援路是否还在施工；需要 Memory 开关打开。 */
export function expansionRoadActive(state: RoomState): boolean {
  if (state.room.memory.expansionRoad !== true) return false;
  const route = EXPANSION_ROADS[state.room.name];
  if (!route) return false;
  const built = new Set((state.roads ?? []).map((road) => pointKey(road.pos)));
  return route.some((point) => !built.has(pointKey(point)));
}

/** 增援路上尚未建成的 road 工地，按近端到远端排序。 */
export function expansionRoadSites(state: RoomState): ConstructionSite[] {
  const route = EXPANSION_ROADS[state.room.name];
  if (!route) return [];
  const order = new Map(route.map((point, index) => [pointKey(point), index]));
  return state.constructionSites
    .filter((site) => site.my && site.structureType === STRUCTURE_ROAD && order.has(pointKey(site.pos)))
    .sort((left, right) => (order.get(pointKey(left.pos)) ?? 0) - (order.get(pointKey(right.pos)) ?? 0));
}

/** 下一个还没建成、也还没有工地的增援路格；builder 无工地可建时朝它移动。 */
export function expansionRoadNextTile(state: RoomState): Coord | undefined {
  const route = EXPANSION_ROADS[state.room.name];
  if (!route) return undefined;
  const built = new Set((state.roads ?? []).map((road) => pointKey(road.pos)));
  const sites = new Set(state.constructionSites.map((site) => pointKey(site.pos)));
  return route.find((point) => !built.has(pointKey(point)) && !sites.has(pointKey(point)));
}

/** 当前增援路 builder，按名字排序以获得稳定的 0/1 分工。 */
export function expansionBuilders(state: RoomState): Creep[] {
  return state.creeps.filter((creep) => !creep.spawning && creep.memory.expansionBuilder === true).sort((left, right) => left.name.localeCompare(right.name));
}

/** 优先 Storage，其次 hub container，最后任意有能量的 container。 */
export function pickExpansionFuel(state: RoomState): StructureStorage | StructureContainer | undefined {
  const storage = state.room.storage;
  if (storage && storage.store[RESOURCE_ENERGY] > 0) return storage;
  const hub = state.logistics?.hub;
  if (hub && hub.store[RESOURCE_ENERGY] > 0) return hub;
  return state.containers.find((container) => container.store[RESOURCE_ENERGY] > 0);
}

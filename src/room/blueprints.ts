import type { Coord } from "./build.js";
import { E28S57_LOGISTICS, E28S57_NORTH_ROAD, MINE_JOBS } from "./logisticsLayout.js";
import { RCL4_ROOM } from "./rcl4Layout.js";
import { RCL5_ROAD_KEYS } from "./rcl5Layout.js";

/**
 * 固定房间蓝图：由玩家用 room planner 导出，代码只负责按顺序补齐工地。
 * 只包含需要本模块创建的 extension/road/container；constructedWall 与 spawn 是已有对象，不在此处理。
 */
export interface RoomBlueprint {
  rcl: number;
  /** 房间 spawn 位置：用于 road 排序的次级距离；施工本身不创建 spawn。 */
  spawn: Coord;
  /** 房间 source 位置：用于 road 优先从离资源点近的一端开始。 */
  sources: Coord[];
  extensions: Coord[];
  roads: Coord[];
  containers?: Coord[];
  rcl3Extensions?: Coord[];
  rcl3Roads?: readonly Coord[];
  rcl3Containers?: Coord[];
  retiredExtensions?: Coord[];
  /** 已从蓝图撤掉、但仍需清理旧工地的 container 格；不参与建造。 */
  removedContainers?: Coord[];
}

export const ROOM_BLUEPRINTS: Record<string, RoomBlueprint> = {
  E28S57: {
    rcl: 2,
    spawn: { x: 27, y: 32 },
    sources: [
      { x: 34, y: 39 },
      { x: 31, y: 40 },
    ],
    // planner 导出顺序：先 extension，后 road；road 的执行顺序在 nextBlueprintAction 中按 source 距离重排。
    extensions: [
      { x: 29, y: 32 },
      { x: 28, y: 31 },
      { x: 27, y: 30 },
      { x: 26, y: 31 },
      { x: 28, y: 33 },
    ],
    roads: [
      { x: 30, y: 39 },
      { x: 35, y: 38 },
      { x: 30, y: 38 },
      { x: 30, y: 37 },
      { x: 35, y: 37 },
      { x: 30, y: 36 },
      { x: 34, y: 36 },
      { x: 30, y: 35 },
      { x: 35, y: 39 },
      { x: 30, y: 40 },
      { x: 33, y: 35 },
      { x: 32, y: 34 },
      { x: 31, y: 34 },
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
      { x: 29, y: 33 },
      { x: 28, y: 32 },
      { x: 27, y: 31 },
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
    ],
    containers: [E28S57_LOGISTICS.hub, E28S57_LOGISTICS.controllerBox],
    rcl3Extensions: [
      { x: 28, y: 29 },
      { x: 29, y: 30 },
      { x: 30, y: 31 },
      { x: 29, y: 34 },
      { x: 30, y: 33 },
    ],
    rcl3Roads: E28S57_NORTH_ROAD,
    rcl3Containers: MINE_JOBS.map((job) => E28S57_LOGISTICS.mines[job].box),
    retiredExtensions: [
      { x: 29, y: 29 },
      { x: 30, y: 30 },
      { x: 31, y: 31 },
      { x: 32, y: 32 },
      { x: 32, y: 33 },
    ],
    removedContainers: [
      { x: 28, y: 29 },
      { x: 29, y: 30 },
      { x: 30, y: 31 },
      { x: 27, y: 28 },
    ],
  },
};

export interface BlueprintTerrain {
  plain: ReadonlySet<string>;
  swamp: ReadonlySet<string>;
  wall: ReadonlySet<string>;
}

export interface BlueprintSite {
  id: string;
  structureType: string;
  x: number;
  y: number;
}

export type BlueprintAction =
  | { kind: "build"; structureType: "extension" | "road" | "container"; x: number; y: number }
  | { kind: "remove"; siteId: string; x: number; y: number; structureType: string }
  | { kind: "retireExtension"; structureId: string; x: number; y: number }
  | { kind: "none" };

interface BlueprintRuntime {
  rcl: number;
  roads: ReadonlySet<string>;
  containers: ReadonlySet<string>;
  extensionSlots?: { limit: number; built: ReadonlyMap<string, string> };
}

/** 引擎允许的玩家工地上限；planConstruction 用房间内己方工地数与此比较。 */
export const CONSTRUCTION_SITE_LIMIT = 100;

/**
 * 先建 2 个 extension 提高能量上限，再全力修路，最后补满剩余 extension 与 container。
 * 前 2 个按 extensions 数组原顺序取。
 */
export const EARLY_EXTENSION_COUNT = 2;

function blueprintKey(point: Coord): string {
  return `${point.x},${point.y}`;
}

const blueprintRoadKeyCache = new Map<string, ReadonlySet<string>>();
const EMPTY_BLUEPRINT_ROADS: ReadonlySet<string> = new Set<string>();

/** 蓝图规划的全部 road 格（含未建）；没有蓝图的房间返回空集合。 */
export function blueprintRoadKeys(roomName: string): ReadonlySet<string> {
  const blueprint = ROOM_BLUEPRINTS[roomName];
  if (!blueprint) return EMPTY_BLUEPRINT_ROADS;
  const cached = blueprintRoadKeyCache.get(roomName);
  if (cached) return cached;
  const keys = new Set([...blueprint.roads, ...(blueprint.rcl3Roads ?? [])].map(blueprintKey));
  if (roomName === RCL4_ROOM) for (const key of RCL5_ROAD_KEYS) keys.add(key);
  blueprintRoadKeyCache.set(roomName, keys);
  return keys;
}

function chebyshev(a: Coord, b: Coord): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

function nearestSourceDistance(point: Coord, sources: readonly Coord[]): number {
  let nearest = Infinity;
  for (const source of sources) nearest = Math.min(nearest, chebyshev(point, source));
  return nearest;
}

interface BlueprintPlan {
  extensionKeys: ReadonlySet<string>;
  roadKeys: ReadonlySet<string>;
  /** 已撤掉 container 的格：只清理这些格上的旧工地，不参与建造。 */
  removedContainerKeys: ReadonlySet<string>;
  /** road 的建造顺序：source 距离 → spawn 距离 → 蓝图内原顺序；建造期间不变。 */
  orderedRoads: readonly Coord[];
}

const blueprintPlanCache = new WeakMap<RoomBlueprint, BlueprintPlan>();

/** 蓝图的静态部分按对象缓存：修建过程中每 tick 都要排序的话纯属重复计算。 */
function blueprintPlan(blueprint: RoomBlueprint): BlueprintPlan {
  const cached = blueprintPlanCache.get(blueprint);
  if (cached) return cached;

  const extensionKeys = new Set([...blueprint.extensions, ...(blueprint.rcl3Extensions ?? [])].map(blueprintKey));
  const roadKeys = new Set([...blueprint.roads, ...(blueprint.rcl3Roads ?? [])].map(blueprintKey));

  const removedContainerKeys = new Set<string>();
  for (const point of blueprint.removedContainers ?? []) removedContainerKeys.add(blueprintKey(point));

  const orderedRoads = blueprint.roads
    .map((point, index) => ({
      point,
      index,
      sourceDistance: nearestSourceDistance(point, blueprint.sources),
      spawnDistance: chebyshev(point, blueprint.spawn),
    }))
    .sort((a, b) => {
      const sourceDifference = a.sourceDistance - b.sourceDistance;
      if (sourceDifference !== 0) return sourceDifference;
      const spawnDifference = a.spawnDistance - b.spawnDistance;
      if (spawnDifference !== 0) return spawnDifference;
      return a.index - b.index;
    })
    .map(({ point }) => point);

  const plan: BlueprintPlan = { extensionKeys, roadKeys, removedContainerKeys, orderedRoads };
  blueprintPlanCache.set(blueprint, plan);
  return plan;
}

/**
 * 纯函数：决定蓝图模式下的下一个动作（每 tick 只执行一个）。
 * 先清理不在蓝图内的旧 extension/road 工地与已撤掉的 container 工地，再按前 2 个 extension → 全部 road → 剩余 extension → container 补建；
 * 已建成/已有工地/墙格/占用格跳过，达到引擎工地上限后只允许清理。
 * container 只补建 `containers` 内的格子；`removedContainers` 只清旧工地；蓝图外的 container 工地保留（source container 可能由其它逻辑维护）。
 */
export function nextBlueprintAction(
  blueprint: RoomBlueprint,
  built: ReadonlySet<string>,
  sites: readonly BlueprintSite[],
  terrain: BlueprintTerrain,
  siteCount: number,
  runtime?: BlueprintRuntime,
  extraRoadKeys?: ReadonlySet<string>,
): BlueprintAction {
  const { extensionKeys, roadKeys, removedContainerKeys, orderedRoads } = blueprintPlan(blueprint);
  const allowedRoadKeys = extraRoadKeys ? new Set([...roadKeys, ...extraRoadKeys]) : roadKeys;

  for (const site of sites) {
    const key = `${site.x},${site.y}`;
    if (site.structureType === "container") {
      if (removedContainerKeys.has(key)) return { kind: "remove", siteId: site.id, x: site.x, y: site.y, structureType: site.structureType };
      continue;
    }
    const allowed = site.structureType === "extension" ? extensionKeys : site.structureType === "road" ? allowedRoadKeys : undefined;
    if (allowed && !allowed.has(key)) return { kind: "remove", siteId: site.id, x: site.x, y: site.y, structureType: site.structureType };
  }

  if (siteCount >= CONSTRUCTION_SITE_LIMIT) return { kind: "none" };

  const siteKeys = new Set(sites.map((site) => `${site.x},${site.y}`));
  const earlyExtensions = blueprint.extensions.slice(0, EARLY_EXTENSION_COUNT);
  const remainingExtensions = blueprint.extensions.slice(EARLY_EXTENSION_COUNT);

  for (const point of earlyExtensions) {
    const key = blueprintKey(point);
    if (built.has(key) || siteKeys.has(key)) continue;
    if (terrain.wall.has(key) || !terrain.plain.has(key)) continue;
    return { kind: "build", structureType: "extension", x: point.x, y: point.y };
  }

  const nextRoad = (points: readonly Coord[]): BlueprintAction | undefined => {
    for (const point of points) {
      const key = blueprintKey(point);
      if (siteKeys.has(key) || runtime?.roads.has(key) || (built.has(key) && !runtime?.containers.has(key))) continue;
      if (terrain.wall.has(key) || (!terrain.plain.has(key) && !terrain.swamp.has(key))) continue;
      return { kind: "build", structureType: "road", x: point.x, y: point.y };
    }
  };
  const initialRoad = nextRoad(orderedRoads);
  if (initialRoad) return initialRoad;

  for (const point of remainingExtensions) {
    const key = blueprintKey(point);
    if (built.has(key) || siteKeys.has(key)) continue;
    if (terrain.wall.has(key) || !terrain.plain.has(key)) continue;
    return { kind: "build", structureType: "extension", x: point.x, y: point.y };
  }

  const nextContainer = (points: readonly Coord[]): BlueprintAction | undefined => {
    for (const point of points) {
      const key = blueprintKey(point);
      if (siteKeys.has(key) || runtime?.containers.has(key) || (built.has(key) && !runtime?.roads.has(key))) continue;
      if (terrain.wall.has(key) || (!terrain.plain.has(key) && !terrain.swamp.has(key))) continue;
      return { kind: "build", structureType: "container", x: point.x, y: point.y };
    }
  };
  const initialContainer = nextContainer(blueprint.containers ?? []);
  if (initialContainer) return initialContainer;

  if ((runtime?.rcl ?? blueprint.rcl) < 3) return { kind: "none" };
  const extensionSites = sites.filter(({ structureType }) => structureType === "extension");
  const slots = runtime?.extensionSlots;
  const canPlaceExtension = !slots || slots.built.size + extensionSites.length < slots.limit;
  const nextExtension = (blueprint.rcl3Extensions ?? []).find((point) => {
    const key = blueprintKey(point);
    return !built.has(key) && !siteKeys.has(key) && !terrain.wall.has(key) && terrain.plain.has(key);
  });
  if (canPlaceExtension && nextExtension) return { kind: "build", structureType: "extension", ...nextExtension };

  if (slots && extensionSites.length === 0) {
    const extensionsComplete = [...extensionKeys].every((key) => slots.built.has(key));
    if (extensionsComplete || (!canPlaceExtension && nextExtension)) {
      for (const point of blueprint.retiredExtensions ?? []) {
        const structureId = slots.built.get(blueprintKey(point));
        if (structureId) return { kind: "retireExtension", structureId, ...point };
      }
    }
  }
  return nextRoad(blueprint.rcl3Roads ?? []) ?? nextContainer(blueprint.rcl3Containers ?? []) ?? { kind: "none" };
}

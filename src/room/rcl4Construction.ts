import { E28S57_LOGISTICS, MINE_JOBS, sameTile } from "./logisticsLayout.js";
import { RCL4_EXTENSIONS, RCL4_NORTH_BOX, RCL4_ROADS, RCL4_ROAD_KEYS, RCL4_ROOM, RCL4_STORAGE } from "./rcl4Layout.js";
import { RCL5_EXTENSION_KEYS, RCL5_ROAD_KEYS } from "./rcl5Layout.js";
import type { RoomState } from "./roomState.js";

const RETIRED_EXTENSIONS = [{ x: 28, y: 29 }, { x: 29, y: 30 }, RCL4_NORTH_BOX];
const CONTAINERS = [E28S57_LOGISTICS.hub, E28S57_LOGISTICS.controllerBox, ...MINE_JOBS.map((job) => E28S57_LOGISTICS.mines[job].box), RCL4_NORTH_BOX];
const key = ({ x, y }: { x: number; y: number }) => `${x},${y}`;
const extensionKeys = new Set(RCL4_EXTENSIONS.map(key));
const storageKey = key(RCL4_STORAGE);
const rcl5CoreRoads = RCL4_ROADS.filter((point) => RCL5_ROAD_KEYS.has(key(point)));

export type Rcl4Action =
  | { kind: "build"; type: BuildableStructureConstant; x: number; y: number }
  | { kind: "remove"; site: ConstructionSite }
  | { kind: "retire"; structure: StructureExtension | StructureRoad | StructureStorage | StructureTower }
  | { kind: "wait" }
  | { kind: "complete" };

const WAIT: Rcl4Action = { kind: "wait" };
const COMPLETE: Rcl4Action = { kind: "complete" };

/** 取房间快照中的下一项工作，施工与物流共用同一个迁移状态。 */
export function nextRcl4Action(state: RoomState): Rcl4Action | undefined {
  const level = state.room.controller?.level ?? 0;
  if (state.room.name !== RCL4_ROOM || level < 4) return undefined;

  const plannedExtensions = level >= 5 ? RCL5_EXTENSION_KEYS : extensionKeys;
  const plannedRoads = level >= 5 ? RCL5_ROAD_KEYS : RCL4_ROAD_KEYS;
  const requiredRoads = level >= 5 ? rcl5CoreRoads : RCL4_ROADS;
  const sites = state.constructionSites.filter(({ my }) => my);
  const obsoleteSite = sites.find(({ structureType, pos }) => {
    const cell = key(pos);
    if (structureType === STRUCTURE_STORAGE) return cell !== storageKey;
    if (structureType === STRUCTURE_EXTENSION) return !plannedExtensions.has(cell);
    if (structureType === STRUCTURE_ROAD) return !plannedRoads.has(cell) && !RCL5_ROAD_KEYS.has(cell);
    return structureType === STRUCTURE_CONTAINER && (plannedExtensions.has(cell) || cell === storageKey);
  });
  if (obsoleteSite) return { kind: "remove", site: obsoleteSite };

  const extensions = state.structures.filter((structure): structure is StructureExtension => structure.structureType === STRUCTURE_EXTENSION);
  const builtExtensions = new Set(extensions.map(({ pos }) => key(pos)));
  const roads = new Map(state.roads?.map((road) => [key(road.pos), road]));
  const storage = state.room.storage;
  const oldStorage = storage && key(storage.pos) !== storageKey ? storage : undefined;
  const pending = new Set(sites.map(({ pos }) => key(pos)));
  const obsolete = extensions.find(({ pos }) => RETIRED_EXTENSIONS.some((point) => sameTile(point, pos)));

  if (!RCL4_EXTENSIONS.every((point) => builtExtensions.has(key(point)))) {
    // 先完成手上的 Extension，再腾一个名额，避免连续拆旧导致产能下跌。
    if (sites.some(({ structureType }) => structureType === STRUCTURE_EXTENSION)) return WAIT;
    const available = RCL4_EXTENSIONS.filter(
      (point) => !builtExtensions.has(key(point)) && !pending.has(key(point)) && !(oldStorage && sameTile(point, oldStorage.pos)),
    );
    const next = available.find((point) => !roads.has(key(point))) ?? available[0];
    if (next && extensions.length < plannedExtensions.size) {
      const road = roads.get(key(next));
      return road ? { kind: "retire", structure: road } : { kind: "build", type: STRUCTURE_EXTENSION, ...next };
    }
    if (next && obsolete) return { kind: "retire", structure: obsolete };
    if (!oldStorage) return WAIT;
  } else if (obsolete) {
    return { kind: "retire", structure: obsolete };
  }

  if (oldStorage) return oldStorage.store.getUsedCapacity() === 0 ? { kind: "retire", structure: oldStorage } : WAIT;
  if (!storage) {
    if (pending.has(storageKey)) return WAIT;
    const road = roads.get(storageKey);
    return road ? { kind: "retire", structure: road } : { kind: "build", type: STRUCTURE_STORAGE, ...RCL4_STORAGE };
  }

  const containers = new Set(state.containers.map(({ pos }) => key(pos)));
  for (const point of CONTAINERS) {
    const cell = key(point);
    if (!containers.has(cell) && !pending.has(cell)) return { kind: "build", type: STRUCTURE_CONTAINER, ...point };
  }
  for (const point of requiredRoads) {
    const cell = key(point);
    if (!roads.has(cell) && !pending.has(cell)) return { kind: "build", type: STRUCTURE_ROAD, ...point };
  }
  return CONTAINERS.every((point) => containers.has(key(point))) && requiredRoads.every((point) => roads.has(key(point))) ? COMPLETE : WAIT;
}

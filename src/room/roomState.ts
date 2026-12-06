import { MIN_PICKUP_ENERGY } from "./energy.js";
import { collectLogistics, type LogisticsState } from "./logistics.js";
import { collectWestEconomy, type WestEconomy } from "./westEconomy.js";
import { WEST_ROOM } from "./westLayout.js";

/**
 * 每 tick 每房只采集一次的只读快照。
 * role、tower、spawn 共用同一份 find 结果，避免各自 room.find。
 */
export interface RoomState {
  logistics?: LogisticsState;
  west?: WestEconomy;
  room: Room;
  creeps: Creep[];
  sources: Source[];
  structures: AnyOwnedStructure[];
  constructionSites: ConstructionSite[];
  hostiles: Creep[];
  spawns: StructureSpawn[];
  towers: StructureTower[];
  /** container 不在 FIND_MY_STRUCTURES 里；builder/upgrader 取能时单独作为来源。 */
  containers: StructureContainer[];
  /** road 同样是中立结构，不在 FIND_MY_STRUCTURES 里；蓝图签名与占用判定需要。 */
  roads?: StructureRoad[];
  /** 本房掉落的能量（已按 MIN_PICKUP_ENERGY 过滤），harvester 空手时顺路拾取。 */
  droppedEnergy: Resource[];
  /** 回收运输使用全部掉落，包含少量能量与矿物。 */
  droppedResources?: Resource[];
  /** 本房墓碑；harvester 空手且附近有能量时顺路取走。 */
  tombstones: Tombstone[];
  /** tower 维修候选：本房所有受损结构（含 road/container/wall），与原逻辑一致。 */
  damagedStructures: AnyStructure[];
  /** 本房正在孵化的 creep memory：只用于角色计数与 source 占用，不执行 role。 */
  spawningMemories: CreepMemory[];
  /**
   * 本 tick builder/upgrader 取能时必须保留的产兵能量。
   * runSpawn 在攒目标身体时抬高；未设置时按 SPAWN_ENERGY_RESERVE。
   */
  spawnReserve?: number;
  /** 本 tick 已被 builder/upgrader 认领的站位（"x,y"）；同一 tick 内不重复占同一格。 */
  claimedStandKeys?: Set<string>;
}

/** 可被 creep 走上去的 structure；其余带 pos 的结构（含 constructedWall）都按阻挡处理。 */
const WALKABLE_STRUCTURE_TYPES: Readonly<Record<string, true>> = {
  road: true,
  container: true,
  rampart: true,
  extractor: true,
};

/** 纯函数：与已建成结构的可走列表同源；工地按建成后的结构类型判断可走性。 */
export function isWalkableStructureType(structureType: string): boolean {
  return WALKABLE_STRUCTURE_TYPES[structureType] === true;
}

export interface BlockingStructureLike {
  structureType: string;
  pos: { x: number; y: number };
}

/** 纯函数：筛选会阻挡寻路的 structure；constructedWall 等非己方结构同样生效。 */
export function collectBlockingStructures<T extends BlockingStructureLike>(structures: readonly T[]): T[] {
  return structures.filter((structure) => !isWalkableStructureType(structure.structureType));
}

/** 纯函数：阻挡结构占用的坐标集合，用于 source 容量与建造占用判断。 */
export function collectBlockingStructureKeys(structures: readonly BlockingStructureLike[]): Set<string> {
  const keys = new Set<string>();
  for (const structure of structures) keys.add(`${structure.pos.x},${structure.pos.y}`);
  return keys;
}

const blockingStructureCache = new Map<string, { tick: number; structures: AnyStructure[] }>();

/** 每 tick 每房只 find 一次阻挡结构；寻路、容量与占用判断共用。 */
export function findBlockingStructures(room: Room): readonly AnyStructure[] {
  const cached = blockingStructureCache.get(room.name);
  if (cached && cached.tick === Game.time) return cached.structures;
  const structures = collectBlockingStructures(room.find(FIND_STRUCTURES));
  blockingStructureCache.set(room.name, { tick: Game.time, structures });
  return structures;
}

/**
 * 把 spawn.spawning.name 与 Memory.creeps[name] 对齐。
 * Memory 里找不到对应记录时跳过，不猜测。
 */
export function collectSpawningMemories(
  spawns: ReadonlyArray<{ spawning: { name: string } | null }>,
  creepsMemory: Readonly<Record<string, CreepMemory>>,
): CreepMemory[] {
  const memories: CreepMemory[] = [];
  for (const spawn of spawns) {
    const spawning = spawn.spawning;
    if (!spawning) continue;
    const memory = creepsMemory[spawning.name];
    if (memory) memories.push(memory);
  }
  return memories;
}

/**
 * 组装角色计数与 source 占用所需的 memory 列表：
 * 已孵化 creep 用实时对象，正在孵化的 creep 用 Memory 记录。
 * 某些引擎会让孵化中的 creep 也出现在 Game.creeps（且 spawning=true），
 * 这里以 spawning 标记排除实时侧，保证每个 creep 只计一次。
 */
export function collectCountedMemories(
  creeps: ReadonlyArray<{ spawning: boolean; memory: CreepMemory }>,
  spawningMemories: readonly CreepMemory[],
): CreepMemory[] {
  const memories: CreepMemory[] = [];
  for (const creep of creeps) {
    if (!creep.spawning) memories.push(creep.memory);
  }
  for (const memory of spawningMemories) memories.push(memory);
  return memories;
}

/**
 * 收集单个房间的快照。调用方保证每个房间每 tick 只调用一次。
 * @param creeps 归属该房间的 creep（由调用方按 Memory.room 或当前位置分组）
 */
export function collectRoomState(room: Room, creeps: Creep[]): RoomState {
  const sources = room.find(FIND_SOURCES);
  const structures = room.find(FIND_MY_STRUCTURES);
  const constructionSites = room.find(FIND_CONSTRUCTION_SITES);
  const hostiles = room.find(FIND_HOSTILE_CREEPS);
  const spawns: StructureSpawn[] = [];
  const towers: StructureTower[] = [];

  for (const structure of structures) {
    if (structure.structureType === STRUCTURE_SPAWN) {
      spawns.push(structure);
    } else if (structure.structureType === STRUCTURE_TOWER) {
      towers.push(structure);
    }
  }

  // container/road 都是中立结构，不在 FIND_MY_STRUCTURES 里；一次全结构扫描同时供取能、蓝图与维修使用。
  const allStructures = room.find(FIND_STRUCTURES);
  const containers = allStructures.filter((structure): structure is StructureContainer => structure.structureType === STRUCTURE_CONTAINER);
  const roads = allStructures.filter((structure): structure is StructureRoad => structure.structureType === STRUCTURE_ROAD);
  const droppedResources = room.find(FIND_DROPPED_RESOURCES);
  const droppedEnergy = droppedResources.filter((resource) => resource.resourceType === RESOURCE_ENERGY && resource.amount >= MIN_PICKUP_ENERGY);
  const tombstones = room.find(FIND_TOMBSTONES);

  // 没有 tower 的房间不需要维修候选，避免无谓的全结构过滤。
  const damagedStructures = towers.length > 0 ? allStructures.filter((structure) => structure.hits < structure.hitsMax) : [];
  const spawningMemories = collectSpawningMemories(spawns, Memory.creeps);

  // builder/upgrader 取 sources[0]：有 spawn 时优先离 spawn 最近的 source，无 spawn 保持原序。
  if (spawns.length > 0) {
    const spawn = spawns[0];
    sources.sort((a, b) => spawn.pos.getRangeTo(a) - spawn.pos.getRangeTo(b));
  }

  const state: RoomState = {
    room,
    creeps,
    sources,
    structures,
    constructionSites,
    hostiles,
    spawns,
    towers,
    containers,
    roads,
    droppedEnergy,
    droppedResources,
    tombstones,
    damagedStructures,
    spawningMemories,
    claimedStandKeys: new Set<string>(),
  };
  state.logistics = collectLogistics(state);
  if (room.name === WEST_ROOM) state.west = collectWestEconomy(state);
  return state;
}

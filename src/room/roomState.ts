import { coordKey } from "../utils/coord.js";
import { primeRoomPathCache } from "../utils/path.js";
import { MIN_PICKUP_ENERGY } from "./energy.js";
import { collectLogistics, type LogisticsState } from "./logistics.js";
import { computeRoomDefenseCap } from "./tower.js";

/** 每 tick 每房单次采集的只读快照，role、tower、spawn、path 共用同一份结果。 */
export interface RoomState {
  logistics?: LogisticsState;
  room: Room;
  creeps: Creep[];
  sources: Source[];
  structures: AnyOwnedStructure[];
  allStructures?: AnyStructure[];
  constructionSites: ConstructionSite[];
  hostiles: Creep[];
  spawns: StructureSpawn[];
  towers: StructureTower[];
  containers: StructureContainer[];
  links?: StructureLink[];
  labs?: StructureLab[];
  extractor?: StructureExtractor;
  mineral?: Mineral;
  roads?: StructureRoad[];
  roadKeys?: ReadonlySet<string>;
  droppedEnergy: Resource[];
  droppedResources?: Resource[];
  tombstones: Tombstone[];
  damagedStructures: AnyStructure[];
  spawningMemories: CreepMemory[];
  defenseRepairCap?: number;
  spawnReserve?: number;
  claimedStandKeys?: Set<string>;
}

const WALKABLE_STRUCTURE_TYPES: Readonly<Record<string, true>> = {
  road: true,
  container: true,
  rampart: true,
  extractor: true,
};

export function isWalkableStructureType(structureType: string): boolean {
  return WALKABLE_STRUCTURE_TYPES[structureType] === true;
}

export interface BlockingStructureLike {
  structureType: string;
  pos: { x: number; y: number };
}

export function collectBlockingStructures<T extends BlockingStructureLike>(structures: readonly T[]): T[] {
  return structures.filter((structure) => !isWalkableStructureType(structure.structureType));
}

export function collectBlockingStructureKeys(structures: readonly BlockingStructureLike[]): Set<string> {
  const keys = new Set<string>();
  for (const structure of structures) keys.add(coordKey(structure.pos));
  return keys;
}

const blockingStructureCache = new Map<string, { tick: number; structures: AnyStructure[] }>();

/** 每 tick 每房复用 collectRoomState 已采集的阻挡结构；外部单独调用时按 tick 兜底缓存。 */
export function findBlockingStructures(room: Room): readonly AnyStructure[] {
  const cached = blockingStructureCache.get(room.name);
  if (cached && cached.tick === Game.time) return cached.structures;
  const structures = collectBlockingStructures(room.find(FIND_STRUCTURES));
  blockingStructureCache.set(room.name, { tick: Game.time, structures });
  return structures;
}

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

export function collectCountedMemories(
  creeps: ReadonlyArray<{ spawning: boolean; memory: CreepMemory }>,
  spawningMemories: readonly CreepMemory[],
): CreepMemory[] {
  const memories: CreepMemory[] = [];
  for (const creep of creeps) {
    if (!creep.spawning && creep.memory.controlMode !== "manual") memories.push(creep.memory);
  }
  for (const memory of spawningMemories) {
    if (memory.controlMode !== "manual") memories.push(memory);
  }
  return memories;
}

export function collectRoomState(room: Room, creeps: Creep[]): RoomState {
  const sources = room.find(FIND_SOURCES);
  const allStructures = room.find(FIND_STRUCTURES);
  const constructionSites = room.find(FIND_CONSTRUCTION_SITES);
  const hostiles = room.find(FIND_HOSTILE_CREEPS);

  // 单次遍历全房结构，同时产出己方结构、spawn、tower、container、road、阻挡结构与受损列表。
  const structures: AnyOwnedStructure[] = [];
  const spawns: StructureSpawn[] = [];
  const towers: StructureTower[] = [];
  const containers: StructureContainer[] = [];
  const links: StructureLink[] = [];
  const labs: StructureLab[] = [];
  let extractor: StructureExtractor | undefined;
  const roads: StructureRoad[] = [];
  const roadKeys = new Set<string>();
  const blockingStructures: AnyStructure[] = [];
  const damagedStructures: AnyStructure[] = [];

  for (const s of allStructures) {
    if ("my" in s && s.my) {
      structures.push(s as AnyOwnedStructure);
      if (s.structureType === STRUCTURE_SPAWN) spawns.push(s as StructureSpawn);
      else if (s.structureType === STRUCTURE_TOWER) towers.push(s as StructureTower);
      else if (s.structureType === STRUCTURE_LINK) links.push(s as StructureLink);
      else if (s.structureType === STRUCTURE_LAB) labs.push(s as StructureLab);
      else if (s.structureType === STRUCTURE_EXTRACTOR) extractor = s as StructureExtractor;
    }
    if (s.structureType === STRUCTURE_CONTAINER) containers.push(s as StructureContainer);
    else if (s.structureType === STRUCTURE_ROAD) {
      roads.push(s as StructureRoad);
      roadKeys.add(coordKey(s.pos));
    }
    if (!isWalkableStructureType(s.structureType)) blockingStructures.push(s);
    if (s.hits < s.hitsMax) damagedStructures.push(s);
  }

  // 直接喂给阻塞与寻路缓存，本 tick 后续不再重复触发 FIND_STRUCTURES / FIND_CONSTRUCTION_SITES。
  blockingStructureCache.set(room.name, { tick: Game.time, structures: blockingStructures });
  primeRoomPathCache(room.name, roads, constructionSites, blockingStructures);

  const droppedResources = room.find(FIND_DROPPED_RESOURCES);
  const droppedEnergy = droppedResources.filter((r) => r.resourceType === RESOURCE_ENERGY && r.amount >= MIN_PICKUP_ENERGY);
  const tombstones = room.find(FIND_TOMBSTONES);
  const mineral = typeof FIND_MINERALS !== "undefined" ? room.find(FIND_MINERALS)?.[0] : undefined;
  const spawningMemories = collectSpawningMemories(spawns, Memory.creeps);

  if (spawns.length > 0) {
    const spawn = spawns[0];
    sources.sort((a, b) => spawn.pos.getRangeTo(a) - spawn.pos.getRangeTo(b));
  }

  const energyReserve = (room.storage?.store[RESOURCE_ENERGY] ?? 0) + containers.reduce((sum, c) => sum + c.store[RESOURCE_ENERGY], 0);
  const defenseRepairCap = computeRoomDefenseCap({
    rcl: room.controller?.level ?? 0,
    energyReserve,
    hasConstructionSites: constructionSites.some((s) => s.my),
    damagedStructures,
  });

  const state: RoomState = {
    room,
    creeps,
    sources,
    structures,
    allStructures,
    constructionSites,
    hostiles,
    spawns,
    towers,
    containers,
    links,
    labs,
    extractor,
    mineral,
    roads,
    roadKeys,
    droppedEnergy,
    droppedResources,
    tombstones,
    damagedStructures,
    spawningMemories,
    defenseRepairCap,
    claimedStandKeys: new Set<string>(),
  };
  state.logistics = collectLogistics(state);
  return state;
}

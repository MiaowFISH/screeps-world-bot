import { cleanInactiveRoomMemory, findDeadCreepMemoryNames, migrateMemory } from "./memory.js";
import * as BuilderRole from "./role/builder.js";
import * as HarvesterRole from "./role/harvester.js";
import { runLogisticsWorker } from "./role/logisticsWorker.js";
import * as UpgraderRole from "./role/upgrader.js";
import { runWestSupport } from "./role/westSupport.js";
import { runWestWorker } from "./role/westWorkers.js";
import { planConstruction } from "./room/build.js";
import { isRoomEnabled } from "./room/config.js";
import { parkedControllerCarrierTile } from "./room/logistics.js";
import { collectRoomState, type RoomState } from "./room/roomState.js";
import { runSpawn } from "./room/spawn.js";
import { runTower } from "./room/tower.js";
import { collectWestExpansion } from "./room/westExpansion.js";
import { WEST_HOME } from "./room/westLayout.js";
import { buildMemoryStats } from "./stats.js";
import { CreepRole } from "./types.js";
import { getMovementStats } from "./utils/path.js";
import { flushMovement, reserveMovementTile } from "./utils/traffic.js";

type RoleRunner = (creep: Creep, state: RoomState) => void;

const EMPTY_CREEPS: Creep[] = [];

/** 旧 Memory 里没有归属字段的 creep 回退到当前位置。 */
function groupCreepsByRoom(creeps: Creep[]): Map<string, Creep[]> {
  const byRoom = new Map<string, Creep[]>();
  for (const creep of creeps) {
    const roomName = creep.memory.room ?? creep.room.name;
    const list = byRoom.get(roomName);
    if (list) list.push(creep);
    else byRoom.set(roomName, [creep]);
  }
  return byRoom;
}

/** 所有 spawn 正在孵化的 creep 名；官方 MMO 引擎不会把这些 creep 放进 Game.creeps。 */
function collectSpawningNames(): Set<string> {
  const names = new Set<string>();
  for (const name in Game.spawns) {
    const spawning = Game.spawns[name].spawning;
    if (spawning) names.add(spawning.name);
  }
  return names;
}

/** 必须先收集 spawningNames 再清理，否则官方引擎上会删掉孵化中 creep 的 Memory。 */
function cleanDeadCreepMemory(spawningNames: ReadonlySet<string>): void {
  const deadNames = findDeadCreepMemoryNames(Object.keys(Memory.creeps), new Set(Object.keys(Game.creeps)), spawningNames);
  for (const name of deadNames) {
    delete Memory.creeps[name];
  }
}

function getRoleRunner(role: string | undefined): RoleRunner | undefined {
  if (role === CreepRole.HARVESTER) return HarvesterRole.run;
  if (role === CreepRole.BUILDER) return BuilderRole.run;
  if (role === CreepRole.UPGRADER) return UpgraderRole.run;
  return undefined;
}

function writeStats(states: RoomState[], creepCount: number): void {
  const rooms = states.map((state) => ({
    name: state.room.name,
    rcl: state.room.controller?.level ?? 0,
    energyAvailable: state.room.energyAvailable,
    energyCapacityAvailable: state.room.energyCapacityAvailable,
  }));

  // used 放在最后取，包含本 tick 全部逻辑的开销。
  const stats = buildMemoryStats(Game.time, { used: Game.cpu.getUsed(), limit: Game.cpu.limit, bucket: Game.cpu.bucket }, creepCount, rooms);
  stats.movement = getMovementStats();
  Memory.stats = stats;
}

/** 本 tick 没有活跃房的 creep；按房间线性距离找最近的己方房间。 */
function findNearestActiveRoom(creep: Creep, states: readonly RoomState[]): string | undefined {
  let best: string | undefined;
  let bestDistance = Infinity;
  for (const state of states) {
    const distance = Game.map.getRoomLinearDistance(creep.room.name, state.room.name);
    if (distance < bestDistance) {
      best = state.room.name;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * 孤儿 creep（Memory.room 没有对应 RoomState，例如房间被关闭或 controller 丢失）：
 * - 有活跃房：迁过去；已在目标房就改归属并清掉旧房间目标，下一 tick 由 role 接管；
 * - 没有活跃房：suicide，避免永久占用 CPU 与 Memory。
 */
function handleOrphanCreeps(creeps: readonly Creep[], states: readonly RoomState[]): void {
  const activeRoomNames = new Set(states.map((state) => state.room.name));

  for (const creep of creeps) {
    if (activeRoomNames.has(creep.memory.room ?? creep.room.name)) continue;

    if (states.length === 0) {
      console.log(`[orphan] ${creep.name} (${creep.room.name}): no active room, recycling`);
      creep.suicide();
      continue;
    }

    const target = findNearestActiveRoom(creep, states);
    if (!target) continue;
    if (creep.room.name === target) {
      creep.memory.room = target;
      if (creep.memory.role === CreepRole.WORKER || creep.memory.role === CreepRole.KEEPER) creep.memory.role = CreepRole.BUILDER;
      delete creep.memory.sourceId;
      delete creep.memory.miningSpot;
      delete creep.memory.logisticsJob;
      delete creep.memory.logisticsMine;
      delete creep.memory.westSupport;
      delete creep.memory.westJob;
      delete creep.memory.stuck;
      delete creep.memory.energyWaitTicks;
      console.log(`[orphan] ${creep.name}: adopted by ${target}`);
      continue;
    }
    // 跨房时不提前改归属，避免 role 在目标房快照上跨房执行；先走向房中心。
    creep.moveTo(new RoomPosition(25, 25, target));
  }
}

function runTick(): void {
  migrateMemory(Memory);
  const spawningNames = collectSpawningNames();
  cleanDeadCreepMemory(spawningNames);

  const creeps = Object.values(Game.creeps);
  const creepsByRoom = groupCreepsByRoom(creeps);

  // 只处理己方 controller 的房间；没有 spawn 的房也照常跑 tower 与 role。
  const states: RoomState[] = [];
  for (const roomName in Game.rooms) {
    const room = Game.rooms[roomName];
    if (!room.controller?.my) continue;
    if (!isRoomEnabled(Memory, room.name)) continue;
    const state = collectRoomState(room, creepsByRoom.get(room.name) ?? EMPTY_CREEPS);
    const occupiedDock = parkedControllerCarrierTile(state.logistics);
    if (occupiedDock) reserveMovementTile(room.name, occupiedDock);
    states.push(state);
  }

  cleanInactiveRoomMemory(
    Memory,
    states.map((state) => state.room.name),
  );

  handleOrphanCreeps(creeps, states);
  const westExpansion = collectWestExpansion(states);

  for (const state of states) {
    for (const tower of state.towers) {
      runTower(tower, state.hostiles, state.damagedStructures);
    }
    planConstruction(state);
    runSpawn(state, state.room.name === WEST_HOME ? westExpansion?.next : undefined);
  }

  for (const state of states) {
    for (const creep of state.creeps) {
      if (creep.spawning) continue;
      if (runWestSupport(creep, state, westExpansion) || runWestWorker(creep, state)) continue;
      if (runLogisticsWorker(creep, state)) continue;
      getRoleRunner(creep.memory.role)?.(creep, state);
    }
  }

  flushMovement();
  writeStats(states, Object.keys(Memory.creeps).length);
}

export const loop = (): void => {
  try {
    runTick();
  } catch (error) {
    // 保留异常可见性：先记录完整堆栈，再抛回引擎，tick 判定仍为失败。
    console.log(`[loop] tick ${Game.time} failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    throw error;
  }
};

import { cleanInactiveRoomMemory, findDeadCreepMemoryNames, migrateMemory } from "./memory.js";
import * as BuilderRole from "./role/builder.js";
import { runFixedRole } from "./role/fixed.js";
import * as HarvesterRole from "./role/harvester.js";
import { runExpansionCreeps } from "./role/pioneer.js";
import * as UpgraderRole from "./role/upgrader.js";
import { planConstruction } from "./room/build.js";
import { isRoomEnabled } from "./room/config.js";
import { getExpansionPlan, runExpansionSpawn } from "./room/expansion.js";
import { runRoomLinks } from "./room/link.js";
import { parkedControllerCarrierTile } from "./room/logistics.js";
import { collectRoomState, type RoomState } from "./room/roomState.js";
import { runSpawn } from "./room/spawn.js";
import { runTower } from "./room/tower.js";
import { buildMemoryStats } from "./stats.js";
import { CreepRole } from "./types.js";
import { getMovementStats } from "./utils/path.js";
import { flushMovement, reserveMovementTile } from "./utils/traffic.js";

type RoleRunner = (creep: Creep, state: RoomState) => void;
const EMPTY_CREEPS: Creep[] = [];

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

function cleanDeadCreepMemory(spawningNames: ReadonlySet<string>): void {
  const deadNames = findDeadCreepMemoryNames(Object.keys(Memory.creeps), new Set(Object.keys(Game.creeps)), spawningNames);
  for (const name of deadNames) delete Memory.creeps[name];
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
  const stats = buildMemoryStats(Game.time, { used: Game.cpu.getUsed(), limit: Game.cpu.limit, bucket: Game.cpu.bucket }, creepCount, rooms);
  stats.movement = getMovementStats();
  Memory.stats = stats;
}

function isExpansionRole(role: string | undefined): boolean {
  return role === CreepRole.CLAIMER || role === CreepRole.PIONEER;
}

function handleOrphanCreeps(creeps: readonly Creep[], states: readonly RoomState[]): void {
  if (states.length === 0) return;
  const active = new Set(states.map((s) => s.room.name));

  for (const creep of creeps) {
    if (creep.memory.controlMode === "manual") continue;
    if (isExpansionRole(creep.memory.role)) continue;
    if (active.has(creep.memory.room ?? creep.room.name)) continue;
    let target: string | undefined;
    let bestDistance = Infinity;
    for (const state of states) {
      const d = Game.map.getRoomLinearDistance(creep.room.name, state.room.name);
      if (d < bestDistance) {
        bestDistance = d;
        target = state.room.name;
      }
    }
    if (!target) continue;
    if (creep.room.name === target) {
      creep.memory.room = target;
      if (creep.memory.role === CreepRole.WORKER) creep.memory.role = CreepRole.BUILDER;
      delete creep.memory.sourceId;
      delete creep.memory.miningSpot;
      delete creep.memory.logisticsJob;
      delete creep.memory.logisticsMine;
      delete creep.memory.westJob;
      delete creep.memory.stuck;
      delete creep.memory.energyWaitTicks;
      console.log(`[orphan] ${creep.name}: adopted by ${target}`);
      continue;
    }
    creep.moveTo(new RoomPosition(25, 25, target));
  }
}

function runTick(): void {
  migrateMemory(Memory);
  const spawningNames = collectSpawningNames();
  cleanDeadCreepMemory(spawningNames);

  const creeps = Object.values(Game.creeps);
  const creepsByRoom = groupCreepsByRoom(creeps);

  const states: RoomState[] = [];
  for (const roomName in Game.rooms) {
    const room = Game.rooms[roomName];
    if (!room.controller?.my || !isRoomEnabled(Memory, room.name)) continue;
    const state = collectRoomState(room, creepsByRoom.get(room.name) ?? EMPTY_CREEPS);
    const occupiedDock = parkedControllerCarrierTile(state.logistics);
    if (occupiedDock) reserveMovementTile(room.name, occupiedDock);
    states.push(state);
  }

  handleOrphanCreeps(creeps, states);
  const expansionPlan = getExpansionPlan(Memory);

  for (const state of states) {
    for (const tower of state.towers) runTower(tower, state.hostiles, state.damagedStructures, state.defenseRepairCap);
    runRoomLinks(state);
    planConstruction(state);
    runSpawn(state);
    runExpansionSpawn(state, states.length, spawningNames);
  }

  runExpansionCreeps(creeps, expansionPlan);

  for (const state of states) {
    for (const creep of state.creeps) {
      if (creep.spawning) continue;
      if (creep.memory.controlMode === "manual" || isExpansionRole(creep.memory.role)) continue;
      if (runFixedRole(creep, state)) continue;
      getRoleRunner(creep.memory.role)?.(creep, state);
    }
  }

  flushMovement();
  cleanInactiveRoomMemory(
    Memory,
    states.map((state) => state.room.name),
  );
  writeStats(states, Object.keys(Memory.creeps).length);
}

export const loop = (): void => {
  try {
    runTick();
  } catch (error) {
    console.log(`[loop] tick ${Game.time} failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    throw error;
  }
};

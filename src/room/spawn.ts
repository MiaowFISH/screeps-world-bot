import { CreepRole } from "../types.js";
import { getBodyCost, getBuilderBody, getCreepBody } from "../utils/body.js";
import { buildMovementMatrix, countBodyParts } from "../utils/path.js";
import { calculateBuilderDemand } from "./buildDemand.js";
import { SPAWN_ENERGY_RESERVE } from "./energy.js";
import { runLogisticsSpawn } from "./logistics.js";
import { collectBlockingStructureKeys, collectCountedMemories, findBlockingStructures, type RoomState } from "./roomState.js";

export interface RoleTargets {
  harvester: number;
  builder: number;
  upgrader: number;
}

export type RoleCounts = Record<CreepRole.HARVESTER | CreepRole.BUILDER | CreepRole.UPGRADER, number>;

export function getRoleTargets(capacity: number): RoleTargets {
  if (capacity <= 300) return { harvester: 2, builder: 1, upgrader: 1 };
  if (capacity <= 550) return { harvester: 4, builder: 1, upgrader: 1 };
  return { harvester: 4, builder: 2, upgrader: 2 };
}

export function countRoles(memories: readonly CreepMemory[]): RoleCounts {
  const counts: RoleCounts = { [CreepRole.HARVESTER]: 0, [CreepRole.BUILDER]: 0, [CreepRole.UPGRADER]: 0 };
  for (const m of memories) {
    if (m.role === CreepRole.HARVESTER) counts[CreepRole.HARVESTER] += 1;
    else if (m.role === CreepRole.BUILDER) counts[CreepRole.BUILDER] += 1;
    else if (m.role === CreepRole.UPGRADER) counts[CreepRole.UPGRADER] += 1;
  }
  return counts;
}

export function pickRole(counts: RoleCounts, targets: RoleTargets): CreepRole | undefined {
  if (counts[CreepRole.HARVESTER] < targets.harvester) return CreepRole.HARVESTER;
  if (counts[CreepRole.BUILDER] < targets.builder) return CreepRole.BUILDER;
  if (counts[CreepRole.UPGRADER] < targets.upgrader) return CreepRole.UPGRADER;
  return undefined;
}

export const BODY_WAIT_TICKS = 100;

export interface BodyWaitInput {
  energyAvailable: number;
  targetBodyCost: number;
  harvesterCount: number;
  waitSince: number | undefined;
  now: number;
}

export function shouldWaitForBody(input: BodyWaitInput): boolean {
  if (input.energyAvailable >= input.targetBodyCost || input.harvesterCount <= 0) return false;
  return input.waitSince === undefined || input.now - input.waitSince < BODY_WAIT_TICKS;
}

export function pickIdleSpawn<T extends { spawning: unknown }>(spawns: readonly T[]): T | undefined {
  return spawns.find((s) => !s.spawning);
}

const EMPTY_KEYS: ReadonlySet<string> = new Set();

export function countWalkableNeighbors(
  terrain: { wall: ReadonlySet<string> },
  source: { x: number; y: number },
  blocked: ReadonlySet<string> = EMPTY_KEYS,
): number {
  let count = 0;
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx === 0 && dy === 0) continue;
      const x = source.x + dx;
      const y = source.y + dy;
      if (x < 1 || x > 48 || y < 1 || y > 48) continue;
      const key = `${x},${y}`;
      if (!terrain.wall.has(key) && !blocked.has(key)) count += 1;
    }
  }
  return count;
}

export const SOURCE_WORK_CAP = 6;

export function countSourceWork(memories: readonly CreepMemory[]): Map<string, number> {
  const work = new Map<string, number>();
  for (const m of memories) {
    if (m.role === CreepRole.HARVESTER && m.sourceId) work.set(m.sourceId, (work.get(m.sourceId) ?? 0) + (m.workParts ?? 1));
  }
  return work;
}

export interface SourceCandidate {
  id: string;
  cost: number;
  capacity: number;
  assigned: number;
  assignedWork: number;
  incomplete: boolean;
}

const loggedIncomplete = new Set<string>();

export function pickSource(candidates: readonly SourceCandidate[], incomingWork = 1): string | undefined {
  const reachable = candidates.filter((c) => !c.incomplete);
  let best: SourceCandidate | undefined;
  let bestScore = Infinity;

  for (const c of reachable) {
    if (c.capacity > 0 && c.assigned === 0 && c.cost < bestScore) {
      best = c;
      bestScore = c.cost;
    }
  }
  if (best) return best.id;

  bestScore = Infinity;
  for (const c of reachable) {
    if (c.assigned >= c.capacity || c.assignedWork + incomingWork > SOURCE_WORK_CAP) continue;
    const score = c.cost * (c.assignedWork + incomingWork);
    if (score < bestScore) {
      best = c;
      bestScore = score;
    }
  }
  if (best) return best.id;

  if (reachable.length === 0 && candidates.length > 0) {
    const key = candidates
      .map((c) => c.id)
      .sort()
      .join(",");
    if (!loggedIncomplete.has(key)) {
      loggedIncomplete.add(key);
      console.log(`[spawn] no reachable source; falling back to least assigned: ${key}`);
    }
  }
  for (const c of reachable.length > 0 ? reachable : candidates) {
    if (!best || c.assignedWork < best.assignedWork) best = c;
  }
  return best?.id;
}

export function countSourceCapacity(room: Room, source: Source, blocked: ReadonlySet<string> = EMPTY_KEYS): number {
  const terrain = room.getTerrain();
  const wall = new Set<string>();
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx === 0 && dy === 0) continue;
      const x = source.pos.x + dx;
      const y = source.pos.y + dy;
      if (x >= 1 && x <= 48 && y >= 1 && y <= 48 && (terrain.get(x, y) & TERRAIN_MASK_WALL) !== 0) wall.add(`${x},${y}`);
    }
  }
  return countWalkableNeighbors({ wall }, source.pos, blocked);
}

function buildSourceCandidates(
  state: RoomState,
  spawn: StructureSpawn,
  memories: readonly CreepMemory[],
  moveParts: number,
  nonMoveParts: number,
): SourceCandidate[] {
  const assigned = new Map<string, number>();
  const work = countSourceWork(memories);
  for (const m of memories) {
    if (m.role === CreepRole.HARVESTER && m.sourceId) assigned.set(m.sourceId, (assigned.get(m.sourceId) ?? 0) + 1);
  }
  const blocked = collectBlockingStructureKeys(findBlockingStructures(state.room));
  const matrix = buildMovementMatrix(state.room, moveParts, nonMoveParts);
  const roomCallback = (name: string) => (name === state.room.name ? matrix : false);
  return state.sources.map((source) => {
    const res = PathFinder.search(spawn.pos, { pos: source.pos, range: 1 }, { plainCost: 1, swampCost: 1, roomCallback });
    return {
      id: source.id,
      cost: res.cost,
      capacity: countSourceCapacity(state.room, source, blocked),
      assigned: assigned.get(source.id) ?? 0,
      assignedWork: work.get(source.id) ?? 0,
      incomplete: res.incomplete,
    };
  });
}

export function runSpawn(state: RoomState): void {
  for (const spawn of state.spawns) {
    if (!spawn.spawning) continue;
    const creep = Game.creeps[spawn.spawning.name];
    if (creep) spawn.room.visual.text(`🛠️${creep.memory.role ?? "?"}`, spawn.pos.x + 1, spawn.pos.y, { align: "left", opacity: 0.8 });
  }
  if (runLogisticsSpawn(state)) return;

  const memories = collectCountedMemories(state.creeps, state.spawningMemories);
  const counts = countRoles(memories);
  const maxBuilderBody = getBuilderBody(state.room.energyCapacityAvailable, 50, 1);
  const maxBuilderWorkParts = maxBuilderBody.filter((part) => part === WORK).length;
  const minimumBuilderWorkParts = Math.min(5, maxBuilderWorkParts);
  const pendingBuilders = state.spawningMemories.filter((memory) => memory.controlMode !== "manual" && memory.role === CreepRole.BUILDER);
  counts[CreepRole.BUILDER] =
    pendingBuilders.length +
    state.creeps.filter(
      (creep) =>
        !creep.spawning &&
        creep.memory.controlMode !== "manual" &&
        creep.memory.role === CreepRole.BUILDER &&
        (creep.getActiveBodyparts?.(WORK) ?? creep.memory.workParts ?? 1) > 0,
    ).length;
  const builderDemand = calculateBuilderDemand(
    (state.constructionSites ?? []).filter((site) => site.my),
    state.creeps
      .filter((creep) => !creep.spawning && creep.memory.controlMode !== "manual" && creep.memory.role === CreepRole.BUILDER)
      .map((builder) => ({
        workParts: builder.getActiveBodyparts?.(WORK) ?? builder.memory.workParts ?? 1,
        ticksToLive: builder.ticksToLive,
      })),
    pendingBuilders.map((memory) => memory.workParts ?? 1),
    maxBuilderWorkParts,
    maxBuilderBody.length * CREEP_SPAWN_TIME,
  );
  const targets = getRoleTargets(state.room.energyCapacityAvailable);
  targets.builder = builderDemand.targetBuilderCount;
  const role = pickRole(counts, targets);
  const roomMemory = ((Memory.rooms ??= {})[state.room.name] ??= {});
  if (!role) {
    delete roomMemory.spawnWaitSince;
    state.spawnReserve = SPAWN_ENERGY_RESERVE;
    return;
  }

  const targetBody =
    role === CreepRole.BUILDER
      ? getBuilderBody(state.room.energyCapacityAvailable, builderDemand.workPartsToSpawn, minimumBuilderWorkParts)
      : getCreepBody(role, state.room.energyCapacityAvailable);
  const targetBodyCost = getBodyCost(targetBody);
  const spawn = pickIdleSpawn(state.spawns);
  if (!spawn) {
    state.spawnReserve = Math.max(SPAWN_ENERGY_RESERVE, targetBodyCost);
    return;
  }

  const available = state.room.energyAvailable;
  if (
    shouldWaitForBody({
      energyAvailable: available,
      targetBodyCost,
      harvesterCount: counts[CreepRole.HARVESTER],
      waitSince: roomMemory.spawnWaitSince,
      now: Game.time,
    })
  ) {
    roomMemory.spawnWaitSince ??= Game.time;
    state.spawnReserve = targetBodyCost;
    return;
  }

  delete roomMemory.spawnWaitSince;
  state.spawnReserve = SPAWN_ENERGY_RESERVE;
  const body = role === CreepRole.BUILDER ? getBuilderBody(available, builderDemand.workPartsToSpawn, minimumBuilderWorkParts) : getCreepBody(role, available);
  if (body.length === 0) {
    state.spawnReserve = Math.max(state.spawnReserve, targetBodyCost);
    roomMemory.spawnWaitSince ??= Game.time;
    return;
  }
  const memory: CreepMemory = { role, room: state.room.name };
  if (role === CreepRole.BUILDER) memory.workParts = body.filter((part) => part === WORK).length;
  if (role === CreepRole.HARVESTER) {
    const { moveParts, nonMoveParts } = countBodyParts(body);
    const workParts = body.filter((p) => p === WORK).length;
    memory.sourceId = pickSource(buildSourceCandidates(state, spawn, memories, moveParts, nonMoveParts), workParts);
    memory.workParts = workParts;
  }
  const name = `${role}_${state.room.name}_${Game.time}`;
  const result = spawn.spawnCreep(body, name, { memory });
  if (result === OK) console.log(`[spawn] ${state.room.name}/${spawn.name} -> ${name}`);
  else if (result !== ERR_NOT_ENOUGH_ENERGY) console.log(`[spawn] ${state.room.name}/${spawn.name} -> ${name} failed: ${result}`);
}

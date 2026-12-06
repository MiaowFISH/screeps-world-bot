import { CreepRole, type WestDispatch } from "../types.js";
import { getBodyCost, getCreepBody } from "../utils/body.js";
import { buildMovementMatrix, countBodyParts } from "../utils/path.js";
import { SPAWN_ENERGY_RESERVE } from "./energy.js";
import { runLogisticsSpawn } from "./logistics.js";
import { collectBlockingStructureKeys, collectCountedMemories, findBlockingStructures, type RoomState } from "./roomState.js";
import { runWestSpawn } from "./westEconomy.js";

/**
 * 人口目标按 energyCapacityAvailable 分档：
 * <=300（RCL1）：2H/1B/1U；301-550（RCL2）：4H/1B/1U；>550（RCL3+）：4H/2B/2U。
 * 两个 source 各 2 个 harvester，避免一个 source 排队、另一个空闲。
 */
const SpawnConfig = {
  EARLY_HARVESTERS: 2,
  EARLY_BUILDERS: 1,
  EARLY_UPGRADERS: 1,

  MID_HARVESTERS: 4,
  MID_BUILDERS: 1,
  MID_UPGRADERS: 1,

  MAX_HARVESTERS: 4,
  MAX_BUILDERS: 2,
  MAX_UPGRADERS: 2,

  EARLY_ENERGY_THRESHOLD: 300,
  MID_ENERGY_THRESHOLD: 550,
};

export interface RoleTargets {
  harvester: number;
  builder: number;
  upgrader: number;
}

export type RoleCounts = Record<CreepRole.HARVESTER | CreepRole.BUILDER | CreepRole.UPGRADER, number>;

/** 根据房间能量容量决定人口目标。 */
export function getRoleTargets(energyCapacityAvailable: number): RoleTargets {
  if (energyCapacityAvailable <= SpawnConfig.EARLY_ENERGY_THRESHOLD) {
    return {
      harvester: SpawnConfig.EARLY_HARVESTERS,
      builder: SpawnConfig.EARLY_BUILDERS,
      upgrader: SpawnConfig.EARLY_UPGRADERS,
    };
  }
  if (energyCapacityAvailable <= SpawnConfig.MID_ENERGY_THRESHOLD) {
    return {
      harvester: SpawnConfig.MID_HARVESTERS,
      builder: SpawnConfig.MID_BUILDERS,
      upgrader: SpawnConfig.MID_UPGRADERS,
    };
  }
  return {
    harvester: SpawnConfig.MAX_HARVESTERS,
    builder: SpawnConfig.MAX_BUILDERS,
    upgrader: SpawnConfig.MAX_UPGRADERS,
  };
}

/** 统计一组 creep memory 的三个已知角色数量；未知角色忽略。 */
export function countRoles(memories: readonly CreepMemory[]): RoleCounts {
  const counts: RoleCounts = {
    [CreepRole.HARVESTER]: 0,
    [CreepRole.BUILDER]: 0,
    [CreepRole.UPGRADER]: 0,
  };
  for (const memory of memories) {
    if (memory.role === CreepRole.HARVESTER) counts[CreepRole.HARVESTER] += 1;
    else if (memory.role === CreepRole.BUILDER) counts[CreepRole.BUILDER] += 1;
    else if (memory.role === CreepRole.UPGRADER) counts[CreepRole.UPGRADER] += 1;
  }
  return counts;
}

/** 按优先级挑选下一个要生产的角色；人口已达标时返回 undefined。 */
export function pickRole(counts: RoleCounts, targets: RoleTargets): CreepRole | undefined {
  if (counts[CreepRole.HARVESTER] < targets.harvester) return CreepRole.HARVESTER;
  if (counts[CreepRole.BUILDER] < targets.builder) return CreepRole.BUILDER;
  if (counts[CreepRole.UPGRADER] < targets.upgrader) return CreepRole.UPGRADER;
  return undefined;
}

/** 攒目标身体成本的等待上限；超时后用当前能量能负担的身体，避免无限等待。 */
export const BODY_WAIT_TICKS = 100;

export interface BodyWaitInput {
  energyAvailable: number;
  /** 按房间能量容量算出的目标身体成本。 */
  targetBodyCost: number;
  harvesterCount: number;
  /** 本轮等待开始的 tick；undefined 表示本轮还没开始等。 */
  waitSince: number | undefined;
  now: number;
}

/**
 * 是否继续等目标身体：
 * - 当前能量已经够目标成本：不等；
 * - 没有 harvester：立即产兵。这是恢复边界，避免全灭 + 低能量时死锁；
 * - 等待超过 BODY_WAIT_TICKS：立即产兵，避免一直等不到。
 */
export function shouldWaitForBody(input: BodyWaitInput): boolean {
  if (input.energyAvailable >= input.targetBodyCost) return false;
  if (input.harvesterCount <= 0) return false;
  if (input.waitSince === undefined) return true;
  return input.now - input.waitSince < BODY_WAIT_TICKS;
}

/** 返回第一个空闲 spawn；全部在孵化中时返回 undefined。 */
export function pickIdleSpawn<T extends { spawning: unknown }>(spawns: readonly T[]): T | undefined {
  for (const spawn of spawns) {
    if (!spawn.spawning) return spawn;
  }
  return undefined;
}

/** source 8 邻域的可走地形：只记录墙，未记录的格子视为可走。 */
export interface NeighborTerrain {
  wall: ReadonlySet<string>;
}

const EMPTY_KEYS: ReadonlySet<string> = new Set<string>();

/**
 * 统计 source 周围 8 邻域中可站的格子数（即理论可采矿站位）。
 * @param blocked 被 blocking structure（constructedWall/spawn/extension/tower/storage 等）占用的坐标
 */
export function countWalkableNeighbors(terrain: NeighborTerrain, source: { x: number; y: number }, blocked: ReadonlySet<string> = EMPTY_KEYS): number {
  let count = 0;
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx === 0 && dy === 0) continue;
      const x = source.x + dx;
      const y = source.y + dy;
      if (x < 1 || x > 48 || y < 1 || y > 48) continue;
      const key = `${x},${y}`;
      if (terrain.wall.has(key) || blocked.has(key)) continue;
      count += 1;
    }
  }
  return count;
}

/** 每个 source 的目标 WORK 部件上限：source 平均 10 能量/tick，再多 WORK 也挖不出来。 */
export const SOURCE_WORK_CAP = 6;

/** 统计每个 source 已分配的 harvester WORK 部件数；旧 Memory 没有 workParts 时按 1 计。 */
export function countSourceWork(memories: readonly CreepMemory[]): Map<string, number> {
  const workBySource = new Map<string, number>();
  for (const memory of memories) {
    if (memory.role !== CreepRole.HARVESTER) continue;
    const sourceId = memory.sourceId;
    if (!sourceId) continue;
    workBySource.set(sourceId, (workBySource.get(sourceId) ?? 0) + (memory.workParts ?? 1));
  }
  return workBySource;
}

export interface SourceCandidate {
  id: string;
  cost: number;
  capacity: number;
  assigned: number;
  /** 已分配的 WORK 部件数；平衡按它算，而不是按人头。 */
  assignedWork: number;
  /** PathFinder 未找到完整路径：harvester 不应被绑到该 source。 */
  incomplete: boolean;
}

const loggedIncompleteFallback = new Set<string>();

/**
 * 选择下一个 harvester 的 source，按已分配 WORK 部件数平衡（target cap SOURCE_WORK_CAP）：
 * 1. 优先保证每个可用 source 至少一人：在 !incomplete && capacity > 0 && assigned === 0 中取 cost 最小；
 * 2. 没有未分配 source 时，在 !incomplete、assigned < capacity 且加上新 WORK 不超上限的候选中，
 *    最小化 cost * (assignedWork + incomingWork)；
 * 3. 完整路径全满时回退到其中 assignedWork 最少者，不主动选不可达 source；
 * 4. 所有 source 都 incomplete 时回退到 assignedWork 最少者，并按 source 集合只记一次日志。
 * @param incomingWork 即将产出的 harvester WORK 部件数；默认按 1 计
 */
export function pickSource(candidates: readonly SourceCandidate[], incomingWork = 1): string | undefined {
  const reachable = candidates.filter((candidate) => !candidate.incomplete);
  let best: SourceCandidate | undefined;
  let bestScore = Infinity;

  // 先让每个可达且还有空位的 source 至少分到一名 harvester，避免近处高容量 source 一直垄断。
  for (const candidate of reachable) {
    if (candidate.capacity > 0 && candidate.assigned === 0 && candidate.cost < bestScore) {
      best = candidate;
      bestScore = candidate.cost;
    }
  }
  if (best) return best.id;

  bestScore = Infinity;
  for (const candidate of reachable) {
    if (candidate.assigned >= candidate.capacity) continue;
    if (candidate.assignedWork + incomingWork > SOURCE_WORK_CAP) continue;
    const score = candidate.cost * (candidate.assignedWork + incomingWork);
    if (score < bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  if (best) return best.id;

  if (reachable.length === 0 && candidates.length > 0) {
    const key = candidates
      .map((candidate) => candidate.id)
      .sort()
      .join(",");
    if (!loggedIncompleteFallback.has(key)) {
      loggedIncompleteFallback.add(key);
      console.log(`[spawn] no reachable source (all PathFinder incomplete); falling back to least assigned: ${key}`);
    }
  }

  const pool = reachable.length > 0 ? reachable : candidates;
  for (const candidate of pool) {
    if (!best || candidate.assignedWork < best.assignedWork) best = candidate;
  }
  return best?.id;
}

/** 用 room.getTerrain() 与阻挡结构坐标计算 source 的可采矿站位数量。 */
export function countSourceCapacity(room: Room, source: Source, blocked: ReadonlySet<string> = EMPTY_KEYS): number {
  const terrain = room.getTerrain();
  const wall = new Set<string>();
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx === 0 && dy === 0) continue;
      const x = source.pos.x + dx;
      const y = source.pos.y + dy;
      if (x < 1 || x > 48 || y < 1 || y > 48) continue;
      if (terrain.get(x, y) & TERRAIN_MASK_WALL) wall.add(`${x},${y}`);
    }
  }
  return countWalkableNeighbors({ wall }, source.pos, blocked);
}

/** 仅在确实要产 harvester 时调用：每个 source 算一次 PathFinder 成本与站位容量。 */
function buildSourceCandidates(
  state: RoomState,
  spawn: StructureSpawn,
  memories: readonly CreepMemory[],
  moveParts: number,
  nonMoveParts: number,
): SourceCandidate[] {
  const assignedBySource = new Map<string, number>();
  const workBySource = countSourceWork(memories);
  for (const memory of memories) {
    if (memory.role !== CreepRole.HARVESTER) continue;
    const sourceId = memory.sourceId;
    if (sourceId) assignedBySource.set(sourceId, (assignedBySource.get(sourceId) ?? 0) + 1);
  }

  const blocked = collectBlockingStructureKeys(findBlockingStructures(state.room));
  // 与角色移动共用 body 耗时矩阵：低 MOVE 的 harvester 会被分配到更省时的 source（优先沿 road）。
  const matrix = buildMovementMatrix(state.room, moveParts, nonMoveParts);
  const roomCallback = (roomName: string): CostMatrix | boolean => (roomName === state.room.name ? matrix : false);

  return state.sources.map((source) => {
    // source 本体可能是墙；range 1 让终点落在相邻可站的采矿位。
    const result = PathFinder.search(spawn.pos, { pos: source.pos, range: 1 }, { plainCost: 1, swampCost: 1, roomCallback });
    return {
      id: source.id,
      cost: result.cost,
      capacity: countSourceCapacity(state.room, source, blocked),
      assigned: assignedBySource.get(source.id) ?? 0,
      assignedWork: workBySource.get(source.id) ?? 0,
      incomplete: result.incomplete,
    };
  });
}

/** 在 spawn 上方显示正在孵化的 creep 角色；Game.creeps 里还没有该 creep 时跳过。 */
function showSpawning(spawns: readonly StructureSpawn[]): void {
  for (const spawn of spawns) {
    const spawning = spawn.spawning;
    if (!spawning) continue;
    const spawningCreep = Game.creeps[spawning.name];
    if (!spawningCreep) continue;
    spawn.room.visual.text(`🛠️${spawningCreep.memory.role ?? "?"}`, spawn.pos.x + 1, spawn.pos.y, {
      align: "left",
      opacity: 0.8,
    });
  }
}

/** 取房间运行期 Memory；缺省时补一个空对象。 */
function getRoomSpawnMemory(roomName: string): RoomMemory {
  const rooms = (Memory.rooms ??= {});
  return (rooms[roomName] ??= {});
}

function clearSpawnWait(memory: RoomMemory): void {
  if (memory.spawnWaitSince !== undefined) delete memory.spawnWaitSince;
}

/**
 * 单个房间的产兵：每 tick 最多挑一个空闲 spawn 产一个 creep。
 * 没有空闲 spawn 时仍按下一只的目标身体抬高产兵预留；人口达标时只保留 SPAWN_ENERGY_RESERVE。
 * 先按房间能量容量确定目标身体成本；能量不够时（仍有 harvester）有界等待，
 * 等不到再退化为当前能量能负担的身体。没有 harvester 时立即产兵，保证恢复边界。
 */
export function runSpawn(state: RoomState, westSupport?: WestDispatch): void {
  showSpawning(state.spawns);
  if (state.west) {
    runWestSpawn(state);
    return;
  }
  if (runLogisticsSpawn(state, westSupport)) return;

  const memories = collectCountedMemories(state.creeps, state.spawningMemories);
  const counts = countRoles(memories);
  const role = pickRole(counts, getRoleTargets(state.room.energyCapacityAvailable));
  const roomMemory = getRoomSpawnMemory(state.room.name);
  if (!role) {
    // 人口达标：只保留产兵底线，不额外囤能量。
    clearSpawnWait(roomMemory);
    state.spawnReserve = SPAWN_ENERGY_RESERVE;
    return;
  }

  const targetBodyCost = getBodyCost(getCreepBody(role, state.room.energyCapacityAvailable));
  const spawn = pickIdleSpawn(state.spawns);
  if (!spawn) {
    // spawn 孵化中也要按下一只目标身体保留能量，builder/upgrader 不能在这段时间抽干 extension。
    state.spawnReserve = Math.max(SPAWN_ENERGY_RESERVE, targetBodyCost);
    return;
  }

  const energyAvailable = state.room.energyAvailable;
  const waitForBody = shouldWaitForBody({
    energyAvailable,
    targetBodyCost,
    harvesterCount: counts[CreepRole.HARVESTER],
    waitSince: roomMemory.spawnWaitSince,
    now: Game.time,
  });
  if (waitForBody) {
    // 等待期间把产兵预留抬到目标身体成本，builder/upgrader 不再从 extension 抽走这份能量。
    roomMemory.spawnWaitSince ??= Game.time;
    state.spawnReserve = targetBodyCost;
    return;
  }

  clearSpawnWait(roomMemory);
  state.spawnReserve = SPAWN_ENERGY_RESERVE;

  const body = getCreepBody(role, energyAvailable);
  const memory: CreepMemory = { role, room: state.room.name };
  if (role === CreepRole.HARVESTER) {
    const { moveParts, nonMoveParts } = countBodyParts(body);
    let workParts = 0;
    for (const part of body) {
      if (part === WORK) workParts += 1;
    }
    memory.sourceId = pickSource(buildSourceCandidates(state, spawn, memories, moveParts, nonMoveParts), workParts);
    memory.workParts = workParts;
  }

  const name = `${role}_${state.room.name}_${Game.time}`;
  const result = spawn.spawnCreep(body, name, { memory });
  if (result === OK) {
    console.log(`[spawn] ${state.room.name}/${spawn.name} -> ${name}`);
  } else if (result !== ERR_NOT_ENOUGH_ENERGY) {
    // 能量不足是常态，不刷屏；其他失败说明配置或状态异常，需要可见。
    console.log(`[spawn] ${state.room.name}/${spawn.name} -> ${name} failed: ${result}`);
  }
}

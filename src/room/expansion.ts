import { CreepRole } from "../types.js";
import { getBodyCost, getClaimerBody, getPioneerBody } from "../utils/body.js";
import type { Coord } from "../utils/coord.js";
import { SPAWN_ENERGY_RESERVE } from "./energy.js";
import type { RoomState } from "./roomState.js";

export type PioneerSlot = "west" | "east" | "builder";
export const PIONEER_SLOTS: readonly PioneerSlot[] = ["west", "east", "builder"];

export interface ExpansionPlan {
  enabled: boolean;
  fromRoom: string;
  targetRoom: string;
  route: readonly string[];
  claimPos: Coord;
  claimStandby: Coord;
}

/** 默认三房开拓配置：由 E28S57 经无主安全走廊 E29S57 → E29S56 → E28S56 支援 E28S55。 */
export const DEFAULT_EXPANSION: ExpansionPlan = {
  enabled: true,
  fromRoom: "E28S57",
  targetRoom: "E28S55",
  route: ["E28S57", "E29S57", "E29S56", "E28S56", "E28S55"],
  claimPos: { x: 42, y: 7 },
  claimStandby: { x: 41, y: 6 },
};

export const PIONEER_LEAD_TICKS = 160;

export function getExpansionPlan(memory: Memory): ExpansionPlan {
  const override = memory.config?.expansion;
  if (!override) return DEFAULT_EXPANSION;
  return {
    ...DEFAULT_EXPANSION,
    enabled: override.enabled ?? DEFAULT_EXPANSION.enabled,
    fromRoom: override.fromRoom ?? DEFAULT_EXPANSION.fromRoom,
    targetRoom: override.targetRoom ?? DEFAULT_EXPANSION.targetRoom,
  };
}

export interface ExpansionTargetSnapshot {
  owned: boolean;
  rcl: number;
  hasSpawn: boolean;
  hasLocalMiners: boolean;
}

/** 当目标房已被占领、已有己方 Spawn、达到 RCL2 且本地固定矿工已接班时，开拓支援自动收敛结束。 */
export function isExpansionComplete(target: ExpansionTargetSnapshot): boolean {
  return target.owned && target.hasSpawn && target.rcl >= 2 && target.hasLocalMiners;
}

export interface ExpansionCreepInfo {
  role?: string;
  targetRoom?: string;
  pioneerSlot?: PioneerSlot;
  ticksToLive?: number;
  spawning?: boolean;
}

export interface ExpansionSpawnDecision {
  role: CreepRole.CLAIMER | CreepRole.PIONEER;
  pioneerSlot?: PioneerSlot;
}

/** 决策下一只需要由母房派出的开拓单位：未占领时优先派 1 只 Claimer；已占领未自举时补齐 3 只 Pioneer。 */
export function pickExpansionAssignment(
  plan: ExpansionPlan,
  target: ExpansionTargetSnapshot,
  gclLevel: number,
  ownedRoomCount: number,
  activeExpansionCreeps: readonly ExpansionCreepInfo[],
): ExpansionSpawnDecision | undefined {
  if (!plan.enabled || isExpansionComplete(target)) return undefined;

  const forTarget = activeExpansionCreeps.filter((c) => c.targetRoom === plan.targetRoom);
  if (!target.owned) {
    if (gclLevel <= ownedRoomCount) return undefined;
    const hasClaimer = forTarget.some((c) => c.role === CreepRole.CLAIMER);
    return hasClaimer ? undefined : { role: CreepRole.CLAIMER };
  }

  for (const slot of PIONEER_SLOTS) {
    const alive = forTarget.some(
      (c) => c.role === CreepRole.PIONEER && c.pioneerSlot === slot && (c.spawning || c.ticksToLive === undefined || c.ticksToLive > PIONEER_LEAD_TICKS),
    );
    if (!alive) return { role: CreepRole.PIONEER, pioneerSlot: slot };
  }
  return undefined;
}

export function collectTargetSnapshot(targetRoomName: string): ExpansionTargetSnapshot {
  const room = Game.rooms[targetRoomName];
  if (!room || !room.controller?.my) {
    return { owned: false, rcl: 0, hasSpawn: false, hasLocalMiners: false };
  }
  const hasSpawn = room.find(FIND_MY_SPAWNS).length > 0;
  const hasLocalMiners = Object.values(Game.creeps).some(
    (c) =>
      c.memory.room === targetRoomName &&
      c.memory.role === CreepRole.HARVESTER &&
      (c.memory.logisticsJob === "mine-west" || c.memory.logisticsJob === "mine-east"),
  );
  return {
    owned: true,
    rcl: room.controller.level,
    hasSpawn,
    hasLocalMiners,
  };
}

function collectActiveExpansionCreeps(spawningNames: ReadonlySet<string>): ExpansionCreepInfo[] {
  const list: ExpansionCreepInfo[] = [];
  const counted = new Set<string>();
  for (const creep of Object.values(Game.creeps)) {
    if (creep.memory.role !== CreepRole.CLAIMER && creep.memory.role !== CreepRole.PIONEER) continue;
    counted.add(creep.name);
    list.push({
      role: creep.memory.role,
      targetRoom: creep.memory.targetRoom,
      pioneerSlot: creep.memory.pioneerSlot,
      ticksToLive: creep.ticksToLive,
      spawning: creep.spawning,
    });
  }
  for (const name of spawningNames) {
    if (counted.has(name)) continue;
    const mem = Memory.creeps[name];
    if (!mem || (mem.role !== CreepRole.CLAIMER && mem.role !== CreepRole.PIONEER)) continue;
    list.push({
      role: mem.role,
      targetRoom: mem.targetRoom,
      pioneerSlot: mem.pioneerSlot,
      spawning: true,
    });
  }
  return list;
}

/** 在母房自身物流齐备且无敌情、有空闲 Spawn 时，顺手孵化开拓 Claimer / Pioneer。 */
export function runExpansionSpawn(state: RoomState, ownedRoomCount: number, spawningNames: ReadonlySet<string>): boolean {
  const plan = getExpansionPlan(Memory);
  if (!plan.enabled || state.room.name !== plan.fromRoom) return false;
  if (state.hostiles.length > 0) return false;
  // 母房若正为内部岗位攒能量（spawnReserve 被抬高），优先保障母房。
  if ((state.spawnReserve ?? SPAWN_ENERGY_RESERVE) > SPAWN_ENERGY_RESERVE) return false;

  const spawn = state.spawns.find((s) => !s.spawning && (typeof s.isActive !== "function" || s.isActive()));
  if (!spawn) return false;

  const target = collectTargetSnapshot(plan.targetRoom);
  const gclLevel = Game.gcl?.level ?? 1;
  const decision = pickExpansionAssignment(plan, target, gclLevel, ownedRoomCount, collectActiveExpansionCreeps(spawningNames));
  if (!decision) return false;

  const capacity = state.room.energyCapacityAvailable;
  const available = state.room.energyAvailable;
  const targetBody = decision.role === CreepRole.CLAIMER ? getClaimerBody(capacity) : getPioneerBody(capacity);
  const cost = getBodyCost(targetBody);
  if (targetBody.length === 0 || available < cost) {
    state.spawnReserve = Math.max(state.spawnReserve ?? SPAWN_ENERGY_RESERVE, cost);
    return false;
  }

  const memory: CreepMemory = {
    role: decision.role,
    room: plan.targetRoom,
    targetRoom: plan.targetRoom,
    ...(decision.pioneerSlot ? { pioneerSlot: decision.pioneerSlot } : {}),
  };
  const suffix = decision.pioneerSlot ? `${decision.pioneerSlot}_` : "";
  const name = `${decision.role}_${plan.targetRoom}_${suffix}${Game.time}`;
  const res = spawn.spawnCreep(targetBody, name, { memory });
  if (res === OK) {
    console.log(`[expansion] ${state.room.name}/${spawn.name} -> ${name} (target=${plan.targetRoom})`);
    return true;
  }
  if (res !== ERR_NOT_ENOUGH_ENERGY) {
    console.log(`[expansion] ${state.room.name}/${spawn.name} -> ${name} failed: ${res}`);
  }
  return false;
}

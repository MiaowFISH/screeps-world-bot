import { CreepRole } from "../types.js";

/** 身体部件成本；与引擎常量 BODYPART_COST 一致，放在这里便于纯函数单测。 */
const BODY_PART_COST: Readonly<Record<BodyPartConstant, number>> = {
  tough: 10,
  move: 50,
  work: 100,
  carry: 50,
  attack: 80,
  ranged_attack: 150,
  heal: 250,
  claim: 600,
};

/** 满编身体：4W/4C/4M，成本 800，4 个 MOVE 足以满速移动 8 个非 MOVE 部件。 */
const FULL_BODY: readonly BodyPartConstant[] = [WORK, WORK, WORK, WORK, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE];

/** 满编身体成本；800 能量档的判定阈值。 */
export const FULL_BODY_ENERGY = getBodyCost(FULL_BODY);

export function getBodyCost(body: readonly BodyPartConstant[]): number {
  let cost = 0;
  for (const part of body) cost += BODY_PART_COST[part];
  return cost;
}

/** 通用 Worker 的目标编制：5 WORK、2 CARRY，空载沼泽 2 tick 走一格。 */
export const WORKER_MAX_WORK = 5;
export const WORKER_CARRY = 2;
export const WORKER_SWAMP_TICKS = 2;

/**
 * 空载时 WORK 在沼泽每格产生 10 点疲劳，每个 MOVE 每 tick 消除 2 点。
 * 要让 work 个 WORK 在 ticksPerTile 个 tick 内走一格，至少需要这么多 MOVE。
 */
export function getEmptySwampMoveParts(work: number, ticksPerTile = WORKER_SWAMP_TICKS): number {
  return Math.ceil((work * 10) / (2 * ticksPerTile));
}

/** 沼泽道路每 tick 为每个非 MOVE 部件产生 1 点疲劳。 */
export function getRoadSwampMoveParts(nonMoveParts: number, ticksPerTile = 1): number {
  return Math.ceil(nonMoveParts / (2 * ticksPerTile));
}

/** 通用 Worker：预算够时 5W2C，MOVE 按空载沼泽 2 tick/格计算；不够则减少 WORK。 */
export function getWorkerBody(capacity: number): BodyPartConstant[] {
  for (let work = WORKER_MAX_WORK; work > 0; work -= 1) {
    const move = getEmptySwampMoveParts(work);
    const body: BodyPartConstant[] = [
      ...Array.from({ length: work }, () => WORK),
      ...Array.from({ length: WORKER_CARRY }, () => CARRY),
      ...Array.from({ length: move }, () => MOVE),
    ];
    if (getBodyCost(body) <= capacity) return body;
  }
  return [];
}

export const WEST_MINER_WORK = 5;
export const WEST_MINER_CARRY = 1;
export const WEST_MINER_MOVE = getRoadSwampMoveParts(WEST_MINER_WORK + WEST_MINER_CARRY);
export const WEST_MINER_BODY: readonly BodyPartConstant[] = [
  ...Array.from({ length: WEST_MINER_WORK }, () => WORK),
  ...Array.from({ length: WEST_MINER_CARRY }, () => CARRY),
  ...Array.from({ length: WEST_MINER_MOVE }, () => MOVE),
];
export const WEST_MINER_BODY_ENERGY = getBodyCost(WEST_MINER_BODY);

/** 固定矿工必须满编；容量不足时不退回残缺身体，继续等待母房或更高 RCL 的 Spawn。 */
export function getWestMinerBody(capacity: number): BodyPartConstant[] {
  return capacity >= WEST_MINER_BODY_ENERGY ? [...WEST_MINER_BODY] : [];
}

export function getCarrierBody(carry: number, move: number, energy: number): BodyPartConstant[] {
  const parts = Math.min(carry + move, Math.floor(energy / 50));
  if (parts < 2) return [];
  const cargo = Math.min(carry, Math.floor((parts * 2) / 3));
  return [...Array.from({ length: cargo }, () => CARRY), ...Array.from({ length: parts - cargo }, () => MOVE)];
}

/**
 * 临时保级 keeper：1 WORK 已足够，每次成功升级只恢复 100 tick，多 WORK 不会增加恢复量。
 * 300 能量档带 2 CARRY，减少往返次数；200 能量档退化为最小可用身体。
 */
export function getControllerKeeperBody(capacity: number): BodyPartConstant[] {
  if (capacity >= 300) return [WORK, CARRY, CARRY, MOVE, MOVE];
  if (capacity >= 200) return [WORK, CARRY, MOVE];
  return [];
}

export function getCreepBody(role: CreepRole, energy: number): BodyPartConstant[] {
  if (role === CreepRole.CARRIER) return getCarrierBody(energy >= 600 ? 8 : 7, 4, energy);
  const basicBody: BodyPartConstant[] = [WORK, CARRY, MOVE];

  if (energy >= FULL_BODY_ENERGY) {
    // 三个角色统一满编：800 能量是 RCL3 满 extension 的上限，继续堆部件也无法全速。
    return [...FULL_BODY];
  }
  if (energy >= 550) {
    if (role === CreepRole.HARVESTER) {
      return [WORK, WORK, WORK, CARRY, CARRY, MOVE, MOVE, MOVE];
    }
    if (role === CreepRole.BUILDER) {
      return [WORK, WORK, WORK, CARRY, CARRY, MOVE, MOVE, MOVE];
    }
    if (role === CreepRole.UPGRADER) {
      return [WORK, WORK, WORK, CARRY, CARRY, MOVE, MOVE, MOVE];
    }
  } else if (energy >= 400) {
    if (role === CreepRole.HARVESTER) {
      return [WORK, WORK, CARRY, MOVE, MOVE];
    }
    if (role === CreepRole.BUILDER) {
      return [WORK, WORK, CARRY, MOVE, MOVE];
    }
    if (role === CreepRole.UPGRADER) {
      return [WORK, WORK, WORK, CARRY, MOVE];
    }
  } else if (energy >= 300) {
    return [WORK, WORK, CARRY, MOVE];
  }

  return basicBody;
}

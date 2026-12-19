import { CreepRole } from "../types.js";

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

function repeat(part: BodyPartConstant, count: number): BodyPartConstant[] {
  return Array.from({ length: count }, () => part);
}

export function getBodyCost(body: readonly BodyPartConstant[]): number {
  let cost = 0;
  for (const part of body) cost += BODY_PART_COST[part];
  return cost;
}

/** 沼泽道路满速所需的 MOVE 部件数（每 2 个非 MOVE 配 1 个 MOVE）。 */
export function getRoadMoveParts(nonMoveParts: number, ticksPerTile = 1): number {
  return Math.ceil(nonMoveParts / (2 * ticksPerTile));
}

/** 满编通用身体：4W4C4M，成本 800。 */
const FULL_BODY: readonly BodyPartConstant[] = [...repeat(WORK, 4), ...repeat(CARRY, 4), ...repeat(MOVE, 4)];
export const FULL_BODY_ENERGY = getBodyCost(FULL_BODY);

/** 固定岗位标准身体：矿工 5W1C1M(600)、施工 5W2C4M(800)、升级 5W1C3M(700)、大矿驳 14C7M(1050)。 */
export const FIXED_MINER_BODY: readonly BodyPartConstant[] = [...repeat(WORK, 5), CARRY, MOVE];
export const FIXED_MINER_ENERGY = getBodyCost(FIXED_MINER_BODY);

export const FIXED_BUILDER_BODY: readonly BodyPartConstant[] = [...repeat(WORK, 5), ...repeat(CARRY, 2), ...repeat(MOVE, 4)];
export const FIXED_BUILDER_ENERGY = getBodyCost(FIXED_BUILDER_BODY);

/** 施工位由 Supplier 补能，Builder 上限 10W，配 2 个 CARRY 作缓冲，每 4 个非 MOVE 配 1 个 MOVE。 */
export function getBuilderBody(energy: number, workParts: number, minimumWorkParts = 5): BodyPartConstant[] {
  if (workParts <= 0) return [];
  const maxWorkParts = Math.min(10, Math.max(minimumWorkParts, Math.floor(workParts)));
  for (let work = maxWorkParts; work >= minimumWorkParts; work -= 1) {
    const carry = 2;
    const move = Math.ceil((work + carry) / 4);
    if (work + carry + move > 50) continue;
    const body = [...repeat(WORK, work), ...repeat(CARRY, carry), ...repeat(MOVE, move)];
    if (getBodyCost(body) <= energy) return body;
  }
  return [];
}

export const FIXED_UPGRADER_BODY: readonly BodyPartConstant[] = [...repeat(WORK, 5), CARRY, ...repeat(MOVE, 3)];
export const FIXED_UPGRADER_ENERGY = getBodyCost(FIXED_UPGRADER_BODY);

export const LARGE_MINE_CARRIER_BODY: readonly BodyPartConstant[] = [...repeat(CARRY, 14), ...repeat(MOVE, 7)];
export const LARGE_MINE_CARRIER_ENERGY = getBodyCost(LARGE_MINE_CARRIER_BODY);

/** 矿物定采矿工：每 2 WORK 配 1 MOVE，满编 16W8M（2000 能量，无 CARRY 直接入脚下矿箱）。 */
export function getMineralMinerBody(energy: number, maxWork = 16): BodyPartConstant[] {
  const units = Math.min(Math.floor(maxWork / 2), Math.floor(energy / 250));
  if (units <= 0) return [];
  return [...repeat(WORK, units * 2), ...repeat(MOVE, units)];
}

/** 矿物专用搬运车：1:1 CARRY:MOVE 平原满速，默认 6C6M（600 能量）。 */
export function getMineralCarrierBody(energy: number, maxCarry = 6): BodyPartConstant[] {
  const units = Math.min(maxCarry, Math.floor(energy / 100));
  if (units <= 0) return [];
  return [...repeat(CARRY, units), ...repeat(MOVE, units)];
}

/** 按 2:1 的 CARRY:MOVE 道路满速比例，在预算内构造搬运身体。 */
export function getCarrierBody(carry: number, move: number, energy: number): BodyPartConstant[] {
  const parts = Math.min(carry + move, Math.floor(energy / 50));
  if (parts < 2) return [];
  const cargo = Math.min(carry, Math.floor((parts * 2) / 3));
  return [...repeat(CARRY, cargo), ...repeat(MOVE, parts - cargo)];
}

/** 跨房占领兵：默认 1C2M（700 能量，沼泽跨房更稳），预算 650 时回落 1C1M。 */
export function getClaimerBody(energy: number): BodyPartConstant[] {
  if (energy >= 700) return [CLAIM, MOVE, MOVE];
  if (energy >= 650) return [CLAIM, MOVE];
  return [];
}

/** 跨房开拓先锋：按 1W1C2M（250 能量/组，平地满载满速、沼泽可通行）在预算内配至多 maxUnits 组（默认 5W5C10M = 1250）。 */
export function getPioneerBody(energy: number, maxUnits = 5): BodyPartConstant[] {
  const units = Math.min(maxUnits, Math.floor(energy / 250));
  if (units <= 0) return [];
  return [...repeat(WORK, units), ...repeat(CARRY, units), ...repeat(MOVE, units * 2)];
}

export function getCreepBody(role: CreepRole, energy: number): BodyPartConstant[] {
  if (role === CreepRole.CLAIMER) return getClaimerBody(energy);
  if (role === CreepRole.PIONEER) return getPioneerBody(energy);
  if (role === CreepRole.CARRIER) return getCarrierBody(energy >= 600 ? 8 : 7, 4, energy);
  if (energy >= FULL_BODY_ENERGY) return [...FULL_BODY];
  if (energy >= 550) return [...repeat(WORK, 3), ...repeat(CARRY, 2), ...repeat(MOVE, 3)];
  if (energy >= 400) {
    return role === CreepRole.UPGRADER ? [WORK, WORK, WORK, CARRY, MOVE] : [WORK, WORK, CARRY, MOVE, MOVE];
  }
  if (energy >= 300) return [WORK, WORK, CARRY, MOVE];
  return [WORK, CARRY, MOVE];
}

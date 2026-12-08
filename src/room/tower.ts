/** tower 维修的最低能量：低于它时把能量留给防御，不修路/墙。 */
export const TOWER_REPAIR_MIN_ENERGY = 300;

/** 防御设施（wall/rampart）维修需要更高能量，平时能量留给 Tier 1。 */
export const TOWER_DEFENSE_REPAIR_MIN_ENERGY = 500;

/** 防御设施维修上限；RCL<=4 只修到 50k，避免 tower 被低价值维修长期占住。 */
export const DEFENSE_REPAIR_CAP = 50_000;

const DEFENSE_REPAIR_CAPS: readonly number[] = [
  DEFENSE_REPAIR_CAP,
  DEFENSE_REPAIR_CAP,
  DEFENSE_REPAIR_CAP,
  DEFENSE_REPAIR_CAP,
  DEFENSE_REPAIR_CAP,
  200_000,
  500_000,
  1_000_000,
  5_000_000,
];

/** 按 RCL 取防御设施维修上限；RCL0-4 统一 50k。 */
export function getDefenseRepairCap(rcl: number): number {
  const level = Math.min(8, Math.max(0, Math.floor(rcl)));
  return DEFENSE_REPAIR_CAPS[level];
}

export type TowerAction = "attack" | "repair" | "idle";

/**
 * tower 决策，敌人永远优先：
 * 1. 有敌人：攻击；
 * 2. 没有敌人且有受损结构、能量达到维修下限：维修；
 * 3. 其他情况：待机。
 */
export function chooseTowerAction(towerEnergy: number, hasHostile: boolean, hasRepairTarget: boolean): TowerAction {
  if (hasHostile) return "attack";
  if (!hasRepairTarget) return "idle";
  return towerEnergy >= TOWER_REPAIR_MIN_ENERGY ? "repair" : "idle";
}

/** 维修目标的最小字段；测试可传普通对象。 */
export interface RepairTargetLike {
  structureType?: string;
  hits: number;
  hitsMax: number;
}

export interface RepairOptions {
  /** tower 当前能量；缺省视为无限（纯排序测试用）。 */
  energy?: number;
  /** 防御设施（wall/rampart）的维修上限。 */
  defenseCap?: number;
  /** 防御维修所需的最低能量。 */
  defenseMinEnergy?: number;
}

function isDefenseStructure(structureType: string | undefined): boolean {
  // 引擎里 STRUCTURE_WALL 的值就是 "constructedWall"。
  return structureType === "constructedWall" || structureType === "rampart";
}

/** 清理当前道路和容器的损耗需要多少 Tower 能量。 */
export function decayRepairEnergy(tower: StructureTower, damaged: readonly AnyStructure[]): number {
  let energy = 0;
  for (const target of damaged) {
    if (target.structureType !== STRUCTURE_ROAD && target.structureType !== STRUCTURE_CONTAINER) continue;
    const range = Math.min(TOWER_FALLOFF_RANGE, tower.pos.getRangeTo(target));
    const falloff = (TOWER_POWER_REPAIR * TOWER_FALLOFF * Math.max(0, range - TOWER_OPTIMAL_RANGE)) / (TOWER_FALLOFF_RANGE - TOWER_OPTIMAL_RANGE);
    const power = Math.floor(TOWER_POWER_REPAIR - falloff);
    energy += Math.ceil((target.hitsMax - target.hits) / power) * TOWER_ENERGY_COST;
  }
  return energy;
}

/**
 * 先保住下一次衰减就会消失的 Rampart，再按两级顺序维修：
 * 1. Tier 1：非墙/rampart 的受损结构，取 hits / hitsMax 最低者；
 * 2. Tier 2：只有 Tier 1 没有目标、tower 能量不低于防御门槛且 hits < 上限时才选 wall/rampart。
 */
export function pickRepairTarget<T extends RepairTargetLike>(structures: readonly T[], options: RepairOptions = {}): T | undefined {
  const energy = options.energy ?? Infinity;
  const defenseCap = options.defenseCap ?? DEFENSE_REPAIR_CAP;
  const defenseMinEnergy = options.defenseMinEnergy ?? TOWER_DEFENSE_REPAIR_MIN_ENERGY;
  const canRepairDefense = energy >= defenseMinEnergy;

  let best: T | undefined;
  let bestRatio = Infinity;
  let bestDefense: T | undefined;
  let bestDefenseRatio = Infinity;
  let criticalRampart: T | undefined;

  for (const structure of structures) {
    if (structure.hits >= structure.hitsMax) continue;
    const ratio = structure.hits / structure.hitsMax;
    if (structure.structureType === "rampart" && structure.hits <= RAMPART_DECAY_AMOUNT && energy >= TOWER_REPAIR_MIN_ENERGY) {
      if (!criticalRampart || structure.hits < criticalRampart.hits) criticalRampart = structure;
      continue;
    }
    if (isDefenseStructure(structure.structureType)) {
      if (!canRepairDefense || structure.hits >= defenseCap) continue;
      if (ratio < bestDefenseRatio) {
        bestDefenseRatio = ratio;
        bestDefense = structure;
      }
      continue;
    }
    if (ratio < bestRatio) {
      bestRatio = ratio;
      best = structure;
    }
  }

  return criticalRampart ?? best ?? bestDefense;
}

/**
 * 单个 tower 的行为：
 * 1. 攻击最近的 hostile creep
 * 2. 否则在能量不低于 TOWER_REPAIR_MIN_ENERGY 时维修本房 hits 比例最低的受损结构
 */
export function runTower(tower: StructureTower, hostiles: Creep[], damagedStructures: AnyStructure[]): void {
  const energy = tower.store.getUsedCapacity(RESOURCE_ENERGY);
  const closestHostile = tower.pos.findClosestByRange(hostiles);
  const target = closestHostile
    ? undefined
    : pickRepairTarget(damagedStructures, {
        energy,
        defenseCap: getDefenseRepairCap(tower.room.controller?.level ?? 0),
      });
  const action = chooseTowerAction(energy, !!closestHostile, !!target);

  if (action === "attack" && closestHostile) {
    tower.attack(closestHostile);
  } else if (action === "repair" && target) {
    tower.repair(target);
  }
}

export const TOWER_REPAIR_MIN_ENERGY = 300;
export const TOWER_DEFENSE_REPAIR_MIN_ENERGY = 500;
export const DEFENSE_REPAIR_CAP = 50_000;
export const DEFENSE_EMERGENCY_CAP = 10_000;

const DEFENSE_REPAIR_CAPS: readonly number[] = [50_000, 50_000, 50_000, 50_000, 50_000, 200_000, 500_000, 1_000_000, 5_000_000];
const RCL_DEFENSE_CEILINGS: readonly number[] = [50_000, 50_000, 50_000, 100_000, 300_000, 1_000_000, 3_000_000, 10_000_000, 30_000_000];
const RESERVE_DEFENSE_TIERS: ReadonlyArray<readonly [number, number]> = [
  [700_000, 3_000_000],
  [400_000, 1_000_000],
  [200_000, 500_000],
  [100_000, 200_000],
  [50_000, 100_000],
  [20_000, 50_000],
  [0, 25_000],
];

export interface DefenseCapContext {
  /** 房间当前可用储能（如 Storage 与 Hub 能量之和）。 */
  energyReserve?: number;
  /** 房间当前是否存在己方待建工地。 */
  hasConstructionSites?: boolean;
  /** 非防御基础设施（路、容器等）是否存在低于 80% 血量的维修积压。 */
  hasInfrastructureBacklog?: boolean;
}

/**
 * 计算防御设施（Wall / Rampart）的维修血量上限：
 * - 不传 context 时按 RCL 返回默认基线；
 * - 传入房间上下文后：有在建工地或基础设施积压时仅保底到 10k（快速拉起 1 hit 墙与新 Rampart）；
 *   基建稳定后按房间储能档位逐步抬升，并不超过当前 RCL 封顶值。
 */
export function getDefenseRepairCap(rcl: number, context?: DefenseCapContext): number {
  const level = Math.min(8, Math.max(0, Math.floor(rcl)));
  if (!context) return DEFENSE_REPAIR_CAPS[level];
  if (context.hasConstructionSites || context.hasInfrastructureBacklog) return DEFENSE_EMERGENCY_CAP;

  const reserve = Math.max(0, context.energyReserve ?? 0);
  const tierCap = RESERVE_DEFENSE_TIERS.find(([minReserve]) => reserve >= minReserve)?.[1] ?? 25_000;
  return Math.min(tierCap, RCL_DEFENSE_CEILINGS[level]);
}

export function isDefenseStructureType(structureType: string | undefined): boolean {
  return structureType === "constructedWall" || structureType === "rampart";
}

export function hasDefenseRepairBacklog(structures: readonly RepairTargetLike[], defenseCap: number): boolean {
  return structures.some((s) => isDefenseStructureType(s.structureType) && s.hits < Math.min(defenseCap, s.hitsMax));
}

export type TowerAction = "attack" | "repair" | "idle";

export function chooseTowerAction(towerEnergy: number, hasHostile: boolean, hasRepairTarget: boolean): TowerAction {
  if (hasHostile) return "attack";
  return hasRepairTarget && towerEnergy >= TOWER_REPAIR_MIN_ENERGY ? "repair" : "idle";
}

export interface RepairTargetLike {
  structureType?: string;
  hits: number;
  hitsMax: number;
}

export interface RepairOptions {
  energy?: number;
  defenseCap?: number;
  defenseMinEnergy?: number;
}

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

const INFRA_BACKLOG_RATIO = 0.8;

export interface RoomDefenseCapInput {
  rcl: number;
  energyReserve: number;
  hasConstructionSites: boolean;
  damagedStructures: readonly RepairTargetLike[];
}

/** 结合 RCL、储能、在建工地与非防御设施损耗，算出房间本 tick 的防御维修上限。 */
export function computeRoomDefenseCap(input: RoomDefenseCapInput): number {
  const hasInfrastructureBacklog = input.damagedStructures.some(
    (s) => !isDefenseStructureType(s.structureType) && s.hitsMax > 0 && s.hits / s.hitsMax < INFRA_BACKLOG_RATIO,
  );
  return getDefenseRepairCap(input.rcl, {
    energyReserve: input.energyReserve,
    hasConstructionSites: input.hasConstructionSites,
    hasInfrastructureBacklog,
  });
}

/** 优先抢修临界衰减 Rampart，再修 Tier 1 常规结构，最后在能量充足且未达上限时按最低绝对血量均衡修墙/Rampart。 */
export function pickRepairTarget<T extends RepairTargetLike>(structures: readonly T[], options: RepairOptions = {}): T | undefined {
  const energy = options.energy ?? Infinity;
  const defenseCap = options.defenseCap ?? DEFENSE_REPAIR_CAP;
  const canDefense = energy >= (options.defenseMinEnergy ?? TOWER_DEFENSE_REPAIR_MIN_ENERGY);

  let criticalRampart: T | undefined;
  let best: T | undefined;
  let bestRatio = Infinity;
  let bestDefense: T | undefined;
  let bestDefenseHits = Infinity;

  for (const s of structures) {
    if (s.hits >= s.hitsMax) continue;
    const ratio = s.hits / s.hitsMax;
    if (s.structureType === "rampart" && s.hits <= RAMPART_DECAY_AMOUNT && energy >= TOWER_REPAIR_MIN_ENERGY) {
      if (!criticalRampart || s.hits < criticalRampart.hits) criticalRampart = s;
      continue;
    }
    if (isDefenseStructureType(s.structureType)) {
      if (canDefense && s.hits < defenseCap && s.hits < bestDefenseHits) {
        bestDefenseHits = s.hits;
        bestDefense = s;
      }
      continue;
    }
    if (ratio < bestRatio) {
      bestRatio = ratio;
      best = s;
    }
  }
  return criticalRampart ?? best ?? bestDefense;
}

export function runTower(tower: StructureTower, hostiles: Creep[], damagedStructures: AnyStructure[], defenseCap?: number): void {
  const energy = tower.store.getUsedCapacity(RESOURCE_ENERGY);
  const hostile = tower.pos.findClosestByRange(hostiles);
  const cap = defenseCap ?? getDefenseRepairCap(tower.room.controller?.level ?? 0);
  const target = hostile ? undefined : pickRepairTarget(damagedStructures, { energy, defenseCap: cap });
  const action = chooseTowerAction(energy, !!hostile, !!target);
  if (action === "attack" && hostile) tower.attack(hostile);
  else if (action === "repair" && target) tower.repair(target);
}

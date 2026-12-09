export const TOWER_REPAIR_MIN_ENERGY = 300;
export const TOWER_DEFENSE_REPAIR_MIN_ENERGY = 500;
export const DEFENSE_REPAIR_CAP = 50_000;

const DEFENSE_REPAIR_CAPS: readonly number[] = [50_000, 50_000, 50_000, 50_000, 50_000, 200_000, 500_000, 1_000_000, 5_000_000];

export function getDefenseRepairCap(rcl: number): number {
  return DEFENSE_REPAIR_CAPS[Math.min(8, Math.max(0, Math.floor(rcl)))];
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

/** 优先抢修临界衰减 Rampart，再修 Tier 1 常规结构，最后在能量充足且未达上限时修墙/Rampart。 */
export function pickRepairTarget<T extends RepairTargetLike>(structures: readonly T[], options: RepairOptions = {}): T | undefined {
  const energy = options.energy ?? Infinity;
  const defenseCap = options.defenseCap ?? DEFENSE_REPAIR_CAP;
  const canDefense = energy >= (options.defenseMinEnergy ?? TOWER_DEFENSE_REPAIR_MIN_ENERGY);

  let criticalRampart: T | undefined;
  let best: T | undefined;
  let bestRatio = Infinity;
  let bestDefense: T | undefined;
  let bestDefenseRatio = Infinity;

  for (const s of structures) {
    if (s.hits >= s.hitsMax) continue;
    const ratio = s.hits / s.hitsMax;
    if (s.structureType === "rampart" && s.hits <= RAMPART_DECAY_AMOUNT && energy >= TOWER_REPAIR_MIN_ENERGY) {
      if (!criticalRampart || s.hits < criticalRampart.hits) criticalRampart = s;
      continue;
    }
    if (s.structureType === "constructedWall" || s.structureType === "rampart") {
      if (canDefense && s.hits < defenseCap && ratio < bestDefenseRatio) {
        bestDefenseRatio = ratio;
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

export function runTower(tower: StructureTower, hostiles: Creep[], damagedStructures: AnyStructure[]): void {
  const energy = tower.store.getUsedCapacity(RESOURCE_ENERGY);
  const hostile = tower.pos.findClosestByRange(hostiles);
  const target = hostile ? undefined : pickRepairTarget(damagedStructures, { energy, defenseCap: getDefenseRepairCap(tower.room.controller?.level ?? 0) });
  const action = chooseTowerAction(energy, !!hostile, !!target);
  if (action === "attack" && hostile) tower.attack(hostile);
  else if (action === "repair" && target) tower.repair(target);
}

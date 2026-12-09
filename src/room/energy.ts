export const SPAWN_ENERGY_RESERVE = 300;
export const TOWER_ENERGY_PRIORITY_THRESHOLD = 600;
export const MIN_PICKUP_ENERGY = 50;
export const LOOSE_ENERGY_PICKUP_RANGE = 5;
export const ENERGY_WAIT_TICKS = 25;

export interface EnergyWaitInput {
  harvesterCount: number;
  energyCapacityAvailable: number;
  waitTicks: number;
  freeCapacity: number;
}

export function shouldWaitForEnergy(input: EnergyWaitInput): boolean {
  return input.harvesterCount > 0 && input.energyCapacityAvailable > SPAWN_ENERGY_RESERVE && input.freeCapacity > 0 && input.waitTicks < ENERGY_WAIT_TICKS;
}

export interface RefillSupplyInput {
  harvesterCount: number;
  energyCapacityAvailable: number;
  hasContainer: boolean;
}

export function hasRefillSupply(input: RefillSupplyInput): boolean {
  return input.harvesterCount > 0 && (input.hasContainer || input.energyCapacityAvailable > SPAWN_ENERGY_RESERVE);
}

export interface EnergyPickup {
  structureType: StructureConstant;
  store?: { getUsedCapacity(resource?: ResourceConstant): number | null };
  spawning?: unknown;
}

export interface PickupOptions {
  allowSpawn?: boolean;
}

export function getWithdrawAllowance(roomEnergyAvailable: number, reserve: number = SPAWN_ENERGY_RESERVE): number {
  return Math.max(0, roomEnergyAvailable - reserve);
}

export function getWithdrawAmount(freeCapacity: number, roomEnergyAvailable: number, reserve: number = SPAWN_ENERGY_RESERVE): number {
  return Math.min(freeCapacity, getWithdrawAllowance(roomEnergyAvailable, reserve));
}

export function canWithdrawEnergy(structure: EnergyPickup, withdrawAmount: number, options: PickupOptions = {}): boolean {
  const energy = structure.store?.getUsedCapacity(RESOURCE_ENERGY) ?? 0;
  if (structure.structureType === STRUCTURE_EXTENSION || structure.structureType === STRUCTURE_STORAGE || structure.structureType === STRUCTURE_CONTAINER) {
    return energy > 0;
  }
  if (structure.structureType === STRUCTURE_SPAWN) {
    return Boolean(options.allowSpawn && !structure.spawning && energy - Math.min(withdrawAmount, energy) >= SPAWN_ENERGY_RESERVE);
  }
  return false;
}

export function filterEnergyPickups<T extends EnergyPickup>(structures: readonly T[], withdrawAmount: number, options: PickupOptions = {}): T[] {
  return structures.filter((structure) => canWithdrawEnergy(structure, withdrawAmount, options));
}

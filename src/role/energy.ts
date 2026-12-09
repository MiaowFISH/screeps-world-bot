import {
  filterEnergyPickups,
  getWithdrawAmount,
  LOOSE_ENERGY_PICKUP_RANGE,
  MIN_PICKUP_ENERGY,
  TOWER_ENERGY_PRIORITY_THRESHOLD,
  type EnergyPickup,
} from "../room/energy.js";
import type { RoomState } from "../room/roomState.js";
import { moveCreepTo } from "../utils/path.js";

export function isWorking(wasWorking: boolean, energy: number, freeCapacity: number): boolean {
  return energy > 0 && (wasWorking || freeCapacity === 0);
}

export type EnergyDeliveryTarget = StructureSpawn | StructureExtension | StructureTower | StructureStorage | StructureContainer;

export interface EnergyDeliveryLike {
  id: string;
  structureType: string;
  store: {
    getFreeCapacity(resource?: ResourceConstant): number | null;
    getUsedCapacity?(resource?: ResourceConstant): number | null;
  };
}

export function isEnergyDeliveryTarget(s: AnyStructure): s is EnergyDeliveryTarget {
  return (
    (s.structureType === STRUCTURE_SPAWN ||
      s.structureType === STRUCTURE_EXTENSION ||
      s.structureType === STRUCTURE_TOWER ||
      s.structureType === STRUCTURE_STORAGE ||
      s.structureType === STRUCTURE_CONTAINER) &&
    s.store.getFreeCapacity(RESOURCE_ENERGY) > 0
  );
}

export function energyDeliveryPriority(target: EnergyDeliveryLike): number {
  if (target.structureType === STRUCTURE_SPAWN || target.structureType === STRUCTURE_EXTENSION) return 0;
  if (target.structureType === STRUCTURE_TOWER) {
    return (target.store.getUsedCapacity?.(RESOURCE_ENERGY) ?? 0) < TOWER_ENERGY_PRIORITY_THRESHOLD ? 1 : 4;
  }
  if (target.structureType === STRUCTURE_CONTAINER) return 2;
  return target.structureType === STRUCTURE_STORAGE ? 3 : 4;
}

export function pickEnergyTarget<T extends EnergyDeliveryLike>(
  targets: readonly T[],
  range: (target: T) => number,
  excluded?: ReadonlySet<string>,
  options: { containerRank?: (target: T) => number } = {},
): T | undefined {
  let best: T | undefined;
  let bestP = Infinity;
  let bestFill = -1;
  let bestRank = Infinity;
  let bestRange = Infinity;

  for (const t of targets) {
    if (excluded?.has(t.id) || (t.store.getFreeCapacity(RESOURCE_ENERGY) ?? 0) <= 0) continue;
    const p = energyDeliveryPriority(t);
    const fill = t.structureType === STRUCTURE_CONTAINER ? (t.store.getUsedCapacity?.(RESOURCE_ENERGY) ?? 0) : 0;
    const rank = t.structureType === STRUCTURE_CONTAINER ? (options.containerRank?.(t) ?? 0) : 0;
    const d = range(t);
    if (p < bestP || (p === bestP && (fill > bestFill || (fill === bestFill && (rank < bestRank || (rank === bestRank && d < bestRange)))))) {
      best = t;
      bestP = p;
      bestFill = fill;
      bestRank = rank;
      bestRange = d;
    }
  }
  return best;
}

export function findEnergyTarget(
  creep: Creep,
  state: RoomState,
  excluded?: ReadonlySet<string>,
  accept?: (target: EnergyDeliveryTarget) => boolean,
): EnergyDeliveryTarget | undefined {
  const spawn = state.spawns?.[0];
  const targets: EnergyDeliveryTarget[] = [];
  for (const s of state.structures) if (isEnergyDeliveryTarget(s) && (!accept || accept(s))) targets.push(s);
  for (const c of state.containers) if (isEnergyDeliveryTarget(c) && (!accept || accept(c))) targets.push(c);
  return pickEnergyTarget(targets, (t) => creep.pos.getRangeTo(t), excluded, {
    containerRank: (t) => (spawn ? spawn.pos.getRangeTo(t) : 0) * 10_000 + t.pos.x * 100 + t.pos.y,
  });
}

export function deliverEnergy(creep: Creep, state: RoomState, accept?: (target: EnergyDeliveryTarget) => boolean): boolean {
  const attempted = new Set<string>();
  for (;;) {
    const target = findEnergyTarget(creep, state, attempted, accept);
    if (!target) return false;
    const result = creep.transfer(target, RESOURCE_ENERGY);
    if (result === ERR_NOT_IN_RANGE) {
      moveCreepTo(creep, target, { range: 1, visualizePathStyle: { stroke: "#ffffff" } });
      return true;
    }
    if (result === OK) return true;
    if (result === ERR_FULL || result === ERR_NOT_ENOUGH_RESOURCES) {
      attempted.add(target.id);
      continue;
    }
    return false;
  }
}

function withdrawFromGroup<T extends EnergyPickup & Structure>(creep: Creep, targets: readonly T[], amount: number): boolean {
  const attempted = new Set<string>();
  for (;;) {
    let best: T | undefined;
    let bestRange = Infinity;
    for (const t of targets) {
      if (attempted.has(t.id)) continue;
      const d = creep.pos.getRangeTo(t);
      if (d < bestRange) {
        best = t;
        bestRange = d;
      }
    }
    if (!best) return false;
    const available = best.store?.getUsedCapacity(RESOURCE_ENERGY) ?? amount;
    if (available <= 0) {
      attempted.add(best.id);
      continue;
    }
    const result = creep.withdraw(best, RESOURCE_ENERGY, Math.min(amount, available));
    if (result === ERR_NOT_IN_RANGE) {
      moveCreepTo(creep, best, { range: 1, visualizePathStyle: { stroke: "#ffffff" } });
      return true;
    }
    if (result === OK) return true;
    if (result === ERR_FULL || result === ERR_NOT_ENOUGH_RESOURCES) {
      attempted.add(best.id);
      continue;
    }
    return false;
  }
}

export function withdrawEnergy(creep: Creep, state: RoomState, acceptContainer?: (c: StructureContainer) => boolean): boolean {
  const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
  if (free <= 0) return false;
  if (state.containers.length === 0) {
    const extAmount = getWithdrawAmount(free, state.room.energyAvailable, state.spawnReserve);
    if (extAmount > 0) {
      const exts = filterEnergyPickups(
        state.structures.filter((s) => s.structureType === STRUCTURE_EXTENSION),
        extAmount,
      );
      if (withdrawFromGroup(creep, exts, extAmount)) return true;
    }
  }
  const containers = filterEnergyPickups(acceptContainer ? state.containers.filter(acceptContainer) : state.containers, free);
  if (withdrawFromGroup(creep, containers, free)) return true;
  const storages = filterEnergyPickups(
    state.structures.filter((s) => s.structureType === STRUCTURE_STORAGE),
    free,
  );
  return withdrawFromGroup(creep, storages, free);
}

export function findLooseEnergy(creep: Creep, state: RoomState): Resource | Tombstone | undefined {
  let best: Resource | Tombstone | undefined;
  let bestRange = Infinity;
  for (const drop of state.droppedEnergy) {
    if (drop.resourceType !== RESOURCE_ENERGY || drop.amount < MIN_PICKUP_ENERGY) continue;
    const d = creep.pos.getRangeTo(drop);
    if (d <= LOOSE_ENERGY_PICKUP_RANGE && d < bestRange) {
      best = drop;
      bestRange = d;
    }
  }
  for (const tomb of state.tombstones) {
    if ((tomb.store.getUsedCapacity(RESOURCE_ENERGY) ?? 0) < MIN_PICKUP_ENERGY) continue;
    const d = creep.pos.getRangeTo(tomb);
    if (d <= LOOSE_ENERGY_PICKUP_RANGE && d < bestRange) {
      best = tomb;
      bestRange = d;
    }
  }
  return best;
}

export function pickupLooseEnergy(creep: Creep, state: RoomState): boolean {
  const target = findLooseEnergy(creep, state);
  if (!target) return false;
  const result = "store" in target ? creep.withdraw(target, RESOURCE_ENERGY) : creep.pickup(target);
  if (result === ERR_NOT_IN_RANGE) {
    moveCreepTo(creep, target, { range: 1, visualizePathStyle: { stroke: "#00ffff" } });
    return true;
  }
  return result === OK;
}

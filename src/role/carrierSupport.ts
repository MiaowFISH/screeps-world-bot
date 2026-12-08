import { LOOSE_ENERGY_PICKUP_RANGE, SPAWN_ENERGY_RESERVE } from "../room/energy.js";
import { refillAmount, sameTile, type LogisticsState } from "../room/logistics.js";
import type { RoomState } from "../room/roomState.js";
import { moveCreepTo } from "../utils/path.js";
import { deliverEnergy } from "./energy.js";

export const HUB_RESERVE = 200;
export const NORTH_STOCK_TARGET = 400;

export function fillProduction(creep: Creep, state: RoomState): boolean {
  return deliverEnergy(creep, state, ({ structureType }) => structureType === STRUCTURE_SPAWN || structureType === STRUCTURE_EXTENSION);
}

export function builderDepotStock(depot: StructureContainer | StructureStorage, logistics: LogisticsState): number {
  const migratingReserve = logistics.migrating ? 50 : HUB_RESERVE;
  const reserve = depot === logistics.hub ? migratingReserve : depot === logistics.northBox && !logistics.migrating ? NORTH_STOCK_TARGET : 0;
  const withdrawn = depot === logistics.hub ? logistics.hubWithdrawn : (logistics.builderDepotWithdrawals?.get(depot.id) ?? 0);
  return Math.max(0, depot.store[RESOURCE_ENERGY] - reserve - withdrawn);
}

export function withdrawBuilderEnergy(creep: Creep, depot: StructureContainer | StructureStorage, logistics: LogisticsState): void {
  const amount = Math.min(creep.store.getFreeCapacity(RESOURCE_ENERGY), builderDepotStock(depot, logistics));
  if (amount <= 0 || creep.withdraw(depot, RESOURCE_ENERGY, amount) !== OK) return;
  if (depot === logistics.hub) logistics.hubWithdrawn += amount;
  else logistics.builderDepotWithdrawals?.set(depot.id, (logistics.builderDepotWithdrawals.get(depot.id) ?? 0) + amount);
}

function findBuilderDelivery(creep: Creep, logistics: LogisticsState, keepFeeding = false, allowStocked = false): Creep | undefined {
  const { dedicatedBuilderSupply } = logistics;
  if (dedicatedBuilderSupply && creep.memory.logisticsJob !== "builder-carrier") return;
  let target: Creep | undefined;
  let best = Infinity;
  for (const { builder, pos, depots, site } of logistics.builderStations ?? []) {
    if (!sameTile(pos, builder.pos) || logistics.builderSupplyClaims?.has(builder.id)) continue;
    if (logistics.builders.indexOf(builder) >= (logistics.builderLimit ?? 1)) continue;
    const workCost = builder.getActiveBodyparts(WORK) * (site ? BUILD_POWER : 1);
    if (!workCost || builder.store.getCapacity(RESOURCE_ENERGY) === 0) continue;
    const energy = builder.store[RESOURCE_ENERGY];
    if (energy > workCost && !(keepFeeding && site && creep.pos.isNearTo(builder))) continue;
    if (!allowStocked && !dedicatedBuilderSupply && depots.some((depot) => builderDepotStock(depot, logistics) > 0)) continue;
    // 优先补即将缺能的工位，同距离时优先空载的 Builder。
    const score = 2 * creep.pos.getRangeTo(builder) + Number(energy > 0) + (energy > workCost ? 100 : 0);
    if (score < best) {
      target = builder;
      best = score;
    }
  }
  return target;
}

function supplyBuilderFromCargo(creep: Creep, logistics: LogisticsState, allowStocked: boolean): boolean {
  const builder = findBuilderDelivery(creep, logistics, true, allowStocked);
  if (!builder) return false;
  const free = builder.store.getFreeCapacity(RESOURCE_ENERGY);
  if (free === 0) {
    logistics.builderSupplyClaims?.add(builder.id);
    return true;
  }
  const result = creep.pos.isNearTo(builder)
    ? creep.transfer(builder, RESOURCE_ENERGY, Math.min(free, creep.store[RESOURCE_ENERGY]))
    : moveCreepTo(creep, builder, { range: 1 });
  if (result !== OK && result !== ERR_TIRED) return false;
  logistics.builderSupplyClaims?.add(builder.id);
  return true;
}

export function supplyBuilder(creep: Creep, logistics: LogisticsState): boolean {
  return supplyBuilderFromCargo(creep, logistics, false);
}

function warehouse(state: RoomState, logistics: LogisticsState, resource: ResourceConstant, amount = 1): StructureStorage | StructureTerminal | undefined {
  const storage = logistics.storage ?? (logistics.rcl4Action ? undefined : state.room.storage);
  return [storage, state.room.terminal].find((target) => target && target.store.getFreeCapacity(resource) >= amount);
}

export function unloadMinerals(creep: Creep, state: RoomState, logistics: LogisticsState): boolean {
  const resource = (Object.keys(creep.store) as ResourceConstant[]).find((type) => type !== RESOURCE_ENERGY && creep.store[type] > 0);
  if (!resource) return false;
  const target = warehouse(state, logistics, resource);
  if (!target) return false;
  if (creep.pos.isNearTo(target)) creep.transfer(target, resource, Math.min(creep.store[resource], target.store.getFreeCapacity(resource)));
  else moveCreepTo(creep, target, { range: 1 });
  return true;
}

interface LooseCargo {
  target: Resource | Tombstone;
  resource: ResourceConstant;
  amount: number;
  range: number;
}

/** 只抢救能装运的资源，同 tick 给不同 Carrier 分派不同的掉落或墓碑。 */
export function collectLooseCargo(creep: Creep, state: RoomState, logistics: LogisticsState, rangeLimit = Infinity, energyOnly = false): boolean {
  const free = creep.store.getFreeCapacity();
  if (free <= 0) return false;
  const claims = logistics.looseClaims;
  const candidates: LooseCargo[] = [];
  for (const drop of state.droppedResources ?? state.droppedEnergy) {
    if (drop.amount <= 0 || claims?.has(drop.id)) continue;
    const range = creep.pos.getRangeTo(drop);
    if (range > rangeLimit) continue;
    const amount = Math.min(drop.amount, free);
    if (drop.resourceType !== RESOURCE_ENERGY && (energyOnly || !warehouse(state, logistics, drop.resourceType, amount))) continue;
    candidates.push({ target: drop, resource: drop.resourceType, amount, range });
  }
  for (const tombstone of state.tombstones) {
    if (claims?.has(tombstone.id)) continue;
    const range = creep.pos.getRangeTo(tombstone);
    if (range > rangeLimit || (range > 1 && tombstone.ticksToDecay < range)) continue;
    const resource =
      tombstone.store[RESOURCE_ENERGY] > 0
        ? RESOURCE_ENERGY
        : (Object.keys(tombstone.store) as ResourceConstant[]).find((type) => !energyOnly && tombstone.store[type] > 0 && warehouse(state, logistics, type));
    if (!resource) continue;
    const capacity = resource === RESOURCE_ENERGY ? free : (warehouse(state, logistics, resource)?.store.getFreeCapacity(resource) ?? 0);
    candidates.push({ target: tombstone, resource, amount: Math.min(tombstone.store[resource], free, capacity), range });
  }
  for (const { target, resource, amount, range } of candidates.sort((a, b) => a.range - b.range)) {
    const result = range > 1 ? moveCreepTo(creep, target, { range: 1 }) : "store" in target ? creep.withdraw(target, resource, amount) : creep.pickup(target);
    if (result !== OK && result !== ERR_TIRED) continue;
    claims?.add(target.id);
    return true;
  }
  return false;
}

export function runCarrierSupport(creep: Creep, state: RoomState, logistics: LogisticsState): boolean {
  const missing = state.room.energyCapacityAvailable - state.room.energyAvailable;
  if (creep.store[RESOURCE_ENERGY] > 0) {
    if (missing > 0 && fillProduction(creep, state)) return true;
    if (supplyBuilder(creep, logistics)) return true;
    const target = [logistics.hub, logistics.storage].find((store) => store && store.store.getFreeCapacity(RESOURCE_ENERGY) > 0);
    if (!target) return supplyBuilderFromCargo(creep, logistics, true);
    if (creep.pos.isNearTo(target)) creep.transfer(target, RESOURCE_ENERGY);
    else moveCreepTo(creep, target, { range: 1 });
    return true;
  }
  if (unloadMinerals(creep, state, logistics)) return true;

  const urgent = state.room.energyAvailable < (state.spawnReserve ?? SPAWN_ENERGY_RESERVE);
  const builder = findBuilderDelivery(creep, logistics);
  if (collectLooseCargo(creep, state, logistics, urgent ? LOOSE_ENERGY_PICKUP_RANGE : Infinity, urgent || !!builder)) return true;
  if (missing > 0 || builder) {
    const free = Math.min(missing > 0 ? missing : Infinity, creep.store.getFreeCapacity(RESOURCE_ENERGY));
    const reserve = (logistics.migrating ? 50 : HUB_RESERVE) + logistics.hubWithdrawn;
    const fromHub = refillAmount(logistics.hub?.store[RESOURCE_ENERGY] ?? 0, reserve, free);
    const target = fromHub > 0 ? logistics.hub : logistics.storage;
    const amount = fromHub || Math.min(free, logistics.storage?.store[RESOURCE_ENERGY] ?? 0);
    if (target && amount > 0) {
      if (!creep.pos.isNearTo(target)) moveCreepTo(creep, target, { range: 1 });
      else if (creep.withdraw(target, RESOURCE_ENERGY, amount) === OK && target === logistics.hub) logistics.hubWithdrawn += amount;
      return true;
    }
  }
  return urgent && collectLooseCargo(creep, state, logistics, Infinity, true);
}

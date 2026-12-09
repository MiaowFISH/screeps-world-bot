import type { Coord } from "../room/build.js";
import { LOOSE_ENERGY_PICKUP_RANGE, TOWER_ENERGY_PRIORITY_THRESHOLD } from "../room/energy.js";
import { MIGRATION_CONTROLLER_ENERGY, sameTile, withdrawFromHub, type LogisticsState } from "../room/logistics.js";
import { MINE_JOBS, UPGRADE_JOBS } from "../room/logisticsLayout.js";
import { RCL4_NORTH_LOAD, RCL4_STORAGE_DOCKS } from "../room/rcl4Layout.js";
import type { RoomState } from "../room/roomState.js";
import { CreepRole } from "../types.js";
import { moveCreepTo, parkCreepOffRoad } from "../utils/path.js";
import { collectLooseCargo, fillProduction, HUB_RESERVE, NORTH_STOCK_TARGET, runCarrierSupport, supplyBuilder, unloadMinerals } from "./carrierSupport.js";

const CONTROLLER_LOW_ENERGY = 350;
const TOWER_DELIVERY_BUDGET = 50;
const CONTROLLER_DELIVERY_BUFFER = 10;
const HUB_STOCK_TARGET = 800;
const EMPTY_ROADS: ReadonlySet<string> = new Set();

export function moveToTile(creep: Creep, tile: Coord): boolean {
  if (sameTile(creep.pos, tile)) return true;
  moveCreepTo(creep, new RoomPosition(tile.x, tile.y, creep.room.name), { range: 0 });
  return false;
}

function supplyTowerOnRoute(creep: Creep, state: RoomState, logistics: LogisticsState, controllerBox: StructureContainer): void {
  const tower = state.towers.find((target) => target.store[RESOURCE_ENERGY] < TOWER_ENERGY_PRIORITY_THRESHOLD && creep.pos.isNearTo(target));
  if (!tower) return;

  const { longLoad, layout, workers } = logistics;
  const unload = layout.longUnload;
  const remaining = creep.pos.getRangeTo(unload.x, unload.y);
  const demand = UPGRADE_JOBS.reduce((total, job) => total + (workers.get(job)?.[0]?.getActiveBodyparts(WORK) ?? 0), 0);
  if (controllerBox.store[RESOURCE_ENERGY] < Math.max(1, demand * (remaining + 2))) return;

  const load = logistics.rcl4Action ? layout.longLoad : longLoad;
  const routeLength = Math.max(Math.abs(load.x - unload.x), Math.abs(load.y - unload.y));
  const { controllerDeliveryAt, controllerRoundTrip } = creep.memory;
  const expectedTrip = controllerDeliveryAt === undefined ? 0 : Game.time - controllerDeliveryAt + remaining;
  const tripTicks = Math.max(2 * routeLength + 2, controllerRoundTrip ?? 0, expectedTrip);
  const capacity = creep.store.getCapacity(RESOURCE_ENERGY);
  const budget = Math.min(TOWER_DELIVERY_BUDGET, capacity - demand * tripTicks - CONTROLLER_DELIVERY_BUFFER);
  const spare = budget - creep.store.getFreeCapacity(RESOURCE_ENERGY);
  if (spare > 0) creep.transfer(tower, RESOURCE_ENERGY, Math.min(spare, TOWER_ENERGY_PRIORITY_THRESHOLD - tower.store[RESOURCE_ENERGY]));
}

function loadRcl4ControllerCarrier(creep: Creep, logistics: LogisticsState, minimum: number): boolean {
  const { northBox, hub, storage, layout, longLoad } = logistics;
  const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
  const north = northBox?.store[RESOURCE_ENERGY] ?? 0;
  const hubEnergy = Math.max(0, (hub?.store[RESOURCE_ENERGY] ?? 0) - HUB_RESERVE - logistics.hubWithdrawn);
  const storageEnergy = storage?.store[RESOURCE_ENERGY] ?? 0;
  const requested = north + hubEnergy >= free || storageEnergy >= free ? free : minimum;
  if (!creep.memory.controllerLoading && northBox && north >= requested && sameTile(longLoad, layout.longApproach?.at(-1) ?? layout.longLoad)) {
    if (moveToTile(creep, RCL4_NORTH_LOAD)) creep.withdraw(northBox, RESOURCE_ENERGY, Math.min(north, free));
    return true;
  }

  const finishing = creep.memory.controllerLoading;
  if (north + hubEnergy >= requested || finishing) {
    if (finishing && north + hubEnergy === 0) {
      delete creep.memory.controllerLoading;
      return false;
    }
    if (!moveToTile(creep, longLoad)) return true;
    const fromNorth = northBox && north > 0 && !finishing;
    const amount = Math.min(free, fromNorth ? north : hubEnergy);
    if (amount <= 0) {
      delete creep.memory.controllerLoading;
      return false;
    }
    const target = fromNorth ? northBox : hub;
    if (target && creep.withdraw(target, RESOURCE_ENERGY, amount) === OK) {
      if (fromNorth && amount < requested) creep.memory.controllerLoading = true;
      else delete creep.memory.controllerLoading;
      if (!fromNorth) logistics.hubWithdrawn += amount;
    }
    return true;
  }

  if (storage && storageEnergy >= requested) {
    if (moveToTile(creep, layout.longLoad)) creep.withdraw(storage, RESOURCE_ENERGY, Math.min(free, storageEnergy));
    return true;
  }
  return false;
}

function supplyMigrationController(creep: Creep, logistics: LogisticsState): boolean {
  const { controllerBox, controllerNeedsDelivery, layout } = logistics;
  if (!controllerNeedsDelivery || !controllerBox) return false;
  if (moveToTile(creep, layout.longUnload)) {
    const amount = Math.min(creep.store[RESOURCE_ENERGY], MIGRATION_CONTROLLER_ENERGY - controllerBox.store[RESOURCE_ENERGY]);
    creep.transfer(controllerBox, RESOURCE_ENERGY, amount);
  }
  return true;
}

export function runControllerCarrier(creep: Creep, state: RoomState, logistics: LogisticsState): void {
  const { hub, controllerBox, controllerSite, layout, longLoad } = logistics;
  const cargo = creep.store[RESOURCE_ENERGY];
  const emergency =
    state.room.energyAvailable < (state.spawnReserve ?? 300) &&
    !state.creeps.some(({ spawning, memory }) => !spawning && memory.role === CreepRole.HARVESTER && !memory.logisticsJob) &&
    !logistics.workers.has("mine-carrier");

  if (cargo === 0 && unloadMinerals(creep, state, logistics)) return;
  if (!logistics.controllerNeedsDelivery && !emergency) {
    delete creep.memory.controllerLoading;
    delete creep.memory.controllerDeliveryAt;
    if (!runCarrierSupport(creep, state, logistics)) parkCreepOffRoad(creep, EMPTY_ROADS);
    return;
  }
  if (logistics.rcl4Action && creep.memory.controllerLoading && cargo > 0 && creep.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
    if (loadRcl4ControllerCarrier(creep, logistics, creep.store.getFreeCapacity(RESOURCE_ENERGY))) return;
  }
  delete creep.memory.controllerLoading;

  if (cargo > 0) {
    if (emergency && fillProduction(creep, state)) return;
    if (!controllerBox && !controllerSite) {
      if (hub && moveToTile(creep, longLoad)) creep.transfer(hub, RESOURCE_ENERGY);
      return;
    }
    if (!moveToTile(creep, layout.longUnload)) {
      if (!emergency && controllerBox) supplyTowerOnRoute(creep, state, logistics, controllerBox);
      return;
    }
    if (controllerBox) {
      if (creep.transfer(controllerBox, RESOURCE_ENERGY) === OK && controllerBox.store.getFreeCapacity(RESOURCE_ENERGY) >= cargo) {
        const previous = creep.memory.controllerDeliveryAt;
        if (previous !== undefined) creep.memory.controllerRoundTrip = Game.time - previous;
        creep.memory.controllerDeliveryAt = Game.time;
      }
    } else {
      const builder = logistics.builders.find(({ pos }) => sameTile(pos, layout.assemblyStand));
      if (builder) {
        const amount = Math.min(cargo, builder.store.getFreeCapacity(RESOURCE_ENERGY));
        if (amount > 0) creep.transfer(builder, RESOURCE_ENERGY, amount);
      }
    }
    return;
  }

  if (!hub) return;
  if (!logistics.rcl4Action && !moveToTile(creep, longLoad)) return;
  if ((creep.ticksToLive ?? Infinity) < 19 && !emergency) return;
  const capacity = creep.store.getFreeCapacity(RESOURCE_ENERGY);
  const minimum = emergency || (controllerBox && controllerBox.store[RESOURCE_ENERGY] < CONTROLLER_LOW_ENERGY) ? Math.min(100, capacity) : capacity;
  if (logistics.rcl4Action && !emergency) {
    if (!loadRcl4ControllerCarrier(creep, logistics, minimum)) collectLooseCargo(creep, state, logistics, Infinity, true);
  } else if (moveToTile(creep, longLoad)) withdrawFromHub(creep, hub, logistics, minimum, emergency ? 0 : undefined);
}

export function runMineCarrier(creep: Creep, state: RoomState, logistics: LogisticsState): void {
  const { hub, layout, mines, northBox, storage, migrating } = logistics;
  const needsProduction = state.room.energyAvailable < state.room.energyCapacityAvailable;
  if (creep.store[RESOURCE_ENERGY] > 0) {
    const cargoMine = creep.memory.logisticsCargoMine ?? creep.memory.logisticsMine;
    delete creep.memory.logisticsMine;
    if (needsProduction && fillProduction(creep, state)) return;
    if (migrating && supplyMigrationController(creep, logistics)) return;
    if ((!migrating || (!hub && !storage)) && supplyBuilder(creep, logistics)) return;
    if (cargoMine === "mine-west") {
      if (storage && storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
        if (moveToTile(creep, RCL4_STORAGE_DOCKS["mine-west"])) creep.transfer(storage, RESOURCE_ENERGY);
        return;
      }
    } else {
      if (!migrating && northBox && northBox.store[RESOURCE_ENERGY] < NORTH_STOCK_TARGET && (hub?.store[RESOURCE_ENERGY] ?? 0) >= HUB_RESERVE) {
        if (moveToTile(creep, RCL4_STORAGE_DOCKS["mine-east"]))
          creep.transfer(northBox, RESOURCE_ENERGY, Math.min(creep.store[RESOURCE_ENERGY], NORTH_STOCK_TARGET - northBox.store[RESOURCE_ENERGY]));
        return;
      }
      if (northBox && northBox.store[RESOURCE_ENERGY] < NORTH_STOCK_TARGET) {
        if (moveToTile(creep, RCL4_STORAGE_DOCKS["mine-east"]))
          creep.transfer(northBox, RESOURCE_ENERGY, Math.min(creep.store[RESOURCE_ENERGY], NORTH_STOCK_TARGET - northBox.store[RESOURCE_ENERGY]));
        return;
      }
      if (hub && hub.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
        const amount = Math.min(creep.store[RESOURCE_ENERGY], hub.store.getFreeCapacity(RESOURCE_ENERGY), HUB_STOCK_TARGET - hub.store[RESOURCE_ENERGY]);
        if (amount > 0) {
          if (moveToTile(creep, RCL4_STORAGE_DOCKS["mine-east"])) creep.transfer(hub, RESOURCE_ENERGY, amount);
          return;
        }
      }
      if (storage && storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
        if (moveToTile(creep, RCL4_STORAGE_DOCKS["mine-east"])) creep.transfer(storage, RESOURCE_ENERGY);
        return;
      }
    }
    if (hub && hub.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
      if (moveToTile(creep, layout.shortUnload)) creep.transfer(hub, RESOURCE_ENERGY);
    } else moveToTile(creep, layout.carrierWait);
    return;
  }

  delete creep.memory.logisticsCargoMine;
  if (unloadMinerals(creep, state, logistics)) return;
  const capacity = creep.store.getFreeCapacity(RESOURCE_ENERGY);
  const oldStorage = logistics.oldStorage;
  const drainCapacity = (hub?.store.getFreeCapacity(RESOURCE_ENERGY) ?? 0) + state.room.energyCapacityAvailable - state.room.energyAvailable;
  if (oldStorage && oldStorage.store[RESOURCE_ENERGY] > 0 && drainCapacity > 0) {
    if (creep.pos.isNearTo(oldStorage)) creep.withdraw(oldStorage, RESOURCE_ENERGY, Math.min(capacity, oldStorage.store[RESOURCE_ENERGY], drainCapacity));
    else moveCreepTo(creep, oldStorage, { range: 1 });
    return;
  }
  if (collectLooseCargo(creep, state, logistics, LOOSE_ENERGY_PICKUP_RANGE, needsProduction)) return;
  let job = creep.memory.logisticsMine;
  if (!job || !mines[job]) {
    const partnerJob = creep.memory.logisticsJob === "mine-relief-carrier" ? "mine-carrier" : "mine-relief-carrier";
    const partner = logistics.mineHaulRelief ? logistics.workers.get(partnerJob)?.[0] : undefined;
    const partnerMine = partner?.memory.logisticsMine ?? partner?.memory.logisticsCargoMine;
    const imminent = !hub || hub.store[RESOURCE_ENERGY] < 400 || needsProduction;
    const minimum = imminent ? Math.min(50, capacity) : Math.max(1, capacity - 50);
    let most = 0;
    for (const candidate of MINE_JOBS) {
      const stock = mines[candidate]?.box.store[RESOURCE_ENERGY] ?? 0;
      if (stock < minimum) continue;
      if (partnerMine && candidate !== partnerMine) {
        job = candidate;
        break;
      }
      if (stock > most) {
        most = stock;
        job = candidate;
      }
    }
  }
  const mine = job && mines[job];
  if (!job || !mine) {
    delete creep.memory.logisticsMine;
    if (!collectLooseCargo(creep, state, logistics)) moveToTile(creep, layout.carrierWait);
    return;
  }
  creep.memory.logisticsMine = job;
  if (moveToTile(creep, layout.mines[job].dock)) {
    const amount = Math.min(capacity, mine.box.store[RESOURCE_ENERGY]);
    if (amount <= 0) delete creep.memory.logisticsMine;
    else if (creep.withdraw(mine.box, RESOURCE_ENERGY, amount) === OK) creep.memory.logisticsCargoMine = job;
  }
}

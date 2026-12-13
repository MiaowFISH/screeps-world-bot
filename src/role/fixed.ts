import { blueprintRoadKeys, MINE_JOBS, type MineJob, type UpgradeJob } from "../blueprints/index.js";
import { LOOSE_ENERGY_PICKUP_RANGE, TOWER_ENERGY_PRIORITY_THRESHOLD } from "../room/energy.js";
import { isUnderSpecCarrier, refillAmount, TOWER_CARRIER_HUB_RESERVE, type LogisticsState } from "../room/logistics.js";
import type { RoomState } from "../room/roomState.js";
import { CreepRole } from "../types.js";
import { sameCoord, type Coord } from "../utils/coord.js";
import { moveCreepTo, parkCreepOffRoad } from "../utils/path.js";
import { deliverEnergy, findEnergyTarget } from "./energy.js";

const HUB_RESERVE = 200;
const SEPARATE_HUB_RESERVE = 400;
const HUB_SURPLUS = 1000;
const HUB_STOCK_TARGET = 800;
const NORTH_STOCK_TARGET = 800;
const CONTROLLER_LOW_ENERGY = 350;
const CONTROLLER_TOWER_DELIVERY = 70;
const MINE_TOWER_REFILL_THRESHOLD = 800;

function park(creep: Creep, state: RoomState): void {
  parkCreepOffRoad(creep, blueprintRoadKeys(state.room.name, state.room.controller?.level ?? 8));
}

function moveToTile(creep: Creep, tile: Coord): boolean {
  if (sameCoord(creep.pos, tile)) return true;
  moveCreepTo(creep, new RoomPosition(tile.x, tile.y, creep.room.name), { range: 0 });
  return false;
}

function depotStock(depot: StructureContainer | StructureStorage, logistics: LogisticsState): number {
  const reserve =
    depot === logistics.hub
      ? logistics.blueprint.separateHubCarrier
        ? SEPARATE_HUB_RESERVE
        : HUB_RESERVE
      : depot === logistics.northBox
        ? NORTH_STOCK_TARGET
        : 0;
  const withdrawn = depot === logistics.hub ? logistics.hubWithdrawn : (logistics.depotWithdrawals.get(depot.id) ?? 0);
  return Math.max(0, depot.store[RESOURCE_ENERGY] - reserve - withdrawn);
}

function withdrawDepot(creep: Creep, depot: StructureContainer | StructureStorage, logistics: LogisticsState, reserveOverride?: number): boolean {
  const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
  const avail = reserveOverride !== undefined ? Math.max(0, depot.store[RESOURCE_ENERGY] - reserveOverride) : depotStock(depot, logistics);
  const amount = Math.min(free, avail);
  if (amount <= 0) return false;
  if (!creep.pos.isNearTo(depot)) {
    moveCreepTo(creep, depot, { range: 1 });
    return true;
  }
  if (creep.withdraw(depot, RESOURCE_ENERGY, amount) !== OK) return false;
  if (depot === logistics.hub) logistics.hubWithdrawn += amount;
  else logistics.depotWithdrawals.set(depot.id, (logistics.depotWithdrawals.get(depot.id) ?? 0) + amount);
  return true;
}

function transferTo(creep: Creep, target: AnyStoreStructure, resource: ResourceConstant = RESOURCE_ENERGY, amount?: number): boolean {
  const res = amount !== undefined ? creep.transfer(target, resource, amount) : creep.transfer(target, resource);
  if (res === ERR_NOT_IN_RANGE) moveCreepTo(creep, target, { range: 1 });
  return res === OK;
}

function unloadMinerals(creep: Creep, state: RoomState, logistics: LogisticsState): boolean {
  const resource = (Object.keys(creep.store) as ResourceConstant[]).find((t) => t !== RESOURCE_ENERGY && creep.store[t] > 0);
  const target = resource ? [logistics.storage, state.room.terminal].find((t) => t && t.store.getFreeCapacity(resource) > 0) : undefined;
  if (!resource || !target) return false;
  transferTo(creep, target, resource, Math.min(creep.store[resource], target.store.getFreeCapacity(resource)));
  return true;
}

/** 统一自然退役：交还余货到仓库/中枢/控制器箱，空仓后离路待命至自然到期。 */
export function retireFixedCreep(creep: Creep, state: RoomState, logistics: LogisticsState): void {
  if (unloadMinerals(creep, state, logistics)) return;
  if (creep.store[RESOURCE_ENERGY] > 0) {
    const target = [logistics.storage, logistics.hub, logistics.controllerBox].find((s) => s && s.store.getFreeCapacity(RESOURCE_ENERGY) > 0);
    if (target) return void transferTo(creep, target);
  }
  park(creep, state);
}

function fillProduction(creep: Creep, state: RoomState): boolean {
  return deliverEnergy(creep, state, (t) => t.structureType === STRUCTURE_SPAWN || t.structureType === STRUCTURE_EXTENSION);
}

function collectLooseCargo(creep: Creep, state: RoomState, logistics: LogisticsState, rangeLimit = Infinity, energyOnly = false): boolean {
  const free = creep.store.getFreeCapacity();
  if (free <= 0) return false;
  const warehouse = logistics.storage ?? state.room.terminal;
  const candidates: Array<{ target: Resource | Tombstone; resource: ResourceConstant; amount: number; range: number }> = [];

  for (const drop of state.droppedResources ?? state.droppedEnergy) {
    const range = creep.pos.getRangeTo(drop);
    if (drop.amount <= 0 || logistics.looseClaims.has(drop.id) || range > rangeLimit) continue;
    if (drop.resourceType !== RESOURCE_ENERGY && (energyOnly || !warehouse?.store.getFreeCapacity(drop.resourceType))) continue;
    candidates.push({ target: drop, resource: drop.resourceType, amount: Math.min(drop.amount, free), range });
  }
  for (const tomb of state.tombstones) {
    const range = creep.pos.getRangeTo(tomb);
    if (logistics.looseClaims.has(tomb.id) || range > rangeLimit || (range > 1 && tomb.ticksToDecay < range)) continue;
    const resource =
      tomb.store[RESOURCE_ENERGY] > 0
        ? RESOURCE_ENERGY
        : (Object.keys(tomb.store) as ResourceConstant[]).find((t) => !energyOnly && tomb.store[t] > 0 && (warehouse?.store.getFreeCapacity(t) ?? 0) > 0);
    if (resource) candidates.push({ target: tomb, resource, amount: Math.min(tomb.store[resource], free), range });
  }

  for (const { target, resource, amount, range } of candidates.sort((a, b) => a.range - b.range)) {
    const res = range > 1 ? moveCreepTo(creep, target, { range: 1 }) : "store" in target ? creep.withdraw(target, resource, amount) : creep.pickup(target);
    if (res === OK || res === ERR_TIRED) {
      logistics.looseClaims.add(target.id);
      return true;
    }
  }
  return false;
}

function runMiner(creep: Creep, state: RoomState, logistics: LogisticsState, job: MineJob): void {
  const mine = logistics.mines[job];
  if (!mine) return;
  if (logistics.workers.get(job)?.[0] !== creep) {
    if (!creep.pos.inRangeTo(mine.box, 2)) moveCreepTo(creep, mine.box, { range: 2 });
    else park(creep, state);
    return;
  }
  if (!moveToTile(creep, logistics.blueprint.mines[job].box)) return;
  const energy = creep.store[RESOURCE_ENERGY];
  const free = mine.box.store.getFreeCapacity(RESOURCE_ENERGY);
  if (energy > 0 && mine.box.hitsMax - mine.box.hits >= 5000) return void creep.repair(mine.box);
  if (energy > 0 && free > 0) creep.transfer(mine.box, RESOURCE_ENERGY, Math.min(energy, free));
  if (mine.source.energy > 0 && free >= creep.getActiveBodyparts(WORK) * HARVEST_POWER + energy) creep.harvest(mine.source);
}

function runUpgrader(creep: Creep, logistics: LogisticsState, job: UpgradeJob, box: StructureContainer, controller: StructureController): void {
  const stand = logistics.blueprint.upgradeStands[job];
  if (logistics.workers.get(job)?.[0] !== creep) return void moveToTile(creep, { x: stand.x, y: Math.max(1, stand.y - 1) });
  if (!moveToTile(creep, stand)) return;
  const energy = creep.store[RESOURCE_ENERGY];
  if (energy <= creep.getActiveBodyparts(WORK) * 2) {
    const amount = refillAmount(box.store[RESOURCE_ENERGY], logistics.controllerWithdrawn, creep.store.getFreeCapacity(RESOURCE_ENERGY));
    if (amount > 0 && creep.withdraw(box, RESOURCE_ENERGY, amount) === OK) logistics.controllerWithdrawn += amount;
  }
  if (energy > 0) creep.upgradeController(controller);
}

function runStationaryBuilder(creep: Creep, state: RoomState, logistics: LogisticsState): void {
  const station = logistics.builderStations.find((s) => s.builder === creep);
  if (!station) {
    delete creep.memory.builderStation;
    return retireFixedCreep(creep, state, logistics);
  }
  if (!moveToTile(creep, station.pos)) return;
  const energy = creep.store[RESOURCE_ENERGY];
  if (!logistics.workers.has("supplier") && energy <= creep.getActiveBodyparts(WORK) * BUILD_POWER && creep.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
    const depot = station.depots.find((d) => depotStock(d, logistics) > 0);
    if (depot) withdrawDepot(creep, depot, logistics);
  }
  if (energy > 0) creep.build(station.site);
  else creep.say("⏳");
}

function runBuilderSupplier(creep: Creep, state: RoomState, logistics: LogisticsState): void {
  const suppliers = logistics.workers.get("supplier") ?? [];
  const supplierIndex = suppliers.indexOf(creep);
  if (supplierIndex < 0 || supplierIndex >= logistics.supplierTargetCount || (!logistics.hub && !logistics.storage)) {
    return retireFixedCreep(creep, state, logistics);
  }
  if (logistics.builderStations.length === 0) return void park(creep, state);
  if (creep.store[RESOURCE_ENERGY] > 0) {
    const target = logistics.builderStations
      .filter(
        (s) =>
          !logistics.builderSupplyClaims.has(s.builder.id) &&
          s.builder.store.getFreeCapacity(RESOURCE_ENERGY) > 0 &&
          s.builder.store[RESOURCE_ENERGY] <= s.builder.getActiveBodyparts(WORK) * BUILD_POWER,
      )
      .sort(
        (a, b) =>
          Number(a.builder.store.getFreeCapacity(RESOURCE_ENERGY) === 0) - Number(b.builder.store.getFreeCapacity(RESOURCE_ENERGY) === 0) ||
          Number(!sameCoord(a.builder.pos, a.pos)) - Number(!sameCoord(b.builder.pos, b.pos)) ||
          a.builder.store[RESOURCE_ENERGY] - b.builder.store[RESOURCE_ENERGY] ||
          creep.pos.getRangeTo(a.pos.x, a.pos.y) - creep.pos.getRangeTo(b.pos.x, b.pos.y),
      )[0];
    if (!target) return park(creep, state);
    if (creep.pos.isNearTo(target.builder)) {
      const free = target.builder.store.getFreeCapacity(RESOURCE_ENERGY);
      if (free > 0) creep.transfer(target.builder, RESOURCE_ENERGY, Math.min(free, creep.store[RESOURCE_ENERGY]));
    } else {
      const goal = sameCoord(target.builder.pos, target.pos) ? target.builder.pos : new RoomPosition(target.pos.x, target.pos.y, state.room.name);
      moveCreepTo(creep, goal, { range: 1 });
    }
    logistics.builderSupplyClaims.add(target.builder.id);
    return;
  }
  if (logistics.hub && depotStock(logistics.hub, logistics) > 0) return void withdrawDepot(creep, logistics.hub, logistics);
  if (logistics.storage && logistics.storage.store[RESOURCE_ENERGY] > 0) {
    return void withdrawDepot(creep, logistics.storage, logistics, logistics.blueprint.separateHubCarrier ? HUB_SURPLUS : 0);
  }
  park(creep, state);
}

function runHubCarrier(creep: Creep, state: RoomState, logistics: LogisticsState): void {
  if (logistics.workers.get("hub-carrier")?.[0] !== creep) return retireFixedCreep(creep, state, logistics);
  const { hub, storage } = logistics;
  if (!hub) return park(creep, state);
  const target = findEnergyTarget(
    creep,
    state,
    undefined,
    (t) =>
      t.structureType === STRUCTURE_SPAWN ||
      t.structureType === STRUCTURE_EXTENSION ||
      (t.structureType === STRUCTURE_TOWER && t.store[RESOURCE_ENERGY] < TOWER_ENERGY_PRIORITY_THRESHOLD),
  );
  if (creep.store[RESOURCE_ENERGY] > 0) {
    if (target) transferTo(creep, target);
    else if (storage && hub.store[RESOURCE_ENERGY] >= SEPARATE_HUB_RESERVE && storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0) transferTo(creep, storage);
    else if (hub.store.getFreeCapacity(RESOURCE_ENERGY) > 0) transferTo(creep, hub);
    else park(creep, state);
    return;
  }
  if (target && hub.store[RESOURCE_ENERGY] > 0) withdrawDepot(creep, hub, logistics, 0);
  else if (target && storage && storage.store[RESOURCE_ENERGY] > 0) withdrawDepot(creep, storage, logistics, 0);
  else if (storage && storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0 && hub.store[RESOURCE_ENERGY] > HUB_SURPLUS)
    withdrawDepot(creep, hub, logistics, HUB_SURPLUS);
  else park(creep, state);
}

function runMineCarrier(creep: Creep, state: RoomState, logistics: LogisticsState): void {
  const { blueprint, hub, northBox, storage, mines } = logistics;
  if (creep.memory.logisticsJob === "mine-relief-carrier" && !logistics.mineHaulRelief) {
    delete creep.memory.logisticsMine;
    return retireFixedCreep(creep, state, logistics);
  }
  const primary = logistics.workers.get(creep.memory.logisticsJob!)?.[0];
  if (primary && primary !== creep) return retireFixedCreep(creep, state, logistics);

  const needsProd = state.room.energyAvailable < state.room.energyCapacityAvailable;
  if (creep.store[RESOURCE_ENERGY] > 0) {
    const cargoMine = creep.memory.logisticsCargoMine ?? creep.memory.logisticsMine;
    delete creep.memory.logisticsMine;

    if (blueprint.separateHubCarrier) {
      if (!hub || hub.store.getFreeCapacity(RESOURCE_ENERGY) <= 0) return park(creep, state);
      const unloadTile = cargoMine ? blueprint.mines[cargoMine].unload : undefined;
      if (
        (!unloadTile || moveToTile(creep, unloadTile)) &&
        transferTo(creep, hub) &&
        creep.store[RESOURCE_ENERGY] <= hub.store.getFreeCapacity(RESOURCE_ENERGY)
      ) {
        delete creep.memory.logisticsCargoMine;
      }
      return;
    }

    if (needsProd && fillProduction(creep, state)) return;
    if (blueprint.mineTower) {
      const mineTower = state.towers.find((t) => sameCoord(t.pos, blueprint.mineTower!));
      if (mineTower && mineTower.store[RESOURCE_ENERGY] < MINE_TOWER_REFILL_THRESHOLD && mineTower.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
        transferTo(creep, mineTower);
        return;
      }
    }
    const dock = cargoMine ? blueprint.mines[cargoMine].storageDock : undefined;
    const unload = (target: StructureContainer | StructureStorage, cap?: number) => {
      const amount = cap !== undefined ? Math.min(creep.store[RESOURCE_ENERGY], cap, target.store.getFreeCapacity(RESOURCE_ENERGY)) : undefined;
      if (amount !== undefined && amount <= 0) return false;
      if (!dock || moveToTile(creep, dock)) transferTo(creep, target, RESOURCE_ENERGY, amount);
      return true;
    };
    if (cargoMine === "mine-west" && storage && storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0 && unload(storage)) return;
    if (northBox && northBox.store[RESOURCE_ENERGY] < NORTH_STOCK_TARGET && unload(northBox, NORTH_STOCK_TARGET - northBox.store[RESOURCE_ENERGY])) return;
    if (hub && hub.store[RESOURCE_ENERGY] < HUB_STOCK_TARGET && unload(hub, HUB_STOCK_TARGET - hub.store[RESOURCE_ENERGY])) return;
    if (storage && storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0 && unload(storage)) return;
    if (hub && hub.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
      if (moveToTile(creep, blueprint.mines["mine-east"].unload)) transferTo(creep, hub);
    } else moveToTile(creep, blueprint.carrierWait);
    return;
  }

  delete creep.memory.logisticsCargoMine;
  if (unloadMinerals(creep, state, logistics)) return;
  if (!blueprint.separateHubCarrier && collectLooseCargo(creep, state, logistics, LOOSE_ENERGY_PICKUP_RANGE, needsProd)) return;

  const capacity = creep.store.getFreeCapacity(RESOURCE_ENERGY);
  if (!blueprint.separateHubCarrier && needsProd) {
    const maxMineStock = MINE_JOBS.reduce((max, job) => Math.max(max, mines[job]?.box.store[RESOURCE_ENERGY] ?? 0), 0);
    if (maxMineStock < capacity) {
      delete creep.memory.logisticsMine;
      if (storage && storage.store[RESOURCE_ENERGY] > 0) return void withdrawDepot(creep, storage, logistics, 0);
      if (hub && hub.store[RESOURCE_ENERGY] > 0) return void withdrawDepot(creep, hub, logistics, 0);
    }
  }
  let mineJob = creep.memory.logisticsMine;
  if (!mineJob || !mines[mineJob] || mines[mineJob]!.box.store[RESOURCE_ENERGY] === 0) {
    const partnerJob = creep.memory.logisticsJob === "mine-relief-carrier" ? "mine-carrier" : "mine-relief-carrier";
    const partner = logistics.mineHaulRelief ? logistics.workers.get(partnerJob)?.[0] : undefined;
    const partnerMine = partner?.memory.logisticsMine ?? partner?.memory.logisticsCargoMine;
    const minimum = !hub || hub.store[RESOURCE_ENERGY] < 400 || needsProd ? Math.min(100, capacity) : Math.min(200, Math.max(1, capacity - 50));
    let best = 0;
    mineJob = undefined;
    for (const candidate of MINE_JOBS) {
      const stock = mines[candidate]?.box.store[RESOURCE_ENERGY] ?? 0;
      if (stock < minimum) continue;
      if (partnerMine && candidate !== partnerMine) {
        mineJob = candidate;
        break;
      }
      if (stock > best) {
        best = stock;
        mineJob = candidate;
      }
    }
  }
  const mine = mineJob ? mines[mineJob] : undefined;
  if (!mineJob || !mine) {
    delete creep.memory.logisticsMine;
    if (!blueprint.separateHubCarrier && needsProd) {
      if (storage && storage.store[RESOURCE_ENERGY] > 0) return void withdrawDepot(creep, storage, logistics, 0);
      if (hub && hub.store[RESOURCE_ENERGY] > 0) return void withdrawDepot(creep, hub, logistics, 0);
    }
    if (!blueprint.separateHubCarrier && collectLooseCargo(creep, state, logistics)) return;
    return park(creep, state);
  }
  creep.memory.logisticsMine = mineJob;
  if (moveToTile(creep, blueprint.mines[mineJob].load)) {
    const amount = Math.min(capacity, mine.box.store[RESOURCE_ENERGY]);
    if (amount <= 0) delete creep.memory.logisticsMine;
    else if (creep.withdraw(mine.box, RESOURCE_ENERGY, amount) === OK) creep.memory.logisticsCargoMine = mineJob;
  }
}

function runControllerCarrier(creep: Creep, state: RoomState, logistics: LogisticsState): void {
  const { blueprint, hub, northBox, storage, controllerBox } = logistics;
  if (logistics.workers.get("controller-carrier")?.[0] !== creep) {
    if (isUnderSpecCarrier(creep, blueprint)) return retireFixedCreep(creep, state, logistics);
    return void moveToTile(creep, blueprint.carrierWait);
  }
  const cargo = creep.store[RESOURCE_ENERGY];
  if (cargo === 0) {
    delete creep.memory.controllerTowerSupplied;
    if (unloadMinerals(creep, state, logistics)) return;
  }

  const emergency = !blueprint.separateHubCarrier && state.room.energyAvailable < (state.spawnReserve ?? 300) && !logistics.workers.has("mine-carrier");
  if (!logistics.controllerNeedsDelivery && !emergency) {
    if (!blueprint.separateHubCarrier && state.room.energyAvailable < state.room.energyCapacityAvailable && cargo > 0 && fillProduction(creep, state)) return;
    if (!blueprint.separateHubCarrier && cargo === 0 && collectLooseCargo(creep, state, logistics)) return;
    return park(creep, state);
  }

  if (cargo > 0) {
    if (emergency && fillProduction(creep, state)) return;
    if (!controllerBox) return void (hub && transferTo(creep, hub));
    if (!moveToTile(creep, blueprint.controllerUnload)) {
      if (!emergency && !blueprint.separateHubCarrier) {
        if (blueprint.controllerTower) {
          const tower = state.towers.find((t) => sameCoord(t.pos, blueprint.controllerTower!));
          const free = tower?.store.getFreeCapacity(RESOURCE_ENERGY) ?? 0;
          if (tower && !creep.memory.controllerTowerSupplied && free > 0 && creep.pos.isNearTo(tower)) {
            const amount = Math.min(CONTROLLER_TOWER_DELIVERY, cargo, free);
            if (amount > 0 && creep.transfer(tower, RESOURCE_ENERGY, amount) === OK) {
              creep.memory.controllerTowerSupplied = true;
            }
          }
        } else if (controllerBox.store[RESOURCE_ENERGY] >= CONTROLLER_LOW_ENERGY) {
          const tower = state.towers.find((t) => t.store[RESOURCE_ENERGY] < TOWER_ENERGY_PRIORITY_THRESHOLD && creep.pos.isNearTo(t));
          if (tower) creep.transfer(tower, RESOURCE_ENERGY, Math.min(50, cargo, TOWER_ENERGY_PRIORITY_THRESHOLD - tower.store[RESOURCE_ENERGY]));
        }
      }
      return;
    }
    return void creep.transfer(controllerBox, RESOURCE_ENERGY);
  }

  if ((creep.ticksToLive ?? Infinity) < 19 && !emergency) return;
  const northLoadAmount = Math.min(NORTH_STOCK_TARGET, creep.store.getFreeCapacity(RESOURCE_ENERGY));
  if (northBox && northBox.store[RESOURCE_ENERGY] >= northLoadAmount) {
    if (moveToTile(creep, blueprint.northLoad ?? blueprint.controllerLoad)) creep.withdraw(northBox, RESOURCE_ENERGY);
    return;
  }
  if (northBox && storage && northBox.store[RESOURCE_ENERGY] < northLoadAmount && storage.store[RESOURCE_ENERGY] > HUB_SURPLUS) {
    return void withdrawDepot(creep, storage, logistics, HUB_SURPLUS);
  }
  if (hub && (emergency ? hub.store[RESOURCE_ENERGY] > 0 : depotStock(hub, logistics) > 0))
    return void withdrawDepot(creep, hub, logistics, emergency ? 0 : undefined);
  if (storage && storage.store[RESOURCE_ENERGY] > (blueprint.separateHubCarrier ? HUB_SURPLUS : 0)) {
    return void withdrawDepot(creep, storage, logistics, blueprint.separateHubCarrier ? HUB_SURPLUS : 0);
  }
  if (!blueprint.separateHubCarrier && collectLooseCargo(creep, state, logistics, Infinity, true)) return;
  park(creep, state);
}

function runTowerCarrier(creep: Creep, state: RoomState, logistics: LogisticsState): void {
  const { towerSupply, hub, storage, blueprint } = logistics;
  const { towerLoad, towerUnload } = blueprint;
  const depot =
    hub && hub.store[RESOURCE_ENERGY] > TOWER_CARRIER_HUB_RESERVE
      ? hub
      : storage && storage.store[RESOURCE_ENERGY] > TOWER_CARRIER_HUB_RESERVE
        ? storage
        : undefined;
  const retiring =
    Boolean(blueprint.controllerTower || blueprint.mineTower) ||
    creep.memory.towerCarrierRetiring === true ||
    !towerSupply ||
    towerSupply.tower.store[RESOURCE_ENERGY] >= TOWER_ENERGY_PRIORITY_THRESHOLD ||
    (!depot && creep.store[RESOURCE_ENERGY] === 0);

  if (retiring || !towerSupply) {
    creep.memory.towerCarrierRetiring = true;
    return retireFixedCreep(creep, state, logistics);
  }
  if (creep.store[RESOURCE_ENERGY] > 0) {
    const useDock = towerUnload && towerSupply.tower.pos.getRangeTo(towerUnload.x, towerUnload.y) === 1;
    if (useDock) {
      if (moveToTile(creep, towerUnload)) creep.transfer(towerSupply.tower, RESOURCE_ENERGY);
    } else {
      transferTo(creep, towerSupply.tower);
    }
    return;
  }
  if (!depot) return park(creep, state);
  if (depot === hub && towerLoad) {
    if (moveToTile(creep, towerLoad)) withdrawDepot(creep, hub, logistics, TOWER_CARRIER_HUB_RESERVE);
    return;
  }
  withdrawDepot(creep, depot, logistics, TOWER_CARRIER_HUB_RESERVE);
}

export function runFixedRole(creep: Creep, state: RoomState): boolean {
  const logistics = state.logistics;
  if (!logistics) return false;
  const job = creep.memory.logisticsJob;
  if (job === "mine-east" || job === "mine-west") return (runMiner(creep, state, logistics, job), true);
  if (job === "upgrade-east" || job === "upgrade-west") {
    if (!logistics.controllerBox || !state.room.controller) return false;
    return (runUpgrader(creep, logistics, job, logistics.controllerBox, state.room.controller), true);
  }
  if (job === "mine-carrier" || job === "mine-relief-carrier") return (runMineCarrier(creep, state, logistics), true);
  if (job === "hub-carrier") return (runHubCarrier(creep, state, logistics), true);
  if (job === "controller-carrier") return (runControllerCarrier(creep, state, logistics), true);
  if (job === "supplier" || job === "builder-carrier") return (runBuilderSupplier(creep, state, logistics), true);
  if (job === "tower-carrier") return (runTowerCarrier(creep, state, logistics), true);
  if (creep.memory.role === CreepRole.BUILDER && (logistics.hub || logistics.storage)) return (runStationaryBuilder(creep, state, logistics), true);
  return false;
}

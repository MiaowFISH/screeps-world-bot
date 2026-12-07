import { BUILDER_WORK_RANGE } from "../room/builderStations.js";
import { sameTile, type MineJob } from "../room/logisticsLayout.js";
import { harvestAtSpot } from "../room/mining.js";
import type { RoomState } from "../room/roomState.js";
import type { WestEconomy } from "../room/westEconomy.js";
import { WEST_CONTROLLER_DOCK, WEST_MINE_JOBS, WEST_MINES, WEST_ROAD_KEYS, WEST_ROOM, WEST_UPGRADE_STANDS } from "../room/westLayout.js";
import { westMineRoadKeys, westWorkerProject } from "../room/westMining.js";
import { CreepRole } from "../types.js";
import { moveCreepTo, parkCreepOffRoad } from "../utils/path.js";
import { findEnergyTarget, isWorking, pickupLooseEnergy } from "./energy.js";

type EnergyDepot = StructureContainer | StructureStorage;
const HUB_RESERVE = 400;
const HUB_SURPLUS = 1000;
const CONTROLLER_REFILL_THRESHOLD = 1600;

function moveToTile(creep: Creep, tile: { x: number; y: number }): boolean {
  if (sameTile(creep.pos, tile)) return true;
  moveCreepTo(creep, new RoomPosition(tile.x, tile.y, WEST_ROOM));
  return false;
}

function withdraw(creep: Creep, depot: EnergyDepot, reserve = 0): void {
  const amount = Math.min(depot.store[RESOURCE_ENERGY] - reserve, creep.store.getFreeCapacity(RESOURCE_ENERGY));
  if (amount <= 0) return;
  if (creep.withdraw(depot, RESOURCE_ENERGY, amount) === ERR_NOT_IN_RANGE) moveCreepTo(creep, depot, { range: 1 });
}

function supply(creep: Creep, target: StructureSpawn | StructureExtension | StructureTower | EnergyDepot): boolean {
  const result = creep.transfer(target, RESOURCE_ENERGY);
  if (result === ERR_NOT_IN_RANGE) moveCreepTo(creep, target, { range: 1 });
  return result === OK;
}

function gather(creep: Creep, state: RoomState): void {
  if (pickupLooseEnergy(creep, state)) return;
  const source = creep.pos.findClosestByRange(state.sources.filter(({ energy }) => energy > 0));
  if (source) harvestAtSpot(creep, source, state);
}

/** 自然退役：交还余货到中央仓或控制器箱，清空后离开道路待命等待到期。 */
function retireWestCreep(creep: Creep, economy: WestEconomy | undefined): void {
  if (creep.store[RESOURCE_ENERGY] > 0) {
    if (economy?.hub && economy.hub.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
      supply(creep, economy.hub);
      return;
    }
    if (economy?.controllerBox && economy.controllerBox.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
      supply(creep, economy.controllerBox);
      return;
    }
  }
  parkCreepOffRoad(creep, WEST_ROAD_KEYS);
}

function pickWestBootstrapSite(state: RoomState, job: MineJob): ConstructionSite | undefined {
  const project = westWorkerProject(job, westMineRoadKeys(state), !!state.west?.mines[job]?.box);
  return project && state.constructionSites.find(({ pos, structureType }) => sameTile(pos, project) && structureType === project.type);
}

export function runWestBootstrapWorker(creep: Creep, state: RoomState): void {
  const job = creep.memory.logisticsMine;
  const mine = job && state.west?.mines[job];
  if (!mine) return;

  const { source, box } = mine;
  const atSource = creep.pos.isNearTo(source);
  const energy = creep.store[RESOURCE_ENERGY];
  const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
  if (creep.memory.sourceId !== source.id) {
    if (!atSource) {
      if (energy > 0) creep.drop(RESOURCE_ENERGY);
      else harvestAtSpot(creep, source, state);
      return;
    }
    creep.memory.sourceId = source.id;
  }

  const site = pickWestBootstrapSite(state, job);
  const working = isWorking(creep.memory.building === true, energy, free);
  creep.memory.building = working;
  if (working) {
    if (site && creep.build(site) === ERR_NOT_IN_RANGE) moveCreepTo(creep, site, { range: BUILDER_WORK_RANGE });
    if (!site && box) supply(creep, box);
    return;
  }

  if (site && box && box.store[RESOURCE_ENERGY] >= free) withdraw(creep, box);
  else if (source.energy > 0) harvestAtSpot(creep, source, state);
}

function productionTarget(creep: Creep, state: RoomState) {
  return findEnergyTarget(
    creep,
    state,
    undefined,
    (target) =>
      target.structureType === STRUCTURE_SPAWN ||
      target.structureType === STRUCTURE_EXTENSION ||
      (target.structureType === STRUCTURE_TOWER && target.store[RESOURCE_ENERGY] < 350),
  );
}

function runBootstrapHarvester(creep: Creep, state: RoomState, economy: WestEconomy): void {
  const supplyReady = economy.hubCarriers.length > 0 && !!economy.hub && (economy.hub.store[RESOURCE_ENERGY] > 0 || economy.mineCarriers.length > 0);
  if (supplyReady) {
    retireWestCreep(creep, economy);
    return;
  }
  const working = isWorking(creep.memory.working === true, creep.store[RESOURCE_ENERGY], creep.store.getFreeCapacity(RESOURCE_ENERGY));
  creep.memory.working = working;
  if (!working) {
    gather(creep, state);
    return;
  }
  const target = productionTarget(creep, state);
  if (target) supply(creep, target);
  else if (economy.hub && economy.hub.store.getFreeCapacity(RESOURCE_ENERGY) > 0) supply(creep, economy.hub);
  else parkCreepOffRoad(creep, WEST_ROAD_KEYS);
}

function runWestMiner(creep: Creep, economy: WestEconomy): void {
  const job = creep.memory.logisticsMine;
  if (!job) return;
  const mine = economy.mines[job];
  const box = mine?.box;
  if (!mine || !box) return;
  const plan = WEST_MINES[job];
  const energy = creep.store[RESOURCE_ENERGY];
  if (!moveToTile(creep, plan.box)) return;
  if (energy > 0 && box.hitsMax - box.hits >= 5000) {
    creep.repair(box);
    return;
  }
  if (energy > 0 && box.store.getFreeCapacity(RESOURCE_ENERGY) > 0) creep.transfer(box, RESOURCE_ENERGY);
  if (mine.source.energy > 0 && box.store.getFreeCapacity(RESOURCE_ENERGY) > 0) creep.harvest(mine.source);
}

export function pickWestMineForCarrier(creep: Creep, economy: WestEconomy): MineJob | undefined {
  const locked = creep.memory.logisticsMine;
  if (locked && (economy.mines[locked]?.box?.store[RESOURCE_ENERGY] ?? 0) > 0) return locked;
  const capacity = creep.store.getCapacity(RESOURCE_ENERGY);
  const hubLow = !economy.hub || economy.hub.store[RESOURCE_ENERGY] < HUB_RESERVE;
  const minimum = hubLow ? Math.min(100, capacity) : Math.min(200, capacity);
  let chosen: MineJob | undefined;
  let bestStock = 0;
  for (const job of WEST_MINE_JOBS) {
    const stock = economy.mines[job]?.box?.store[RESOURCE_ENERGY] ?? 0;
    if (stock >= minimum && stock > bestStock) {
      bestStock = stock;
      chosen = job;
    }
  }
  return chosen;
}

/** 唯一矿区 Carrier：往返东西两矿箱，专职把资源送回中央仓库 (25, 19)。 */
export function runWestMineCarrier(creep: Creep, economy: WestEconomy): void {
  if (economy.mineCarriers[0] && economy.mineCarriers[0] !== creep) {
    retireWestCreep(creep, economy);
    return;
  }
  const hub = economy.hub;
  if (!hub) {
    parkCreepOffRoad(creep, WEST_ROAD_KEYS);
    return;
  }
  if (creep.store[RESOURCE_ENERGY] > 0) {
    if (hub.store.getFreeCapacity(RESOURCE_ENERGY) <= 0) {
      parkCreepOffRoad(creep, WEST_ROAD_KEYS);
      return;
    }
    const mine = creep.memory.logisticsMine;
    if (mine) {
      if (moveToTile(creep, WEST_MINES[mine].unload) && supply(creep, hub)) {
        if (creep.store[RESOURCE_ENERGY] <= hub.store.getFreeCapacity(RESOURCE_ENERGY)) delete creep.memory.logisticsMine;
      }
    } else if (supply(creep, hub)) {
      delete creep.memory.logisticsMine;
    }
    return;
  }

  const job = pickWestMineForCarrier(creep, economy);
  if (!job) {
    delete creep.memory.logisticsMine;
    parkCreepOffRoad(creep, WEST_ROAD_KEYS);
    return;
  }
  const box = economy.mines[job]?.box;
  if (!box) {
    delete creep.memory.logisticsMine;
    parkCreepOffRoad(creep, WEST_ROAD_KEYS);
    return;
  }
  creep.memory.logisticsMine = job;
  if (!moveToTile(creep, WEST_MINES[job].load)) return;
  if (box.store[RESOURCE_ENERGY] <= 0) {
    delete creep.memory.logisticsMine;
    return;
  }
  withdraw(creep, box);
}

/** 中央仓库维护 Carrier：只从 (25, 19) 取能，填充 Spawn、EXT 与低能量 Tower。 */
function runHubCarrier(creep: Creep, state: RoomState, economy: WestEconomy): void {
  if (economy.hubCarriers[0] && economy.hubCarriers[0] !== creep) {
    retireWestCreep(creep, economy);
    return;
  }
  const hub = economy.hub;
  if (!hub) {
    parkCreepOffRoad(creep, WEST_ROAD_KEYS);
    return;
  }
  const storage = state.room.storage;
  const target = productionTarget(creep, state);
  if (creep.store[RESOURCE_ENERGY] > 0) {
    if (target) {
      if (supply(creep, target) && (target.structureType === STRUCTURE_SPAWN || target.structureType === STRUCTURE_EXTENSION)) {
        state.room.memory.westLocalSupply = true;
      }
    } else if (storage && hub.store[RESOURCE_ENERGY] >= HUB_RESERVE && storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
      supply(creep, storage);
    } else if (hub.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
      supply(creep, hub);
    } else {
      parkCreepOffRoad(creep, WEST_ROAD_KEYS);
    }
    return;
  }

  if (target && hub.store[RESOURCE_ENERGY] > 0) withdraw(creep, hub);
  else if (target && storage && storage.store[RESOURCE_ENERGY] > 0) withdraw(creep, storage);
  else if (storage && storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0 && hub.store[RESOURCE_ENERGY] > HUB_SURPLUS) {
    withdraw(creep, hub, HUB_SURPLUS);
  } else {
    parkCreepOffRoad(creep, WEST_ROAD_KEYS);
  }
}

/** 固定 5WORK Builder：站定工位不动，由专属 Carrier 补能；无任务时交还余货自然退役。 */
export function runWestBuilder(creep: Creep, economy: WestEconomy): void {
  const station = economy.builderStations.find((item) => item.builder === creep);
  if (!station) {
    delete creep.memory.builderStation;
    retireWestCreep(creep, economy);
    return;
  }
  if (!moveToTile(creep, station.pos)) return;
  const energy = creep.store[RESOURCE_ENERGY];
  if (energy > 0) creep.build(station.site);
  else creep.say("⏳");
  const burn = creep.getActiveBodyparts(WORK) * BUILD_POWER;
  if (station.hubAdjacent && economy.hub && energy <= burn && economy.hub.store[RESOURCE_ENERGY] > HUB_RESERVE) {
    withdraw(creep, economy.hub, HUB_RESERVE);
  }
}

/** Builder 专属 Carrier：从中央仓库 (25, 19) 取能，持续补给固定工位上的 Builder；无任务时自然退役。 */
export function runWestBuilderCarrier(creep: Creep, state: RoomState, economy: WestEconomy): void {
  if ((economy.builderCarriers[0] && economy.builderCarriers[0] !== creep) || economy.builderStations.length === 0 || !economy.hub) {
    retireWestCreep(creep, economy);
    return;
  }
  const { hub, builderStations } = economy;
  if (creep.store[RESOURCE_ENERGY] > 0) {
    const remoteStations = builderStations.filter((station) => !station.hubAdjacent || hub.store[RESOURCE_ENERGY] <= HUB_RESERVE);
    const pool = remoteStations.length > 0 ? remoteStations : builderStations;
    const sorted = [...pool].sort((left, right) => {
      const leftReady = Number(!sameTile(left.builder.pos, left.pos));
      const rightReady = Number(!sameTile(right.builder.pos, right.pos));
      const leftFree = left.builder.store.getFreeCapacity(RESOURCE_ENERGY);
      const rightFree = right.builder.store.getFreeCapacity(RESOURCE_ENERGY);
      return (
        Number(leftFree === 0) - Number(rightFree === 0) ||
        leftReady - rightReady ||
        left.builder.store[RESOURCE_ENERGY] - right.builder.store[RESOURCE_ENERGY] ||
        creep.pos.getRangeTo(left.pos.x, left.pos.y) - creep.pos.getRangeTo(right.pos.x, right.pos.y)
      );
    });
    const target = sorted[0];
    if (!target) {
      parkCreepOffRoad(creep, WEST_ROAD_KEYS);
      return;
    }
    const free = target.builder.store.getFreeCapacity(RESOURCE_ENERGY);
    if (creep.pos.isNearTo(target.builder)) {
      if (free > 0) creep.transfer(target.builder, RESOURCE_ENERGY, Math.min(free, creep.store[RESOURCE_ENERGY]));
    } else {
      const goal = sameTile(target.builder.pos, target.pos) ? target.builder.pos : new RoomPosition(target.pos.x, target.pos.y, WEST_ROOM);
      moveCreepTo(creep, goal, { range: 1 });
    }
    return;
  }

  if (hub.store[RESOURCE_ENERGY] > HUB_RESERVE) withdraw(creep, hub, HUB_RESERVE);
  else if (state.room.storage && state.room.storage.store[RESOURCE_ENERGY] > HUB_SURPLUS) withdraw(creep, state.room.storage, HUB_SURPLUS);
  else parkCreepOffRoad(creep, WEST_ROAD_KEYS);
}

/** 控制器箱专属 Carrier：从中央仓库 (25, 19) 取能，维持 (17, 34) 控制器箱库存。 */
export function runControllerCarrier(creep: Creep, state: RoomState, economy: WestEconomy): void {
  if (economy.controllerCarriers[0] && economy.controllerCarriers[0] !== creep) {
    retireWestCreep(creep, economy);
    return;
  }
  const { hub, controllerBox } = economy;
  if (!hub || !controllerBox) {
    parkCreepOffRoad(creep, WEST_ROAD_KEYS);
    return;
  }
  if (creep.store[RESOURCE_ENERGY] > 0) {
    if (controllerBox.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
      if (moveToTile(creep, WEST_CONTROLLER_DOCK)) supply(creep, controllerBox);
    } else {
      parkCreepOffRoad(creep, WEST_ROAD_KEYS);
    }
    return;
  }

  if (controllerBox.store[RESOURCE_ENERGY] < CONTROLLER_REFILL_THRESHOLD && hub.store[RESOURCE_ENERGY] > HUB_RESERVE) {
    withdraw(creep, hub, HUB_RESERVE);
  } else if (
    controllerBox.store[RESOURCE_ENERGY] < CONTROLLER_REFILL_THRESHOLD &&
    state.room.storage &&
    state.room.storage.store[RESOURCE_ENERGY] > HUB_SURPLUS
  ) {
    withdraw(creep, state.room.storage, HUB_SURPLUS);
  } else {
    parkCreepOffRoad(creep, WEST_ROAD_KEYS);
  }
}

/** 固定 5WORK Upgrader：站在控制器箱旁两个固定工位升级；多余旧单位自然退役。 */
export function runWestUpgrader(creep: Creep, state: RoomState, economy: WestEconomy): void {
  const controller = state.room.controller;
  if (!controller) return;
  const box = economy.controllerBox;
  if (box) {
    const stand = WEST_UPGRADE_STANDS[economy.upgraders.indexOf(creep)];
    if (!stand) {
      if (creep.store[RESOURCE_ENERGY] > 0 && creep.pos.inRangeTo(controller, 3)) creep.upgradeController(controller);
      else retireWestCreep(creep, economy);
      return;
    }
    if (!moveToTile(creep, stand)) return;
    if (creep.store[RESOURCE_ENERGY] <= creep.getActiveBodyparts(WORK) && box.store[RESOURCE_ENERGY] > 0) withdraw(creep, box);
    if (creep.store[RESOURCE_ENERGY] > 0) creep.upgradeController(controller);
    return;
  }

  const working = isWorking(creep.memory.working === true, creep.store[RESOURCE_ENERGY], creep.store.getFreeCapacity(RESOURCE_ENERGY));
  creep.memory.working = working;
  if (!working) {
    if (economy.hub && economy.hub.store[RESOURCE_ENERGY] > HUB_RESERVE) withdraw(creep, economy.hub, HUB_RESERVE);
    else gather(creep, state);
    return;
  }
  if (creep.store[RESOURCE_ENERGY] > 0 && creep.upgradeController(controller) === ERR_NOT_IN_RANGE) moveCreepTo(creep, controller, { range: 3 });
}

/** Keeper 已全面退役：交还余货并离开道路待命，等待自然到期。 */
export function runControllerKeeper(creep: Creep, state: RoomState): void {
  retireWestCreep(creep, state.west);
}

export function runWestWorker(creep: Creep, state: RoomState): boolean {
  const economy = state.west;
  if (!economy) return false;
  const job = creep.memory.westJob;
  if (job === "controller-keeper" || creep.memory.role === CreepRole.KEEPER) runControllerKeeper(creep, state);
  else if (job === "miner") runWestMiner(creep, economy);
  else if (job === "mine-carrier") runWestMineCarrier(creep, economy);
  else if (job === "bootstrap-harvester") runBootstrapHarvester(creep, state, economy);
  else if (job === "hub-carrier") runHubCarrier(creep, state, economy);
  else if (job === "builder-carrier") runWestBuilderCarrier(creep, state, economy);
  else if (job === "controller-carrier") runControllerCarrier(creep, state, economy);
  else if (creep.memory.role === CreepRole.BUILDER) runWestBuilder(creep, economy);
  else if (creep.memory.role === CreepRole.UPGRADER) runWestUpgrader(creep, state, economy);
  else return false;
  return true;
}

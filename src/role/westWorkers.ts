import { pickBuildTargetId } from "../room/build.js";
import { BUILDER_WORK_RANGE } from "../room/builderStations.js";
import { needsControllerMaintenance, shouldKeepUpgrading } from "../room/controllerMaintenance.js";
import { sameTile, type MineJob } from "../room/logisticsLayout.js";
import { harvestAtSpot } from "../room/mining.js";
import type { RoomState } from "../room/roomState.js";
import type { WestEconomy } from "../room/westEconomy.js";
import {
  WEST_CONTROLLER_DOCK,
  WEST_HUB,
  WEST_KEEPER_HARVEST,
  WEST_KEEPER_UPGRADE,
  WEST_MINES,
  WEST_ROAD_KEYS,
  WEST_ROOM,
  WEST_UPGRADE_STANDS,
  westTileKey,
} from "../room/westLayout.js";
import { westMineRoadKeys, westWorkerProject } from "../room/westMining.js";
import { WEST_SUPPORT_ROAD_KEYS } from "../room/westRoads.js";
import { CreepRole } from "../types.js";
import { moveCreepTo, parkCreepOffRoad } from "../utils/path.js";
import { findEnergyTarget, isWorking, pickupLooseEnergy } from "./energy.js";

type EnergyDepot = StructureContainer | StructureStorage;
const HUB_RESERVE = 400;
const HUB_SURPLUS = 1000;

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

function pickWestBuildSite(state: RoomState, accept?: (site: ConstructionSite) => boolean): ConstructionSite | undefined {
  const sites = state.constructionSites.filter(
    (site) =>
      site.my &&
      !(state.room.memory.westEntrance && site.structureType === STRUCTURE_ROAD && WEST_SUPPORT_ROAD_KEYS.has(westTileKey(site.pos))) &&
      (accept?.(site) ?? true),
  );
  const siteId = pickBuildTargetId(sites, { sources: state.sources, spawns: state.spawns });
  return sites.find(({ id }) => id === siteId);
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

function runWestBuilder(creep: Creep, state: RoomState): void {
  const site = pickWestBuildSite(state);
  const road = creep.pos.findClosestByRange((state.roads ?? []).filter(({ hits, hitsMax }) => hitsMax - hits >= 1000));
  const target = site ?? road;
  const energy = creep.store[RESOURCE_ENERGY];
  if (!target) {
    parkCreepOffRoad(creep, WEST_ROAD_KEYS);
    return;
  }
  const working = isWorking(creep.memory.building === true, energy, creep.store.getFreeCapacity(RESOURCE_ENERGY));
  creep.memory.building = working;
  if (working || (energy > 0 && creep.pos.inRangeTo(target, 3))) {
    if (!creep.pos.inRangeTo(target, 3)) moveCreepTo(creep, target, { range: 3 });
    else if (energy > 0) {
      if (site) creep.build(site);
      else if (road) creep.repair(road);
    }
    return;
  }

  const mineBoxes = Object.values(state.west?.mines ?? {}).flatMap(({ box }) => (box ? [box] : []));
  const depots = state.west?.hub ? [state.west.hub, ...mineBoxes] : mineBoxes;
  const depot = creep.pos.findClosestByRange(depots.filter((box) => box.store[RESOURCE_ENERGY] >= creep.store.getCapacity(RESOURCE_ENERGY)));
  if (depot) withdraw(creep, depot);
  else if (state.room.storage && state.room.storage.store[RESOURCE_ENERGY] >= HUB_SURPLUS) withdraw(creep, state.room.storage);
  else gather(creep, state);
}

function runBootstrapHarvester(creep: Creep, state: RoomState, hub: StructureContainer | undefined): void {
  const working = isWorking(creep.memory.working === true, creep.store[RESOURCE_ENERGY], creep.store.getFreeCapacity(RESOURCE_ENERGY));
  creep.memory.working = working;
  if (!working) {
    gather(creep, state);
    return;
  }
  const target = productionTarget(creep, state);
  if (target) supply(creep, target);
  else if (hub && hub.store.getFreeCapacity(RESOURCE_ENERGY) > 0) supply(creep, hub);
  else runWestBuilder(creep, state);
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

function runMineWorker(creep: Creep, state: RoomState, economy: WestEconomy): void {
  const job = creep.memory.logisticsMine;
  if (!job) return;
  const mine = economy.mines[job];
  const box = mine?.box;
  if (!mine || !box) return;
  const plan = WEST_MINES[job];
  const energy = creep.store[RESOURCE_ENERGY];
  if (creep.memory.westJob === "miner") {
    if (!moveToTile(creep, plan.box)) return;
    if (energy > 0 && box.hitsMax - box.hits >= 5000) creep.repair(box);
    else {
      if (energy > 0 && box.store.getFreeCapacity(RESOURCE_ENERGY) > 0) creep.transfer(box, RESOURCE_ENERGY);
      if (mine.source.energy > 0 && creep.store.getFreeCapacity(RESOURCE_ENERGY) > 0 && box.store.getFreeCapacity(RESOURCE_ENERGY) > 0)
        creep.harvest(mine.source);
    }
  } else if (energy > 0) {
    const target = productionTarget(creep, state);
    if (target && supply(creep, target)) {
      state.room.memory.westLocalSupply = true;
    } else if (economy.hub && economy.hub.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
      if (moveToTile(creep, plan.unload)) supply(creep, economy.hub);
    } else parkCreepOffRoad(creep, WEST_ROAD_KEYS);
  } else if (box.store[RESOURCE_ENERGY] >= Math.min(100, creep.store.getCapacity(RESOURCE_ENERGY))) {
    if (moveToTile(creep, plan.load)) withdraw(creep, box);
  } else parkCreepOffRoad(creep, WEST_ROAD_KEYS);
}

function runHubCarrier(creep: Creep, state: RoomState, hub: StructureContainer): void {
  const storage = state.room.storage;
  const target = productionTarget(creep, state);
  if (creep.store[RESOURCE_ENERGY] > 0) {
    if (target) {
      if (supply(creep, target) && (target.structureType === STRUCTURE_SPAWN || target.structureType === STRUCTURE_EXTENSION)) {
        state.room.memory.westLocalSupply = true;
      }
    } else if (storage && hub.store[RESOURCE_ENERGY] >= HUB_RESERVE && storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0) supply(creep, storage);
    else if (hub.store.getFreeCapacity(RESOURCE_ENERGY) > 0) supply(creep, hub);
  } else if (target && hub.store[RESOURCE_ENERGY] > 0) {
    if (moveToTile(creep, WEST_HUB)) withdraw(creep, hub);
  } else if (target && storage && storage.store[RESOURCE_ENERGY] > 0) withdraw(creep, storage);
  else if (storage && storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0 && hub.store[RESOURCE_ENERGY] > HUB_SURPLUS) {
    if (moveToTile(creep, WEST_HUB)) withdraw(creep, hub, HUB_SURPLUS);
  } else parkCreepOffRoad(creep, WEST_ROAD_KEYS);
}

function runControllerCarrier(creep: Creep, state: RoomState, economy: WestEconomy): void {
  const { hub, controllerBox } = economy;
  if (!hub || !controllerBox) return;
  if (creep.store[RESOURCE_ENERGY] > 0) {
    if (controllerBox.store.getFreeCapacity(RESOURCE_ENERGY) > 0 && moveToTile(creep, WEST_CONTROLLER_DOCK)) supply(creep, controllerBox);
    else if (controllerBox.store.getFreeCapacity(RESOURCE_ENERGY) === 0) parkCreepOffRoad(creep, WEST_ROAD_KEYS);
  } else if (controllerBox.store[RESOURCE_ENERGY] < 1200 && hub.store[RESOURCE_ENERGY] > HUB_RESERVE) withdraw(creep, hub, HUB_RESERVE);
  else if (controllerBox.store[RESOURCE_ENERGY] < 1200 && state.room.storage && state.room.storage.store[RESOURCE_ENERGY] > HUB_SURPLUS)
    withdraw(creep, state.room.storage, HUB_SURPLUS);
  else parkCreepOffRoad(creep, WEST_ROAD_KEYS);
}

function runWestUpgrader(creep: Creep, state: RoomState, economy: WestEconomy): void {
  const controller = state.room.controller;
  if (!controller) return;
  const box = economy.controllerBox;
  if (box) {
    const stand = WEST_UPGRADE_STANDS[economy.upgraders.indexOf(creep)];
    if (!stand || !moveToTile(creep, stand)) return;
    if (creep.store[RESOURCE_ENERGY] <= creep.getActiveBodyparts(WORK)) withdraw(creep, box);
  } else {
    const working = isWorking(creep.memory.working === true, creep.store[RESOURCE_ENERGY], creep.store.getFreeCapacity(RESOURCE_ENERGY));
    creep.memory.working = working;
    if (!working) {
      if (economy.hub && economy.hub.store[RESOURCE_ENERGY] > HUB_RESERVE) withdraw(creep, economy.hub, HUB_RESERVE);
      else gather(creep, state);
      return;
    }
  }
  if (creep.store[RESOURCE_ENERGY] > 0 && creep.upgradeController(controller) === ERR_NOT_IN_RANGE) moveCreepTo(creep, controller, { range: 3 });
}

function hasWestUpgrader(state: RoomState): boolean {
  return (
    (state.west?.upgraders.length ?? 0) > 0 ||
    state.creeps.some(({ spawning, memory }) => !spawning && memory.role === CreepRole.UPGRADER) ||
    state.spawningMemories.some(({ role }) => role === CreepRole.UPGRADER)
  );
}

/**
 * 临时保级：低于半窗口才去东矿采能，采满后到控制器的专用 range 3 站位升级。
 * 计时器补满就停手；一旦房里有 upgrader，keeper 不再抢升级，等自然死亡后由 upgrader 接棒。
 */
export function runControllerKeeper(creep: Creep, state: RoomState): void {
  const controller = state.room.controller;
  if (!controller?.my) return;
  const source = state.sources.find(({ pos }) => sameTile(pos, WEST_MINES["mine-east"].source));
  if (!source) return;

  if (hasWestUpgrader(state)) {
    moveToTile(creep, WEST_KEEPER_HARVEST);
    return;
  }

  const downgradeCap = CONTROLLER_DOWNGRADE[controller.level] ?? 0;
  const urgent = needsControllerMaintenance(controller.ticksToDowngrade, downgradeCap);
  if (creep.store[RESOURCE_ENERGY] === 0) {
    if (!moveToTile(creep, WEST_KEEPER_HARVEST)) return;
    if (urgent && source.energy > 0) creep.harvest(source);
    return;
  }

  if (!shouldKeepUpgrading(controller.ticksToDowngrade, downgradeCap)) {
    moveToTile(creep, WEST_KEEPER_UPGRADE);
    return;
  }
  if (!moveToTile(creep, WEST_KEEPER_UPGRADE)) return;
  creep.upgradeController(controller);
}

export function runWestWorker(creep: Creep, state: RoomState): boolean {
  const economy = state.west;
  if (!economy) return false;
  const job = creep.memory.westJob;
  if (job === "controller-keeper") runControllerKeeper(creep, state);
  else if (job === "miner" || job === "mine-carrier") runMineWorker(creep, state, economy);
  else if (job === "bootstrap-harvester") runBootstrapHarvester(creep, state, economy.hub);
  else if (job === "hub-carrier" && economy.hub) runHubCarrier(creep, state, economy.hub);
  else if (job === "controller-carrier") runControllerCarrier(creep, state, economy);
  else if (creep.memory.role === CreepRole.BUILDER) runWestBuilder(creep, state);
  else if (creep.memory.role === CreepRole.UPGRADER) runWestUpgrader(creep, state, economy);
  else return false;
  return true;
}

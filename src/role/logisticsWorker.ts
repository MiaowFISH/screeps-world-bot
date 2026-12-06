import { blueprintRoadKeys } from "../room/blueprints.js";
import { pickBuildTargetId } from "../room/build.js";
import { SPAWN_ENERGY_RESERVE } from "../room/energy.js";
import { BUILDER_WORK_RANGE, refillAmount, withdrawFromHub, type LogisticsState } from "../room/logistics.js";
import type { MineJob, UpgradeJob } from "../room/logisticsLayout.js";
import { harvestAtSpot } from "../room/mining.js";
import { RCL4_ROAD_KEYS } from "../room/rcl4Layout.js";
import type { RoomState } from "../room/roomState.js";
import { CreepRole } from "../types.js";
import { moveCreepTo, parkCreepOffRoad } from "../utils/path.js";
import { runBuilderCarrier } from "./builderCarrier.js";
import { moveToTile, runControllerCarrier, runMineCarrier } from "./carrier.js";
import { builderDepotStock, runCarrierSupport, unloadMinerals, withdrawBuilderEnergy } from "./carrierSupport.js";
import { isWorking } from "./energy.js";
import { runExpansionBuilder } from "./expansionBuilder.js";
import { runExpansionCarrier } from "./expansionCarrier.js";
import { recycleRecoveryWorker, retireCarrier, runRecoveryCarrier } from "./recovery.js";
import { runTowerCarrier } from "./towerCarrier.js";

function runUpgrader(creep: Creep, logistics: LogisticsState, job: UpgradeJob, box: StructureContainer, controller: StructureController): void {
  const stand = logistics.layout.upgrades[job];
  if (logistics.workers.get(job)?.[0] !== creep) {
    moveToTile(creep, { x: stand.x, y: stand.y - 1 });
    return;
  }
  if (!moveToTile(creep, stand)) return;
  const energy = creep.store[RESOURCE_ENERGY];
  if (logistics.migrating && (job !== logistics.maintenanceUpgrader || !logistics.keepController)) return;
  if (energy <= creep.getActiveBodyparts(WORK) * 2) {
    const amount = refillAmount(box.store[RESOURCE_ENERGY], logistics.controllerWithdrawn, creep.store.getFreeCapacity(RESOURCE_ENERGY));
    if (amount > 0 && creep.withdraw(box, RESOURCE_ENERGY, amount) === OK) logistics.controllerWithdrawn += amount;
  }
  if (energy > 0) creep.upgradeController(controller);
}

function runMiner(creep: Creep, logistics: LogisticsState, job: MineJob): void {
  const mine = logistics.mines[job];
  if (!mine) return;
  if (logistics.workers.get(job)?.[0] !== creep) {
    moveToTile(creep, { x: mine.box.pos.x, y: mine.box.pos.y + 2 });
    return;
  }
  if (!moveToTile(creep, logistics.layout.mines[job].box)) return;
  const energy = creep.store[RESOURCE_ENERGY] ?? 0;
  const free = mine.box.store.getFreeCapacity(RESOURCE_ENERGY);
  if (energy > 0 && mine.box.hitsMax - mine.box.hits >= 5000) {
    creep.repair(mine.box);
    return;
  }
  if (energy > 0 && free > 0) creep.transfer(mine.box, RESOURCE_ENERGY, Math.min(energy, free));
  if (mine.source.energy > 0 && free >= creep.getActiveBodyparts(WORK) * HARVEST_POWER + energy) creep.harvest(mine.source);
}

function runBuilder(creep: Creep, state: RoomState, logistics: LogisticsState, hub: StructureContainer): void {
  const { controllerSite, layout, builderRepair } = logistics;
  const energy = creep.store[RESOURCE_ENERGY];
  if (controllerSite) {
    if (moveToTile(creep, layout.assemblyStand) && energy > 0) creep.build(controllerSite);
    return;
  }

  const extensionSites = logistics.migrating ? logistics.builderSites.filter(({ structureType }) => structureType === STRUCTURE_EXTENSION) : [];
  const sites = extensionSites.length > 0 ? extensionSites : logistics.builderSites;
  const siteId = pickBuildTargetId(sites, { sources: state.sources, spawns: state.spawns });
  const site = sites.find(({ id }) => id === siteId);
  const target = site ?? builderRepair;
  if (!target) {
    parkCreepOffRoad(creep, blueprintRoadKeys(creep.room.name));
    return;
  }

  const stand = new RoomPosition(layout.builderStand.x, layout.builderStand.y, state.room.name);
  const nearStand = stand.inRangeTo(target, BUILDER_WORK_RANGE);
  if (energy === 0) creep.memory.filling = true;
  if (creep.store.getFreeCapacity(RESOURCE_ENERGY) === 0) creep.memory.filling = false;
  const workCost = creep.getActiveBodyparts(WORK) * (site ? BUILD_POWER : 1);

  if (nearStand || creep.memory.filling) {
    if (!moveToTile(creep, layout.builderStand)) return;
    if (creep.memory.filling || (nearStand && energy <= 2 * workCost)) {
      withdrawFromHub(creep, hub, logistics, 1, logistics.migrating ? 50 : undefined);
    }
    if (energy === 0 || (!nearStand && creep.memory.filling)) return;
  }
  if (!creep.pos.inRangeTo(target, BUILDER_WORK_RANGE)) {
    moveCreepTo(creep, target, { range: BUILDER_WORK_RANGE });
    return;
  }
  if (site) creep.build(site);
  else if (builderRepair) creep.repair(builderRepair);
}

function runStationaryBuilder(creep: Creep, state: RoomState, logistics: LogisticsState, active: boolean): void {
  const station = logistics.builderStations?.find(({ builder }) => builder === creep);
  if (!station) {
    if (!active && creep.store.getUsedCapacity() === 0) recycleRecoveryWorker(creep, state);
    else if (!active) runCarrierSupport(creep, state, logistics);
    else parkCreepOffRoad(creep, RCL4_ROAD_KEYS);
    return;
  }
  if (!moveToTile(creep, station.pos)) return;

  const energy = creep.store[RESOURCE_ENERGY];
  const workCost = creep.getActiveBodyparts(WORK) * (station.site ? BUILD_POWER : 1);
  if (active && energy <= workCost && creep.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
    const pile = logistics.recoveryDrop;
    const spawnReady = state.room.energyAvailable >= (state.spawnReserve ?? SPAWN_ENERGY_RESERVE);
    if (pile && spawnReady && creep.pos.isNearTo(pile)) creep.pickup(pile);
    else {
      const depot = station.depots.find((candidate) => builderDepotStock(candidate, logistics) > 0);
      if (depot) withdrawBuilderEnergy(creep, depot, logistics);
    }
  }
  if (energy === 0) return;
  if (station.site) creep.build(station.site);
  else if (station.repair) creep.repair(station.repair);
}

export function runLogisticsWorker(creep: Creep, state: RoomState): boolean {
  const logistics = state.logistics;
  if (!logistics) return false;
  if (creep.memory.expansionBuilder === true) {
    if (runExpansionBuilder(creep, state)) return true;
    // 路线完成后转回普通 builder，交给下面的原有分支处理。
    delete creep.memory.expansionBuilder;
  }
  const project = logistics.mineConstruction;
  if (project?.harvester === creep && creep.pos.isNearTo(project.source) && state.room.energyAvailable >= (state.spawnReserve ?? SPAWN_ENERGY_RESERVE)) {
    const building = isWorking(creep.memory.building === true, creep.store[RESOURCE_ENERGY], creep.store.getFreeCapacity());
    creep.memory.building = building;
    creep.memory.working = false;
    if (building) creep.build(project.site);
    else harvestAtSpot(creep, project.source, state);
    return true;
  }
  const job = creep.memory.logisticsJob;
  if (job === "recovery-carrier") {
    runRecoveryCarrier(creep, state, logistics);
    return true;
  }
  if (job === "expansion-carrier") {
    runExpansionCarrier(creep, state, logistics);
    return true;
  }
  if (job === "tower-carrier") {
    runTowerCarrier(creep, state, logistics);
    return true;
  }
  if (job === "builder-carrier" || (job === "controller-carrier" && logistics.migrating)) {
    delete creep.memory.controllerLoading;
    delete creep.memory.controllerDeliveryAt;
    const feeder = logistics.workers.get("builder-carrier")?.[0] ?? logistics.workers.get("controller-carrier")?.[0];
    if (!logistics.migrating) retireCarrier(creep, state, logistics);
    else if (feeder === creep) {
      if (job !== "controller-carrier" || !unloadMinerals(creep, state, logistics)) runBuilderCarrier(creep, logistics);
    } else parkCreepOffRoad(creep, RCL4_ROAD_KEYS);
    return true;
  }
  if (job === "controller-carrier" || job === "mine-carrier") {
    if (logistics.workers.get(job)?.[0] !== creep) {
      if (job === "controller-carrier") moveToTile(creep, logistics.layout.carrierWait);
    } else if (job === "controller-carrier") runControllerCarrier(creep, state, logistics);
    else runMineCarrier(creep, state, logistics);
    return true;
  }
  if (job === "mine-east" || job === "mine-west") {
    runMiner(creep, logistics, job);
    return true;
  }
  const controller = state.room.controller;
  if ((job === "upgrade-east" || job === "upgrade-west") && logistics.controllerBox && controller) {
    runUpgrader(creep, logistics, job, logistics.controllerBox, controller);
    return true;
  }
  if (creep.memory.role === CreepRole.UPGRADER && logistics.migrating && !logistics.keepController) return true;
  if (creep.memory.role === CreepRole.BUILDER && (logistics.hub || logistics.rcl4Action)) {
    const primary = logistics.builders[0] === creep;
    if (logistics.builderStations) {
      const active = logistics.builders.indexOf(creep) < (logistics.builderLimit ?? 1);
      runStationaryBuilder(creep, state, logistics, active);
    } else if (primary && logistics.hub) runBuilder(creep, state, logistics, logistics.hub);
    else moveToTile(creep, logistics.layout.builderWait);
    return true;
  }
  return false;
}

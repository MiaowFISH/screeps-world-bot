import { blueprintRoadKeys } from "../blueprints/index.js";
import { pickBuildTargetId } from "../room/build.js";
import { hasRefillSupply, shouldWaitForEnergy } from "../room/energy.js";
import { repairDamagedStructure } from "../room/maintenance.js";
import { chooseMiningSource, harvestAtSpot } from "../room/mining.js";
import { collectBlockingStructureKeys, collectCountedMemories, findBlockingStructures, type RoomState } from "../room/roomState.js";
import { pickStandSpot } from "../room/standing.js";
import { CreepRole } from "../types.js";
import { coordKey } from "../utils/coord.js";
import { collectBlockingConstructionSiteKeys, findBuiltRoadKeys, findStaticBlockerKeys, moveCreepTo } from "../utils/path.js";
import { isWorking, withdrawEnergy } from "./energy.js";

function collectStandingContext(creep: Creep, state: RoomState) {
  const blocked = collectBlockingStructureKeys(findBlockingStructures(state.room));
  for (const k of collectBlockingConstructionSiteKeys(state.constructionSites ?? [])) blocked.add(k);
  for (const k of findStaticBlockerKeys(state.room)) blocked.add(k);
  const occupied = new Set<string>();
  for (const other of state.creeps) if (other.id !== creep.id) occupied.add(coordKey(other.pos));
  for (const h of state.hostiles ?? []) occupied.add(coordKey(h.pos));
  return {
    blocked,
    roadKeys: findBuiltRoadKeys(state.room),
    plannedRoadKeys: blueprintRoadKeys(state.room.name),
    occupied,
    claimed: state.claimedStandKeys,
  };
}

function buildAtStand(creep: Creep, target: ConstructionSite, state: RoomState): void {
  const context = collectStandingContext(creep, state);
  const spot = pickStandSpot({
    target: target.pos,
    terrain: state.room.getTerrain(),
    ...context,
    creepPos: creep.pos,
    mode: "build",
    constructionSites: state.constructionSites,
  });
  const fallback = () => {
    if (creep.pos.getRangeTo(target) <= 1) creep.build(target);
    else moveCreepTo(creep, target, { range: 1, visualizePathStyle: { stroke: "#ffffff" } });
  };
  if (!spot) return fallback();

  const key = coordKey(spot);
  if (creep.pos.x === spot.x && creep.pos.y === spot.y) {
    state.claimedStandKeys?.add(key);
    if (creep.build(target) === ERR_NOT_IN_RANGE) moveCreepTo(creep, target, { range: 1, visualizePathStyle: { stroke: "#ffffff" } });
    return;
  }
  if (context.occupied.has(key) || context.claimed?.has(key)) return fallback();
  state.claimedStandKeys?.add(key);
  moveCreepTo(creep, new RoomPosition(spot.x, spot.y, creep.room.name), { range: 0, visualizePathStyle: { stroke: "#ffffff" } });
}

function buildRepairOrUpgrade(creep: Creep, state: RoomState): void {
  const targetId = pickBuildTargetId(state.constructionSites, { sources: state.sources, spawns: state.spawns });
  const target = targetId ? state.constructionSites.find((s) => s.id === targetId) : undefined;
  if (target) return buildAtStand(creep, target, state);
  if (repairDamagedStructure(creep, state)) return;
  if (creep.room.controller && creep.upgradeController(creep.room.controller) === ERR_NOT_IN_RANGE) {
    moveCreepTo(creep, creep.room.controller, { range: 1, visualizePathStyle: { stroke: "#ffffff" } });
  }
}

export const run = (creep: Creep, state: RoomState): void => {
  const building = isWorking(creep.memory.building === true, creep.store[RESOURCE_ENERGY], creep.store.getFreeCapacity());
  if (creep.memory.building && !building) creep.say("🔄 harvest");
  if (!creep.memory.building && building) creep.say("🚧 build");
  creep.memory.building = building;

  if (building) {
    delete creep.memory.miningSpot;
    delete creep.memory.energyWaitTicks;
    buildRepairOrUpgrade(creep, state);
    return;
  }

  if (withdrawEnergy(creep, state)) {
    delete creep.memory.miningSpot;
    delete creep.memory.energyWaitTicks;
    creep.memory.building = creep.store.getFreeCapacity(RESOURCE_ENERGY) === 0;
    return;
  }

  const harvesterCount = collectCountedMemories(state.creeps, state.spawningMemories).filter((m) => m.role === CreepRole.HARVESTER).length;
  const energy = creep.store[RESOURCE_ENERGY];
  const freeCapacity = creep.store.getFreeCapacity(RESOURCE_ENERGY);

  if (energy > 0) {
    delete creep.memory.miningSpot;
    if (hasRefillSupply({ harvesterCount, energyCapacityAvailable: state.room.energyCapacityAvailable, hasContainer: state.containers.length > 0 })) {
      creep.say("⏳");
      return;
    }
    delete creep.memory.energyWaitTicks;
    creep.memory.building = true;
    buildRepairOrUpgrade(creep, state);
    return;
  }

  const waitTicks = creep.memory.energyWaitTicks ?? 0;
  if (shouldWaitForEnergy({ harvesterCount, energyCapacityAvailable: state.room.energyCapacityAvailable, waitTicks, freeCapacity })) {
    creep.memory.energyWaitTicks = waitTicks + 1;
    const spawn = state.spawns?.[0];
    if (spawn) {
      const context = collectStandingContext(creep, state);
      const spot = pickStandSpot({
        target: spawn.pos,
        terrain: state.room.getTerrain(),
        ...context,
        creepPos: creep.pos,
        mode: "wait",
        constructionSites: state.constructionSites,
      });
      if (spot) {
        const key = coordKey(spot);
        if (creep.pos.x === spot.x && creep.pos.y === spot.y) state.claimedStandKeys?.add(key);
        else if (!context.occupied.has(key) && !context.claimed?.has(key)) {
          state.claimedStandKeys?.add(key);
          moveCreepTo(creep, new RoomPosition(spot.x, spot.y, creep.room.name), { range: 0, visualizePathStyle: { stroke: "#ffffff" } });
        }
      }
    }
    creep.say("⏳");
    return;
  }

  delete creep.memory.energyWaitTicks;
  const source = chooseMiningSource(creep, state);
  if (!source) return;
  if (source.energy === 0) {
    delete creep.memory.miningSpot;
    return;
  }
  harvestAtSpot(creep, source, state);
};

import type { RoomState } from "../room/roomState.js";
import type { WestExpansion } from "../room/westExpansion.js";
import { WEST_ROOM, WEST_STAGING } from "../room/westLayout.js";
import { moveCreepTo } from "../utils/path.js";
import { runWestEntranceBuilder } from "./westEntranceBuilder.js";
import { runWestEntranceCarrier } from "./westEntranceCarrier.js";
import { returnWestSupportHome, travelWestSupport } from "./westTravel.js";
import { runControllerKeeper, runWestBootstrapWorker, runWestWorker } from "./westWorkers.js";

export function runWestSupport(creep: Creep, home: RoomState, plan: WestExpansion | undefined): boolean {
  const role = creep.memory.westSupport;
  if (!role) return false;
  if (role === "controller-keeper") {
    if (!plan) {
      returnWestSupportHome(creep, home);
      return true;
    }
    if (creep.room.name !== WEST_ROOM) {
      travelWestSupport(creep, WEST_ROOM);
      return true;
    }
    const localKeeper =
      plan.state?.creeps.some(({ spawning, memory }) => !spawning && memory.westJob === "controller-keeper") ||
      plan.state?.spawningMemories.some(({ westJob }) => westJob === "controller-keeper");
    if (localKeeper) {
      returnWestSupportHome(creep, home);
      return true;
    }
    if (plan.state) runControllerKeeper(creep, plan.state);
    return true;
  }
  if (role === "miner" || role === "mine-carrier") {
    if (!plan?.state || !plan.miningReady) {
      returnWestSupportHome(creep, home);
      return true;
    }
    if (creep.room.name !== WEST_ROOM) {
      travelWestSupport(creep, WEST_ROOM);
      return true;
    }
    creep.memory.room = WEST_ROOM;
    creep.memory.westJob = role;
    delete creep.memory.westSupport;
    delete creep.memory.sourceId;
    delete creep.memory.miningSpot;
    runWestWorker(creep, plan.state);
    return true;
  }
  if (role === "entrance-builder") {
    runWestEntranceBuilder(creep, home, plan);
    return true;
  }
  if (role === "entrance-carrier") {
    runWestEntranceCarrier(creep, home, plan);
    return true;
  }

  if (role === "worker" && plan?.miningReady && plan.state) {
    if (creep.room.name !== WEST_ROOM) {
      travelWestSupport(creep, WEST_ROOM);
    } else {
      runWestBootstrapWorker(creep, plan.state);
    }
    return true;
  }
  if (role === "carrier" || !plan?.open || ((role === "scout" || role === "claimer") && plan.state)) {
    returnWestSupportHome(creep, home);
    return true;
  }
  if (creep.room.name !== WEST_ROOM) {
    if (role === "worker" && creep.store[RESOURCE_ENERGY] > 0) {
      const storage = home.room.storage;
      if (storage && creep.pos.isNearTo(storage) && storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0) creep.transfer(storage, RESOURCE_ENERGY);
      else creep.drop(RESOURCE_ENERGY);
    } else travelWestSupport(creep, WEST_ROOM);
    return true;
  }

  if (role === "worker" && plan.state) {
    runWestBootstrapWorker(creep, plan.state);
  } else if (role === "scout" || role === "worker") {
    moveCreepTo(creep, new RoomPosition(WEST_STAGING.x, WEST_STAGING.y, WEST_ROOM));
  } else if (role === "claimer") {
    const controller = creep.room.controller;
    if (controller && creep.claimController(controller) === ERR_NOT_IN_RANGE) moveCreepTo(creep, controller, { range: 1 });
  }
  return true;
}

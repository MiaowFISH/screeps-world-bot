import type { RoomState } from "../room/roomState.js";
import type { WestExpansion } from "../room/westExpansion.js";
import { WEST_HUB, WEST_ROOM, WEST_STAGING } from "../room/westLayout.js";
import { moveCreepTo } from "../utils/path.js";
import { runWestEntranceBuilder } from "./westEntranceBuilder.js";
import { runWestEntranceCarrier } from "./westEntranceCarrier.js";
import { returnWestSupportHome, settleWestLanding, travelWestSupport } from "./westTravel.js";
import { runWestBootstrapWorker, runWestWorker } from "./westWorkers.js";

const WEST_HANDOFF_ROLES = new Set(["miner", "mine-carrier", "west-builder", "west-upgrader"]);

export function runWestSupport(creep: Creep, home: RoomState, plan: WestExpansion | undefined): boolean {
  const role = creep.memory.westSupport;
  if (!role) return false;
  if (role === "controller-keeper") {
    returnWestSupportHome(creep, home);
    return true;
  }
  if (WEST_HANDOFF_ROLES.has(role)) {
    if (!plan?.state || !plan.miningReady) {
      returnWestSupportHome(creep, home);
      return true;
    }
    if (creep.room.name !== WEST_ROOM) {
      travelWestSupport(creep, WEST_ROOM);
      return true;
    }
    if (settleWestLanding(creep)) return true;
    creep.memory.room = WEST_ROOM;
    if (role === "miner" || role === "mine-carrier") creep.memory.westJob = role;
    else delete creep.memory.westJob;
    if (role === "mine-carrier") delete creep.memory.logisticsMine;
    delete creep.memory.westSupport;
    delete creep.memory.sourceId;
    delete creep.memory.miningSpot;
    delete creep.memory.builderStation;
    if (role === "miner") runWestWorker(creep, plan.state);
    else moveCreepTo(creep, new RoomPosition(WEST_HUB.x, WEST_HUB.y, WEST_ROOM), { range: 2 });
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

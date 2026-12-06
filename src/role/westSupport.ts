import { sameTile } from "../room/logisticsLayout.js";
import type { RoomState } from "../room/roomState.js";
import type { WestExpansion } from "../room/westExpansion.js";
import { WEST_GATE, WEST_HOME, WEST_HOME_GATE, WEST_ROOM, WEST_STAGING } from "../room/westLayout.js";
import { CreepRole } from "../types.js";
import { moveCreepTo } from "../utils/path.js";
import { runWestBootstrapWorker } from "./westWorkers.js";

function travel(creep: Creep, destination: string): void {
  const westbound = destination === WEST_ROOM;
  const gate = westbound ? WEST_HOME_GATE : WEST_GATE;
  const origin = westbound ? WEST_HOME : WEST_ROOM;
  const target = new RoomPosition(gate.x, gate.y, origin);
  if (creep.room.name === origin && sameTile(creep.pos, gate)) creep.move(westbound ? LEFT : RIGHT);
  else moveCreepTo(creep, target);
}

function returnHome(creep: Creep, home: RoomState): void {
  if (creep.room.name !== WEST_HOME) {
    travel(creep, WEST_HOME);
    return;
  }
  const storage = home.room.storage;
  if (storage && creep.store[RESOURCE_ENERGY] > 0 && storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
    if (creep.transfer(storage, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) moveCreepTo(creep, storage, { range: 1 });
    return;
  }
  const spawn = home.spawns[0];
  if (spawn && spawn.recycleCreep(creep) === ERR_NOT_IN_RANGE) moveCreepTo(creep, spawn, { range: 1 });
}

export function runWestSupport(creep: Creep, home: RoomState, plan: WestExpansion | undefined): boolean {
  const role = creep.memory.westSupport;
  if (!role) return false;

  if (role === "worker" && plan?.handedOff && creep.room.name === WEST_ROOM) {
    creep.memory.room = WEST_ROOM;
    creep.memory.role = CreepRole.BUILDER;
    delete creep.memory.westSupport;
    delete creep.memory.logisticsMine;
    delete creep.memory.sourceId;
    delete creep.memory.miningSpot;
    return true;
  }
  if (role === "carrier" || !plan?.open || ((role === "scout" || role === "claimer") && plan.state)) {
    returnHome(creep, home);
    return true;
  }
  if (creep.room.name !== WEST_ROOM) {
    if (role === "worker" && creep.store[RESOURCE_ENERGY] > 0) {
      const storage = home.room.storage;
      if (storage && creep.pos.isNearTo(storage) && storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0) creep.transfer(storage, RESOURCE_ENERGY);
      else creep.drop(RESOURCE_ENERGY);
    } else travel(creep, WEST_ROOM);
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

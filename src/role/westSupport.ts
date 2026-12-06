import { sameTile } from "../room/logisticsLayout.js";
import type { RoomState } from "../room/roomState.js";
import type { WestExpansion } from "../room/westExpansion.js";
import { WEST_GATE, WEST_HOME, WEST_HOME_GATE, WEST_ROAD_KEYS, WEST_ROOM, WEST_STAGING } from "../room/westLayout.js";
import { moveCreepTo } from "../utils/path.js";
import { runExpansionSupply } from "./expansionSupply.js";
import { runWestBuilder } from "./westWorkers.js";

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

function deliverToBuilder(creep: Creep, builders: readonly Creep[]): void {
  if (!runExpansionSupply(creep, builders, WEST_ROAD_KEYS) && builders.length === 0) {
    const staging = new RoomPosition(WEST_STAGING.x, WEST_STAGING.y, WEST_ROOM);
    moveCreepTo(creep, staging, { range: 1 });
  }
}

export function runWestSupport(creep: Creep, home: RoomState, plan: WestExpansion | undefined): boolean {
  const role = creep.memory.westSupport;
  if (!role) return false;

  if (role === "builder" && plan?.handedOff && creep.room.name === WEST_ROOM) {
    creep.memory.room = WEST_ROOM;
    delete creep.memory.westSupport;
    delete creep.memory.miningSpot;
    return true;
  }
  if (!plan?.open || ((role === "scout" || role === "claimer") && plan.state)) {
    returnHome(creep, home);
    return true;
  }
  if (role === "carrier" && creep.store[RESOURCE_ENERGY] === 0) {
    if (creep.room.name !== WEST_HOME) travel(creep, WEST_HOME);
    else {
      const storage = home.room.storage;
      if (storage && storage.store[RESOURCE_ENERGY] > 0 && creep.withdraw(storage, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        moveCreepTo(creep, storage, { range: 1 });
      }
    }
    return true;
  }
  if (creep.room.name !== WEST_ROOM) {
    travel(creep, WEST_ROOM);
    return true;
  }

  if (role === "scout") {
    moveCreepTo(creep, new RoomPosition(WEST_STAGING.x, WEST_STAGING.y, WEST_ROOM));
  } else if (role === "claimer") {
    const controller = creep.room.controller;
    if (controller && creep.claimController(controller) === ERR_NOT_IN_RANGE) moveCreepTo(creep, controller, { range: 1 });
  } else if (role === "builder" && plan.state) {
    const stockedCarrier = plan.workers.some(
      (unit) => unit.memory.westSupport === "carrier" && unit.pos.inRangeTo(creep, 3) && unit.store[RESOURCE_ENERGY] > 0,
    );
    runWestBuilder(creep, plan.state, stockedCarrier);
  } else if (role === "carrier") {
    deliverToBuilder(
      creep,
      plan.workers.filter((unit) => unit.memory.westSupport === "builder" && unit.room.name === WEST_ROOM),
    );
  }
  return true;
}

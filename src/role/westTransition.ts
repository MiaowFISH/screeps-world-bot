import { isRoomEnabled } from "../room/config.js";
import { RCL5_ROAD_KEYS } from "../room/rcl5Layout.js";
import type { RoomState } from "../room/roomState.js";
import { WEST_GATE, WEST_HOME, WEST_ROOM } from "../room/westLayout.js";
import { CreepRole } from "../types.js";
import { moveCreepTo, parkCreepOffRoad } from "../utils/path.js";

export function adoptWestSupport(creep: Creep): void {
  const { memory, room, pos } = creep;
  if (creep.spawning || room.name !== WEST_ROOM || !room.controller?.my || !isRoomEnabled(Memory, WEST_ROOM) || pos.x === 49) return;
  const support = memory.westSupport;
  if ((support === "miner" || support === "worker" || support === "builder") && memory.logisticsMine) {
    memory.role = CreepRole.HARVESTER;
    memory.westJob = "miner";
  } else if (support === "mine-carrier") {
    memory.westJob = "mine-carrier";
    delete memory.logisticsMine;
  } else if (support !== "west-builder" && support !== "west-upgrader") return;

  memory.room = WEST_ROOM;
  delete memory.westSupport;
  delete memory.sourceId;
  delete memory.miningSpot;
  delete memory.builderStation;
  delete memory.stuck;
}

export function retireWestSupport(creep: Creep, state: RoomState): boolean {
  if (!creep.memory.westSupport) return false;
  const { room, pos } = creep;
  if (room.name === WEST_ROOM) {
    if (pos.y === WEST_GATE.y && pos.x >= WEST_GATE.x) creep.move(RIGHT);
    else moveCreepTo(creep, new RoomPosition(WEST_GATE.x, WEST_GATE.y, WEST_ROOM));
    return true;
  }
  if (room.name !== WEST_HOME) {
    moveCreepTo(creep, new RoomPosition(25, 25, WEST_HOME));
    return true;
  }
  if (pos.x === 0) {
    creep.move(RIGHT);
    return true;
  }

  if (creep.store[RESOURCE_ENERGY] > 0) {
    const depot = [room.storage, state.logistics?.hub].find((target) => target && target.store.getFreeCapacity(RESOURCE_ENERGY) > 0);
    if (depot) {
      if (creep.transfer(depot, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) moveCreepTo(creep, depot, { range: 1 });
      return true;
    }
  }
  parkCreepOffRoad(creep, RCL5_ROAD_KEYS);
  return true;
}

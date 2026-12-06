import { expansionRoadKeys } from "../room/expansionRoad.js";
import { RCL4_ROAD_KEYS } from "../room/rcl4Layout.js";
import type { RoomState } from "../room/roomState.js";
import { westEntranceApproachIndex, westEntranceLaneIndex, westEntranceLaneStep } from "../room/westEntranceQueue.js";
import { westEntranceServiceTicks } from "../room/westEntranceSupply.js";
import type { WestExpansion } from "../room/westExpansion.js";
import { WEST_HOME, WEST_ROOM } from "../room/westLayout.js";
import { moveCreepTo, parkCreepOffRoad } from "../utils/path.js";
import { registerMovementStep } from "../utils/traffic.js";
import { returnWestSupportHome, settleWestLanding, travelWestSupport } from "./westTravel.js";

const HOME_WAIT_ROADS = new Set([...RCL4_ROAD_KEYS, ...expansionRoadKeys(WEST_HOME)]);

function waitOffRoad(creep: Creep, target: RoomObject | undefined): void {
  const roads = new Set(HOME_WAIT_ROADS);
  if (target) {
    for (let tileY = target.pos.y - 1; tileY <= target.pos.y + 1; tileY += 1) {
      for (let tileX = target.pos.x - 1; tileX <= target.pos.x + 1; tileX += 1) roads.add(`${tileX},${tileY}`);
    }
  }
  parkCreepOffRoad(creep, roads);
}

function moveAlongEntrance(creep: Creep, destination: number): void {
  const tile = westEntranceLaneStep(creep.pos, destination);
  if (!tile) return;
  const target = new RoomPosition(tile.x, tile.y, WEST_ROOM);
  if (!creep.pos.isNearTo(target)) {
    moveCreepTo(creep, target);
    return;
  }
  if (creep.move(creep.pos.getDirectionTo(target)) === OK) registerMovementStep(creep, target);
}

function withdrawHomeStorage(creep: Creep, home: RoomState): void {
  const storage = home.room.storage;
  if (!storage) return;
  if (!creep.pos.isNearTo(storage)) {
    moveCreepTo(creep, storage, { range: 1 });
    return;
  }
  const amount = Math.min(creep.store.getFreeCapacity(RESOURCE_ENERGY), storage.store[RESOURCE_ENERGY]);
  if (amount > 0) creep.withdraw(storage, RESOURCE_ENERGY, amount);
}

/** 入口专用 Carrier：母房 Storage → 入口 Builder，满载往返，不参与母房常规物流。 */
export function runWestEntranceCarrier(creep: Creep, home: RoomState, plan: WestExpansion | undefined): void {
  if (!plan?.entranceActive || !plan.state) {
    returnWestSupportHome(creep, home);
    return;
  }

  if (creep.store[RESOURCE_ENERGY] === 0) delete creep.memory.westEntranceDeparted;
  if (creep.room.name === WEST_HOME && settleWestLanding(creep)) return;

  const builder = plan.entranceBuilder;
  if (creep.room.name === WEST_HOME && !creep.memory.westEntranceDeparted) {
    if (creep.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
      withdrawHomeStorage(creep, home);
      return;
    }
    const supply = (home.room.memory.westEntranceSupply ??= {});
    if (builder?.room.name !== WEST_ROOM || Game.time < (supply.nextDeparture ?? 0)) {
      waitOffRoad(creep, home.room.storage);
      return;
    }
    creep.memory.westEntranceDeparted = true;
    supply.nextDeparture = Game.time + westEntranceServiceTicks(creep.store.getCapacity(RESOURCE_ENERGY), builder.getActiveBodyparts(WORK) * BUILD_POWER);
  }

  if (creep.store[RESOURCE_ENERGY] === 0) {
    if (creep.room.name === WEST_ROOM && westEntranceLaneIndex(creep.pos) !== 0) moveAlongEntrance(creep, 0);
    else travelWestSupport(creep, WEST_HOME);
    return;
  }

  if (creep.room.name !== WEST_ROOM) {
    if (creep.pos.x === 1 && creep.pos.y === 7 && plan.entranceQueue?.some(({ pos }) => pos.x === 48 && pos.y === 7)) return;
    travelWestSupport(creep, WEST_ROOM);
    return;
  }
  creep.memory.westEntranceDeparted = true;
  if (westEntranceLaneIndex(creep.pos) < 0) {
    moveAlongEntrance(creep, 1);
    return;
  }
  if (!builder || plan.entranceCarrier?.name !== creep.name) {
    const index = plan.entranceQueue?.findIndex(({ name }) => name === creep.name) ?? -1;
    const predecessor = index > 0 ? plan.entranceQueue?.[index - 1] : undefined;
    const predecessorIndex = predecessor ? westEntranceLaneIndex(predecessor.pos) : -1;
    if (predecessorIndex >= 0) moveAlongEntrance(creep, Math.max(1, predecessorIndex - 1));
    return;
  }
  if (!creep.pos.isNearTo(builder)) {
    moveAlongEntrance(creep, westEntranceApproachIndex(builder.pos));
    return;
  }
  const free = builder.store.getFreeCapacity(RESOURCE_ENERGY);
  if (free > 0) creep.transfer(builder, RESOURCE_ENERGY, Math.min(free, creep.store[RESOURCE_ENERGY]));
}

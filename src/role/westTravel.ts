import { expansionRoadKeys } from "../room/expansionRoad.js";
import { RCL4_ROAD_KEYS } from "../room/rcl4Layout.js";
import type { RoomState } from "../room/roomState.js";
import { WEST_GATE, WEST_HOME, WEST_HOME_GATE, WEST_ROOM } from "../room/westLayout.js";
import { moveCreepTo, parkCreepOffRoad } from "../utils/path.js";

const HOME_ROADS = new Set([...RCL4_ROAD_KEYS, ...expansionRoadKeys(WEST_HOME)]);

/** 在固定房门或出口格上应该迈出的方向；不在门口时返回 undefined。 */
export function westGateStep(roomName: string, position: { x: number; y: number }, destination: string): "left" | "right" | undefined {
  const westbound = destination === WEST_ROOM;
  const gate = westbound ? WEST_HOME_GATE : WEST_GATE;
  const origin = westbound ? WEST_HOME : WEST_ROOM;
  if (roomName !== origin || position.y !== gate.y) return undefined;
  if (position.x !== gate.x && position.x !== (westbound ? 0 : 49)) return undefined;
  return westbound ? "left" : "right";
}

/** 跨房落点若在目标房的出口格，返回向房内迈步的方向。 */
export function westLandingStep(roomName: string, position: { x: number; y: number }): "left" | "right" | undefined {
  if (roomName === WEST_ROOM && position.x === 49) return "left";
  if (roomName === WEST_HOME && position.x === 0) return "right";
  return undefined;
}

/** 先离开出口格再等待或建造；返回 true 表示本 tick 已处理。 */
export function settleWestLanding(creep: Creep): boolean {
  const step = westLandingStep(creep.room.name, creep.pos);
  if (!step) return false;
  creep.move(step === "left" ? LEFT : RIGHT);
  return true;
}

/** 只在两个固定房门之间切换，避免跨房 PathFinder 的不确定性。 */
export function travelWestSupport(creep: Creep, destination: string): void {
  const step = westGateStep(creep.room.name, creep.pos, destination);
  if (step) {
    creep.move(step === "left" ? LEFT : RIGHT);
    return;
  }
  const westbound = destination === WEST_ROOM;
  const gate = westbound ? WEST_HOME_GATE : WEST_GATE;
  const origin = westbound ? WEST_HOME : WEST_ROOM;
  const target = new RoomPosition(gate.x, gate.y, origin);
  moveCreepTo(creep, target);
}

export function returnWestSupportHome(creep: Creep, home: RoomState): void {
  if (creep.room.name !== WEST_HOME) {
    travelWestSupport(creep, WEST_HOME);
    return;
  }
  const storage = home.room.storage;
  if (storage && creep.store[RESOURCE_ENERGY] > 0 && storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
    if (creep.transfer(storage, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) moveCreepTo(creep, storage, { range: 1 });
    return;
  }
  parkCreepOffRoad(creep, HOME_ROADS);
}

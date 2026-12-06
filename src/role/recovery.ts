import type { LogisticsState } from "../room/logistics.js";
import { RCL4_ROAD_KEYS } from "../room/rcl4Layout.js";
import type { RoomState } from "../room/roomState.js";
import { moveCreepTo, parkCreepOffRoad } from "../utils/path.js";
import { runCarrierSupport } from "./carrierSupport.js";

const NO_PLANNED_ROADS: ReadonlySet<string> = new Set();

function pickUp(creep: Creep, drop: Resource): void {
  if (creep.pos.isNearTo(drop)) creep.pickup(drop);
  else moveCreepTo(creep, drop, { range: 1 });
}

export function waitForNaturalExpiry(creep: Creep): void {
  parkCreepOffRoad(creep, RCL4_ROAD_KEYS);
}

export function runRecoveryCarrier(creep: Creep, state: RoomState, logistics: LogisticsState): void {
  if (creep.store.getUsedCapacity() === 0 && logistics.recoveryDrop && logistics.workers.get("recovery-carrier")?.[0] === creep) {
    pickUp(creep, logistics.recoveryDrop);
    return;
  }
  retireCarrier(creep, state, logistics);
}

export function retireCarrier(creep: Creep, state: RoomState, logistics: LogisticsState): void {
  if (creep.store.getUsedCapacity() === 0) waitForNaturalExpiry(creep);
  else if (!runCarrierSupport(creep, state, logistics)) parkCreepOffRoad(creep, NO_PLANNED_ROADS);
}

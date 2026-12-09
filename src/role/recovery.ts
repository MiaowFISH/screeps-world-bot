import type { LogisticsState } from "../room/logistics.js";
import { RCL4_ROAD_KEYS } from "../room/rcl4Layout.js";
import { RCL5_ROAD_KEYS } from "../room/rcl5Layout.js";
import type { RoomState } from "../room/roomState.js";
import { moveCreepTo, parkCreepOffRoad } from "../utils/path.js";
import { runCarrierSupport } from "./carrierSupport.js";

function pickUp(creep: Creep, drop: Resource): void {
  if (creep.pos.isNearTo(drop)) creep.pickup(drop);
  else moveCreepTo(creep, drop, { range: 1 });
}

export function waitForNaturalExpiry(creep: Creep): void {
  parkCreepOffRoad(creep, (creep.room.controller?.level ?? 0) >= 5 ? RCL5_ROAD_KEYS : RCL4_ROAD_KEYS);
}

export function runRecoveryCarrier(creep: Creep, state: RoomState, logistics: LogisticsState): void {
  if (creep.store.getUsedCapacity() === 0 && logistics.recoveryDrop && logistics.workers.get("recovery-carrier")?.[0] === creep) {
    pickUp(creep, logistics.recoveryDrop);
    return;
  }
  retireLogisticsWorker(creep, state, logistics);
}

export function retireLogisticsWorker(creep: Creep, state: RoomState, logistics: LogisticsState): void {
  if (creep.store.getUsedCapacity() > 0 && runCarrierSupport(creep, state, logistics)) return;
  waitForNaturalExpiry(creep);
}

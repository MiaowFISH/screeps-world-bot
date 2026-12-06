import { blueprintRoadKeys } from "../room/blueprints.js";
import { expansionBuilders, expansionRoadActive, pickExpansionFuel } from "../room/expansionRoad.js";
import type { LogisticsState } from "../room/logistics.js";
import type { RoomState } from "../room/roomState.js";
import { moveCreepTo } from "../utils/path.js";
import { runCarrierSupport } from "./carrierSupport.js";
import { runExpansionSupply } from "./expansionSupply.js";

/** 增援路专用 carrier：从 Storage 取能，跟随两名 builder 逐个补满。 */
export function runExpansionCarrier(creep: Creep, state: RoomState, logistics: LogisticsState): boolean {
  const builders = expansionBuilders(state);

  if (!expansionRoadActive(state)) {
    runCarrierSupport(creep, state, logistics);
    return true;
  }

  if (creep.store[RESOURCE_ENERGY] > 0) {
    if (runExpansionSupply(creep, builders, blueprintRoadKeys(state.room.name))) return true;
    // builder 都在满仓施工：在最近的 builder 旁边等它消耗。
    const anchor = builders[0];
    if (anchor && !creep.pos.inRangeTo(anchor, 3)) moveCreepTo(creep, anchor, { range: 3 });
    return true;
  }

  const fuel = pickExpansionFuel(state);
  if (!fuel) return true;
  const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
  if (free <= 0) return true;
  if (creep.pos.isNearTo(fuel)) {
    creep.withdraw(fuel, RESOURCE_ENERGY, Math.min(free, fuel.store[RESOURCE_ENERGY]));
  } else {
    moveCreepTo(creep, fuel, { range: 1 });
  }
  return true;
}

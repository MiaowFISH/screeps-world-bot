import type { LogisticsState } from "../room/logistics.js";
import { RCL4_ROAD_KEYS } from "../room/rcl4Layout.js";
import { moveCreepTo, parkCreepOffRoad } from "../utils/path.js";
import { builderDepotStock, supplyBuilder, withdrawBuilderEnergy } from "./carrierSupport.js";

export function runBuilderCarrier(creep: Creep, logistics: LogisticsState): void {
  if (creep.store[RESOURCE_ENERGY] > 0) {
    if (supplyBuilder(creep, logistics)) return;
  } else {
    const { hub, storage } = logistics;
    const depots = [hub, storage].filter((depot) => depot !== undefined);
    const depot = creep.pos.findClosestByRange(depots, { filter: (candidate) => builderDepotStock(candidate, logistics) > 0 });
    if (depot) {
      if (creep.pos.isNearTo(depot)) withdrawBuilderEnergy(creep, depot, logistics);
      else moveCreepTo(creep, depot, { range: 1 });
      return;
    }
  }
  parkCreepOffRoad(creep, RCL4_ROAD_KEYS);
}

import { TOWER_ENERGY_PRIORITY_THRESHOLD } from "../room/energy.js";
import { TOWER_CARRIER_HUB_RESERVE, TOWER_CARRIER_STOP_REPAIR_ENERGY, withdrawFromHub, type LogisticsState } from "../room/logistics.js";
import type { RoomState } from "../room/roomState.js";
import { moveCreepTo } from "../utils/path.js";
import { moveToTile } from "./carrier.js";

export function runTowerCarrier(creep: Creep, state: RoomState, logistics: LogisticsState): void {
  const { hub, layout, towerSupply } = logistics;
  const cargo = creep.store[RESOURCE_ENERGY];
  if (creep.memory.towerCarrierRetiring || !hub || !towerSupply || towerSupply.repairEnergy <= TOWER_CARRIER_STOP_REPAIR_ENERGY) {
    creep.memory.towerCarrierRetiring = true;
    if (cargo > 0 && hub && hub.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
      if (moveToTile(creep, layout.towerLoad)) creep.transfer(hub, RESOURCE_ENERGY);
      return;
    }
    const spawn = creep.pos.findClosestByRange(state.spawns);
    if (spawn && spawn.recycleCreep(creep) === ERR_NOT_IN_RANGE) moveCreepTo(creep, spawn, { range: 1 });
    return;
  }

  const { tower } = towerSupply;
  if (cargo > 0) {
    if (moveToTile(creep, layout.towerUnload)) creep.transfer(tower, RESOURCE_ENERGY);
    return;
  }

  if (moveToTile(creep, layout.towerLoad) && tower.store[RESOURCE_ENERGY] < TOWER_ENERGY_PRIORITY_THRESHOLD) {
    withdrawFromHub(creep, hub, logistics, creep.store.getFreeCapacity(RESOURCE_ENERGY), TOWER_CARRIER_HUB_RESERVE);
  }
}

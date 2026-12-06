import type { RoomState } from "../room/roomState.js";
import type { WestExpansion } from "../room/westExpansion.js";
import { WEST_HOME, WEST_ROOM } from "../room/westLayout.js";
import { moveCreepTo } from "../utils/path.js";
import { returnWestSupportHome, travelWestSupport } from "./westTravel.js";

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

  const builder = plan.entranceBuilder;
  if (!builder) {
    if (creep.store[RESOURCE_ENERGY] === 0) {
      if (creep.room.name !== WEST_HOME) travelWestSupport(creep, WEST_HOME);
      else withdrawHomeStorage(creep, home);
    } else if (creep.room.name !== WEST_ROOM) {
      travelWestSupport(creep, WEST_ROOM);
    } else {
      creep.say("⏳");
    }
    return;
  }

  if (creep.store[RESOURCE_ENERGY] > 0) {
    if (creep.room.name !== builder.room.name) {
      travelWestSupport(creep, builder.room.name === WEST_ROOM ? WEST_ROOM : WEST_HOME);
      return;
    }
    if (!creep.pos.isNearTo(builder)) {
      moveCreepTo(creep, builder, { range: 1 });
      return;
    }
    const free = builder.store.getFreeCapacity(RESOURCE_ENERGY);
    if (free > 0) creep.transfer(builder, RESOURCE_ENERGY, Math.min(free, creep.store[RESOURCE_ENERGY]));
    else creep.say("⏳");
    return;
  }

  if (creep.room.name !== WEST_HOME) {
    travelWestSupport(creep, WEST_HOME);
    return;
  }
  withdrawHomeStorage(creep, home);
}

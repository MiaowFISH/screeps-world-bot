import type { RoomState } from "../room/roomState.js";
import type { WestExpansion } from "../room/westExpansion.js";
import { WEST_GATE, WEST_ROOM } from "../room/westLayout.js";
import { collectWestSupportWork, nextWestSupportProject, westRoadBuilderStand, westSupportSites } from "../room/westRoads.js";
import { moveCreepTo } from "../utils/path.js";
import { returnWestSupportHome, settleWestLanding, travelWestSupport } from "./westTravel.js";

/** 母房通道 Builder：分段续建，沿供能单线站位，使用 3 格建造射程。 */
export function runWestEntranceBuilder(creep: Creep, home: RoomState, plan: WestExpansion | undefined): void {
  if (!plan?.entranceActive || !plan.state) {
    returnWestSupportHome(creep, home);
    return;
  }
  const state = plan.state;
  const work = plan.roadWork ?? collectWestSupportWork(state);
  if (!work) {
    returnWestSupportHome(creep, home);
    return;
  }
  if (creep.room.name !== WEST_ROOM) {
    travelWestSupport(creep, WEST_ROOM);
    return;
  }
  if (settleWestLanding(creep)) return;
  if (creep.pos.x === WEST_GATE.x && creep.pos.y === WEST_GATE.y) {
    creep.move(LEFT);
    return;
  }

  const site = westSupportSites(state, work)[0];
  const next = site ?? nextWestSupportProject(state, work);
  if (work.phase === "controller" && next) {
    const point = "pos" in next ? next.pos : next;
    const stand = westRoadBuilderStand(work, point, state);
    if (creep.pos.x !== stand.x || creep.pos.y !== stand.y) {
      moveCreepTo(creep, new RoomPosition(stand.x, stand.y, WEST_ROOM));
      return;
    }
  }
  if (site) {
    if (!creep.pos.inRangeTo(site, 3)) {
      moveCreepTo(creep, site, { range: 3 });
      return;
    }
    if (creep.store[RESOURCE_ENERGY] === 0) {
      creep.say("⏳");
      return;
    }
    creep.build(site);
    return;
  }

  if (!next) {
    returnWestSupportHome(creep, home);
    return;
  }
  const point = "pos" in next ? next.pos : next;
  const target = new RoomPosition(point.x, point.y, WEST_ROOM);
  if (!creep.pos.inRangeTo(target, 1)) moveCreepTo(creep, target, { range: 1 });
  else creep.say("⏳");
}

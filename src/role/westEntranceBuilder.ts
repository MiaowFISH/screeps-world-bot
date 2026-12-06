import type { RoomState } from "../room/roomState.js";
import { nextWestEntranceProject, westEntranceBuiltKeys, westEntranceComplete, westEntranceRoadSiteKeys, westEntranceSites } from "../room/westEntrance.js";
import type { WestExpansion } from "../room/westExpansion.js";
import { WEST_GATE, WEST_ROOM } from "../room/westLayout.js";
import { moveCreepTo } from "../utils/path.js";
import { returnWestSupportHome, settleWestLanding, travelWestSupport } from "./westTravel.js";

/** 入口专用 Builder：只建蓝图上 23 格 road，先用 3 格建造射程吃满一站多格。 */
export function runWestEntranceBuilder(creep: Creep, home: RoomState, plan: WestExpansion | undefined): void {
  if (!plan?.entranceActive || !plan.state || westEntranceComplete(plan.state)) {
    returnWestSupportHome(creep, home);
    return;
  }
  const state = plan.state;
  if (creep.room.name !== WEST_ROOM) {
    travelWestSupport(creep, WEST_ROOM);
    return;
  }
  if (settleWestLanding(creep)) return;
  if (creep.pos.x === WEST_GATE.x && creep.pos.y === WEST_GATE.y) {
    creep.move(LEFT);
    return;
  }

  const site = westEntranceSites(state)[0];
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

  const next = nextWestEntranceProject(westEntranceBuiltKeys(state), westEntranceRoadSiteKeys(state));
  if (!next) {
    returnWestSupportHome(creep, home);
    return;
  }
  const target = new RoomPosition(next.x, next.y, WEST_ROOM);
  if (!creep.pos.inRangeTo(target, 1)) moveCreepTo(creep, target, { range: 1 });
  else creep.say("⏳");
}

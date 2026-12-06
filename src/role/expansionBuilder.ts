import { expansionBuilders, expansionRoadActive, expansionRoadNextTile, expansionRoadSites } from "../room/expansionRoad.js";
import type { RoomState } from "../room/roomState.js";
import { moveCreepTo } from "../utils/path.js";

/**
 * 增援路专用 builder：只盯路线上的 road 工地，能量由 expansion carrier 补。
 * 1 号 builder 打第 1 个工地，2 号打第 2 个，路线推进后自动顺延。
 */
export function runExpansionBuilder(creep: Creep, state: RoomState): boolean {
  if (!expansionRoadActive(state)) return false;

  const sites = expansionRoadSites(state);
  if (sites.length === 0) {
    const next = expansionRoadNextTile(state);
    if (next) {
      const target = new RoomPosition(next.x, next.y, state.room.name);
      if (!creep.pos.inRangeTo(target, 1)) moveCreepTo(creep, target, { range: 1 });
    }
    return true;
  }

  const builders = expansionBuilders(state);
  const index = builders.findIndex((builder) => builder.name === creep.name);
  const target = sites[Math.min(Math.max(index, 0), sites.length - 1)];
  if (!target) return true;

  // 先站到工地旁边，别堵住 Spawn 周围的扩展格；补能 carrier 直接跟到工地。
  if (!creep.pos.inRangeTo(target, 1)) {
    moveCreepTo(creep, target, { range: 1 });
    return true;
  }

  if (creep.store[RESOURCE_ENERGY] === 0) {
    creep.say("⏳");
    return true;
  }

  creep.build(target);
  return true;
}

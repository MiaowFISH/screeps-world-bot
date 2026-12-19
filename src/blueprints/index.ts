import { E27S57_BLUEPRINT } from "./E27S57/index.js";
import { E28S55_BLUEPRINT } from "./E28S55/index.js";
import { E28S57_BLUEPRINT } from "./E28S57/index.js";
import { compileBlueprint, type RoomBlueprint } from "./types.js";

export { buildItems, compileBlueprint, MINE_JOBS, UPGRADE_JOBS } from "./types.js";
export type { BuildItem, CompiledBlueprint, MineAnchor, MineJob, RoomBlueprint, StageDelta, UpgradeJob } from "./types.js";

export const ROOM_BLUEPRINTS: Readonly<Record<string, RoomBlueprint>> = {
  E28S57: E28S57_BLUEPRINT,
  E27S57: E27S57_BLUEPRINT,
  E28S55: E28S55_BLUEPRINT,
};

const EMPTY_ROADS: ReadonlySet<string> = new Set();

export function getRoomBlueprint(roomName: string): RoomBlueprint | undefined {
  return ROOM_BLUEPRINTS[roomName];
}

/** 返回该房间在指定（默认最高）RCL 下规划的全部道路坐标键，无蓝图返回空集合。 */
export function blueprintRoadKeys(roomName: string, rcl = 8): ReadonlySet<string> {
  const blueprint = ROOM_BLUEPRINTS[roomName];
  return blueprint ? compileBlueprint(blueprint, rcl).roadKeys : EMPTY_ROADS;
}

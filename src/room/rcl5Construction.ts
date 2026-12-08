import { sameTile } from "./logisticsLayout.js";
import type { Rcl4Action } from "./rcl4Construction.js";
import { RCL4_ROOM } from "./rcl4Layout.js";
import { layoutTileKey, RCL5_EXTENSIONS, RCL5_RAMPARTS, RCL5_RETIRED_TOWER, RCL5_ROADS, RCL5_TOWERS, RCL5_WEST_GATE } from "./rcl5Layout.js";
import type { RoomState } from "./roomState.js";

const WAIT: Rcl4Action = { kind: "wait" };

export function nextRcl5Action(state: RoomState): Rcl4Action | undefined {
  const { room, structures, towers } = state;
  if (room.name !== RCL4_ROOM || (room.controller?.level ?? 0) < 5) return;

  const sites = state.constructionSites.filter(({ my }) => my);
  const pending = (point: { x: number; y: number }) => sites.some(({ pos }) => sameTile(pos, point));
  const roads = new Map(state.roads?.map((road) => [layoutTileKey(road.pos), road]));
  const gateOpen = roads.has(layoutTileKey(RCL5_WEST_GATE));
  let waitingForRoads = false;
  for (const point of RCL5_ROADS) {
    if (roads.has(layoutTileKey(point)) || point === RCL5_WEST_GATE) continue;
    if (!pending(point)) return { kind: "build", type: STRUCTURE_ROAD, ...point };
    waitingForRoads = true;
  }
  if (waitingForRoads) return WAIT;

  const builtExtensions = new Set(structures.filter(({ structureType }) => structureType === STRUCTURE_EXTENSION).map(({ pos }) => layoutTileKey(pos)));
  const extension = RCL5_EXTENSIONS.find((point) => !builtExtensions.has(layoutTileKey(point)));
  if (extension) {
    if (sites.some(({ structureType }) => structureType === STRUCTURE_EXTENSION) || pending(extension)) return WAIT;
    const road = roads.get(layoutTileKey(extension));
    if (road) return { kind: "retire", structure: road };
    return { kind: "build", type: STRUCTURE_EXTENSION, ...extension };
  }

  const tower = RCL5_TOWERS.find((point) => !towers.some(({ pos }) => sameTile(pos, point)));
  if (tower) {
    if (pending(tower) || sites.some(({ structureType }) => structureType === STRUCTURE_TOWER)) return WAIT;
    if (towers.length < RCL5_TOWERS.length) return { kind: "build", type: STRUCTURE_TOWER, ...tower };
    const obsolete = towers.find(({ pos }) => sameTile(pos, RCL5_RETIRED_TOWER));
    if (obsolete && towers.some((built) => built.isActive() && RCL5_TOWERS.some((point) => sameTile(built.pos, point)))) {
      return { kind: "retire", structure: obsolete };
    }
    return WAIT;
  }

  const ramparts = new Set(structures.filter(({ structureType }) => structureType === STRUCTURE_RAMPART).map(({ pos }) => layoutTileKey(pos)));
  const rampart = RCL5_RAMPARTS.find((point) => (point !== RCL5_WEST_GATE || gateOpen) && !ramparts.has(layoutTileKey(point)) && !pending(point));
  if (rampart) return { kind: "build", type: STRUCTURE_RAMPART, ...rampart };
  if (!gateOpen && !pending(RCL5_WEST_GATE)) {
    const blockers = room.lookForAt(LOOK_STRUCTURES, RCL5_WEST_GATE.x, RCL5_WEST_GATE.y);
    if (blockers.every(({ structureType }) => structureType === STRUCTURE_RAMPART)) return { kind: "build", type: STRUCTURE_ROAD, ...RCL5_WEST_GATE };
  }
  return gateOpen && RCL5_RAMPARTS.every((point) => ramparts.has(layoutTileKey(point))) ? { kind: "complete" } : WAIT;
}

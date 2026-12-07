import { collectBlockingConstructionSiteKeys, findStaticBlockerKeys } from "../utils/path.js";
import { pickBuildTargetId, type Coord } from "./build.js";
import { BUILDER_WORK_RANGE } from "./builderStations.js";
import { sameTile } from "./logisticsLayout.js";
import { findBlockingStructures, type RoomState } from "./roomState.js";
import {
  WEST_CONTROLLER_BOX,
  WEST_CONTROLLER_DOCK,
  WEST_EXTENSIONS,
  WEST_HUB,
  WEST_MINE_JOBS,
  WEST_MINES,
  WEST_PRODUCTION_ROADS,
  WEST_ROAD_KEYS,
  WEST_SPAWN,
  WEST_STORAGE,
  WEST_TOWER,
  WEST_UPGRADE_STANDS,
  westTileKey,
} from "./westLayout.js";
import { WEST_SUPPORT_ROAD_KEYS } from "./westRoads.js";

export const WEST_BUILDER_MAX = 2;
/** 剩余建造总量达到 3000（容器或两格以上沼泽路）时启用 2 名固定 Builder。 */
export const WEST_DUAL_BUILDER_PROGRESS = 3000;

export interface WestBuilderStation {
  builder: Creep;
  pos: Coord;
  site: ConstructionSite;
  hubAdjacent: boolean;
}

const PRODUCTION_ROAD_KEYS = new Set(WEST_PRODUCTION_ROADS.map(westTileKey));
const PORT_KEYS = new Set(
  [
    WEST_HUB,
    WEST_CONTROLLER_BOX,
    WEST_CONTROLLER_DOCK,
    ...WEST_UPGRADE_STANDS,
    ...WEST_MINE_JOBS.flatMap((job) => [WEST_MINES[job].box, WEST_MINES[job].load, WEST_MINES[job].unload]),
  ].map(westTileKey),
);
const FORBIDDEN_KEYS = new Set([WEST_SPAWN, WEST_TOWER, WEST_STORAGE, ...WEST_EXTENSIONS].map(westTileKey));

function rangeBetween(a: Coord, b: Coord): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

export function collectWestBuildSites(state: RoomState): ConstructionSite[] {
  return state.constructionSites.filter(
    (site) => site.my && !(state.room.memory.westEntrance && site.structureType === STRUCTURE_ROAD && WEST_SUPPORT_ROAD_KEYS.has(westTileKey(site.pos))),
  );
}

/** 固定 Builder 优先建控制器容器 (17, 34)，其次中央环路，最后其余工地。 */
export function pickWestPrimaryBuildSite(state: RoomState, sites: readonly ConstructionSite[]): ConstructionSite | undefined {
  if (sites.length === 0) return undefined;
  const controllerBox = sites.find((site) => site.structureType === STRUCTURE_CONTAINER && sameTile(site.pos, WEST_CONTROLLER_BOX));
  if (controllerBox) return controllerBox;
  const ringSites = sites.filter((site) => site.structureType === STRUCTURE_ROAD && PRODUCTION_ROAD_KEYS.has(westTileKey(site.pos)));
  const pool = ringSites.length > 0 ? ringSites : sites;
  const id = pickBuildTargetId(pool, { sources: state.sources, spawns: state.spawns });
  return pool.find((site) => site.id === id);
}

export function westBuilderTargetCount(sites: readonly ConstructionSite[]): number {
  if (sites.length === 0) return 0;
  let remaining = 0;
  for (const site of sites) remaining += Math.max(0, site.progressTotal - site.progress);
  return remaining >= WEST_DUAL_BUILDER_PROGRESS ? WEST_BUILDER_MAX : 1;
}

/** 为西房固定 Builder 规划 3 格射程内且避开道路与核心格的固定施工站位。 */
export function planWestBuilderStations(
  state: RoomState,
  builders: readonly Creep[],
  sites: readonly ConstructionSite[],
  limit = westBuilderTargetCount(sites),
): WestBuilderStation[] {
  if (builders.length === 0 || limit <= 0) return [];
  const site = pickWestPrimaryBuildSite(state, sites);
  if (!site) return [];

  const blocked = new Set(findStaticBlockerKeys(state.room));
  for (const { pos } of findBlockingStructures(state.room)) blocked.add(westTileKey(pos));
  for (const pos of collectBlockingConstructionSiteKeys(state.constructionSites)) blocked.add(pos);
  const roads = new Set((state.roads ?? []).map(({ pos }) => westTileKey(pos)));
  const terrain = state.room.getTerrain();
  const walkable = (point: Coord) =>
    point.x > 0 && point.x < 49 && point.y > 0 && point.y < 49 && !(terrain.get(point.x, point.y) & TERRAIN_MASK_WALL) && !blocked.has(westTileKey(point));
  const occupied = new Set([...state.creeps, ...state.hostiles].map(({ pos }) => westTileKey(pos)));
  const assigned = new Set<string>();
  const stations: WestBuilderStation[] = [];

  for (const builder of builders.slice(0, limit)) {
    const current = westTileKey(builder.pos);
    const valid = (point: Coord, retain = false) => {
      const cell = westTileKey(point);
      return (
        walkable(point) &&
        rangeBetween(point, site.pos) <= BUILDER_WORK_RANGE &&
        !FORBIDDEN_KEYS.has(cell) &&
        !PORT_KEYS.has(cell) &&
        !assigned.has(cell) &&
        (retain || cell === current || !occupied.has(cell))
      );
    };
    const previous = builder.memory.builderStation;
    let pos = previous && valid(previous, true) && !roads.has(westTileKey(previous)) && !WEST_ROAD_KEYS.has(westTileKey(previous)) ? previous : undefined;
    if (!pos && valid(builder.pos) && !roads.has(current) && !WEST_ROAD_KEYS.has(current)) {
      pos = { x: builder.pos.x, y: builder.pos.y };
    }
    if (!pos) {
      const candidates: Array<{ point: Coord; score: number }> = [];
      for (let y = site.pos.y - BUILDER_WORK_RANGE; y <= site.pos.y + BUILDER_WORK_RANGE; y += 1) {
        for (let x = site.pos.x - BUILDER_WORK_RANGE; x <= site.pos.x + BUILDER_WORK_RANGE; x += 1) {
          const point = { x, y };
          if (!valid(point)) continue;
          const cell = westTileKey(point);
          const onRoad = roads.has(cell) || WEST_ROAD_KEYS.has(cell);
          const hubDistance = rangeBetween(point, WEST_HUB);
          const hubAdjacent = hubDistance <= 1;
          candidates.push({
            point,
            score: Number(onRoad) * 1000 + Number(!hubAdjacent) * 100 + hubDistance * 4 + rangeBetween(point, builder.pos),
          });
        }
      }
      pos = candidates.sort((a, b) => a.score - b.score || a.point.y - b.point.y || a.point.x - b.point.x)[0]?.point;
    }
    if (!pos) continue;
    assigned.add(westTileKey(pos));
    builder.memory.builderStation = pos;
    stations.push({ builder, pos, site, hubAdjacent: rangeBetween(pos, WEST_HUB) <= 1 });
  }
  return stations;
}

import { collectBlockingConstructionSiteKeys, findStaticBlockerKeys } from "../utils/path.js";
import { pickBuildTargetId, type Coord } from "./build.js";
import type { LogisticsState } from "./logistics.js";
import { MINE_JOBS, UPGRADE_JOBS } from "./logisticsLayout.js";
import { RCL4_EXTENSIONS, RCL4_NORTH_LOAD, RCL4_ROADS, RCL4_STORAGE, RCL4_STORAGE_DOCKS } from "./rcl4Layout.js";
import { findBlockingStructures, type RoomState } from "./roomState.js";

export const BUILDER_WORK_RANGE = 3;
const key = ({ x, y }: Coord) => `${x},${y}`;
const range = (a: Coord, b: Coord) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const plannedRoads = new Set(RCL4_ROADS.map(key));

export interface BuilderStation {
  builder: Creep;
  pos: Coord;
  site?: ConstructionSite;
  repair?: AnyStructure;
  depots: Array<StructureContainer | StructureStorage>;
}

type StationInputs = Pick<
  LogisticsState,
  "builders" | "builderLimit" | "builderSites" | "builderRepair" | "layout" | "longLoad" | "migrating" | "recoveryDrop" | "hub" | "northBox" | "storage"
>;

export function planBuilderStations(state: RoomState, input: StationInputs): BuilderStation[] {
  if (input.builders.length === 0) return [];
  const extensions = input.migrating ? input.builderSites.filter(({ structureType }) => structureType === STRUCTURE_EXTENSION) : [];
  const sites = extensions.length ? extensions : input.builderSites;
  const id = pickBuildTargetId(sites, { sources: state.sources, spawns: state.spawns });
  const site = sites.find(({ id: siteId }) => siteId === id);
  const target = site ?? input.builderRepair;
  if (!target) return [];

  const { layout } = input;
  const blocked = new Set(findStaticBlockerKeys(state.room));
  for (const { pos } of findBlockingStructures(state.room)) blocked.add(key(pos));
  for (const pos of collectBlockingConstructionSiteKeys(state.constructionSites)) blocked.add(pos);
  const roads = new Set((state.roads ?? []).map(({ pos }) => key(pos)));
  const ports = new Set(
    [
      layout.longLoad,
      layout.longUnload,
      input.longLoad,
      RCL4_NORTH_LOAD,
      layout.shortUnload,
      layout.carrierWait,
      layout.towerLoad,
      layout.towerUnload,
      RCL4_STORAGE_DOCKS["mine-west"],
      RCL4_STORAGE_DOCKS["mine-east"],
      ...MINE_JOBS.flatMap((job) => [layout.mines[job].dock, layout.mines[job].box]),
      ...UPGRADE_JOBS.map((job) => layout.upgrades[job]),
    ].map(key),
  );
  const terrain = state.room.getTerrain();
  const walkable = ({ x, y }: Coord) => x > 0 && x < 49 && y > 0 && y < 49 && !(terrain.get(x, y) & TERRAIN_MASK_WALL) && !blocked.has(key({ x, y }));
  const forbidden = new Set([...RCL4_EXTENSIONS, RCL4_STORAGE].map(key));
  const occupied = new Set([...state.creeps, ...state.hostiles].map(({ pos }) => key(pos)));
  const assigned = new Set<string>();
  const depots = [input.hub, input.northBox, input.storage].filter((depot) => depot !== undefined);
  const stations: BuilderStation[] = [];
  for (const [index, builder] of input.builders.entries()) {
    if (index >= (input.builderLimit ?? 1) && builder.store[RESOURCE_ENERGY] === 0) continue;
    const current = key(builder.pos);
    const valid = (point: Coord, retain = false) => {
      const cell = key(point);
      return (
        walkable(point) &&
        range(point, target.pos) <= BUILDER_WORK_RANGE &&
        !forbidden.has(cell) &&
        !ports.has(cell) &&
        !assigned.has(cell) &&
        (retain || cell === current || !occupied.has(cell))
      );
    };
    const previous = builder.memory.builderStation;
    let pos = previous && valid(previous, true) ? previous : undefined;
    if (!pos && valid(builder.pos) && !roads.has(current) && !plannedRoads.has(current)) pos = { x: builder.pos.x, y: builder.pos.y };
    if (!pos) {
      const candidates: Array<{ point: Coord; score: number }> = [];
      for (let y = target.pos.y - BUILDER_WORK_RANGE; y <= target.pos.y + BUILDER_WORK_RANGE; y += 1) {
        for (let x = target.pos.x - BUILDER_WORK_RANGE; x <= target.pos.x + BUILDER_WORK_RANGE; x += 1) {
          const point = { x, y };
          if (!valid(point)) continue;
          const cell = key(point);
          const road = roads.has(cell) || plannedRoads.has(cell);
          const supplied = depots.some((depot) => range(point, depot.pos) <= 1) || (!!input.recoveryDrop && range(point, input.recoveryDrop.pos) <= 1);
          candidates.push({ point, score: Number(road) * 100 + Number(!supplied) * 50 + range(point, builder.pos) });
        }
      }
      pos = candidates.sort((a, b) => a.score - b.score)[0]?.point;
    }
    if (!pos) continue;
    assigned.add(key(pos));
    builder.memory.builderStation = pos;
    stations.push({ builder, pos, site, repair: input.builderRepair, depots: depots.filter((depot) => range(pos, depot.pos) <= 1) });
  }
  return stations;
}

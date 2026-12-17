import { compileBlueprint, MINE_JOBS, UPGRADE_JOBS, type RoomBlueprint } from "../blueprints/index.js";
import { chebyshev, coordKey, type Coord } from "../utils/coord.js";
import { collectBlockingConstructionSiteKeys, findStaticBlockerKeys } from "../utils/path.js";
import { pickBuildTargetId } from "./build.js";
import { collectBlockingStructures, findBlockingStructures, type RoomState } from "./roomState.js";

export const BUILDER_WORK_RANGE = 3;

export interface BuilderStation {
  builder: Creep;
  pos: Coord;
  site: ConstructionSite;
  depots: Array<StructureContainer | StructureStorage>;
}

const portCache = new WeakMap<RoomBlueprint, ReadonlySet<string>>();

function blueprintPorts(blueprint: RoomBlueprint): ReadonlySet<string> {
  const cached = portCache.get(blueprint);
  if (cached) return cached;
  const coords: Coord[] = [
    blueprint.controllerLoad,
    blueprint.controllerUnload,
    blueprint.carrierWait,
    ...MINE_JOBS.flatMap((job) => {
      const m = blueprint.mines[job];
      return [m.box, m.load, m.unload, ...(m.storageDock ? [m.storageDock] : [])];
    }),
    ...UPGRADE_JOBS.map((job) => blueprint.upgradeStands[job]),
  ];
  if (blueprint.northLoad) coords.push(blueprint.northLoad);
  if (blueprint.towerLoad) coords.push(blueprint.towerLoad);
  if (blueprint.towerUnload) coords.push(blueprint.towerUnload);
  const set = new Set(coords.map(coordKey));
  portCache.set(blueprint, set);
  return set;
}

function collectStationObstacles(state: RoomState, blueprint: RoomBlueprint) {
  const rcl = state.room.controller?.level ?? 8;
  const compiled = compileBlueprint(blueprint, rcl);
  const ports = blueprintPorts(blueprint);
  const blocked = new Set<string>();
  if (typeof state.room.find === "function") {
    for (const k of findStaticBlockerKeys(state.room)) blocked.add(k);
    for (const s of findBlockingStructures(state.room)) blocked.add(coordKey(s.pos));
  } else {
    for (const s of state.sources ?? []) blocked.add(coordKey(s.pos));
    if (state.room.controller?.pos) blocked.add(coordKey(state.room.controller.pos));
    if (state.mineral?.pos) blocked.add(coordKey(state.mineral.pos));
    for (const s of collectBlockingStructures(state.structures ?? [])) blocked.add(coordKey(s.pos));
  }
  const sitesWithPos = (state.constructionSites ?? []).filter((s) => Boolean(s?.pos));
  for (const k of collectBlockingConstructionSiteKeys(sitesWithPos)) blocked.add(k);
  const builtRoads = state.roadKeys ?? new Set((state.roads ?? []).map((r) => coordKey(r.pos)));
  const terrain = state.room.getTerrain();
  return { compiled, ports, blocked, builtRoads, terrain };
}

export interface SupplySpot {
  pos: Coord;
  clear: boolean;
}

/**
 * 为 Supplier 选择贴近 Builder（距离 1）的补给站位：
 * 优先离路且避开物流装卸口，避免长时间停在道路中间挡住 Carrier。
 */
export function pickSupplySpot(state: RoomState, blueprint: RoomBlueprint, builderPos: Coord, supplier: Creep): SupplySpot | undefined {
  const { compiled, ports, blocked, builtRoads, terrain } = collectStationObstacles(state, blueprint);
  const occupied = new Set<string>();
  for (const c of state.creeps ?? []) if (c.id !== supplier.id) occupied.add(coordKey(c.pos));
  for (const h of state.hostiles ?? []) occupied.add(coordKey(h.pos));
  const claimed = state.claimedStandKeys;

  const isRoad = (cell: string) => builtRoads.has(cell) || compiled.roadKeys.has(cell);
  const isClear = (cell: string) => !isRoad(cell) && !ports.has(cell);
  const curCell = coordKey(supplier.pos);
  if (
    chebyshev(supplier.pos, builderPos) === 1 &&
    !blocked.has(curCell) &&
    (terrain.get(supplier.pos.x, supplier.pos.y) & TERRAIN_MASK_WALL) === 0 &&
    isClear(curCell) &&
    !claimed?.has(curCell)
  ) {
    return { pos: { x: supplier.pos.x, y: supplier.pos.y }, clear: true };
  }

  let best: SupplySpot | undefined;
  let bestScore = Infinity;
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx === 0 && dy === 0) continue;
      const x = builderPos.x + dx;
      const y = builderPos.y + dy;
      if (x <= 0 || x >= 49 || y <= 0 || y >= 49) continue;
      if ((terrain.get(x, y) & TERRAIN_MASK_WALL) !== 0) continue;
      const cell = `${x},${y}`;
      if (blocked.has(cell) || occupied.has(cell) || claimed?.has(cell)) continue;
      const onRoad = isRoad(cell);
      const onPort = ports.has(cell);
      const score = Number(onRoad) * 100 + Number(onPort) * 50 + chebyshev({ x, y }, supplier.pos);
      if (score < bestScore) {
        bestScore = score;
        best = { pos: { x, y }, clear: !onRoad && !onPort };
      }
    }
  }
  return best;
}

/**
 * 统一固定工位规划：为在役 Builder 分配距离目标工地 ≤3、避开路网与物流锚点的站位。
 * 已有合法工位优先沿用，避免反复换格；优先非道路且紧邻中枢/仓库的格子。
 */
export function planBuilderStations(
  state: RoomState,
  blueprint: RoomBlueprint,
  builders: readonly Creep[],
  sites: readonly ConstructionSite[],
  limit: number,
  depots: Array<StructureContainer | StructureStorage>,
): BuilderStation[] {
  if (builders.length === 0 || sites.length === 0 || limit <= 0) return [];
  const primaryId = pickBuildTargetId(sites, { sources: state.sources, spawns: state.spawns });
  const primary = sites.find((s) => s.id === primaryId);
  if (!primary) return [];

  const { compiled, ports, blocked, builtRoads, terrain } = collectStationObstacles(state, blueprint);
  const forbidden = new Set<string>([...compiled.extensionKeys, coordKey(blueprint.storage)]);
  const occupied = new Set<string>();
  for (const c of state.creeps) occupied.add(coordKey(c.pos));
  for (const h of state.hostiles) occupied.add(coordKey(h.pos));

  const assigned = new Set<string>();
  const stations: BuilderStation[] = [];

  for (let i = 0; i < Math.min(builders.length, limit); i += 1) {
    const builder = builders[i];
    const current = coordKey(builder.pos);
    const valid = (p: Coord, retain = false): boolean => {
      if (p.x <= 0 || p.x >= 49 || p.y <= 0 || p.y >= 49) return false;
      if ((terrain.get(p.x, p.y) & TERRAIN_MASK_WALL) !== 0) return false;
      const cell = coordKey(p);
      return (
        chebyshev(p, primary.pos) <= BUILDER_WORK_RANGE &&
        !blocked.has(cell) &&
        !forbidden.has(cell) &&
        !ports.has(cell) &&
        !assigned.has(cell) &&
        (retain || cell === current || !occupied.has(cell))
      );
    };

    const isRoad = (p: Coord): boolean => {
      const cell = coordKey(p);
      return builtRoads.has(cell) || compiled.roadKeys.has(cell);
    };
    const hasClearSupplyNeighbor = (p: Coord): boolean => {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const x = p.x + dx;
          const y = p.y + dy;
          if (x <= 0 || x >= 49 || y <= 0 || y >= 49) continue;
          if ((terrain.get(x, y) & TERRAIN_MASK_WALL) !== 0) continue;
          const cell = `${x},${y}`;
          if (!blocked.has(cell) && !ports.has(cell) && !builtRoads.has(cell) && !compiled.roadKeys.has(cell)) return true;
        }
      }
      return false;
    };
    const primaryDepot = depots.find((d) => d.structureType === STRUCTURE_STORAGE) ?? depots[0];

    const prev = builder.memory.builderStation;
    let pos: Coord | undefined = prev && valid(prev, true) && !isRoad(prev) ? prev : undefined;
    if (!pos && valid(builder.pos) && !isRoad(builder.pos)) {
      const curNearDepot = depots.some((d) => chebyshev(builder.pos, d.pos) <= 1);
      if (curNearDepot) pos = { x: builder.pos.x, y: builder.pos.y };
    }
    if (!pos) {
      let bestScore = Infinity;
      for (let y = primary.pos.y - BUILDER_WORK_RANGE; y <= primary.pos.y + BUILDER_WORK_RANGE; y += 1) {
        for (let x = primary.pos.x - BUILDER_WORK_RANGE; x <= primary.pos.x + BUILDER_WORK_RANGE; x += 1) {
          const p = { x, y };
          if (!valid(p)) continue;
          const onRoad = isRoad(p);
          const nearDepot = depots.some((d) => chebyshev(p, d.pos) <= 1);
          const needsOffRoadSupply = !nearDepot && !hasClearSupplyNeighbor(p);
          const depotDist = primaryDepot ? chebyshev(p, primaryDepot.pos) : 0;
          let coveredSites = 0;
          for (const site of sites) if (chebyshev(p, site.pos) <= BUILDER_WORK_RANGE) coveredSites += 1;
          const score =
            Number(onRoad) * 1000 + Number(!nearDepot) * 200 + Number(needsOffRoadSupply) * 150 + depotDist * 20 - coveredSites * 5 + chebyshev(p, builder.pos);
          if (score < bestScore) {
            bestScore = score;
            pos = p;
          }
        }
      }
    }
    if (!pos) continue;
    assigned.add(coordKey(pos));
    builder.memory.builderStation = pos;
    stations.push({
      builder,
      pos,
      site: primary,
      depots: depots.filter((d) => chebyshev(pos!, d.pos) <= 1),
    });
  }

  return stations;
}

import { CreepRole } from "../types.js";
import { chebyshev, coordKey, type Coord } from "../utils/coord.js";
import { collectBlockingConstructionSiteKeys, findStaticBlockerKeys, moveCreepTo } from "../utils/path.js";
import { collectBlockingStructureKeys, findBlockingStructures, type RoomState } from "./roomState.js";
import { countSourceCapacity } from "./spawn.js";

export type MiningPosition = Coord;
export type MiningSpot = Coord;

export interface MiningSource {
  id: string;
  pos: MiningPosition;
}

export interface MiningTerrain {
  get(x: number, y: number): number;
}

export interface MiningSpotOptions {
  reserveEntry?: MiningPosition;
}

export interface CrowdCreep {
  name: string;
  pos: MiningPosition;
  memory: CreepMemory;
  spawning?: boolean;
}

/** source 8 邻域内可站立的采集位；沼泽排在平地后，再按 y、x 稳定排序。 */
export function miningSpots(source: MiningSource, terrain: MiningTerrain, blocked: ReadonlySet<string>): MiningSpot[] {
  const spots: Array<MiningSpot & { cost: number }> = [];
  for (let dx = -1; dx <= 1; dx += 1) {
    for (let dy = -1; dy <= 1; dy += 1) {
      if (dx === 0 && dy === 0) continue;
      const x = source.pos.x + dx;
      const y = source.pos.y + dy;
      if (x < 1 || x > 48 || y < 1 || y > 48) continue;
      if (blocked.has(`${x},${y}`)) continue;
      const mask = terrain.get(x, y);
      if (mask & TERRAIN_MASK_WALL) continue;
      spots.push({ x, y, cost: mask & TERRAIN_MASK_SWAMP ? 10 : 2 });
    }
  }
  spots.sort((a, b) => a.cost - b.cost || a.y - b.y || a.x - b.x);
  return spots.map(({ x, y }) => ({ x, y }));
}

function nearestMiningSpot(spots: readonly MiningSpot[], from: MiningPosition): MiningSpot | undefined {
  let best: MiningSpot | undefined;
  let bestDist = Infinity;
  for (const spot of spots) {
    const d = chebyshev(from, spot);
    if (d < bestDist) {
      best = spot;
      bestDist = d;
    }
  }
  return best;
}

/** 从可用矿位中选最近格；reserveEntry 让首个矿工优先把入口位留给后来者。 */
export function pickMiningSpot(
  creepPos: MiningPosition,
  spots: readonly MiningSpot[],
  occupiedKeys: ReadonlySet<string>,
  claimedKeys: ReadonlySet<string>,
  options: MiningSpotOptions = {},
): MiningSpot | undefined {
  const entry = options.reserveEntry ? nearestMiningSpot(spots, options.reserveEntry) : undefined;
  const entryKey = entry ? coordKey(entry) : undefined;

  let best: MiningSpot | undefined;
  let bestDist = Infinity;
  for (const spot of spots) {
    const key = coordKey(spot);
    if (key === entryKey || occupiedKeys.has(key) || claimedKeys.has(key)) continue;
    const d = chebyshev(creepPos, spot);
    if (d < bestDist) {
      best = spot;
      bestDist = d;
    }
  }
  if (best || !entry) return best;
  const key = coordKey(entry);
  return occupiedKeys.has(key) || claimedKeys.has(key) ? undefined : entry;
}

function isMiningSpotClaim(memory: CreepMemory, sourceId: string): boolean {
  const spot = memory.miningSpot;
  if (!spot || spot.sourceId !== sourceId) return false;
  if (memory.sourceId !== undefined && memory.sourceId !== sourceId) return false;
  return memory.working !== true && memory.building !== true;
}

/** 统一采集入口：已在矿旁直接采；否则认领空闲矿位并移动过去。 */
export function harvestAtSpot(creep: Creep, source: Source, state: RoomState): void {
  if (chebyshev(creep.pos, source.pos) === 1) {
    creep.memory.miningSpot = { x: creep.pos.x, y: creep.pos.y, sourceId: source.id };
    creep.harvest(source);
    return;
  }

  const blocked = collectBlockingStructureKeys(findBlockingStructures(state.room));
  for (const k of collectBlockingConstructionSiteKeys(state.constructionSites)) blocked.add(k);
  for (const k of findStaticBlockerKeys(state.room)) blocked.add(k);

  const spots = miningSpots(source, state.room.getTerrain(), blocked);
  const occupied = new Set<string>();
  const claimed = new Set<string>();
  for (const other of state.creeps) {
    if (other.name === creep.name || other.spawning) continue;
    occupied.add(coordKey(other.pos));
    if (isMiningSpotClaim(other.memory, source.id) && other.memory.miningSpot) claimed.add(coordKey(other.memory.miningSpot));
  }
  for (const hostile of state.hostiles) occupied.add(coordKey(hostile.pos));

  const remembered = creep.memory.miningSpot;
  let spot: MiningSpot | undefined;
  if (remembered && remembered.sourceId === source.id) {
    const key = coordKey(remembered);
    if (!occupied.has(key) && !claimed.has(key) && spots.some((s) => s.x === remembered.x && s.y === remembered.y)) {
      spot = { x: remembered.x, y: remembered.y };
    }
  }
  if (!spot) {
    const base = state.spawns[0]?.pos;
    const hasOtherHarvester =
      state.creeps.some(
        (o) =>
          o.name !== creep.name &&
          !o.spawning &&
          o.memory.role === CreepRole.HARVESTER &&
          (o.memory.sourceId === source.id || o.memory.miningSpot?.sourceId === source.id),
      ) || state.spawningMemories.some((m) => m.role === CreepRole.HARVESTER && m.sourceId === source.id);
    spot = pickMiningSpot(creep.pos, spots, occupied, claimed, { reserveEntry: base && !hasOtherHarvester ? base : undefined });
  }

  if (!spot) {
    delete creep.memory.miningSpot;
    creep.say("⏳");
    return;
  }

  creep.memory.miningSpot = { x: spot.x, y: spot.y, sourceId: source.id };
  moveCreepTo(creep, new RoomPosition(spot.x, spot.y, creep.room.name), {
    range: 0,
    visualizePathStyle: { stroke: "#ffaa00" },
  });
}

export function countSourceCrowd(
  creeps: readonly CrowdCreep[],
  spawningMemories: readonly CreepMemory[],
  sources: readonly MiningSource[],
  excludeName?: string,
): Record<string, number> {
  const crowd: Record<string, number> = {};
  const sourceIds = new Set<string>();
  for (const s of sources) {
    crowd[s.id] = 0;
    sourceIds.add(s.id);
  }
  const reservedNames = new Set<string>();
  for (const c of creeps) {
    if (c.spawning || c.name === excludeName || c.memory.role !== CreepRole.HARVESTER) continue;
    if (c.memory.sourceId && sourceIds.has(c.memory.sourceId)) {
      crowd[c.memory.sourceId] += 1;
      reservedNames.add(c.name);
    }
  }
  for (const m of spawningMemories) {
    if (m.role === CreepRole.HARVESTER && m.sourceId && sourceIds.has(m.sourceId)) crowd[m.sourceId] += 1;
  }
  for (const c of creeps) {
    if (c.spawning || c.name === excludeName) continue;
    for (const s of sources) {
      if (reservedNames.has(c.name) && c.memory.sourceId === s.id) continue;
      if (chebyshev(c.pos, s.pos) === 1) crowd[s.id] += 1;
    }
  }
  return crowd;
}

export function pickMiningSource(
  creepPos: MiningPosition,
  sources: readonly MiningSource[],
  capacities: Readonly<Record<string, number>>,
  crowdCounts: Readonly<Record<string, number>>,
): string | undefined {
  let best: { id: string; ratio: number; dist: number } | undefined;
  let fallback: { id: string; crowd: number; dist: number } | undefined;
  for (const s of sources) {
    const cap = capacities[s.id] ?? 0;
    const crowd = crowdCounts[s.id] ?? 0;
    const dist = chebyshev(creepPos, s.pos);
    if (cap > 0 && crowd < cap) {
      const ratio = crowd / cap;
      if (!best || ratio < best.ratio || (ratio === best.ratio && dist < best.dist)) best = { id: s.id, ratio, dist };
    }
    if (!fallback || crowd < fallback.crowd || (crowd === fallback.crowd && dist < fallback.dist)) {
      fallback = { id: s.id, crowd, dist };
    }
  }
  return best?.id ?? fallback?.id;
}

export function chooseMiningSource(creep: Creep, state: RoomState): Source | undefined {
  const blocked = collectBlockingStructureKeys(findBlockingStructures(state.room));
  const capacities: Record<string, number> = {};
  for (const s of state.sources) capacities[s.id] = countSourceCapacity(state.room, s, blocked);
  const crowd = countSourceCrowd(state.creeps, state.spawningMemories, state.sources, creep.name);
  const id = pickMiningSource(creep.pos, state.sources, capacities, crowd);
  return id ? state.sources.find((s) => s.id === id) : undefined;
}

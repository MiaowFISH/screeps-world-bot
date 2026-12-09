import { getRoomBlueprint } from "../blueprints/index.js";
import { chebyshev, coordKey, type Coord } from "../utils/coord.js";
import { runBlueprintBuild } from "./blueprintBuild.js";
import type { RoomState } from "./roomState.js";

export type { Coord } from "../utils/coord.js";

export interface StructureTargets {
  extension: number;
  tower: number;
  storage: number;
}

const EXTENSION_TARGETS: readonly number[] = [0, 0, 5, 10, 20, 30, 40, 50, 60];
const TOWER_TARGETS: readonly number[] = [0, 0, 0, 1, 1, 2, 2, 3, 6];
const STORAGE_TARGETS: readonly number[] = [0, 0, 0, 0, 1, 1, 1, 1, 1];

/** 各 RCL 的目标建筑数量；RCL0/1 不规划任何建筑，RCL8 封顶。 */
export function getStructureTargets(rcl: number): StructureTargets {
  const level = Math.min(8, Math.max(0, Math.floor(rcl)));
  return {
    extension: EXTENSION_TARGETS[level],
    tower: TOWER_TARGETS[level],
    storage: STORAGE_TARGETS[level],
  };
}

export interface BuildTargetSite {
  id: string;
  structureType: string;
  progress: number;
  progressTotal: number;
  pos?: Coord;
}

export interface BuildTargetOptions {
  readonly sources?: ReadonlyArray<{ readonly pos: Coord }>;
  readonly spawns?: ReadonlyArray<{ readonly pos: Coord }>;
}

function nearestAnchorRange(pos: Coord | undefined, anchors: ReadonlyArray<{ readonly pos: Coord }> | undefined): number {
  if (!pos || !anchors || anchors.length === 0) return Number.POSITIVE_INFINITY;
  let nearest = Number.POSITIVE_INFINITY;
  for (const anchor of anchors) nearest = Math.min(nearest, chebyshev(pos, anchor.pos));
  return nearest;
}

/**
 * 房间共享建造目标：进度比例最高者先收尾；比例相同按 extension → road → 其它；
 * 再按到 source、spawn 的切比雪夫距离升序，最后按 id 升序。
 */
export function pickBuildTargetId(sites: readonly BuildTargetSite[], options: BuildTargetOptions = {}): string | undefined {
  let best: BuildTargetSite | undefined;
  let bestRatio = -1;
  let bestRank = 0;
  let bestSourceRange = Number.POSITIVE_INFINITY;
  let bestSpawnRange = Number.POSITIVE_INFINITY;

  for (const site of sites) {
    const ratio = site.progressTotal > 0 ? site.progress / site.progressTotal : 0;
    const rank = site.structureType === "extension" ? 0 : site.structureType === "road" ? 1 : 2;
    const sourceRange = nearestAnchorRange(site.pos, options.sources);
    const spawnRange = nearestAnchorRange(site.pos, options.spawns);
    const better =
      best === undefined ||
      ratio > bestRatio ||
      (ratio === bestRatio &&
        (rank < bestRank ||
          (rank === bestRank &&
            (sourceRange < bestSourceRange ||
              (sourceRange === bestSourceRange && (spawnRange < bestSpawnRange || (spawnRange === bestSpawnRange && site.id < best.id)))))));

    if (better) {
      best = site;
      bestRatio = ratio;
      bestRank = rank;
      bestSourceRange = sourceRange;
      bestSpawnRange = spawnRange;
    }
  }

  return best?.id;
}

const genericIdleSignatures = new Map<string, string>();

export function resetPlanCache(): void {
  genericIdleSignatures.clear();
}

function hasWalkableNeighbor(terrain: RoomTerrain, blocked: ReadonlySet<string>, x: number, y: number): boolean {
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx === 0 && dy === 0) continue;
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 1 || nx > 48 || ny < 1 || ny > 48) continue;
      if (terrain.get(nx, ny) !== TERRAIN_MASK_WALL && !blocked.has(`${nx},${ny}`)) return true;
    }
  }
  return false;
}

/** 未知新房极简棋盘格选址：围绕 spawn 半径 2..6 找 (x+y)%2===0 的可站邻接 plain 格。 */
export function pickCheckerboardSpot(spawn: Coord, terrain: RoomTerrain, occupied: ReadonlySet<string>, avoid: readonly Coord[]): Coord | undefined {
  const parity = (spawn.x + spawn.y) & 1;
  for (let radius = 2; radius <= 6; radius += 1) {
    for (let y = Math.max(2, spawn.y - radius); y <= Math.min(47, spawn.y + radius); y += 1) {
      for (let x = Math.max(2, spawn.x - radius); x <= Math.min(47, spawn.x + radius); x += 1) {
        if (chebyshev({ x, y }, spawn) !== radius) continue;
        if (((x + y) & 1) !== parity) continue;
        if (terrain.get(x, y) !== 0) continue;
        const key = `${x},${y}`;
        if (occupied.has(key)) continue;
        if (avoid.some((anchor) => chebyshev({ x, y }, anchor) <= 1)) continue;
        if (hasWalkableNeighbor(terrain, occupied, x, y)) return { x, y };
      }
    }
  }
  return undefined;
}

/** 房间建造入口：有蓝图走增量蓝图执行器，无蓝图的新房走极简棋盘格选址。 */
export function planConstruction(state: RoomState): void {
  const blueprint = getRoomBlueprint(state.room.name);
  if (blueprint) {
    runBlueprintBuild(state, blueprint);
    return;
  }

  const { room, spawns, structures, constructionSites, sources, containers, roads } = state;
  const rcl = room.controller?.level ?? 0;
  if (!room.controller?.my || room.memory.manualLayout || spawns.length === 0 || rcl < 2) return;

  const signature = `${rcl}:${structures.length}:${constructionSites.length}:${spawns[0].id}`;
  if (genericIdleSignatures.get(room.name) === signature) return;

  const targets = getStructureTargets(rcl);
  const count = (type: BuildableStructureConstant): number =>
    structures.filter((s) => s.structureType === type).length + constructionSites.filter((s) => s.structureType === type).length;

  const nextType: BuildableStructureConstant | undefined =
    count(STRUCTURE_EXTENSION) < targets.extension
      ? STRUCTURE_EXTENSION
      : count(STRUCTURE_TOWER) < targets.tower
        ? STRUCTURE_TOWER
        : count(STRUCTURE_STORAGE) < targets.storage
          ? STRUCTURE_STORAGE
          : undefined;

  if (!nextType) {
    genericIdleSignatures.set(room.name, signature);
    return;
  }

  const occupied = new Set<string>();
  for (const s of structures) occupied.add(coordKey(s.pos));
  for (const s of constructionSites) occupied.add(coordKey(s.pos));
  for (const c of containers) occupied.add(coordKey(c.pos));
  for (const r of roads ?? []) occupied.add(coordKey(r.pos));

  const avoid: Coord[] = sources.map((s) => s.pos);
  if (room.controller) avoid.push(room.controller.pos);

  const spot = pickCheckerboardSpot(spawns[0].pos, room.getTerrain(), occupied, avoid);
  if (!spot) {
    genericIdleSignatures.set(room.name, signature);
    return;
  }
  const result = room.createConstructionSite(spot.x, spot.y, nextType);
  if (result !== OK && result !== ERR_FULL) {
    console.log(`[build] ${room.name} ${nextType}@${spot.x},${spot.y} failed: ${result}`);
  }
}

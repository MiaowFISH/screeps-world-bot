import { collectBlockingConstructionSiteKeys, collectRoadKeys, findTerrainMasks, straightenPath } from "../utils/path.js";
import { CONSTRUCTION_SITE_LIMIT, nextBlueprintAction, ROOM_BLUEPRINTS, type BlueprintSite, type RoomBlueprint } from "./blueprints.js";
import { EXPANSION_ROADS, expansionRoadKeys } from "./expansionRoad.js";
import { buildLayoutKeySet, diamondLattice, isAdjacentToKeySet, isWithinDistance, mergeCorridorPaths, nodePairs, type LayoutPath } from "./layout.js";
import { nextRcl4Action } from "./rcl4Construction.js";
import { findBlockingStructures, type RoomState } from "./roomState.js";
import { planWestConstruction } from "./westConstruction.js";
import { WEST_ROOM } from "./westLayout.js";

/** 纯函数使用的坐标；与 RoomPosition 解耦，便于单测。 */
export interface Coord {
  x: number;
  y: number;
}

/** PathFinder 结果：路径格、成本与是否未找到完整路径。 */
export interface PathResult {
  path: readonly Coord[];
  cost: number;
  /** PathFinder 未找到完整路径时为 true；这类路径不能用于铺路或建造禁区。 */
  incomplete: boolean;
}

/** 房间地形快照：以 "x,y" 为键。 */
export interface TerrainSnapshot {
  plain: ReadonlySet<string>;
  swamp: ReadonlySet<string>;
  wall: ReadonlySet<string>;
}

export interface StructureTargets {
  extension: number;
  tower: number;
  storage: number;
}

type TargetType = keyof StructureTargets;

/** 各 RCL 的目标建筑数量，与引擎 CONTROLLER_STRUCTURES 一致；只规划这三类。 */
const EXTENSION_TARGETS: readonly number[] = [0, 0, 5, 10, 20, 30, 40, 50, 60];
const TOWER_TARGETS: readonly number[] = [0, 0, 0, 1, 1, 2, 2, 3, 6];
const STORAGE_TARGETS: readonly number[] = [0, 0, 0, 0, 1, 1, 1, 1, 1];

/**
 * spawn 周边菱形网格（参考 W22N18：road 覆盖 3.56%、71% 对角边、44 个独立环）。
 * 基准半径 7（缩放菱形），出口只在 E/W 时拉长到 9x6（W22N18 bbox 21x14 的近似），
 * 仅在 N/S 时拉长到 6x9；步长 3 的两族 45° 线形成交织菱形，不铺满全房。
 * 出口内侧 6 格不铺 lattice，给防御留缓冲（W22N18 最近 road 距出口 9 格）。
 */
const LATTICE_STEP = 3;
const LATTICE_CORE_RADIUS = 7;
const LATTICE_LONG_AXIS = 9;
const LATTICE_SHORT_AXIS = 6;
const EXIT_BUFFER = 6;

/** 各 RCL 的目标建筑数量；RCL0/1 不规划任何建筑，RCL8 封顶。 */
export function getStructureTargets(rcl: number): StructureTargets {
  const level = Math.min(8, Math.max(0, Math.floor(rcl)));
  return {
    extension: EXTENSION_TARGETS[level],
    tower: TOWER_TARGETS[level],
    storage: STORAGE_TARGETS[level],
  };
}

/** 共享建造目标选择的最小字段；ConstructionSite 结构兼容。 */
export interface BuildTargetSite {
  id: string;
  structureType: string;
  progress: number;
  progressTotal: number;
  /** 工地坐标；提供 sources/spawns 时用于按距离排序。 */
  pos?: Coord;
}

/** 距离排序的锚点（source/spawn 只需提供 pos）。 */
export interface BuildTargetOptions {
  readonly sources?: ReadonlyArray<{ readonly pos: Coord }>;
  readonly spawns?: ReadonlyArray<{ readonly pos: Coord }>;
}

/** 无坐标或没有锚点时返回 +∞，让后续 id 兜底生效。 */
function nearestAnchorRange(pos: Coord | undefined, anchors: ReadonlyArray<{ readonly pos: Coord }> | undefined): number {
  if (!pos || !anchors || anchors.length === 0) return Number.POSITIVE_INFINITY;
  let nearest = Number.POSITIVE_INFINITY;
  for (const anchor of anchors) {
    nearest = Math.min(nearest, rangeBetween(pos, anchor.pos));
  }
  return nearest;
}

/**
 * 房间共享建造目标：进度比例最高者先收尾；比例相同 extension → road → 其它；
 * 再按到 source、spawn 的切比雪夫距离由近到远，最后按 id 升序。
 * 所有 builder 与 harvester 的 fallback 建造都使用同一函数，避免各自选最近工地。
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

/** 与 RoomPosition.getRangeTo 一致：切比雪夫距离。 */
function rangeBetween(a: Coord, b: Coord): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

function positionKey(x: number, y: number): string {
  return `${x},${y}`;
}

function isBuildable(terrain: TerrainSnapshot, occupied: ReadonlySet<string>, x: number, y: number): boolean {
  const key = positionKey(x, y);
  return terrain.plain.has(key) && !occupied.has(key);
}

/** 邻域可站立格的键；只返回房间边界内、非墙、不在占用集合的格。 */
function walkableNeighbors(terrain: TerrainSnapshot, blocked: ReadonlySet<string>, pos: Coord): string[] {
  const result: string[] = [];
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx === 0 && dy === 0) continue;
      const x = pos.x + dx;
      const y = pos.y + dy;
      if (x < 1 || x > 48 || y < 1 || y > 48) continue;
      const key = positionKey(x, y);
      if (!terrain.plain.has(key) && !terrain.swamp.has(key)) continue;
      if (blocked.has(key)) continue;
      result.push(key);
    }
  }
  return result;
}

/**
 * 从 origin 的可站立邻格出发做连通块搜索，返回 creep 实际能走到的格。
 * origin 自身通常是 spawn 等障碍格，因此从邻格起步。
 */
export function collectReachableTiles(terrain: TerrainSnapshot, blocked: ReadonlySet<string>, origin: Coord): Set<string> {
  const reachable = new Set<string>();
  const queue: Coord[] = [];
  for (const key of walkableNeighbors(terrain, blocked, origin)) {
    if (reachable.has(key)) continue;
    reachable.add(key);
    const [x, y] = key.split(",").map(Number);
    queue.push({ x, y });
  }
  while (queue.length > 0) {
    const current = queue.pop();
    if (!current) break;
    for (const key of walkableNeighbors(terrain, blocked, current)) {
      if (reachable.has(key)) continue;
      reachable.add(key);
      const [x, y] = key.split(",").map(Number);
      queue.push({ x, y });
    }
  }
  return reachable;
}

/** 目标格是否有 creep 连通块内的相邻格；没有则永远无法靠近施工点。 */
export function hasReachableNeighbor(reachable: ReadonlySet<string>, pos: Coord): boolean {
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx === 0 && dy === 0) continue;
      const x = pos.x + dx;
      const y = pos.y + dy;
      if (x < 1 || x > 48 || y < 1 || y > 48) continue;
      if (reachable.has(positionKey(x, y))) return true;
    }
  }
  return false;
}

const EMPTY_KEYS: ReadonlySet<string> = new Set<string>();

function addNeighborKeys(target: Set<string>, pos: Coord): void {
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx === 0 && dy === 0) continue;
      const x = pos.x + dx;
      const y = pos.y + dy;
      if (x < 1 || x > 48 || y < 1 || y > 48) continue;
      target.add(positionKey(x, y));
    }
  }
}

/**
 * 建造禁区：每个 source 与 controller 的 8 邻域，加上完整路径的路径格。
 * incomplete 路径只到不了目标，不能代表真实通道，直接忽略。
 */
export function collectForbidden(sources: readonly Coord[], controller: Coord | undefined, paths: readonly PathResult[]): Set<string> {
  const forbidden = new Set<string>();
  for (const source of sources) addNeighborKeys(forbidden, source);
  if (controller) addNeighborKeys(forbidden, controller);
  for (const result of paths) {
    if (result.incomplete) continue;
    for (const position of result.path) forbidden.add(positionKey(position.x, position.y));
  }
  return forbidden;
}

/**
 * extension 候选：距 spawn 2-3 格、plain、未占用、不在禁区。
 * 2-3 格内不够时扩到 4 格。按距离升序，其次 y、x，保证结果确定。
 */
export function findExtensionPositions(
  terrain: TerrainSnapshot,
  occupied: ReadonlySet<string>,
  spawn: Coord,
  limit: number,
  forbidden: ReadonlySet<string> = EMPTY_KEYS,
  accessible?: (pos: Coord) => boolean,
  preferAdjacentTo?: ReadonlySet<string>,
  requireAdjacent = false,
): Coord[] {
  if (limit <= 0) return [];

  const candidates: Array<Coord & { range: number }> = [];
  const collectRange = (minRange: number, maxRange: number) => {
    for (let dy = -maxRange; dy <= maxRange; dy += 1) {
      for (let dx = -maxRange; dx <= maxRange; dx += 1) {
        const x = spawn.x + dx;
        const y = spawn.y + dy;
        if (x < 1 || x > 48 || y < 1 || y > 48) continue;

        const range = Math.max(Math.abs(dx), Math.abs(dy));
        if (range < minRange || range > maxRange) continue;

        const key = positionKey(x, y);
        if (!terrain.plain.has(key) || occupied.has(key) || forbidden.has(key)) continue;
        if (requireAdjacent && (!preferAdjacentTo || !isAdjacentToKeySet({ x, y }, preferAdjacentTo))) continue;
        if (accessible && !accessible({ x, y })) continue;

        candidates.push({ x, y, range });
      }
    }
  };

  collectRange(2, 3);
  if (candidates.length < limit) collectRange(4, 4);
  if (candidates.length < limit) collectRange(5, 5);
  if (candidates.length < limit) collectRange(6, 6);

  const adjacent = (candidate: Coord): number => (preferAdjacentTo && isAdjacentToKeySet(candidate, preferAdjacentTo) ? 0 : 1);
  candidates.sort((a, b) => a.range - b.range || adjacent(a) - adjacent(b) || a.y - b.y || a.x - b.x);
  return candidates.slice(0, limit).map(({ x, y }) => ({ x, y }));
}

/** tower 候选：plain、未占用，优先靠近 spawn 与 controller 连线的中点。 */
export function findTowerPosition(
  terrain: TerrainSnapshot,
  occupied: ReadonlySet<string>,
  spawn: Coord,
  controller: Coord,
  forbidden: ReadonlySet<string> = EMPTY_KEYS,
  accessible?: (pos: Coord) => boolean,
  preferAdjacentTo?: ReadonlySet<string>,
  requireAdjacent = false,
): Coord | undefined {
  const midX = (spawn.x + controller.x) / 2;
  const midY = (spawn.y + controller.y) / 2;

  let best: Coord | undefined;
  let bestScore = Infinity;
  let bestSpawnRange = Infinity;
  let bestAdjacent = false;

  for (let y = 1; y <= 48; y += 1) {
    for (let x = 1; x <= 48; x += 1) {
      if (!isBuildable(terrain, occupied, x, y)) continue;
      if (forbidden.has(positionKey(x, y))) continue;
      if (accessible && !accessible({ x, y })) continue;

      const score = (x - midX) ** 2 + (y - midY) ** 2;
      if (requireAdjacent && (!preferAdjacentTo || !isAdjacentToKeySet({ x, y }, preferAdjacentTo))) continue;
      const spawnRange = rangeBetween({ x, y }, spawn);
      const adjacent = preferAdjacentTo !== undefined && isAdjacentToKeySet({ x, y }, preferAdjacentTo);
      const better =
        score < bestScore ||
        (score === bestScore && adjacent && !bestAdjacent) ||
        (score === bestScore && adjacent === bestAdjacent && spawnRange < bestSpawnRange);
      if (better) {
        best = { x, y };
        bestScore = score;
        bestSpawnRange = spawnRange;
        bestAdjacent = adjacent;
      }
    }
  }

  return best;
}

/** storage 候选：plain、未占用，离 spawn 最近。 */
export function findStoragePosition(
  terrain: TerrainSnapshot,
  occupied: ReadonlySet<string>,
  spawn: Coord,
  forbidden: ReadonlySet<string> = EMPTY_KEYS,
  accessible?: (pos: Coord) => boolean,
  preferAdjacentTo?: ReadonlySet<string>,
  requireAdjacent = false,
): Coord | undefined {
  let best: Coord | undefined;
  let bestRange = Infinity;
  let bestAdjacent = false;

  for (let y = 1; y <= 48; y += 1) {
    for (let x = 1; x <= 48; x += 1) {
      if (!isBuildable(terrain, occupied, x, y)) continue;
      if (forbidden.has(positionKey(x, y))) continue;
      if (accessible && !accessible({ x, y })) continue;

      const range = rangeBetween({ x, y }, spawn);
      if (requireAdjacent && (!preferAdjacentTo || !isAdjacentToKeySet({ x, y }, preferAdjacentTo))) continue;
      const adjacent = preferAdjacentTo !== undefined && isAdjacentToKeySet({ x, y }, preferAdjacentTo);
      if (range < bestRange || (range === bestRange && adjacent && !bestAdjacent)) {
        best = { x, y };
        bestRange = range;
        bestAdjacent = adjacent;
      }
    }
  }

  return best;
}

const terrainSnapshotCache = new Map<string, TerrainSnapshot>();

/**
 * 采集房间地形快照；地形永不变化，按房间永久缓存（与 findTerrainMasks 共用一次读取）。
 * 蓝图与程序化布局都会调用，缓存后每 tick 规划只剩 Set 查找。
 */
export function collectTerrainSnapshot(room: Room): TerrainSnapshot {
  const cached = terrainSnapshotCache.get(room.name);
  if (cached) return cached;

  const masks = findTerrainMasks(room);
  const plain = new Set<string>();
  const swamp = new Set<string>();
  const wall = new Set<string>();

  for (let y = 1; y <= 48; y += 1) {
    for (let x = 1; x <= 48; x += 1) {
      const key = positionKey(x, y);
      const mask = masks[y * 50 + x];
      if (mask & TERRAIN_MASK_WALL) wall.add(key);
      else if (mask & TERRAIN_MASK_SWAMP) swamp.add(key);
      else plain.add(key);
    }
  }

  const snapshot: TerrainSnapshot = { plain, swamp, wall };
  terrainSnapshotCache.set(room.name, snapshot);
  return snapshot;
}

const TARGET_ORDER: readonly TargetType[] = ["extension", "tower", "storage"];

/** 房间出口：边界上无 wall 地形的格子；horizontal 表示 W/E 出口，vertical 表示 N/S 出口。 */
export interface ExitInfo {
  points: Coord[];
  horizontal: boolean;
  vertical: boolean;
}

export function collectExits(room: Room): ExitInfo {
  const terrain = room.getTerrain();
  const points: Coord[] = [];
  let horizontal = false;
  let vertical = false;

  for (let index = 0; index <= 49; index += 1) {
    if (!(terrain.get(index, 0) & TERRAIN_MASK_WALL)) {
      points.push({ x: index, y: 0 });
      vertical = true;
    }
    if (!(terrain.get(index, 49) & TERRAIN_MASK_WALL)) {
      points.push({ x: index, y: 49 });
      vertical = true;
    }
    if (!(terrain.get(0, index) & TERRAIN_MASK_WALL)) {
      points.push({ x: 0, y: index });
      horizontal = true;
    }
    if (!(terrain.get(49, index) & TERRAIN_MASK_WALL)) {
      points.push({ x: 49, y: index });
      horizontal = true;
    }
  }

  return { points, horizontal, vertical };
}

/** 主菱形网半径：出口只在 E/W 时沿 E-W 拉长，只在 N/S 时沿 N-S 拉长。 */
export function latticeRadii(exits: ExitInfo): { x: number; y: number } {
  if (exits.horizontal && !exits.vertical) return { x: LATTICE_LONG_AXIS, y: LATTICE_SHORT_AXIS };
  if (exits.vertical && !exits.horizontal) return { x: LATTICE_SHORT_AXIS, y: LATTICE_LONG_AXIS };
  return { x: LATTICE_CORE_RADIUS, y: LATTICE_CORE_RADIUS };
}

/** 布局自检：spawn/extension/tower/storage/lab 必须与规划 road 的 Chebyshev 距离恰好为 1。 */
export interface LayoutGap {
  id: string;
  structureType: string;
  x: number;
  y: number;
}

const COVERED_STRUCTURE_TYPES = new Set<string>(["spawn", "extension", "tower", "storage", "lab"]);

export function auditLayoutCoverage(structures: ReadonlyArray<{ id: string; structureType: string; pos: Coord }>, roadKeys: ReadonlySet<string>): LayoutGap[] {
  const gaps: LayoutGap[] = [];
  for (const structure of structures) {
    if (!COVERED_STRUCTURE_TYPES.has(structure.structureType)) continue;
    if (isAdjacentToKeySet(structure.pos, roadKeys)) continue;
    gaps.push({ id: structure.id, structureType: structure.structureType, x: structure.pos.x, y: structure.pos.y });
  }
  return gaps;
}

export type BuildTarget = TargetType;

/** 建造优先级：extension > tower > storage（road 只由人工布局，不自动创建）。 */
export const BUILD_PRIORITY: readonly BuildTarget[] = ["extension", "tower", "storage"];

/** 蓝图负责的结构类型：extension/road/container 完全按蓝图补建，通用规划器不再插手。 */
const BLUEPRINT_OWNED_TARGETS: Record<TargetType, boolean> = { extension: true, tower: false, storage: false };

/**
 * 蓝图房间在蓝图完成后由通用规划器补齐的目标：tower、storage，
 * 以及未来任何不属于蓝图的类型（从 TARGET_ORDER 派生，新增类型时由 Record 强制补位）。
 */
const BLUEPRINT_MAINTENANCE_TARGETS: readonly TargetType[] = TARGET_ORDER.filter((type) => !BLUEPRINT_OWNED_TARGETS[type]);

/** 意外失败（非 RCL 不足 / 非位置不可用）每个房间每种类型只记录一次。 */
const loggedBuildFailures = new Set<string>();

/**
 * 上次规划没有产出（没新建、没清理工地）时的输入签名。
 * 签名相同说明影响铺路与选址的输入没变，重算必然得到同样结果，直接跳过每 tick 的
 * 地形快照、PathFinder 与候选扫描。
 * 签名包含身份而非数量：阻挡结构的 type + 位置（排序）、己方结构与工地的 id（排序）、
 * spawn id 与各目标数量。只比数量会漏掉「工地完成 + 新工地创建」「结构拆了在别处重建」
 * 这类数量不变但位置/身份变化的输入。
 */
const planSignatures = new Map<string, string>();

/** 最近一次布局自检的缺口签名；只在缺口变化时 log，避免每 tick 刷屏。 */
const layoutAuditLog = new Map<string, string>();

function planSignature(state: RoomState, targets: StructureTargets, types: readonly TargetType[]): string {
  const blocking = findBlockingStructures(state.room)
    .map((structure) => `${structure.structureType}@${structure.pos.x},${structure.pos.y}`)
    .sort()
    .join("|");
  const structures = state.structures
    .map((structure) => structure.id)
    .sort()
    .join(",");
  const sites = state.constructionSites
    .map((site) => site.id)
    .sort()
    .join(",");
  const spawn = state.spawns[0]?.id ?? "";
  // 本次规划负责的类型与目标数量：蓝图房间只算 tower/storage，不能与完整规划共用签名。
  const wanted = types.map((type) => `${type}=${targets[type]}`).join(",");
  return `${blocking}#${structures}#${sites}#${spawn}#${wanted}`;
}

function structureConstant(type: TargetType): BuildableStructureConstant {
  if (type === "extension") return STRUCTURE_EXTENSION;
  if (type === "tower") return STRUCTURE_TOWER;
  return STRUCTURE_STORAGE;
}

function countBuilt(state: RoomState, type: TargetType): number {
  const structureType = structureConstant(type);
  let count = 0;
  for (const structure of state.structures) {
    if (structure.structureType === structureType) count += 1;
  }
  for (const site of state.constructionSites) {
    if (site.structureType === structureType) count += 1;
  }
  return count;
}

/** 占用集合的输入：所有会阻止放工地或铺路的坐标来源。 */
export interface Positioned {
  pos: Coord;
}

export interface OccupiedPositions {
  blockingStructures: readonly Positioned[];
  structures: readonly Positioned[];
  constructionSites: readonly Positioned[];
  roads: readonly Positioned[];
  containers: readonly Positioned[];
  sources: readonly Positioned[];
  controller: Positioned | undefined;
  minerals: readonly Positioned[];
}

/**
 * 纯函数：阻挡结构、己方 structures（含 road）、工地、road、source、controller、mineral 的坐标并集。
 * road 可行走，不在 blocking structure 里，需要单独传入。
 */
export function collectOccupiedKeys(input: OccupiedPositions): Set<string> {
  const occupied = new Set<string>();
  const lists = [input.blockingStructures, input.structures, input.constructionSites, input.roads, input.containers, input.sources, input.minerals];
  for (const list of lists) {
    for (const item of list) occupied.add(positionKey(item.pos.x, item.pos.y));
  }
  if (input.controller) occupied.add(positionKey(input.controller.pos.x, input.controller.pos.y));
  return occupied;
}

/** 阻挡结构 + 己方 structures + 工地 + road/container/source/controller/mineral 的占用坐标。 */
function collectOccupied(state: RoomState, roads?: readonly Positioned[]): Set<string> {
  return collectOccupiedKeys({
    blockingStructures: findBlockingStructures(state.room),
    structures: state.structures,
    constructionSites: state.constructionSites,
    // road/container 可行走，可能不在 FIND_MY_STRUCTURES 里；显式补齐，避免新工地反复选到这些格。
    roads: roads ?? state.room.find(FIND_STRUCTURES, { filter: (structure) => structure.structureType === STRUCTURE_ROAD }),
    containers: state.containers,
    sources: state.sources,
    controller: state.room.controller,
    minerals: state.room.find(FIND_MINERALS),
  });
}

/**
 * 布局矩阵：road 1 / plain 2 / swamp 10；所有墙与阻挡结构 255。
 * 不再自动拆墙：墙由玩家手动规划/拆除，规划路径只走可通行格。
 */
function buildLayoutMatrix(state: RoomState, terrain: TerrainSnapshot): CostMatrix {
  const matrix = new PathFinder.CostMatrix();
  for (let y = 0; y <= 49; y += 1) {
    for (let x = 0; x <= 49; x += 1) {
      const key = positionKey(x, y);
      if (x === 0 || x === 49 || y === 0 || y === 49 || terrain.wall.has(key)) matrix.set(x, y, 255);
      else if (terrain.swamp.has(key)) matrix.set(x, y, 10);
      else matrix.set(x, y, 2);
    }
  }

  // 已建成 road 降为 1；可走类型工地（road 等）按所在地形计费，不可走类型工地 255。
  for (const key of collectRoadKeys(state.room.find(FIND_STRUCTURES))) {
    const [x, y] = key.split(",").map(Number);
    matrix.set(x, y, 1);
  }

  for (const structure of findBlockingStructures(state.room)) {
    matrix.set(structure.pos.x, structure.pos.y, 255);
  }

  // 工地按建成后的结构判断：可走结构（road/container/rampart/extractor）不阻挡，其余 255。
  for (const key of collectBlockingConstructionSiteKeys(state.constructionSites)) {
    const [x, y] = key.split(",").map(Number);
    matrix.set(x, y, 255);
  }

  for (const source of state.sources) matrix.set(source.pos.x, source.pos.y, 255);
  const controller = state.room.controller;
  if (controller) matrix.set(controller.pos.x, controller.pos.y, 255);
  for (const mineral of state.room.find(FIND_MINERALS)) matrix.set(mineral.pos.x, mineral.pos.y, 255);

  return matrix;
}

/**
 * X 型骨架：spawn/source/controller 两两取 PathFinder 路径（range 1），
 * 再按矩阵成本做视线拉直，减少拐弯；直线不得增加成本，也不能穿过 255。
 */
function computeLayoutPaths(state: RoomState, spawn: StructureSpawn, terrain: TerrainSnapshot): LayoutPath[] {
  const matrix = buildLayoutMatrix(state, terrain);
  const roomCallback = (roomName: string): CostMatrix | boolean => (roomName === state.room.name ? matrix : false);

  const nodes: RoomPosition[] = [spawn.pos, ...state.sources.map((source) => source.pos)];
  const controller = state.room.controller;
  if (controller) nodes.push(controller.pos);

  const paths: LayoutPath[] = [];
  for (const [from, to] of nodePairs(nodes)) {
    // source/controller 本体可能不可站立；range 1 让终点落在相邻可站格。
    const result = PathFinder.search(from, { pos: to, range: 1 }, { plainCost: 1, swampCost: 1, maxRooms: 1, roomCallback });
    const points: Coord[] = [from, ...result.path];
    const path = result.incomplete
      ? points
      : straightenPath(
          points,
          (point) => matrix.get(point.x, point.y) < 255,
          (point) => matrix.get(point.x, point.y),
          (x, y) => ({ x, y }),
        );
    paths.push({ path, cost: result.cost, incomplete: result.incomplete });
  }
  return paths;
}

/** 已有 road 结构与 road 工地坐标。 */
function collectRoadPositions(state: RoomState): Set<string> {
  const roads = new Set<string>();
  const built = state.room.find(FIND_STRUCTURES, { filter: (structure) => structure.structureType === STRUCTURE_ROAD });
  for (const structure of built) {
    roads.add(positionKey(structure.pos.x, structure.pos.y));
  }
  for (const site of state.constructionSites) {
    if (site.structureType === STRUCTURE_ROAD) roads.add(positionKey(site.pos.x, site.pos.y));
  }
  return roads;
}

/** 走廊端点：spawn、所有 source、controller 自身格不铺 road。 */
function collectEndpoints(state: RoomState, spawn: StructureSpawn): Coord[] {
  const endpoints: Coord[] = [spawn.pos];
  for (const source of state.sources) endpoints.push(source.pos);
  const controller = state.room.controller;
  if (controller) endpoints.push(controller.pos);
  return endpoints;
}

/**
 * 只清理落在建造禁区内的 extension 工地；tower/storage 工地不动。
 * "extension" 与 STRUCTURE_EXTENSION 同值，保持纯函数可在测试中调用。
 */
export function shouldRemoveExtensionSite(site: { structureType: string; pos: { x: number; y: number } }, forbidden: ReadonlySet<string>): boolean {
  return site.structureType === "extension" && forbidden.has(positionKey(site.pos.x, site.pos.y));
}

/** 依次尝试候选坐标，成功创建一个工地即返回；每 tick 最多一个。 */
function tryCreate(room: Room, positions: readonly Coord[], structureType: BuildableStructureConstant): boolean {
  let unexpected: ScreepsReturnCode | undefined;

  for (const position of positions) {
    const result = room.createConstructionSite(position.x, position.y, structureType);
    if (result === OK) return true;

    // RCL 不足与位置不可用（已被占用/重复）是预期内的，不记录。
    if (result !== ERR_RCL_NOT_ENOUGH && result !== ERR_INVALID_TARGET && result !== ERR_INVALID_ARGS && unexpected === undefined) {
      unexpected = result;
    }
  }

  if (unexpected !== undefined) {
    const key = `${room.name}:${structureType}:${unexpected}`;
    if (!loggedBuildFailures.has(key)) {
      loggedBuildFailures.add(key);
      console.log(`[build] ${room.name} ${structureType} failed: ${unexpected}`);
    }
  }
  return false;
}

/** 寻路可站立性判定用的阻挡格：阻挡结构 + 建成后不可走的工地 + source/controller/mineral。 */
function collectAccessBlocked(state: RoomState): Set<string> {
  const blocked = new Set<string>();
  for (const structure of findBlockingStructures(state.room)) {
    blocked.add(positionKey(structure.pos.x, structure.pos.y));
  }
  for (const key of collectBlockingConstructionSiteKeys(state.constructionSites)) blocked.add(key);
  for (const source of state.sources) blocked.add(positionKey(source.pos.x, source.pos.y));
  const controller = state.room.controller;
  if (controller) blocked.add(positionKey(controller.pos.x, controller.pos.y));
  for (const mineral of state.room.find(FIND_MINERALS)) blocked.add(positionKey(mineral.pos.x, mineral.pos.y));
  return blocked;
}

/**
 * 蓝图分支的跳过签名：结构数、己方工地数、road/container 数、蓝图容器数、RCL 任一变化才重新扫描/排序蓝图。
 * 蓝图容器数也纳入签名，代码热更新撤掉/增加容器时不会沿用旧缓存。
 * 每 tick 最多一个动作；数量不变且上一轮没有动作时，重算必然还是 “none”。
 */
function blueprintPlanSignature(state: RoomState, blueprint: RoomBlueprint, mySiteCount: number, roadCount: number): string {
  const rcl = state.room.controller?.level ?? 0;
  const containers = state.containers
    .map(({ pos }) => positionKey(pos.x, pos.y))
    .sort()
    .join(";");
  const extensions = state.structures
    .filter(({ structureType }) => structureType === STRUCTURE_EXTENSION)
    .map(({ pos }) => positionKey(pos.x, pos.y))
    .sort()
    .join(";");
  return `blueprint:${blueprint.rcl}:${rcl}:${state.structures.length}:${mySiteCount}:${roadCount}:${containers}:${extensions}`;
}

/**
 * 固定蓝图模式：每 tick 最多一个动作（清理一个旧工地，或创建一个蓝图工地）。
 * 蓝图优先于 manualLayout，因此同一房间接入蓝图后程序化布局/手动短路都不再影响它。
 * 返回本 tick 是否执行了蓝图动作；false 表示蓝图已无待办（或签名确认无待办），
 * 调用方可以继续跑通用规划器补齐蓝图不管的 tower/storage。
 */
function planBlueprintConstruction(state: RoomState, blueprint: RoomBlueprint): boolean {
  // 蓝图缓存用独立键：与通用规划器同房同签名空间会互相覆盖，
  // 尤其是蓝图缓存的 “none” 不能让后续的 tower/storage 阶段被跳过。
  const cacheKey = `blueprint:${state.room.name}`;
  // 己方工地数直接来自本 tick 快照，避免再 find 一次 FIND_MY_CONSTRUCTION_SITES。
  let mySiteCount = 0;
  for (const site of state.constructionSites) {
    if (site.my) mySiteCount += 1;
  }
  // road/container 是中立结构，不在 FIND_MY_STRUCTURES 里；签名必须包含它们，否则掉落后仍会命中缓存。
  // 无 roads 快照时用 -1 占位，避免签名检查前额外 find 一次。
  const signature = blueprintPlanSignature(state, blueprint, mySiteCount, state.roads?.length ?? -1);
  if (planSignatures.get(cacheKey) === signature) return false;

  const terrain = collectTerrainSnapshot(state.room);
  const roads = state.roads ?? (state.room.find(FIND_STRUCTURES, { filter: (structure) => structure.structureType === STRUCTURE_ROAD }) as StructureRoad[]);
  const built = collectOccupied(state, roads);
  const sites: BlueprintSite[] = state.constructionSites
    .filter(({ my }) => my)
    .map((site) => ({
      id: site.id,
      structureType: site.structureType,
      x: site.pos.x,
      y: site.pos.y,
    }));
  const rcl = state.room.controller?.level ?? 0;
  const extensions = state.structures.filter(({ structureType }) => structureType === STRUCTURE_EXTENSION);
  const action = nextBlueprintAction(
    blueprint,
    built,
    sites,
    terrain,
    mySiteCount,
    {
      rcl,
      roads: new Set(roads.map(({ pos }) => `${pos.x},${pos.y}`)),
      containers: new Set(state.containers.map(({ pos }) => `${pos.x},${pos.y}`)),
      extensionSlots: { limit: getStructureTargets(rcl).extension, built: new Map(extensions.map(({ id, pos }) => [positionKey(pos.x, pos.y), id])) },
    },
    expansionRoadKeys(state.room.name),
  );

  if (action.kind === "remove") {
    const site = state.constructionSites.find((candidate) => candidate.id === action.siteId);
    if (!site) return true;
    const result = site.remove();
    if (result !== OK) {
      console.log(`[blueprint] ${state.room.name} remove ${action.structureType}@${action.x},${action.y} failed: ${result}`);
    }
    return true;
  }

  if (action.kind === "retireExtension") {
    const extension = extensions.find(({ id }) => id === action.structureId);
    if (!extension || state.hostiles.length > 0) return true;
    const result = extension.destroy();
    if (result !== OK) {
      const key = `blueprint:${state.room.name}:retire:${extension.id}`;
      if (!loggedBuildFailures.has(key)) {
        loggedBuildFailures.add(key);
        console.log(`[blueprint] ${state.room.name} retire extension@${action.x},${action.y} failed: ${result}`);
      }
    }
    return true;
  }

  if (action.kind === "build") {
    if (!tryCreate(state.room, [{ x: action.x, y: action.y }], action.structureType)) {
      // 输入未变且创建失败时会每 tick 重试；记录一次即可看到卡住的蓝图格。
      const key = `blueprint:${state.room.name}:${action.structureType}:${action.x},${action.y}`;
      if (!loggedBuildFailures.has(key)) {
        loggedBuildFailures.add(key);
        console.log(`[blueprint] ${state.room.name} create ${action.structureType}@${action.x},${action.y} failed`);
      }
    }
    return true;
  }

  // 本 tick 没有任何动作：输入不变时不必重复扫描/排序蓝图。
  planSignatures.set(cacheKey, signature);
  return false;
}

/**
 * 通用目标规划：按 types 指定类型补建工地（每 tick 最多一个），并清理这些类型的旧工地。
 * 普通房间传 TARGET_ORDER（extension/tower/storage）；蓝图房间只传 BLUEPRINT_MAINTENANCE_TARGETS，
 * 蓝图内的 extension/road/container 仍完全由蓝图分支负责，不会被这里重复规划或清理。
 */
function planStructureTargets(
  state: RoomState,
  spawn: StructureSpawn,
  controller: StructureController | undefined,
  targets: StructureTargets,
  types: readonly TargetType[],
): void {
  const plansExtension = types.includes("extension");
  const plansTower = types.includes("tower");
  const hasMissing = types.some((type) => targets[type] > countBuilt(state, type));
  const hasExtensionSite = plansExtension && state.constructionSites.some((site) => site.structureType === STRUCTURE_EXTENSION);
  if (!hasMissing && !hasExtensionSite) return;

  // 上 tick 没有任何产出且输入没变：重算只会得到同样的结果，直接跳过。
  const signature = planSignature(state, targets, types);
  if (planSignatures.get(state.room.name) === signature) return;

  // 只在需要放新工地或检查旧工地时计算地形、路径与禁区。
  const terrain = collectTerrainSnapshot(state.room);
  const paths = computeLayoutPaths(state, spawn, terrain);
  // 主干 = 两族 45° 菱形网格；节点对走廊保证可达。出口内侧 6 格不铺网（节点访问格除外）。
  const exits = collectExits(state.room);
  const radii = latticeRadii(exits);
  const accessPoints: Coord[] = [spawn.pos, ...state.sources.map((source) => source.pos)];
  if (controller) accessPoints.push(controller.pos);
  const spawnAccess = [spawn.pos];
  const spawnRing: Coord[] = [];
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx === 0 && dy === 0) continue;
      const x = spawn.pos.x + dx;
      const y = spawn.pos.y + dy;
      if (x < 1 || x > 48 || y < 1 || y > 48) continue;
      spawnRing.push({ x, y });
    }
  }
  const lattice = [
    ...diamondLattice(spawn.pos, radii.x, radii.y, LATTICE_STEP).filter(
      (cell) => !isWithinDistance(cell, exits.points, EXIT_BUFFER) || isWithinDistance(cell, spawnAccess, 1),
    ),
    ...spawnRing,
  ];
  const skeleton = mergeCorridorPaths(paths, collectEndpoints(state, spawn), spawn.pos, lattice).filter(
    (cell) => isWithinDistance(cell, accessPoints, 1) || !isWithinDistance(cell, exits.points, EXIT_BUFFER),
  );
  const forbidden = collectForbidden(
    state.sources.map((source) => source.pos),
    controller?.pos,
    paths,
  );
  // 菱形网格同样是规划中的 road：建筑不能压上去，否则 X 骨架会被建筑截断。
  const layoutForbidden = new Set(forbidden);
  for (const cell of skeleton) layoutForbidden.add(positionKey(cell.x, cell.y));
  const roads = collectRoadPositions(state);

  const accessBlocked = collectAccessBlocked(state);
  const reachable = collectReachableTiles(terrain, accessBlocked, spawn.pos);
  const accessible = (pos: Coord) => hasReachableNeighbor(reachable, pos);

  // 每 tick 最多清理 1 个工地：extension 检查禁区与可达性；tower 只检查禁区；storage 不动。
  for (const site of state.constructionSites) {
    const forbiddenSite = layoutForbidden.has(positionKey(site.pos.x, site.pos.y));
    if (site.structureType === STRUCTURE_EXTENSION && plansExtension) {
      if (forbiddenSite || !accessible(site.pos)) {
        site.remove();
        return;
      }
    } else if (site.structureType === STRUCTURE_TOWER && plansTower && forbiddenSite) {
      site.remove();
      return;
    }
  }

  const occupied = collectOccupied(state);
  const roadAdjacent = buildLayoutKeySet(skeleton);
  for (const key of roads) roadAdjacent.add(key);
  // 骨架里被墙/建筑占用的格永远不会变成 road，不能用来满足“建筑距 road 恰好 1”。
  for (const cell of skeleton) {
    const key = positionKey(cell.x, cell.y);
    if (!roads.has(key) && occupied.has(key)) roadAdjacent.delete(key);
  }

  // 自检：已建成建筑是否都能与规划 road（骨架或已有 road/工地）Chebyshev 相邻。
  const gaps = auditLayoutCoverage(state.structures, roadAdjacent);
  if (gaps.length === 0) {
    layoutAuditLog.delete(state.room.name);
  } else {
    const gapSignature = gaps
      .map((gap) => `${gap.id}@${gap.x},${gap.y}`)
      .sort()
      .join(",");
    if (layoutAuditLog.get(state.room.name) !== gapSignature) {
      layoutAuditLog.set(state.room.name, gapSignature);
      console.log(`[layout] ${state.room.name} uncovered: ${gapSignature}`);
    }
  }

  for (const type of BUILD_PRIORITY) {
    if (!types.includes(type)) continue;
    const missing = targets[type] - countBuilt(state, type);
    if (missing <= 0) continue;

    // W22N18 规则：建筑必须与 road 的 Chebyshev 距离恰好为 1，且不能压在骨架格上。
    let candidates: Coord[] = [];
    if (type === "extension") {
      candidates = findExtensionPositions(terrain, occupied, spawn.pos, missing, layoutForbidden, accessible, roadAdjacent, true);
    } else if (type === "tower") {
      if (!controller) continue;
      const position = findTowerPosition(terrain, occupied, spawn.pos, controller.pos, layoutForbidden, accessible, roadAdjacent, true);
      if (position) candidates = [position];
    } else {
      const position = findStoragePosition(terrain, occupied, spawn.pos, layoutForbidden, accessible, roadAdjacent, true);
      if (position) candidates = [position];
    }

    if (candidates.length > 0 && tryCreate(state.room, candidates, structureConstant(type))) return;
  }

  // 本 tick 没有新建/清理工地：输入不变就不必重复计算。
  planSignatures.set(state.room.name, signature);
}

/**
 * 跨房增援路独立于固定蓝图：从近端向远端每 tick 补一个 road 工地。
 * 路线未完成时返回 true，本 tick 不再执行迁移/蓝图，保证“先修路”。
 */
function planExpansionRoad(state: RoomState): boolean {
  if (state.room.memory.expansionRoad !== true) return false;
  const route = EXPANSION_ROADS[state.room.name];
  if (!route) return false;
  const built = new Set((state.roads ?? []).map((road) => positionKey(road.pos.x, road.pos.y)));
  if (route.every((point) => built.has(positionKey(point.x, point.y)))) {
    delete state.room.memory.expansionRoad;
    return false;
  }
  if (state.constructionSites.filter(({ my }) => my).length >= CONSTRUCTION_SITE_LIMIT) return true;
  const siteKeys = new Set(state.constructionSites.map((site) => positionKey(site.pos.x, site.pos.y)));
  const terrain = state.room.getTerrain();
  for (const point of route) {
    const key = positionKey(point.x, point.y);
    if (built.has(key) || siteKeys.has(key)) continue;
    if (terrain.get(point.x, point.y) & TERRAIN_MASK_WALL) continue;
    tryCreate(state.room, [point], STRUCTURE_ROAD);
    return true;
  }
  return true;
}

/**
 * 每房每 tick 最多创建一个工地，优先级 extension → tower → storage。
 * 主干是 spawn 周边 45° 菱形网格 + spawn/source/controller 两两走廊，用于决定建筑邻接位置；
 * 程序化布局不自动创建 road；固定蓝图或玩家手动放置除外。不规划 wall/rampart。
 * 蓝图房间在蓝图无待办后只补建蓝图不负责的 tower/storage，extension/road/container 始终以蓝图为准。
 */
export function planConstruction(state: RoomState): void {
  if (state.room.name === WEST_ROOM) {
    planWestConstruction(state);
    return;
  }
  if (planExpansionRoad(state)) return;
  const targets = getStructureTargets(state.room.controller?.level ?? 0);
  const spawn = state.spawns[0];
  const controller = state.room.controller;
  if (!spawn) return;
  const migration = state.logistics?.rcl4Action ?? nextRcl4Action(state);
  if (migration) {
    if (migration.kind === "build") {
      tryCreate(state.room, [migration], migration.type);
    } else if (migration.kind === "remove") {
      const result = migration.site.remove();
      if (result !== OK) console.log(`[blueprint] ${state.room.name} remove ${migration.site.id} failed: ${result}`);
    } else if (migration.kind === "retire" && state.hostiles.length === 0) {
      const result = migration.structure.destroy();
      if (result !== OK) console.log(`[blueprint] ${state.room.name} retire ${migration.structure.id} failed: ${result}`);
    } else if (migration.kind === "complete") {
      planStructureTargets(state, spawn, controller, targets, ["tower"]);
    }
    return;
  }
  // 固定蓝图优先：即使房间设置了 manualLayout，也按蓝图补建/清理。
  const blueprint = ROOM_BLUEPRINTS[state.room.name];
  if (blueprint) {
    // 蓝图还有动作时本 tick 只执行它；蓝图完成后才轮到 tower/storage 维护。
    if (planBlueprintConstruction(state, blueprint)) return;
    planStructureTargets(state, spawn, controller, targets, BLUEPRINT_MAINTENANCE_TARGETS);
    return;
  }
  // 手动布局：完全跳过自动工地创建、旧工地清理与布局自检。
  if (state.room.memory.manualLayout === true) return;

  planStructureTargets(state, spawn, controller, targets, TARGET_ORDER);
}

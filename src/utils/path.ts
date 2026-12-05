import { findBlockingStructures, isWalkableStructureType } from "../room/roomState.js";
import { getMovementReservation, registerMovementStep, shouldDetour } from "./traffic.js";

/** 与 RoomPosition 解耦的坐标；纯函数与 RoomPosition 都满足该结构。 */
export interface PathPoint {
  x: number;
  y: number;
}

export type TerrainKind = "road" | "plain" | "swamp";

/**
 * 每格、每个非 MOVE 部件的疲劳：road 1、plain 2、swamp 10。
 * 每 tick 每个 MOVE 部件恢复 2 点疲劳，因此每格耗时 = max(1, fatigue / (2m))。
 */
export const TILE_FATIGUE: Readonly<Record<TerrainKind, number>> = {
  road: 1,
  plain: 2,
  swamp: 10,
};

/** body 部件计数：MOVE 数决定每 tick 的疲劳恢复，非 MOVE 数决定每格疲劳。 */
export interface BodyPartCounts {
  moveParts: number;
  nonMoveParts: number;
}

/** 一次遍历得到 MOVE 与非 MOVE 部件数；同时支持 BodyPartConstant[] 与 creep.body（对象数组）。 */
export function countBodyParts(body: ReadonlyArray<BodyPartConstant | { type: string }>): BodyPartCounts {
  let moveParts = 0;
  for (const part of body) {
    const type = typeof part === "string" ? part : part.type;
    if (type === "move") moveParts += 1;
  }
  return { moveParts, nonMoveParts: body.length - moveParts };
}

/** body 中 MOVE 部件数量；没有 MOVE 时返回 0。 */
export function countMoveParts(body: ReadonlyArray<BodyPartConstant | { type: string }>): number {
  return countBodyParts(body).moveParts;
}

/** body 中非 MOVE 部件数量；每格疲劳只由非 MOVE 部件产生（与 cargo 无关）。 */
export function countNonMoveParts(body: ReadonlyArray<BodyPartConstant | { type: string }>): number {
  return countBodyParts(body).nonMoveParts;
}

/**
 * 单格耗时，按 2m 整数缩放以保留 PathFinder 的整数成本：
 * ticks = ceil(fatigue(terrain) * 非MOVE部件数 / (2 * MOVE部件数))，cost = ticks * 2m。
 * 每 tick 每个 MOVE 部件恢复 2 点疲劳；按 ceil 计 tick 后，road/plain/swamp 的相对耗时
 * 与真实疲劳一致（旧模型 max(2m, fatigue) 会低估多非 MOVE 部件的沼泽/平原耗时）。
 * 缩放不改变同一 body 内路径总耗时的排序；`nonMoveParts` 缺省为 1，兼容只传 moveParts 的旧调用。
 */
export function tileTimeCost(moveParts: number, kind: TerrainKind, nonMoveParts = 1): number {
  const moves = Math.max(0, moveParts);
  const nonMoves = Math.max(0, nonMoveParts);
  // 没有 MOVE 的 body 无法移动，仍返回有限的疲劳值，避免矩阵出现 0/NaN。
  if (moves === 0) return TILE_FATIGUE[kind] * Math.max(1, nonMoves);
  const scale = 2 * moves;
  const ticks = Math.max(1, Math.ceil((TILE_FATIGUE[kind] * nonMoves) / scale));
  return ticks * scale;
}

/**
 * 移动矩阵里 road 的 1 点优惠，仅用于“真实耗时相同”时的 tie-break。
 * 不改 `tileTimeCost`：真实 road/plain 同耗时，但 PathFinder 会优先选 road，
 * 避免等成本解随其它 creep 位置变化而切过 plain、来回折线。
 */
export const ROAD_TIE_BREAK_DISCOUNT = 1;

/** 移动矩阵单格成本；只有 road 应用 tie-break 优惠，真实耗时查询仍用 tileTimeCost。 */
export function movementTileCost(moveParts: number, kind: TerrainKind, nonMoveParts = 1): number {
  if (kind !== "road") return tileTimeCost(moveParts, kind, nonMoveParts);
  return Math.max(1, tileTimeCost(moveParts, "road", nonMoveParts) - ROAD_TIE_BREAK_DISCOUNT);
}

/** 路径耗时；调用方决定是否包含起点（PathFinder 的 cost 不包含起点）。 */
export function pathCost(points: readonly PathPoint[], costAt: (point: PathPoint) => number): number {
  let total = 0;
  for (const point of points) total += costAt(point);
  return total;
}

/**
 * 8 邻接直线，优先走对角：先 45° 斜行，再用一条正交线补足剩余距离。
 * 相比 Bresenham，这条线在任意斜率下最多 1 次转向；Bresenham 的浅斜线会逐格交替，
 * 被拉直后反而制造大量转向（线上实测 spawn→source 出现 6-7 个转向）。
 */
export function linePoints(from: PathPoint, to: PathPoint): PathPoint[] {
  const points: PathPoint[] = [{ x: from.x, y: from.y }];
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const stepX = Math.sign(dx);
  const stepY = Math.sign(dy);
  const diagonal = Math.min(Math.abs(dx), Math.abs(dy));

  let x = from.x;
  let y = from.y;
  for (let step = 0; step < diagonal; step += 1) {
    x += stepX;
    y += stepY;
    points.push({ x, y });
  }
  while (x !== to.x || y !== to.y) {
    if (x !== to.x) x += stepX;
    else y += stepY;
    points.push({ x, y });
  }
  return points;
}

function stepDirection(from: PathPoint, to: PathPoint): { x: number; y: number } | undefined {
  const dx = Math.sign(to.x - from.x);
  const dy = Math.sign(to.y - from.y);
  if (dx === 0 && dy === 0) return undefined;
  return { x: dx, y: dy };
}

/** 路径方向变化次数；连续重复点忽略。用于断言「拉直减少转向」。 */
export function countTurns(points: readonly PathPoint[]): number {
  let turns = 0;
  let previous: { x: number; y: number } | undefined;
  for (let index = 1; index < points.length; index += 1) {
    const direction = stepDirection(points[index - 1], points[index]);
    if (!direction) continue;
    if (previous && (direction.x !== previous.x || direction.y !== previous.y)) turns += 1;
    previous = direction;
  }
  return turns;
}

const NO_DIRECTION = 8;

/** 8 邻接方向编号 0..7，按 dy+1 / dx+1 编码；中心格 4 不会出现在一步移动中。 */
function directionIndex(from: PathPoint, to: PathPoint): number {
  return (Math.sign(to.y - from.y) + 1) * 3 + (Math.sign(to.x - from.x) + 1);
}

interface StraightenState {
  cost: number;
  turns: number;
  previous: number;
  previousDirection: number;
}

function isBetterState(candidate: StraightenState, current: StraightenState | undefined): boolean {
  if (!current) return true;
  if (candidate.cost !== current.cost) return candidate.cost < current.cost;
  return candidate.turns < current.turns;
}

/**
 * 视线拉直：在「总耗时不增加、不穿 255」的前提下，选择转向最少的捷径组合。
 * 每一条捷径都是一条最多 1 次转向的 8 邻接直线；动态规划按 (格, 入方向) 保存
 * 最小耗时，耗时相同再比转向数，因此不会为了少拐弯绕进沼泽或增加行程。
 * 返回拐点序列；提交给移动前需要 expandWaypoints。
 */
export function straightenWaypoints<T extends PathPoint>(
  points: readonly T[],
  isWalkable: (point: PathPoint) => boolean,
  costAt: (point: PathPoint) => number,
): T[] {
  if (points.length <= 2) return points.slice();

  const count = points.length;
  const best: Array<Array<StraightenState | undefined>> = Array.from({ length: count }, () => Array.from({ length: 9 }, () => undefined));
  best[0][NO_DIRECTION] = { cost: 0, turns: 0, previous: -1, previousDirection: NO_DIRECTION };

  for (let anchor = 0; anchor < count - 1; anchor += 1) {
    for (let incoming = 0; incoming <= NO_DIRECTION; incoming += 1) {
      const state = best[anchor][incoming];
      if (!state) continue;

      for (let candidate = anchor + 1; candidate < count; candidate += 1) {
        const line = linePoints(points[anchor], points[candidate]);
        let lineCost = 0;
        let blocked = false;
        // 起点可能是 spawn/source 等不可站立的节点，不检查也不计成本；只校验实际经过的格。
        for (let index = 1; index < line.length; index += 1) {
          const point = line[index];
          if (!isWalkable(point)) {
            blocked = true;
            break;
          }
          lineCost += costAt(point);
        }
        if (blocked) continue;

        let originalCost = 0;
        for (let index = anchor + 1; index <= candidate; index += 1) originalCost += costAt(points[index]);
        if (lineCost > originalCost) continue;

        const firstDirection = directionIndex(line[0], line[1]);
        const lastDirection = directionIndex(line[line.length - 2], line[line.length - 1]);
        const joinTurns = incoming === NO_DIRECTION || incoming === firstDirection ? 0 : 1;
        const next: StraightenState = {
          cost: state.cost + lineCost,
          turns: state.turns + joinTurns + countTurns(line),
          previous: anchor,
          previousDirection: incoming,
        };
        if (isBetterState(next, best[candidate][lastDirection])) best[candidate][lastDirection] = next;
      }
    }
  }

  let endDirection = NO_DIRECTION;
  let endState: StraightenState | undefined;
  for (let direction = 0; direction <= NO_DIRECTION; direction += 1) {
    const state = best[count - 1][direction];
    if (!state) continue;
    if (isBetterState(state, endState)) {
      endState = state;
      endDirection = direction;
    }
  }
  if (!endState) return points.slice();

  const indices: number[] = [];
  let index = count - 1;
  let direction = endDirection;
  while (index > 0) {
    indices.push(index);
    const state = best[index][direction];
    if (!state) break;
    index = state.previous;
    direction = state.previousDirection;
  }
  indices.push(0);
  indices.reverse();
  return indices.map((pointIndex) => points[pointIndex]);
}

/**
 * 把拐点序列展开成 8 邻接路径，供 moveByPath 使用。
 * 直线段的中间格由 createPoint 生成；段端点复用原对象，避免不必要的分配。
 */
export function expandWaypoints<T extends PathPoint>(waypoints: readonly T[], createPoint: (x: number, y: number) => T): T[] {
  if (waypoints.length <= 1) return waypoints.slice();

  const expanded: T[] = [waypoints[0]];
  for (let index = 1; index < waypoints.length; index += 1) {
    const line = linePoints(waypoints[index - 1], waypoints[index]);
    for (let pointIndex = 1; pointIndex < line.length; pointIndex += 1) {
      const point = line[pointIndex];
      expanded.push(pointIndex === line.length - 1 ? waypoints[index] : createPoint(point.x, point.y));
    }
  }
  return expanded;
}

/** 拉直 + 展开为可直接移动的 8 邻接路径。 */
export function straightenPath<T extends PathPoint>(
  points: readonly T[],
  isWalkable: (point: PathPoint) => boolean,
  costAt: (point: PathPoint) => number,
  createPoint: (x: number, y: number) => T,
): T[] {
  return expandWaypoints(straightenWaypoints(points, isWalkable, costAt), createPoint);
}

function pointKey(point: PathPoint): string {
  return `${point.x},${point.y}`;
}

/** 纯函数：从路径中的当前格开始取剩余段；当前格不在路径上返回 undefined。 */
export function pathRemainder<T extends PathPoint>(path: readonly T[], pos: PathPoint): T[] | undefined {
  const index = path.findIndex((point) => point.x === pos.x && point.y === pos.y);
  return index < 0 ? undefined : path.slice(index);
}

/** 纯函数：只收集已建成 road 的坐标；工地不在 FIND_STRUCTURES 里，不降疲劳。 */
export function collectRoadKeys(structures: ReadonlyArray<{ structureType: string; pos: PathPoint }>): Set<string> {
  const keys = new Set<string>();
  for (const structure of structures) {
    if (structure.structureType === "road") keys.add(pointKey(structure.pos));
  }
  return keys;
}

/** 纯函数：工地按建成后的结构判断；road/container/rampart/extractor 工地可走。 */
export function isWalkableConstructionSiteType(structureType: string): boolean {
  return isWalkableStructureType(structureType);
}

/** 纯函数：只收集建成后会阻挡的 construction site 坐标；可走结构工地不阻挡。 */
export function collectBlockingConstructionSiteKeys(sites: ReadonlyArray<{ structureType: string; pos: PathPoint }>): Set<string> {
  const keys = new Set<string>();
  for (const site of sites) {
    if (!isWalkableConstructionSiteType(site.structureType)) keys.add(pointKey(site.pos));
  }
  return keys;
}

const roadCache = new Map<string, { tick: number; keys: ReadonlySet<string> }>();

/** 每 tick 每房只找一次已建成 road；只认 road 结构，不认 road 工地。 */
export function findBuiltRoadKeys(room: Room): ReadonlySet<string> {
  const cached = roadCache.get(room.name);
  if (cached && cached.tick === Game.time) return cached.keys;
  const keys = collectRoadKeys(room.find(FIND_STRUCTURES));
  roadCache.set(room.name, { tick: Game.time, keys });
  return keys;
}

const staticBlockerCache = new Map<string, { tick: number; keys: ReadonlySet<string> }>();

/** source / controller / mineral 所在格不可站立，也不能被直线拉直穿过。 */
export function findStaticBlockerKeys(room: Room): ReadonlySet<string> {
  const cached = staticBlockerCache.get(room.name);
  if (cached && cached.tick === Game.time) return cached.keys;
  const keys = new Set<string>();
  for (const source of room.find(FIND_SOURCES)) keys.add(pointKey(source.pos));
  const controller = room.controller;
  if (controller) keys.add(pointKey(controller.pos));
  for (const mineral of room.find(FIND_MINERALS)) keys.add(pointKey(mineral.pos));
  staticBlockerCache.set(room.name, { tick: Game.time, keys });
  return keys;
}

const terrainMaskCache = new Map<string, Uint8Array>();

/**
 * 房间地形 mask（50×50 行优先）；地形永不变化，按房间永久缓存。
 * 移动矩阵与建造快照共用同一份读取结果，不再每 tick 逐格调用 room.getTerrain()。
 */
export function findTerrainMasks(room: Room): Uint8Array {
  const cached = terrainMaskCache.get(room.name);
  if (cached) return cached;
  const masks = new Uint8Array(50 * 50);
  const terrain = room.getTerrain();
  for (let y = 0; y <= 49; y += 1) {
    for (let x = 0; x <= 49; x += 1) masks[y * 50 + x] = terrain.get(x, y);
  }
  terrainMaskCache.set(room.name, masks);
  return masks;
}

const blockingSiteCache = new Map<string, { tick: number; keys: ReadonlySet<string> }>();

/** 引擎阻挡进入己方障碍结构的工地，敌方工地仍可通行。 */
function findBlockingConstructionSiteKeys(room: Room): ReadonlySet<string> {
  const cached = blockingSiteCache.get(room.name);
  if (cached && cached.tick === Game.time) return cached.keys;
  const keys = new Set<string>();
  for (const { my, structureType, pos } of room.find(FIND_CONSTRUCTION_SITES)) {
    if (my && OBSTACLE_OBJECT_TYPES.some((type) => type === structureType)) keys.add(pointKey(pos));
  }
  blockingSiteCache.set(room.name, { tick: Game.time, keys });
  return keys;
}

const movementMatrixCache = new Map<string, { tick: number; matrix: CostMatrix }>();
const movementPathCache = new Map<string, CachedPath>();
let movementCachesTick = -1;

/** 移动缓存只服务当前 tick；跨 tick 全清，避免按 creep/目标/body 无限增长。 */
function resetMovementCachesIfNewTick(tick: number): void {
  if (tick === movementCachesTick) return;
  movementCachesTick = tick;
  movementMatrixCache.clear();
  movementPathCache.clear();
  // 跨 tick 复用缓存不能清空，只丢弃超过复用上限的条目。
  for (const [creepId, cached] of reusablePathCache) {
    if (tick - cached.createdTick > PATH_REUSE_MAX_TICKS) reusablePathCache.delete(creepId);
  }
}

/**
 * 共享移动成本矩阵（每房 / 每 body / 每 tick 只建一次）：
 * - 地形成本 = `movementTileCost(moveParts, kind, nonMoveParts)`：按真实疲劳 ceil 到 tick，
 *   再乘 2m 缩放；已建成 road 在真实耗时上减 1，仅作同耗时 tie-break；
 * - 所有阻挡结构（含墙，物理上仍不可穿）与 source/controller/mineral 设 255；
 * - 己方障碍型工地设 255，road/container 等可走工地按所在地形计费；
 * - creep 和装货预留只影响本 tick 的实际走法。
 */
export function buildMovementMatrix(room: Room, moveParts: number, nonMoveParts = 1): CostMatrix {
  resetMovementCachesIfNewTick(Game.time);
  const cacheKey = `${room.name}:${moveParts}:${nonMoveParts}`;
  const cached = movementMatrixCache.get(cacheKey);
  if (cached && cached.tick === Game.time) return cached.matrix;

  const matrix = new PathFinder.CostMatrix();
  const masks = findTerrainMasks(room);
  const roads = findBuiltRoadKeys(room);
  const roadCost = movementTileCost(moveParts, "road", nonMoveParts);
  const plainCost = movementTileCost(moveParts, "plain", nonMoveParts);
  const swampCost = movementTileCost(moveParts, "swamp", nonMoveParts);

  for (let y = 0; y <= 49; y += 1) {
    for (let x = 0; x <= 49; x += 1) {
      const mask = masks[y * 50 + x];
      let cost: number;
      if (mask & TERRAIN_MASK_WALL) cost = 255;
      else if (roads.has(`${x},${y}`)) cost = roadCost;
      else if (mask & TERRAIN_MASK_SWAMP) cost = swampCost;
      else cost = plainCost;
      matrix.set(x, y, cost);
    }
  }

  for (const structure of findBlockingStructures(room)) {
    matrix.set(structure.pos.x, structure.pos.y, 255);
  }
  for (const key of findBlockingConstructionSiteKeys(room)) {
    const [x, y] = key.split(",").map(Number);
    matrix.set(x, y, 255);
  }
  for (const key of findStaticBlockerKeys(room)) {
    const [x, y] = key.split(",").map(Number);
    matrix.set(x, y, 255);
  }
  movementMatrixCache.set(cacheKey, { tick: Game.time, matrix });
  return matrix;
}

export interface MoveOptions {
  /** 与引擎 moveTo 一致：距离目标多少格内视为到达；调用方仍显式传 1。 */
  range?: number;
  visualizePathStyle?: PolyStyle;
}

let movementStatsTick = -1;
const movementStats: MovementStats = { pathCalls: 0, turns: 0, maxTurns: 0 };

function resetMovementStatsIfNewTick(tick: number): void {
  if (tick === movementStatsTick) return;
  movementStatsTick = tick;
  movementStats.pathCalls = 0;
  movementStats.turns = 0;
  movementStats.maxTurns = 0;
}

function recordPath(path: readonly PathPoint[] | undefined): void {
  resetMovementStatsIfNewTick(Game.time);
  movementStats.pathCalls += 1;
  if (!path) return;
  const turns = countTurns(path);
  movementStats.turns += turns;
  movementStats.maxTurns = Math.max(movementStats.maxTurns, turns);
}

/** 本 tick 的路径转向统计；由 main 写入 Memory.stats，跨 tick 取不到时返回零值。 */
export function getMovementStats(): MovementStats {
  if (movementStatsTick !== Game.time) return { pathCalls: 0, turns: 0, maxTurns: 0 };
  return { pathCalls: movementStats.pathCalls, turns: movementStats.turns, maxTurns: movementStats.maxTurns };
}

/** 连续多少 tick 原地不动且无疲劳，才尝试脱困。 */
export const STUCK_TICKS = 3;
const MAX_ESCAPE_ATTEMPTS = 3;

/** 明确方向号，避免测试环境缺少 Screeps 全局常量。 */
const ESCAPE_DIRECTIONS: ReadonlyArray<{ direction: DirectionConstant; dx: number; dy: number }> = [
  { direction: 1 as DirectionConstant, dx: 0, dy: -1 },
  { direction: 2 as DirectionConstant, dx: 1, dy: -1 },
  { direction: 3 as DirectionConstant, dx: 1, dy: 0 },
  { direction: 4 as DirectionConstant, dx: 1, dy: 1 },
  { direction: 5 as DirectionConstant, dx: 0, dy: 1 },
  { direction: 6 as DirectionConstant, dx: -1, dy: 1 },
  { direction: 7 as DirectionConstant, dx: -1, dy: 0 },
  { direction: 8 as DirectionConstant, dx: -1, dy: -1 },
];

/** 纯函数：记录“同格 + 零疲劳”的连续 tick 数；移动或疲劳恢复时清零。 */
export function updateStuckMemory(previous: StuckMemory | undefined, pos: PathPoint, fatigue: number): StuckMemory {
  const sameSpot = fatigue === 0 && previous !== undefined && previous.x === pos.x && previous.y === pos.y;
  return {
    x: pos.x,
    y: pos.y,
    ticks: sameSpot ? previous.ticks + 1 : 0,
    attempts: sameSpot ? previous.attempts : 0,
  };
}

/** 纯函数：在 8 邻接可走格中选脱困方向；有 goal 时优先走能缩短 Chebyshev 距离的格。 */
export function pickEscapeDirection(
  pos: PathPoint,
  isWalkable: (point: PathPoint) => boolean,
  goal?: PathPoint,
  random: () => number = Math.random,
): DirectionConstant | undefined {
  const walkable = ESCAPE_DIRECTIONS.map(({ direction, dx, dy }) => ({ direction, point: { x: pos.x + dx, y: pos.y + dy } })).filter(({ point }) =>
    isWalkable(point),
  );
  if (walkable.length === 0) return undefined;

  let choices = walkable;
  if (goal) {
    const currentDistance = Math.max(Math.abs(pos.x - goal.x), Math.abs(pos.y - goal.y));
    let bestDistance = currentDistance;
    let bestManhattan = Infinity;
    const closer: typeof walkable = [];
    for (const candidate of walkable) {
      const distance = Math.max(Math.abs(candidate.point.x - goal.x), Math.abs(candidate.point.y - goal.y));
      if (distance >= currentDistance) continue;
      const manhattan = Math.abs(candidate.point.x - goal.x) + Math.abs(candidate.point.y - goal.y);
      if (distance < bestDistance || (distance === bestDistance && manhattan < bestManhattan)) {
        bestDistance = distance;
        bestManhattan = manhattan;
        closer.length = 0;
        closer.push(candidate);
      } else if (distance === bestDistance && manhattan === bestManhattan) {
        closer.push(candidate);
      }
    }
    if (closer.length > 0) choices = closer;
  }

  const index = Math.min(choices.length - 1, Math.floor(random() * choices.length));
  return choices[index].direction;
}

interface CachedPath {
  tick: number;
  /** undefined 表示本 tick 已确认无完整路径。 */
  path: RoomPosition[] | undefined;
}

/** 拉直路径的跨 tick 复用上限；超过后强制重新寻路。 */
export const PATH_REUSE_MAX_TICKS = 50;

interface ReusablePath {
  goalKey: string;
  range: number;
  path: RoomPosition[];
  createdTick: number;
}

const reusablePathCache = new Map<string, ReusablePath>();

function findReusableMovementPath(creep: Creep, goalKey: string, range: number, matrix: CostMatrix): RoomPosition[] | undefined {
  const cached = reusablePathCache.get(creep.id);
  if (!cached) return undefined;
  if (cached.goalKey !== goalKey || cached.range !== range || Game.time - cached.createdTick > PATH_REUSE_MAX_TICKS) {
    reusablePathCache.delete(creep.id);
    return undefined;
  }

  const remainder = pathRemainder(cached.path, creep.pos);
  if (!remainder || remainder.length <= 1) {
    reusablePathCache.delete(creep.id);
    return undefined;
  }

  // 只检查实际经过的格；当前格不检查，目标格可能是 range 1 的工地/结构。
  for (let index = 1; index < remainder.length; index += 1) {
    if (matrix.get(remainder[index].x, remainder[index].y) >= 255) {
      reusablePathCache.delete(creep.id);
      return undefined;
    }
  }
  return remainder;
}

function findMovementPath(creep: Creep, goal: RoomPosition, range: number, matrix: CostMatrix, avoidOccupied: boolean): RoomPosition[] | undefined {
  const key = `${creep.room.name}|${creep.id}|${creep.pos.x},${creep.pos.y}|${goal.x},${goal.y}|${range}|${avoidOccupied}`;
  const cached = movementPathCache.get(key);
  if (cached && cached.tick === Game.time) return cached.path;

  // 目标可能是 255 的墙/结构格：range 1 让 PathFinder 停在相邻格，目标格本身不参与路径。
  // 不再对路径做视线拉直：PathFinder 的输出已经是 8 邻接连续路径，直接交给 moveByPath；
  // 拉直是 O(n²) 级别的 DP，放在每 tick 的移动热路径上不值得（straightenPath 仍供布局使用）。
  const result = PathFinder.search(
    creep.pos,
    { pos: goal, range },
    { plainCost: 1, swampCost: 1, maxRooms: 1, roomCallback: (roomName) => (roomName === creep.room.name ? matrix : false) },
  );
  const path = result.incomplete || result.path.length === 0 ? undefined : [creep.pos, ...result.path];

  recordPath(path);
  movementPathCache.set(key, { tick: Game.time, path });
  return path;
}

function isRoomPosition(target: RoomObject | RoomPosition): target is RoomPosition {
  return "pos" in target === false;
}

/**
 * 连续 STUCK_TICKS 原地且零疲劳时，优先朝目标方向随机走向一个相邻可走格。
 * 最多连续尝试 MAX_ESCAPE_ATTEMPTS 次；之后清掉标记，下一轮重新计数，
 * 不会在同一 tick 内反复重算同一条路径。
 */
function tryEscape(creep: Creep, stuck: StuckMemory, goal: RoomPosition, matrix: CostMatrix): ScreepsReturnCode | undefined {
  if (stuck.ticks < STUCK_TICKS) return undefined;
  const direction = pickEscapeDirection(creep.pos, ({ x, y }) => x >= 0 && x < 50 && y >= 0 && y < 50 && matrix.get(x, y) < 255, goal);
  if (direction === undefined) {
    stuck.attempts += 1;
    if (stuck.attempts >= MAX_ESCAPE_ATTEMPTS) delete creep.memory.stuck;
    return undefined;
  }

  const result = creep.move(direction);
  if (result !== OK && result !== ERR_TIRED && result !== ERR_BUSY) {
    stuck.attempts += 1;
    if (stuck.attempts >= MAX_ESCAPE_ATTEMPTS) delete creep.memory.stuck;
    return undefined;
  }
  stuck.ticks = 0;
  stuck.attempts += 1;
  if (stuck.attempts >= MAX_ESCAPE_ATTEMPTS) delete creep.memory.stuck;
  return result;
}

function buildTrafficMatrix(creep: Creep, matrix: CostMatrix): CostMatrix {
  const trafficMatrix = matrix.clone();
  const reserved = getMovementReservation(creep.room.name);
  if (reserved) trafficMatrix.set(reserved.x, reserved.y, 255);
  for (const type of [FIND_CREEPS, FIND_POWER_CREEPS] as const) {
    for (const other of creep.room.find(type)) {
      if (other.id !== creep.id) trafficMatrix.set(other.pos.x, other.pos.y, 255);
    }
  }
  return trafficMatrix;
}

const PARKING_RADIUS = 3;

/** 空闲 creep 只在踩着道路时移动，停到附近可达的空闲非道路格。 */
export function parkCreepOffRoad(creep: Creep, plannedRoads: ReadonlySet<string>): void {
  if (creep.fatigue > 0) return;
  const roads = findBuiltRoadKeys(creep.room);
  const current = pointKey(creep.pos);
  if (!roads.has(current) && !plannedRoads.has(current)) return;

  const { moveParts, nonMoveParts } = countBodyParts(creep.body);
  const matrix = buildTrafficMatrix(creep, buildMovementMatrix(creep.room, moveParts, nonMoveParts));
  const goals: Array<{ pos: RoomPosition; range: 0 }> = [];
  const { x: originX, y: originY } = creep.pos;
  for (let y = Math.max(0, originY - PARKING_RADIUS - 1); y <= Math.min(49, originY + PARKING_RADIUS + 1); y += 1) {
    for (let x = Math.max(0, originX - PARKING_RADIUS - 1); x <= Math.min(49, originX + PARKING_RADIUS + 1); x += 1) {
      if (Math.max(Math.abs(x - originX), Math.abs(y - originY)) > PARKING_RADIUS) {
        matrix.set(x, y, 255);
        continue;
      }
      const key = `${x},${y}`;
      if (x > 0 && x < 49 && y > 0 && y < 49 && matrix.get(x, y) < 255 && !roads.has(key) && !plannedRoads.has(key)) {
        goals.push({ pos: new RoomPosition(x, y, creep.room.name), range: 0 });
      }
    }
  }
  if (goals.length === 0) return;

  const result = PathFinder.search(creep.pos, goals, { plainCost: 1, swampCost: 1, maxRooms: 1, roomCallback: () => matrix });
  const path = result.incomplete ? undefined : [creep.pos, ...result.path];
  recordPath(path);
  const next = path?.[1];
  if (next && creep.move(creep.pos.getDirectionTo(next)) === OK) registerMovementStep(creep, next);
}

/** 临时绕行只提交一步，下一 tick 继续按道路成本决定走法。 */
function detourMovement(creep: Creep, goal: RoomPosition, range: number, matrix: CostMatrix, stuck: StuckMemory, style?: PolyStyle): ScreepsReturnCode {
  const trafficMatrix = buildTrafficMatrix(creep, matrix);
  const path = findMovementPath(creep, goal, range, trafficMatrix, true);
  if (path) {
    const next = path[1];
    if (style) creep.room.visual.poly([creep.pos, next], style);
    return creep.move(creep.pos.getDirectionTo(next));
  }
  return tryEscape(creep, stuck, goal, trafficMatrix) ?? ERR_NO_PATH;
}

/** 统一移动入口：复用道路路线，逐 tick 处理下一步的占位。 */
export function moveCreepTo(creep: Creep, target: RoomObject | RoomPosition, options: MoveOptions = {}): ScreepsReturnCode {
  const range = options.range ?? 0;
  const goal = isRoomPosition(target) ? target : target.pos;
  if (goal.roomName !== creep.room.name) return creep.moveTo(goal, { ...options, range });

  if (creep.pos.getRangeTo(goal) <= range) {
    delete creep.memory.stuck;
    reusablePathCache.delete(creep.id);
    return OK;
  }
  if (creep.spawning) return ERR_BUSY;

  const stuck = updateStuckMemory(creep.memory.stuck, creep.pos, creep.fatigue);
  creep.memory.stuck = stuck;
  if (creep.fatigue > 0) return ERR_TIRED;

  const { moveParts, nonMoveParts } = countBodyParts(creep.body);
  const matrix = buildMovementMatrix(creep.room, moveParts, nonMoveParts);
  const goalKey = `${creep.room.name}:${goal.x},${goal.y}`;
  let path = findReusableMovementPath(creep, goalKey, range, matrix);
  if (!path) {
    path = findMovementPath(creep, goal, range, matrix, false);
    if (path) reusablePathCache.set(creep.id, { goalKey, range, path, createdTick: Game.time });
  }

  if (!path) {
    if (stuck.ticks < STUCK_TICKS) return ERR_NO_PATH;
    return tryEscape(creep, stuck, goal, buildTrafficMatrix(creep, matrix)) ?? ERR_NO_PATH;
  }

  const next = path[1];
  const style = options.visualizePathStyle;
  const reserved = getMovementReservation(creep.room.name);
  if (reserved && next.x === reserved.x && next.y === reserved.y) return detourMovement(creep, goal, range, matrix, stuck, style);

  const result = creep.moveByPath(path);
  if (result === ERR_NOT_FOUND) reusablePathCache.delete(creep.id);
  if (result === OK) {
    const recover =
      stuck.ticks >= STUCK_TICKS
        ? () => {
            if (shouldDetour(creep, next)) detourMovement(creep, goal, range, matrix, stuck, style);
          }
        : undefined;
    registerMovementStep(creep, next, recover);
    if (style) creep.room.visual.poly(path, style);
  }
  return result;
}

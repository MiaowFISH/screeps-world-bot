import { findBlockingStructures, isWalkableStructureType } from "../room/roomState.js";
import { coordKey, tileIndex, type Coord } from "./coord.js";
import { getMovementReservation, registerMovementStep, shouldDetour } from "./traffic.js";

export type PathPoint = Coord;
export type TerrainKind = "road" | "plain" | "swamp";

export const TILE_FATIGUE: Readonly<Record<TerrainKind, number>> = { road: 1, plain: 2, swamp: 10 };
export const ROAD_TIE_BREAK_DISCOUNT = 1;
export const STUCK_TICKS = 3;
export const PATH_REUSE_MAX_TICKS = 50;

export function countBodyParts(body: ReadonlyArray<BodyPartConstant | { type: string }>): { moveParts: number; nonMoveParts: number } {
  let moveParts = 0;
  for (const part of body) if ((typeof part === "string" ? part : part.type) === "move") moveParts += 1;
  return { moveParts, nonMoveParts: body.length - moveParts };
}

export function tileTimeCost(moveParts: number, kind: TerrainKind, nonMoveParts = 1): number {
  const moves = Math.max(0, moveParts);
  const nonMoves = Math.max(0, nonMoveParts);
  if (moves === 0) return TILE_FATIGUE[kind] * Math.max(1, nonMoves);
  const scale = 2 * moves;
  return Math.max(1, Math.ceil((TILE_FATIGUE[kind] * nonMoves) / scale)) * scale;
}

export function movementTileCost(moveParts: number, kind: TerrainKind, nonMoveParts = 1): number {
  return kind === "road" ? Math.max(1, tileTimeCost(moveParts, "road", nonMoveParts) - ROAD_TIE_BREAK_DISCOUNT) : tileTimeCost(moveParts, kind, nonMoveParts);
}

export function countTurns(points: readonly PathPoint[]): number {
  let turns = 0;
  let prevDx = 0;
  let prevDy = 0;
  let hasPrev = false;
  for (let i = 1; i < points.length; i += 1) {
    const dx = Math.sign(points[i].x - points[i - 1].x);
    const dy = Math.sign(points[i].y - points[i - 1].y);
    if (dx === 0 && dy === 0) continue;
    if (hasPrev && (dx !== prevDx || dy !== prevDy)) turns += 1;
    prevDx = dx;
    prevDy = dy;
    hasPrev = true;
  }
  return turns;
}

export function pathRemainder<T extends PathPoint>(path: readonly T[], pos: PathPoint): T[] | undefined {
  const index = path.findIndex((p) => p.x === pos.x && p.y === pos.y);
  return index < 0 ? undefined : path.slice(index);
}

export function collectRoadKeys(structures: ReadonlyArray<{ structureType: string; pos: PathPoint }>): Set<string> {
  const keys = new Set<string>();
  for (const s of structures) if (s.structureType === "road") keys.add(coordKey(s.pos));
  return keys;
}

export function isWalkableConstructionSiteType(structureType: string): boolean {
  return isWalkableStructureType(structureType);
}

export function collectBlockingConstructionSiteKeys(sites: ReadonlyArray<{ structureType: string; pos: PathPoint }>): Set<string> {
  const keys = new Set<string>();
  for (const s of sites) if (!isWalkableStructureType(s.structureType)) keys.add(coordKey(s.pos));
  return keys;
}

interface RoomRoadSnapshot {
  tick: number;
  keys: ReadonlySet<string>;
  mask: Uint8Array;
  signature: string;
}

const roadCache = new Map<string, RoomRoadSnapshot>();
const blockingSiteCache = new Map<string, { tick: number; coords: Coord[]; signature: string }>();
const staticBlockerCache = new Map<string, { keys: ReadonlySet<string>; coords: Coord[] }>();
const terrainMaskCache = new Map<string, Uint8Array>();
const movementMatrixCache = new Map<string, { signature: string; matrix: CostMatrix }>();
const movementPathCache = new Map<string, { tick: number; path: RoomPosition[] | undefined }>();
const reusablePathCache = new Map<string, { goalKey: string; range: number; path: RoomPosition[]; createdTick: number }>();
let movementCachesTick = -1;

/** 由 collectRoomState 单次扫描后注入，避免寻路再次触发 room.find。 */
export function primeRoomPathCache(
  roomName: string,
  roads: readonly StructureRoad[],
  sites: readonly ConstructionSite[],
  blockingStructures: readonly AnyStructure[],
): void {
  const mask = new Uint8Array(2500);
  const keys = new Set<string>();
  let roadHash = roads.length;
  for (const road of roads) {
    const idx = tileIndex(road.pos.x, road.pos.y);
    mask[idx] = 1;
    keys.add(coordKey(road.pos));
    roadHash = (roadHash * 31 + idx) | 0;
  }
  let blockHash = blockingStructures.length;
  for (const s of blockingStructures) blockHash = (blockHash * 31 + tileIndex(s.pos.x, s.pos.y)) | 0;
  const siteCoords: Coord[] = [];
  let siteHash = 0;
  for (const s of sites) {
    if (s.my && OBSTACLE_OBJECT_TYPES.some((t) => t === s.structureType)) {
      siteCoords.push({ x: s.pos.x, y: s.pos.y });
      siteHash = (siteHash * 31 + tileIndex(s.pos.x, s.pos.y)) | 0;
    }
  }
  const signature = `${roadHash}:${blockHash}:${siteCoords.length}:${siteHash}`;
  roadCache.set(roomName, { tick: Game.time, keys, mask, signature });
  blockingSiteCache.set(roomName, { tick: Game.time, coords: siteCoords, signature });
}

function getRoadSnapshot(room: Room): RoomRoadSnapshot {
  const cached = roadCache.get(room.name);
  if (cached && cached.tick === Game.time) return cached;
  const mask = new Uint8Array(2500);
  const keys = new Set<string>();
  let hash = 0;
  for (const s of room.find(FIND_STRUCTURES)) {
    if (s.structureType !== STRUCTURE_ROAD) continue;
    const idx = tileIndex(s.pos.x, s.pos.y);
    mask[idx] = 1;
    keys.add(coordKey(s.pos));
    hash = (hash * 31 + idx) | 0;
  }
  const snap: RoomRoadSnapshot = { tick: Game.time, keys, mask, signature: `r:${keys.size}:${hash}` };
  roadCache.set(room.name, snap);
  return snap;
}

export function findBuiltRoadKeys(room: Room): ReadonlySet<string> {
  return getRoadSnapshot(room).keys;
}

function getStaticBlockers(room: Room): { keys: ReadonlySet<string>; coords: Coord[] } {
  const cached = staticBlockerCache.get(room.name);
  if (cached) return cached;
  const keys = new Set<string>();
  const coords: Coord[] = [];
  const add = (pos: Coord) => {
    const k = coordKey(pos);
    if (!keys.has(k)) {
      keys.add(k);
      coords.push({ x: pos.x, y: pos.y });
    }
  };
  for (const s of room.find(FIND_SOURCES)) add(s.pos);
  if (room.controller) add(room.controller.pos);
  for (const m of room.find(FIND_MINERALS)) add(m.pos);
  const entry = { keys, coords };
  staticBlockerCache.set(room.name, entry);
  return entry;
}

export function findStaticBlockerKeys(room: Room): ReadonlySet<string> {
  return getStaticBlockers(room).keys;
}

export function findTerrainMasks(room: Room): Uint8Array {
  const cached = terrainMaskCache.get(room.name);
  if (cached) return cached;
  const masks = new Uint8Array(2500);
  const terrain = room.getTerrain();
  for (let y = 0; y < 50; y += 1) for (let x = 0; x < 50; x += 1) masks[tileIndex(x, y)] = terrain.get(x, y);
  terrainMaskCache.set(room.name, masks);
  return masks;
}

function getBlockingSiteCoords(room: Room): { coords: Coord[]; signature: string } {
  const cached = blockingSiteCache.get(room.name);
  if (cached && cached.tick === Game.time) return cached;
  const coords: Coord[] = [];
  let hash = 0;
  for (const { my, structureType, pos } of room.find(FIND_CONSTRUCTION_SITES)) {
    if (my && OBSTACLE_OBJECT_TYPES.some((t) => t === structureType)) {
      coords.push({ x: pos.x, y: pos.y });
      hash = (hash * 31 + tileIndex(pos.x, pos.y)) | 0;
    }
  }
  const entry = { tick: Game.time, coords, signature: `s:${coords.length}:${hash}` };
  blockingSiteCache.set(room.name, entry);
  return entry;
}

function resetPerTickPathCaches(tick: number): void {
  if (tick === movementCachesTick) return;
  movementCachesTick = tick;
  movementPathCache.clear();
  for (const [id, cached] of reusablePathCache) if (tick - cached.createdTick > PATH_REUSE_MAX_TICKS) reusablePathCache.delete(id);
}

/** 跨 tick 缓存底图矩阵 + Uint8Array(2500) 道路掩码，结构签名未变时零成本复用。 */
export function buildMovementMatrix(room: Room, moveParts: number, nonMoveParts = 1): CostMatrix {
  resetPerTickPathCaches(Game.time);
  const roadSnap = getRoadSnapshot(room);
  const blockingStructures = findBlockingStructures(room);
  const siteSnap = getBlockingSiteCoords(room);
  const signature = `${roadSnap.signature}|${blockingStructures.length}|${siteSnap.signature}`;
  const cacheKey = `${room.name}:${moveParts}:${nonMoveParts}`;
  const cached = movementMatrixCache.get(cacheKey);
  if (cached && cached.signature === signature) return cached.matrix;

  const matrix = new PathFinder.CostMatrix();
  const masks = findTerrainMasks(room);
  const roadMask = roadSnap.mask;
  const roadCost = movementTileCost(moveParts, "road", nonMoveParts);
  const plainCost = movementTileCost(moveParts, "plain", nonMoveParts);
  const swampCost = movementTileCost(moveParts, "swamp", nonMoveParts);

  for (let y = 0; y < 50; y += 1) {
    const row = y * 50;
    for (let x = 0; x < 50; x += 1) {
      const idx = row + x;
      const mask = masks[idx];
      matrix.set(x, y, mask & TERRAIN_MASK_WALL ? 255 : roadMask[idx] === 1 ? roadCost : mask & TERRAIN_MASK_SWAMP ? swampCost : plainCost);
    }
  }
  for (const s of blockingStructures) matrix.set(s.pos.x, s.pos.y, 255);
  for (const c of siteSnap.coords) matrix.set(c.x, c.y, 255);
  for (const c of getStaticBlockers(room).coords) matrix.set(c.x, c.y, 255);

  movementMatrixCache.set(cacheKey, { signature, matrix });
  return matrix;
}

export interface MoveOptions {
  range?: number;
  visualizePathStyle?: PolyStyle;
}

let movementStatsTick = -1;
const movementStats: MovementStats = { pathCalls: 0, turns: 0, maxTurns: 0 };

function recordPath(path: readonly PathPoint[] | undefined): void {
  if (Game.time !== movementStatsTick) {
    movementStatsTick = Game.time;
    movementStats.pathCalls = movementStats.turns = movementStats.maxTurns = 0;
  }
  movementStats.pathCalls += 1;
  if (!path) return;
  const turns = countTurns(path);
  movementStats.turns += turns;
  movementStats.maxTurns = Math.max(movementStats.maxTurns, turns);
}

export function getMovementStats(): MovementStats {
  return movementStatsTick === Game.time ? { ...movementStats } : { pathCalls: 0, turns: 0, maxTurns: 0 };
}

const MAX_ESCAPE_ATTEMPTS = 3;
const DIRS: ReadonlyArray<readonly [DirectionConstant, number, number]> = [
  [1 as DirectionConstant, 0, -1],
  [2 as DirectionConstant, 1, -1],
  [3 as DirectionConstant, 1, 0],
  [4 as DirectionConstant, 1, 1],
  [5 as DirectionConstant, 0, 1],
  [6 as DirectionConstant, -1, 1],
  [7 as DirectionConstant, -1, 0],
  [8 as DirectionConstant, -1, -1],
];

export function updateStuckMemory(prev: StuckMemory | undefined, pos: PathPoint, fatigue: number): StuckMemory {
  const same = fatigue === 0 && prev !== undefined && prev.x === pos.x && prev.y === pos.y;
  return { x: pos.x, y: pos.y, ticks: same ? prev.ticks + 1 : 0, attempts: same ? prev.attempts : 0 };
}

export function pickEscapeDirection(
  pos: PathPoint,
  isWalkable: (point: PathPoint) => boolean,
  goal?: PathPoint,
  random: () => number = Math.random,
): DirectionConstant | undefined {
  const walkable = DIRS.map(([direction, dx, dy]) => ({ direction, point: { x: pos.x + dx, y: pos.y + dy } })).filter(({ point }) => isWalkable(point));
  if (walkable.length === 0) return undefined;
  let choices = walkable;
  if (goal) {
    const cur = Math.max(Math.abs(pos.x - goal.x), Math.abs(pos.y - goal.y));
    let bestD = cur;
    let bestM = Infinity;
    const closer: typeof walkable = [];
    for (const c of walkable) {
      const d = Math.max(Math.abs(c.point.x - goal.x), Math.abs(c.point.y - goal.y));
      if (d >= cur) continue;
      const m = Math.abs(c.point.x - goal.x) + Math.abs(c.point.y - goal.y);
      if (d < bestD || (d === bestD && m < bestM)) {
        bestD = d;
        bestM = m;
        closer.length = 0;
        closer.push(c);
      } else if (d === bestD && m === bestM) closer.push(c);
    }
    if (closer.length > 0) choices = closer;
  }
  return choices[Math.min(choices.length - 1, Math.floor(random() * choices.length))].direction;
}

function findReusablePath(creep: Creep, goalKey: string, range: number, matrix: CostMatrix): RoomPosition[] | undefined {
  const cached = reusablePathCache.get(creep.id);
  if (!cached || cached.goalKey !== goalKey || cached.range !== range || Game.time - cached.createdTick > PATH_REUSE_MAX_TICKS) {
    reusablePathCache.delete(creep.id);
    return undefined;
  }
  const rem = pathRemainder(cached.path, creep.pos);
  if (!rem || rem.length <= 1 || rem.slice(1).some((p) => matrix.get(p.x, p.y) >= 255)) {
    reusablePathCache.delete(creep.id);
    return undefined;
  }
  return rem;
}

function findMovementPath(creep: Creep, goal: RoomPosition, range: number, matrix: CostMatrix, avoidOccupied: boolean): RoomPosition[] | undefined {
  const key = `${creep.room.name}|${creep.id}|${creep.pos.x},${creep.pos.y}|${goal.x},${goal.y}|${range}|${avoidOccupied}`;
  const cached = movementPathCache.get(key);
  if (cached && cached.tick === Game.time) return cached.path;
  const res = PathFinder.search(
    creep.pos,
    { pos: goal, range },
    { plainCost: 1, swampCost: 1, maxRooms: 1, roomCallback: (n) => (n === creep.room.name ? matrix : false) },
  );
  const path = res.incomplete || res.path.length === 0 ? undefined : [creep.pos, ...res.path];
  recordPath(path);
  movementPathCache.set(key, { tick: Game.time, path });
  return path;
}

function tryEscape(creep: Creep, stuck: StuckMemory, goal: RoomPosition, matrix: CostMatrix): ScreepsReturnCode | undefined {
  if (stuck.ticks < STUCK_TICKS) return undefined;
  const dir = pickEscapeDirection(creep.pos, ({ x, y }) => x >= 0 && x < 50 && y >= 0 && y < 50 && matrix.get(x, y) < 255, goal);
  const res = dir !== undefined ? creep.move(dir) : undefined;
  stuck.attempts += 1;
  if (res === OK || res === ERR_TIRED || res === ERR_BUSY) stuck.ticks = 0;
  if (stuck.attempts >= MAX_ESCAPE_ATTEMPTS) delete creep.memory.stuck;
  return res === OK || res === ERR_TIRED || res === ERR_BUSY ? res : undefined;
}

function buildTrafficMatrix(creep: Creep, matrix: CostMatrix): CostMatrix {
  const tm = matrix.clone();
  const reserved = getMovementReservation(creep.room.name);
  if (reserved) tm.set(reserved.x, reserved.y, 255);
  for (const type of [FIND_CREEPS, FIND_POWER_CREEPS] as const) {
    for (const other of creep.room.find(type)) if (other.id !== creep.id) tm.set(other.pos.x, other.pos.y, 255);
  }
  return tm;
}

export function parkCreepOffRoad(creep: Creep, plannedRoads: ReadonlySet<string>, avoidCoords: readonly Coord[] = []): void {
  if (creep.fatigue > 0) return;
  const roads = findBuiltRoadKeys(creep.room);
  const cur = coordKey(creep.pos);
  const nearAvoid = (x: number, y: number): boolean => avoidCoords.some((c) => Math.max(Math.abs(x - c.x), Math.abs(y - c.y)) <= 1);
  if (!roads.has(cur) && !plannedRoads.has(cur) && !nearAvoid(creep.pos.x, creep.pos.y)) {
    delete creep.memory.stuck;
    return;
  }

  const { moveParts, nonMoveParts } = countBodyParts(creep.body);
  const matrix = buildTrafficMatrix(creep, buildMovementMatrix(creep.room, moveParts, nonMoveParts));
  const goals: Array<{ pos: RoomPosition; range: 0 }> = [];
  const { x: ox, y: oy } = creep.pos;
  for (let y = Math.max(0, oy - 4); y <= Math.min(49, oy + 4); y += 1) {
    for (let x = Math.max(0, ox - 4); x <= Math.min(49, ox + 4); x += 1) {
      if (Math.max(Math.abs(x - ox), Math.abs(y - oy)) > 3) matrix.set(x, y, 255);
      else if (x > 0 && x < 49 && y > 0 && y < 49 && matrix.get(x, y) < 255 && !roads.has(`${x},${y}`) && !plannedRoads.has(`${x},${y}`) && !nearAvoid(x, y)) {
        goals.push({ pos: new RoomPosition(x, y, creep.room.name), range: 0 });
      }
    }
  }
  if (goals.length === 0) return;
  const res = PathFinder.search(creep.pos, goals, { plainCost: 1, swampCost: 1, maxRooms: 1, roomCallback: () => matrix });
  const path = res.incomplete ? undefined : [creep.pos, ...res.path];
  recordPath(path);
  const next = path?.[1];
  if (next && creep.move(creep.pos.getDirectionTo(next)) === OK) registerMovementStep(creep, next);
}

function detourMovement(creep: Creep, goal: RoomPosition, range: number, matrix: CostMatrix, stuck: StuckMemory, style?: PolyStyle): ScreepsReturnCode {
  const tm = buildTrafficMatrix(creep, matrix);
  const path = findMovementPath(creep, goal, range, tm, true);
  if (path) {
    if (style) creep.room.visual.poly([creep.pos, path[1]], style);
    return creep.move(creep.pos.getDirectionTo(path[1]));
  }
  return tryEscape(creep, stuck, goal, tm) ?? ERR_NO_PATH;
}

/**
 * 计算 creep 沿房间静态阻挡走到 target 指定 range 内的步行步数；
 * 不可达或超过 maxSteps 时返回 undefined。与 moveCreepTo 共用底图矩阵与当 tick 路径缓存。
 */
export function measureCreepPathSteps(
  creep: Creep,
  target: RoomObject | RoomPosition,
  options: { range?: number; maxSteps?: number } = {},
): number | undefined {
  const range = options.range ?? 1;
  const goal = "pos" in target ? target.pos : target;
  if (goal.roomName !== creep.room.name) return undefined;
  const directRange = creep.pos.getRangeTo(goal);
  if (directRange <= range) return 0;
  const maxSteps = options.maxSteps ?? Infinity;
  if (directRange - range > maxSteps) return undefined;

  const { moveParts, nonMoveParts } = countBodyParts(creep.body);
  const matrix = buildMovementMatrix(creep.room, moveParts, nonMoveParts);
  const goalKey = `${creep.room.name}:${goal.x},${goal.y}`;
  const path = findReusablePath(creep, goalKey, range, matrix) ?? findMovementPath(creep, goal, range, matrix, false);
  if (!path) return undefined;
  const steps = path.length - 1;
  return steps <= maxSteps ? steps : undefined;
}

export function moveCreepTo(creep: Creep, target: RoomObject | RoomPosition, options: MoveOptions = {}): ScreepsReturnCode {
  const range = options.range ?? 0;
  const goal = "pos" in target ? target.pos : target;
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
  let path = findReusablePath(creep, goalKey, range, matrix);
  if (!path) {
    path = findMovementPath(creep, goal, range, matrix, false);
    if (path) reusablePathCache.set(creep.id, { goalKey, range, path, createdTick: Game.time });
  }
  if (!path) return stuck.ticks < STUCK_TICKS ? ERR_NO_PATH : (tryEscape(creep, stuck, goal, buildTrafficMatrix(creep, matrix)) ?? ERR_NO_PATH);

  const next = path[1];
  const style = options.visualizePathStyle;
  const reserved = getMovementReservation(creep.room.name);
  if (reserved && next.x === reserved.x && next.y === reserved.y) return detourMovement(creep, goal, range, matrix, stuck, style);

  const result = creep.moveByPath(path);
  if (result === ERR_NOT_FOUND) reusablePathCache.delete(creep.id);
  if (result === OK) {
    registerMovementStep(
      creep,
      next,
      stuck.ticks >= STUCK_TICKS ? () => shouldDetour(creep, next) && detourMovement(creep, goal, range, matrix, stuck, style) : undefined,
    );
    if (style) creep.room.visual.poly(path, style);
  }
  return result;
}

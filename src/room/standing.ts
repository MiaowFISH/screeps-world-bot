/** 站位规划只依赖坐标，便于脱离 Room 测试。 */
export interface StandPoint {
  x: number;
  y: number;
}

export interface StandTerrain {
  get(x: number, y: number): number;
}

export interface StandSite {
  pos: StandPoint;
}

export type StandMode = "build" | "wait";

export interface StandSpotInput {
  /** build：工地位置；wait：spawn 位置。 */
  target: StandPoint;
  terrain: StandTerrain;
  /** 阻挡结构 + 建成后不可走的工地。 */
  blocked: ReadonlySet<string>;
  /** 已建成 road。 */
  roadKeys: ReadonlySet<string>;
  /** 蓝图规划 road（含未建）。 */
  plannedRoadKeys: ReadonlySet<string>;
  /** 其他 creep 当前占用的格。 */
  occupied: ReadonlySet<string>;
  /** 本 tick 已被其他 builder/upgrader 认领的站位；同 tick 不重复占格。 */
  claimed?: ReadonlySet<string>;
  creepPos: StandPoint;
  mode: StandMode;
  /** wait 模式用于避开任何工地 2 格内；build 模式不需要。 */
  constructionSites?: readonly StandSite[];
}

function standKey(x: number, y: number): string {
  return `${x},${y}`;
}

function chebyshev(a: StandPoint, b: StandPoint): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

function isCandidateWalkable(input: StandSpotInput, x: number, y: number): boolean {
  if (x < 1 || x > 48 || y < 1 || y > 48) return false;
  if (input.blocked.has(standKey(x, y))) return false;
  return (input.terrain.get(x, y) & TERRAIN_MASK_WALL) === 0;
}

function nearConstructionSite(input: StandSpotInput, point: StandPoint): boolean {
  for (const site of input.constructionSites ?? []) {
    if (chebyshev(point, site.pos) <= 2) return true;
  }
  return false;
}

function candidatePoints(input: StandSpotInput): StandPoint[] {
  const points: StandPoint[] = [];
  const radius = input.mode === "build" ? 1 : 4;
  for (let dy = -radius; dy <= radius; dy += 1) {
    for (let dx = -radius; dx <= radius; dx += 1) {
      if (dx === 0 && dy === 0) continue;
      const x = input.target.x + dx;
      const y = input.target.y + dy;
      // wait 只考虑 spawn 周围 Chebyshev 2-4 格；1 格内留给投递/紧急通行。
      if (input.mode === "wait") {
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        if (distance < 2 || distance > 4) continue;
      }
      if (!isCandidateWalkable(input, x, y)) continue;
      points.push({ x, y });
    }
  }
  return points;
}

function pickNearest(points: readonly StandPoint[], from: StandPoint): StandPoint | undefined {
  let best: StandPoint | undefined;
  let bestDistance = Infinity;
  for (const point of points) {
    const distance = chebyshev(point, from);
    if (!best || distance < bestDistance || (distance === bestDistance && (point.y < best.y || (point.y === best.y && point.x < best.x)))) {
      best = point;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * 纯函数：为 builder 选择建造/等待站位。
 * build：工地 8 邻域，优先空闲的非 road（含蓝图 road）格、再空闲格、再非 road、最后任意格；
 * wait：spawn 周围 2-4 格，理想格排除 road/蓝图 road、任何工地 2 格内、其他 creep 与本 tick 已认领站位；
 *       找不到时依次回退到空闲格、非 road、任意可走格，避免卡死。
 */
export function pickStandSpot(input: StandSpotInput): StandPoint | undefined {
  const points = candidatePoints(input);
  if (points.length === 0) return undefined;

  const isRoad = (point: StandPoint): boolean => {
    const key = standKey(point.x, point.y);
    return input.roadKeys.has(key) || input.plannedRoadKeys.has(key);
  };
  const isFree = (point: StandPoint): boolean => !input.occupied.has(standKey(point.x, point.y)) && !input.claimed?.has(standKey(point.x, point.y));
  const nonRoad = points.filter((point) => !isRoad(point));

  if (input.mode === "build") {
    // 空闲格优先于非 road 格：宁可站 road 也不和同伴抢同一格。
    return (
      pickNearest(
        nonRoad.filter((point) => isFree(point)),
        input.creepPos,
      ) ??
      pickNearest(
        points.filter((point) => isFree(point)),
        input.creepPos,
      ) ??
      pickNearest(nonRoad, input.creepPos) ??
      pickNearest(points, input.creepPos)
    );
  }

  const ideal = nonRoad.filter((point) => isFree(point) && !nearConstructionSite(input, point));
  return (
    pickNearest(ideal, input.target) ??
    pickNearest(
      nonRoad.filter((point) => isFree(point)),
      input.target,
    ) ??
    pickNearest(
      points.filter((point) => isFree(point)),
      input.target,
    ) ??
    pickNearest(nonRoad, input.target) ??
    pickNearest(points, input.target)
  );
}

import { chebyshev, coordKey, type Coord } from "../utils/coord.js";

export type StandPoint = Coord;
export type StandMode = "build" | "wait";

export interface StandSpotInput {
  target: StandPoint;
  terrain: { get(x: number, y: number): number };
  blocked: ReadonlySet<string>;
  roadKeys: ReadonlySet<string>;
  plannedRoadKeys: ReadonlySet<string>;
  occupied: ReadonlySet<string>;
  claimed?: ReadonlySet<string>;
  creepPos: StandPoint;
  mode: StandMode;
  constructionSites?: ReadonlyArray<{ pos: StandPoint }>;
}

function pickNearest(points: readonly StandPoint[], from: StandPoint): StandPoint | undefined {
  let best: StandPoint | undefined;
  let bestDist = Infinity;
  for (const p of points) {
    const d = chebyshev(p, from);
    if (!best || d < bestDist || (d === bestDist && (p.y < best.y || (p.y === best.y && p.x < best.x)))) {
      best = p;
      bestDist = d;
    }
  }
  return best;
}

/** 为通用 Builder 选建造或等待站位：优先空闲非路格，避免堵路和抢位。 */
export function pickStandSpot(input: StandSpotInput): StandPoint | undefined {
  const points: StandPoint[] = [];
  const radius = input.mode === "build" ? 1 : 4;
  for (let dy = -radius; dy <= radius; dy += 1) {
    for (let dx = -radius; dx <= radius; dx += 1) {
      if (dx === 0 && dy === 0) continue;
      if (input.mode === "wait") {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        if (d < 2 || d > 4) continue;
      }
      const x = input.target.x + dx;
      const y = input.target.y + dy;
      if (x < 1 || x > 48 || y < 1 || y > 48) continue;
      if (input.blocked.has(`${x},${y}`) || (input.terrain.get(x, y) & TERRAIN_MASK_WALL) !== 0) continue;
      points.push({ x, y });
    }
  }
  if (points.length === 0) return undefined;

  const isRoad = (p: StandPoint) => input.roadKeys.has(coordKey(p)) || input.plannedRoadKeys.has(coordKey(p));
  const isFree = (p: StandPoint) => !input.occupied.has(coordKey(p)) && !input.claimed?.has(coordKey(p));
  const nonRoad = points.filter((p) => !isRoad(p));
  const anchor = input.mode === "build" ? input.creepPos : input.target;

  if (input.mode === "wait") {
    const ideal = nonRoad.filter((p) => isFree(p) && !(input.constructionSites ?? []).some((s) => chebyshev(p, s.pos) <= 2));
    const found = pickNearest(ideal, anchor);
    if (found) return found;
  }
  return (
    pickNearest(nonRoad.filter(isFree), anchor) ?? pickNearest(points.filter(isFree), anchor) ?? pickNearest(nonRoad, anchor) ?? pickNearest(points, anchor)
  );
}

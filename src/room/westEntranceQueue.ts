import type { Coord } from "./build.js";
import { WEST_ENTRANCE_ROADS } from "./westLayout.js";

const LANE: readonly Coord[] = [{ x: 49, y: 7 }, ...WEST_ENTRANCE_ROADS];

function distance(left: Coord, right: Coord): number {
  return Math.max(Math.abs(left.x - right.x), Math.abs(left.y - right.y));
}

export function westEntranceLaneIndex(point: Coord, lane: readonly Coord[] = LANE): number {
  return lane.findIndex((tile) => tile.x === point.x && tile.y === point.y);
}

/** 选最靠近 Builder 的候车格；Builder 换分支途中也可继续向接点推进。 */
export function westEntranceApproachIndex(builder: Coord, lane: readonly Coord[] = LANE, origin = 0): number {
  let index = 1;
  for (let candidate = 1; candidate < lane.length; candidate += 1) {
    if (distance(lane[candidate], builder) === 0) continue;
    const range = distance(lane[candidate], builder);
    const bestRange = distance(lane[index], builder);
    if (bestRange === 0 || range < bestRange || (range === bestRange && Math.abs(candidate - origin) < Math.abs(index - origin))) index = candidate;
  }
  return index;
}

/** 供能车换分支时，夹在它和工位之间的候车向供能车换位让行。 */
export function westEntranceYieldIndex(position: Coord, active: Coord, builder: Coord, lane: readonly Coord[]): number | undefined {
  const index = westEntranceLaneIndex(position, lane);
  const activeIndex = westEntranceLaneIndex(active, lane);
  if (index < 0 || activeIndex < 0) return;
  const target = westEntranceApproachIndex(builder, lane, activeIndex);
  if ((index - activeIndex) * (target - activeIndex) > 0 && Math.abs(index - activeIndex) <= Math.abs(target - activeIndex)) return activeIndex;
}

export function westEntranceLaneStep(position: Coord, destination: number, lane: readonly Coord[] = LANE): Coord | undefined {
  const index = westEntranceLaneIndex(position, lane);
  if (index < 0) {
    let nearest = lane[1];
    for (const tile of lane.slice(2)) {
      if (distance(position, tile) < distance(position, nearest)) nearest = tile;
    }
    return nearest;
  }
  if (index === destination) return;
  return lane[index + Math.sign(destination - index)];
}

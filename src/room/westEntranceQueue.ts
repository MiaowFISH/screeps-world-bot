import type { Coord } from "./build.js";
import { WEST_ENTRANCE_ROADS } from "./westLayout.js";

const LANE: readonly Coord[] = [{ x: 49, y: 7 }, ...WEST_ENTRANCE_ROADS];

function distance(left: Coord, right: Coord): number {
  return Math.max(Math.abs(left.x - right.x), Math.abs(left.y - right.y));
}

export function westEntranceLaneIndex(point: Coord): number {
  return LANE.findIndex((tile) => tile.x === point.x && tile.y === point.y);
}

export function westEntranceApproachIndex(builder: Coord): number {
  const index = LANE.findIndex((tile) => distance(tile, builder) === 1);
  if (index < 0) throw new Error("Entrance builder has no adjacent lane tile");
  return index;
}

export function westEntranceLaneStep(position: Coord, destination: number): Coord | undefined {
  const index = westEntranceLaneIndex(position);
  if (index < 0) {
    let nearest = LANE[1];
    for (const tile of LANE.slice(2)) {
      if (distance(position, tile) < distance(position, nearest)) nearest = tile;
    }
    return nearest;
  }
  if (index === destination) return;
  return LANE[index + Math.sign(destination - index)];
}

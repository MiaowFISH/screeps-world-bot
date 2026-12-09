import { describe, expect, it } from "vitest";

import { getStructureTargets, pickCheckerboardSpot } from "../src/room/build";

function mockTerrain(walls: string[] = [], swamps: string[] = []): RoomTerrain {
  const wallSet = new Set(walls);
  const swampSet = new Set(swamps);
  return {
    get(x: number, y: number) {
      const key = `${x},${y}`;
      if (wallSet.has(key)) return TERRAIN_MASK_WALL;
      if (swampSet.has(key)) return TERRAIN_MASK_SWAMP;
      return 0;
    },
  } as RoomTerrain;
}

describe("getStructureTargets", () => {
  it("matches Screeps controller structure limits across RCL 0..8", () => {
    expect(getStructureTargets(0)).toEqual({ extension: 0, tower: 0, storage: 0 });
    expect(getStructureTargets(1)).toEqual({ extension: 0, tower: 0, storage: 0 });
    expect(getStructureTargets(2)).toEqual({ extension: 5, tower: 0, storage: 0 });
    expect(getStructureTargets(3)).toEqual({ extension: 10, tower: 1, storage: 0 });
    expect(getStructureTargets(4)).toEqual({ extension: 20, tower: 1, storage: 1 });
    expect(getStructureTargets(5)).toEqual({ extension: 30, tower: 2, storage: 1 });
    expect(getStructureTargets(8)).toEqual({ extension: 60, tower: 6, storage: 1 });
    expect(getStructureTargets(99)).toEqual({ extension: 60, tower: 6, storage: 1 });
  });
});

describe("pickCheckerboardSpot", () => {
  it("picks an even-parity plain tile at radius 2..6 avoiding occupied tiles and source/controller neighbors", () => {
    const spawn = { x: 25, y: 25 };
    const spot = pickCheckerboardSpot(spawn, mockTerrain(["23,23"], ["25,23"]), new Set(["27,23"]), [{ x: 23, y: 25 }]);
    expect(spot).toBeDefined();
    expect((spot!.x + spot!.y) & 1).toBe((spawn.x + spawn.y) & 1);
    expect(Math.max(Math.abs(spot!.x - spawn.x), Math.abs(spot!.y - spawn.y))).toBeGreaterThanOrEqual(2);
    expect(Math.max(Math.abs(spot!.x - 23), Math.abs(spot!.y - 25))).toBeGreaterThan(1);
  });

  it("skips tiles surrounded by walls with no walkable neighbor", () => {
    const spawn = { x: 25, y: 25 };
    const walls: string[] = [];
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (dx !== 0 || dy !== 0) walls.push(`${23 + dx},${23 + dy}`);
      }
    }
    const spot = pickCheckerboardSpot(spawn, mockTerrain(walls), new Set(), []);
    expect(spot).toBeDefined();
    expect(spot).not.toEqual({ x: 23, y: 23 });
  });
});

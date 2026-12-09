import { describe, expect, it } from "vitest";

import { miningSpots, pickMiningSpot } from "../src/room/mining";

function terrain(walls: string[] = [], swamps: string[] = []) {
  const wallSet = new Set(walls);
  const swampSet = new Set(swamps);
  return {
    get(x: number, y: number) {
      const k = `${x},${y}`;
      if (wallSet.has(k)) return TERRAIN_MASK_WALL;
      if (swampSet.has(k)) return TERRAIN_MASK_SWAMP;
      return 0;
    },
  };
}

describe("miningSpots", () => {
  it("excludes walls and blocked tiles and orders plains before swamps", () => {
    const spots = miningSpots({ id: "s1", pos: { x: 10, y: 10 } }, terrain(["9,9", "10,9", "11,9", "9,10", "11,10"], ["9,11"]), new Set(["11,11"]));
    expect(spots).toEqual([
      { x: 10, y: 11 },
      { x: 9, y: 11 },
    ]);
  });
});

describe("pickMiningSpot", () => {
  it("skips occupied and claimed spots and picks the closest free spot", () => {
    const spots = [
      { x: 9, y: 10 },
      { x: 11, y: 10 },
      { x: 10, y: 11 },
    ];
    expect(pickMiningSpot({ x: 8, y: 10 }, spots, new Set(["9,10"]), new Set(["10,11"]))).toEqual({ x: 11, y: 10 });
    expect(pickMiningSpot({ x: 8, y: 10 }, spots, new Set(["9,10", "11,10"]), new Set(["10,11"]))).toBeUndefined();
  });

  it("reserves the entry tile nearest to base for incoming harvesters when another spot is free", () => {
    const spots = [
      { x: 10, y: 9 },
      { x: 10, y: 11 },
    ];
    const picked = pickMiningSpot({ x: 10, y: 5 }, spots, new Set(), new Set(), { reserveEntry: { x: 10, y: 5 } });
    expect(picked).toEqual({ x: 10, y: 11 });

    // 外层位被占时，才回退使用入口位。
    const fallback = pickMiningSpot({ x: 10, y: 5 }, spots, new Set(["10,11"]), new Set(), { reserveEntry: { x: 10, y: 5 } });
    expect(fallback).toEqual({ x: 10, y: 9 });
  });
});

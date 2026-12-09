import { describe, expect, it } from "vitest";

import { blueprintRoadKeys } from "../src/blueprints";
import { pickStandSpot } from "../src/room/standing";

const plain = { get: () => 0 };

function distance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

describe("pickStandSpot", () => {
  it("prefers plain tiles over road tiles next to a construction site", () => {
    const spot = pickStandSpot({
      target: { x: 10, y: 10 },
      terrain: plain,
      blocked: new Set(),
      roadKeys: new Set(["9,9"]),
      plannedRoadKeys: new Set(),
      occupied: new Set(),
      creepPos: { x: 10, y: 12 },
      mode: "build",
    });

    expect(spot).toEqual({ x: 9, y: 11 });
  });

  it("falls back to a road tile when every other neighbour is blocked", () => {
    const blocked = new Set<string>();
    for (let y = 9; y <= 11; y += 1) {
      for (let x = 9; x <= 11; x += 1) {
        if (x !== 10 || y !== 10) blocked.add(`${x},${y}`);
      }
    }
    blocked.delete("9,9");

    const spot = pickStandSpot({
      target: { x: 10, y: 10 },
      terrain: plain,
      blocked,
      roadKeys: new Set(["9,9"]),
      plannedRoadKeys: new Set(),
      occupied: new Set(),
      creepPos: { x: 5, y: 5 },
      mode: "build",
    });

    expect(spot).toEqual({ x: 9, y: 9 });
  });

  it("excludes tiles occupied by other creeps", () => {
    const spot = pickStandSpot({
      target: { x: 10, y: 10 },
      terrain: plain,
      blocked: new Set(),
      roadKeys: new Set(),
      plannedRoadKeys: new Set(),
      occupied: new Set(["10,11"]),
      creepPos: { x: 10, y: 12 },
      mode: "build",
    });

    expect(spot).toBeDefined();
    expect(spot).not.toEqual({ x: 10, y: 11 });
  });

  it("skips a stand tile already claimed by another builder this tick", () => {
    const spot = pickStandSpot({
      target: { x: 10, y: 10 },
      terrain: plain,
      blocked: new Set(),
      roadKeys: new Set(),
      plannedRoadKeys: new Set(),
      occupied: new Set(),
      claimed: new Set(["9,11"]),
      creepPos: { x: 10, y: 12 },
      mode: "build",
    });

    expect(spot).toEqual({ x: 10, y: 11 });
  });

  it("waits away from roads, blueprint roads, construction sites and other creeps", () => {
    const target = { x: 10, y: 10 };
    const site = { pos: { x: 12, y: 10 } };
    const spot = pickStandSpot({
      target,
      terrain: plain,
      blocked: new Set(),
      roadKeys: new Set(["8,10"]),
      plannedRoadKeys: new Set(["10,12"]),
      occupied: new Set(["10,14"]),
      creepPos: { x: 30, y: 30 },
      mode: "wait",
      constructionSites: [site],
    });

    expect(spot).toBeDefined();
    if (!spot) return;
    expect(distance(spot, target)).toBeGreaterThanOrEqual(2);
    expect(distance(spot, target)).toBeLessThanOrEqual(4);
    expect(spot).not.toEqual({ x: 8, y: 10 });
    expect(spot).not.toEqual({ x: 10, y: 12 });
    expect(spot).not.toEqual({ x: 10, y: 14 });
    expect(distance(spot, site.pos)).toBeGreaterThan(2);
  });
});

describe("blueprintRoadKeys", () => {
  it("returns planned roads for a blueprint room and empty for others", () => {
    expect(blueprintRoadKeys("E28S57").has("35,38")).toBe(true);
    expect(blueprintRoadKeys("E28S57", 4).has("35,39")).toBe(true);
    expect(blueprintRoadKeys("E28S57", 5).has("35,39")).toBe(false);
    expect(blueprintRoadKeys("unknown").size).toBe(0);
  });
});

import { describe, expect, it } from "vitest";

import {
  nextWestProject,
  WEST_CONTROLLER,
  WEST_HUB,
  WEST_KEEPER_HARVEST,
  WEST_KEEPER_UPGRADE,
  WEST_MINE_ROADS,
  WEST_MINES,
  WEST_ROAD_KEYS,
  WEST_SPAWN,
  WEST_UPGRADE_STANDS,
  westProjectKey,
  westTileKey,
  type WestProject,
} from "../src/room/westLayout";

describe("west room layout", () => {
  it("opens local production in RCL1 and respects each extension limit", () => {
    const built = new Set<string>();
    const projects: WestProject[] = [];
    const extensionCounts: number[] = [];
    const lastAtRcl: WestProject[] = [];
    for (let level = 1; level <= 4; level += 1) {
      for (let project = nextWestProject(level, built); project; project = nextWestProject(level, built)) {
        const key = westProjectKey(project.type, project);
        expect(built.has(key)).toBe(false);
        built.add(key);
        projects.push(project);
      }
      extensionCounts.push(projects.filter(({ type }) => type === "extension").length);
      lastAtRcl.push(projects[projects.length - 1]);
    }
    expect(extensionCounts).toEqual([0, 5, 10, 20]);
    expect(projects.slice(0, 3)).toEqual([
      { ...WEST_MINES["mine-west"].box, type: "container" },
      { ...WEST_MINES["mine-east"].box, type: "container" },
      { ...WEST_MINE_ROADS["mine-west"][0], type: "road" },
    ]);
    const hubIndex = projects.findIndex(({ type, ...pos }) => type === STRUCTURE_CONTAINER && westTileKey(pos) === westTileKey(WEST_HUB));
    const spawnIndex = projects.findIndex(({ type, ...pos }) => type === STRUCTURE_SPAWN && westTileKey(pos) === westTileKey(WEST_SPAWN));
    const mineRoadIndices = Object.values(WEST_MINE_ROADS).map((roads) =>
      projects.findIndex(({ type, ...pos }) => type === STRUCTURE_ROAD && westTileKey(pos) === westTileKey(roads[roads.length - 1])),
    );
    expect(Math.max(...mineRoadIndices)).toBeLessThan(hubIndex);
    expect(hubIndex).toBeLessThan(spawnIndex);
    expect(lastAtRcl[0]).toEqual({ ...WEST_SPAWN, type: "spawn" });
    expect(projects.indexOf(lastAtRcl[2])).toBeLessThan(projects.findIndex(({ x, y }) => x === 48 && y === 7));
    const totals = new Map<string, number>();
    for (const { type } of projects) totals.set(type, (totals.get(type) ?? 0) + 1);
    expect(Object.fromEntries(totals)).toEqual({ container: 4, road: 79, spawn: 1, extension: 20, tower: 1, storage: 1 });
    expect(new Set(projects.filter(({ type }) => type === "road").map(westTileKey))).toEqual(WEST_ROAD_KEYS);
  });

  it("places the keeper harvest and upgrade tiles on their intended targets", () => {
    const source = WEST_MINES["mine-east"].source;
    expect(Math.max(Math.abs(WEST_KEEPER_HARVEST.x - source.x), Math.abs(WEST_KEEPER_HARVEST.y - source.y))).toBe(1);
    expect(WEST_KEEPER_HARVEST).not.toEqual(WEST_MINES["mine-east"].box);

    const distance = Math.max(Math.abs(WEST_KEEPER_UPGRADE.x - WEST_CONTROLLER.x), Math.abs(WEST_KEEPER_UPGRADE.y - WEST_CONTROLLER.y));
    expect(distance).toBeLessThanOrEqual(3);
    expect(distance).toBeGreaterThan(0);
    expect(WEST_UPGRADE_STANDS).not.toContainEqual(WEST_KEEPER_UPGRADE);
  });
});

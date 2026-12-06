import { describe, expect, it } from "vitest";

import { buildings } from "../data/maps/E27S57.json";
import { nextWestProject, WEST_HUB, WEST_MINES, WEST_SPAWN, westProjectKey, type WestProject } from "../src/room/westLayout";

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
    expect(projects.slice(0, 3)).toEqual([WEST_MINES["mine-west"].box, WEST_MINES["mine-east"].box, WEST_HUB].map((box) => ({ ...box, type: "container" })));
    expect(lastAtRcl[0]).toEqual({ ...WEST_SPAWN, type: "spawn" });
    expect(projects.indexOf(lastAtRcl[2])).toBeLessThan(projects.findIndex(({ x, y }) => x === 48 && y === 7));
    const expected = Object.entries(buildings)
      .filter(([type]) => type !== "constructedWall")
      .flatMap(([type, points]) => points.map((point) => westProjectKey(type, point)));
    expect(built).toEqual(new Set(expected));
  });
});

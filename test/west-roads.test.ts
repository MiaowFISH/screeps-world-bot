import { describe, expect, it } from "vitest";

import type { RoomState } from "../src/room/roomState";
import {
  WEST_CONTROLLER_ACCESS_ROADS,
  WEST_CONTROLLER_ROADS,
  WEST_ENTRANCE_ROADS,
  WEST_HUB,
  WEST_MINE_CORRIDORS,
  WEST_MINE_ROADS,
  WEST_ROAD_KEYS,
  WEST_SPAWN,
  westTileKey,
} from "../src/room/westLayout";
import { collectWestSupportWork, nextWestSupportProject, nextWestRoadWork, WEST_ROAD_WORKS, WEST_SUPPORT_ROADS } from "../src/room/westRoads";

describe("west support road phases", () => {
  it("continues from the finished entrance through the controller branch", () => {
    const built = new Set<string>();
    for (const work of WEST_ROAD_WORKS) {
      expect(nextWestRoadWork(built)).toBe(work);
      for (const tile of work.roads) built.add(westTileKey(tile));
    }
    expect(nextWestRoadWork(built)).toBeUndefined();
    expect(WEST_ROAD_WORKS.map(({ phase }) => phase)).toEqual(["entrance", "controller"]);
    expect(WEST_ROAD_WORKS[0].roads.slice(0, WEST_CONTROLLER_ACCESS_ROADS.length)).toEqual(WEST_CONTROLLER_ACCESS_ROADS);
  });

  it("covers every road exactly once across local workers and the mother construction crew", () => {
    const keys = WEST_SUPPORT_ROADS.map(westTileKey);
    const all = [...keys, ...WEST_MINE_CORRIDORS["mine-west"].map(westTileKey), ...WEST_MINE_CORRIDORS["mine-east"].map(westTileKey)];
    const expected = [...WEST_ENTRANCE_ROADS, ...WEST_MINE_ROADS["mine-west"], ...WEST_MINE_ROADS["mine-east"], ...WEST_CONTROLLER_ROADS, { x: 25, y: 26 }];
    expect(new Set(all)).toEqual(new Set(expected.map(westTileKey)));
    expect(new Set(all).size).toBe(all.length);
    expect(all).toHaveLength(67);
    expect(all.every((key) => WEST_ROAD_KEYS.has(key))).toBe(true);
  });

  it("keeps every branch lane continuous and preserves controller road order", () => {
    for (const { lane, roads } of WEST_ROAD_WORKS) {
      expect(lane[0]).toEqual({ x: 49, y: 7 });
      expect(new Set(lane.map(westTileKey)).size).toBe(lane.length);
      for (let index = 1; index < lane.length; index += 1) {
        expect(Math.max(Math.abs(lane[index].x - lane[index - 1].x), Math.abs(lane[index].y - lane[index - 1].y))).toBe(1);
      }
      const indices = roads.map((road) => lane.findIndex((tile) => westTileKey(tile) === westTileKey(road)));
      expect(indices.every((index) => index > 0)).toBe(true);
      expect(new Set(indices).size).toBe(indices.length);
      if (roads !== WEST_ROAD_WORKS[0].roads) expect(indices).toEqual([...indices].sort((left, right) => left - right));
    }
  });

  it("skips completed branches and resumes a missing controller road after a restart", () => {
    const built = new Set(WEST_SUPPORT_ROADS.map(westTileKey));
    built.delete("19,32");
    expect(nextWestRoadWork(built)?.phase).toBe("controller");
    built.delete("10,17");
    expect(nextWestRoadWork(built)?.phase).toBe("controller");
  });

  it("hands the hub and spawn to the mother crew after local traffic connects", () => {
    const roads = [...WEST_SUPPORT_ROADS, ...WEST_MINE_CORRIDORS["mine-west"], ...WEST_MINE_CORRIDORS["mine-east"]].map((pos) => ({ pos }));
    const westMineBoxes = [{ pos: { x: 7, y: 20 } }, { pos: { x: 39, y: 25 } }];
    const state = (containers: object[], spawns: object[] = []) => ({ roads, containers, spawns, constructionSites: [] }) as unknown as RoomState;
    expect(collectWestSupportWork(state(westMineBoxes))?.phase).toBe("hub");
    expect(nextWestSupportProject(state(westMineBoxes), collectWestSupportWork(state(westMineBoxes))!)).toEqual({ ...WEST_HUB, type: STRUCTURE_CONTAINER });
    const withHub = [...westMineBoxes, { pos: WEST_HUB }];
    expect(collectWestSupportWork(state(withHub))?.phase).toBe("spawn");
    expect(nextWestSupportProject(state(withHub), collectWestSupportWork(state(withHub))!)).toEqual({ ...WEST_SPAWN, type: STRUCTURE_SPAWN });
    expect(collectWestSupportWork(state(withHub, [{ pos: WEST_SPAWN }]))).toBeUndefined();
  });
});

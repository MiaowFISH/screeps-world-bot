import { describe, expect, it } from "vitest";

import type { RoomState } from "../src/room/roomState";
import { WEST_HUB, WEST_MINE_CORRIDORS, WEST_MINE_JOBS, WEST_MINES, westTileKey } from "../src/room/westLayout";
import { nextWestMineRoad, westMineBoxesComplete, westMineCorridorsComplete, westMiningReady, westWorkerProject } from "../src/room/westMining";

describe("west traffic before mining handoff", () => {
  it("builds each mine corridor from its own source toward the hub", () => {
    for (const job of WEST_MINE_JOBS) {
      const built = new Set<string>();
      const visited: string[] = [];
      for (const tile of WEST_MINE_CORRIDORS[job]) {
        const next = nextWestMineRoad(job, built);
        expect(next).toEqual({ ...tile, type: "road" });
        visited.push(westTileKey(next!));
        built.add(westTileKey(next!));
      }
      expect(visited).toEqual(WEST_MINE_CORRIDORS[job].map(westTileKey));
      expect(nextWestMineRoad(job, built)).toBeUndefined();
    }
  });

  it("keeps workers at their mine box and roads, never assigning the central container", () => {
    for (const job of WEST_MINE_JOBS) {
      expect(westWorkerProject(job, new Set(), false)).toEqual({ ...WEST_MINES[job].box, type: "container" });
      expect(westWorkerProject(job, new Set(), true)).toEqual({ ...WEST_MINE_CORRIDORS[job][0], type: "road" });
      expect(westWorkerProject(job, new Set(WEST_MINE_CORRIDORS[job].map(westTileKey)), true)).toBeUndefined();
    }
  });

  it("hands off mining only after both corridors connect", () => {
    const built = new Set(WEST_MINE_CORRIDORS["mine-west"].map(westTileKey));
    expect(westMineCorridorsComplete(built)).toBe(false);
    for (const tile of WEST_MINE_CORRIDORS["mine-east"]) built.add(westTileKey(tile));
    expect(westMineCorridorsComplete(built)).toBe(true);
    built.delete(westTileKey(WEST_MINE_CORRIDORS["mine-west"][4]));
    expect(westMineCorridorsComplete(built)).toBe(false);
  });

  it("waits for boxes and the central container before fixed mining starts", () => {
    const roads = [...WEST_MINE_CORRIDORS["mine-west"], ...WEST_MINE_CORRIDORS["mine-east"]].map((tile) => ({ pos: tile }));
    const boxes = WEST_MINE_JOBS.map((job) => ({ pos: WEST_MINES[job].box }));
    const state = (containers: Array<{ pos: { x: number; y: number } }>) => ({ roads, containers }) as unknown as RoomState;
    expect(westMineBoxesComplete(state(boxes))).toBe(true);
    expect(westMiningReady(state(boxes))).toBe(false);
    expect(westMiningReady(state([...boxes, { pos: WEST_HUB }]))).toBe(true);
    expect(westMiningReady(state([{ pos: WEST_HUB }, boxes[0]]))).toBe(false);
  });
});

import { describe, expect, it } from "vitest";

import { westEntranceApproachIndex, westEntranceLaneIndex, westEntranceLaneStep, westEntranceYieldIndex } from "../src/room/westEntranceQueue";
import { WEST_ROAD_WORKS } from "../src/room/westRoads";

describe("west entrance road queue", () => {
  it("follows the preceding carrier by one road tile", () => {
    const predecessor = westEntranceLaneIndex({ x: 40, y: 7 });
    expect(westEntranceLaneStep({ x: 42, y: 7 }, predecessor - 1)).toEqual({ x: 41, y: 7 });
    expect(westEntranceLaneStep({ x: 41, y: 7 }, predecessor - 1)).toBeUndefined();
    expect(westEntranceApproachIndex({ x: 47, y: 7 })).toBe(westEntranceLaneIndex({ x: 48, y: 7 }));
  });

  it("uses opposite road steps to exchange a returning carrier and its successor", () => {
    expect(westEntranceLaneStep({ x: 40, y: 7 }, 0)).toEqual({ x: 41, y: 7 });
    expect(westEntranceLaneStep({ x: 41, y: 7 }, westEntranceApproachIndex({ x: 39, y: 7 }))).toEqual({ x: 40, y: 7 });
  });

  it("brings a carrier waiting at 40,6 back to the road", () => {
    expect(westEntranceLaneStep({ x: 40, y: 6 }, 1)).toEqual({ x: 41, y: 7 });
  });

  it("follows the diagonal section without cutting through swamp", () => {
    expect(westEntranceLaneStep({ x: 38, y: 7 }, westEntranceLaneIndex({ x: 36, y: 9 }))).toEqual({ x: 37, y: 8 });
    expect(westEntranceLaneStep({ x: 37, y: 8 }, 0)).toEqual({ x: 38, y: 7 });
  });

  it("lets the active carrier cross a waiting carrier when changing branches", () => {
    const lane = WEST_ROAD_WORKS.find(({ phase }) => phase === "controller")!.lane;
    const builder = { x: 27, y: 18 };
    const active = { x: 25, y: 19 };
    const waiting = { x: 26, y: 19 };
    const origin = westEntranceLaneIndex(active, lane);
    expect(westEntranceApproachIndex(builder, lane, origin)).toBe(westEntranceLaneIndex(waiting, lane));
    expect(westEntranceYieldIndex(waiting, active, builder, lane)).toBe(origin);
    expect(westEntranceLaneStep(waiting, origin, lane)).toEqual(active);
    expect(westEntranceYieldIndex({ x: 28, y: 17 }, active, builder, lane)).toBeUndefined();
  });
});

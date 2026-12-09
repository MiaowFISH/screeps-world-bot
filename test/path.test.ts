import { describe, expect, it } from "vitest";

import {
  countBodyParts,
  countTurns,
  movementTileCost,
  pathRemainder,
  pickEscapeDirection,
  ROAD_TIE_BREAK_DISCOUNT,
  tileTimeCost,
  updateStuckMemory,
} from "../src/utils/path";

describe("countBodyParts & tileTimeCost", () => {
  it("counts MOVE and non-MOVE parts in both body shapes", () => {
    expect(countBodyParts([WORK, WORK, CARRY, MOVE])).toEqual({ moveParts: 1, nonMoveParts: 3 });
    expect(countBodyParts([{ type: "work" }, { type: "move" }, { type: "move" }])).toEqual({ moveParts: 2, nonMoveParts: 1 });
  });

  it("scales fatigue cost by ceil(fatigue * nonMove / (2 * move)) * 2m", () => {
    expect(tileTimeCost(1, "road", 2)).toBe(2);
    expect(tileTimeCost(1, "plain", 2)).toBe(4);
    expect(tileTimeCost(1, "swamp", 2)).toBe(20);
    expect(tileTimeCost(3, "road", 6)).toBe(6);
    expect(tileTimeCost(2, "plain", 2)).toBe(4);
  });

  it("applies 1-point tie-break discount only on road", () => {
    expect(movementTileCost(2, "road", 2)).toBe(tileTimeCost(2, "road", 2) - ROAD_TIE_BREAK_DISCOUNT);
    expect(movementTileCost(2, "plain", 2)).toBe(tileTimeCost(2, "plain", 2));
    expect(movementTileCost(2, "swamp", 2)).toBe(tileTimeCost(2, "swamp", 2));
  });
});

describe("countTurns & pathRemainder", () => {
  it("counts direction changes while ignoring repeated points", () => {
    expect(
      countTurns([
        { x: 0, y: 0 },
        { x: 1, y: 1 },
        { x: 2, y: 2 },
        { x: 2, y: 2 },
        { x: 3, y: 2 },
      ]),
    ).toBe(1);
    expect(
      countTurns([
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 2, y: 1 },
      ]),
    ).toBe(2);
  });

  it("slices remaining path from current tile or returns undefined when off-path", () => {
    const path = [
      { x: 1, y: 1 },
      { x: 2, y: 1 },
      { x: 3, y: 1 },
    ];
    expect(pathRemainder(path, { x: 2, y: 1 })).toEqual([
      { x: 2, y: 1 },
      { x: 3, y: 1 },
    ]);
    expect(pathRemainder(path, { x: 5, y: 5 })).toBeUndefined();
  });
});

describe("stuck detection & escape", () => {
  it("increments ticks only on same tile with zero fatigue", () => {
    const t0 = updateStuckMemory(undefined, { x: 5, y: 5 }, 0);
    expect(t0.ticks).toBe(0);
    const t1 = updateStuckMemory(t0, { x: 5, y: 5 }, 0);
    expect(t1.ticks).toBe(1);
    const tired = updateStuckMemory(t1, { x: 5, y: 5 }, 2);
    expect(tired.ticks).toBe(0);
    const moved = updateStuckMemory(t1, { x: 6, y: 5 }, 0);
    expect(moved.ticks).toBe(0);
  });

  it("prefers walkable directions that reduce distance toward goal", () => {
    const dir = pickEscapeDirection(
      { x: 5, y: 5 },
      () => true,
      { x: 10, y: 5 },
      () => 0,
    );
    expect(dir).toBe(3); // RIGHT
    expect(pickEscapeDirection({ x: 5, y: 5 }, () => false)).toBeUndefined();
  });
});

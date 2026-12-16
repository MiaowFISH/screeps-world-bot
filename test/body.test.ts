import { describe, expect, it } from "vitest";

import { CreepRole } from "../src/types";
import {
  FIXED_BUILDER_BODY,
  FIXED_MINER_BODY,
  FIXED_UPGRADER_BODY,
  getBodyCost,
  getBuilderBody,
  getCarrierBody,
  getCreepBody,
  getRoadMoveParts,
} from "../src/utils/body";

describe("getBodyCost & getRoadMoveParts", () => {
  it("sums Screeps body part costs accurately", () => {
    expect(getBodyCost([WORK, CARRY, MOVE])).toBe(200);
    expect(getBodyCost(FIXED_MINER_BODY)).toBe(600);
    expect(getBodyCost(FIXED_BUILDER_BODY)).toBe(800);
    expect(getBodyCost(FIXED_UPGRADER_BODY)).toBe(700);
  });

  it("computes 2:1 road-speed MOVE ratio", () => {
    expect(getRoadMoveParts(6)).toBe(3);
    expect(getRoadMoveParts(7)).toBe(4);
  });
});

describe("getCarrierBody", () => {
  it("scales 2:1 CARRY:MOVE within budget and returns empty below 100", () => {
    expect(getCarrierBody(6, 3, 450)).toEqual([CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE]);
    expect(getCarrierBody(8, 4, 300)).toEqual([CARRY, CARRY, CARRY, CARRY, MOVE, MOVE]);
    expect(getCarrierBody(6, 3, 50)).toEqual([]);
  });
});

describe("getBuilderBody", () => {
  it("caps Builder at 10W2C3M with 2 CARRY buffer and scales down cleanly for lower-capacity rooms", () => {
    expect(getBuilderBody(1300, 10)).toEqual([...Array.from({ length: 10 }, () => WORK), CARRY, CARRY, MOVE, MOVE, MOVE]);
    expect(getBuilderBody(2300, 50)).toEqual([...Array.from({ length: 10 }, () => WORK), CARRY, CARRY, MOVE, MOVE, MOVE]);
    expect(getBuilderBody(1300, 1)).toEqual([...Array.from({ length: 5 }, () => WORK), CARRY, CARRY, MOVE, MOVE]);
    expect(getBodyCost(getBuilderBody(800, 50))).toBe(800);
    expect(getBuilderBody(550, 50, 1)).toEqual([...Array.from({ length: 3 }, () => WORK), CARRY, CARRY, MOVE, MOVE]);
    expect(getBuilderBody(200, 5)).toEqual([]);
  });
});

describe("getCreepBody", () => {
  it("selects tiered generic bodies across 200..800 energy", () => {
    expect(getCreepBody(CreepRole.HARVESTER, 200)).toEqual([WORK, CARRY, MOVE]);
    expect(getCreepBody(CreepRole.HARVESTER, 300)).toEqual([WORK, WORK, CARRY, MOVE]);
    expect(getCreepBody(CreepRole.UPGRADER, 400)).toEqual([WORK, WORK, WORK, CARRY, MOVE]);
    expect(getCreepBody(CreepRole.BUILDER, 550)).toEqual([WORK, WORK, WORK, CARRY, CARRY, MOVE, MOVE, MOVE]);
    expect(getCreepBody(CreepRole.HARVESTER, 800)).toEqual([WORK, WORK, WORK, WORK, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE]);
  });
});

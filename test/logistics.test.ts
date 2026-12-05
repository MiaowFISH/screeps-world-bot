import { describe, expect, it } from "vitest";

import { getLogisticsBody, getStationaryBuilderBody, refillAmount } from "../src/room/logistics";
import { E28S57_LOGISTICS, E28S57_NORTH_ROAD, selectLongLoad } from "../src/room/logisticsLayout";
import { CreepRole } from "../src/types";
import { getBodyCost, getCreepBody } from "../src/utils/body";

describe("E28S57 logistics", () => {
  it("固定 Builder 只留一个 CARRY 和 MOVE，优先增加 WORK", () => {
    expect(getStationaryBuilderBody(600)).toEqual([WORK, WORK, WORK, WORK, WORK, CARRY, MOVE]);
    expect(getStationaryBuilderBody(550)).toEqual([WORK, WORK, WORK, WORK, CARRY, MOVE]);
    expect(getStationaryBuilderBody(199)).toEqual([]);
  });
  it("switches to the north dock only while every road in its approach is built", () => {
    const roads = E28S57_NORTH_ROAD.map((pos) => ({ pos }));
    expect(selectLongLoad(E28S57_LOGISTICS, [])).toEqual({ x: 30, y: 32 });
    const incomplete = roads.filter(({ pos }) => pos.x !== 29);
    expect(selectLongLoad(E28S57_LOGISTICS, incomplete)).toEqual({ x: 30, y: 32 });
    expect(selectLongLoad(E28S57_LOGISTICS, roads)).toEqual({ x: 31, y: 31 });
  });

  it("provides the controller carrier with 350 or 400 energy and keeps its full cargo at road speed", () => {
    for (const [capacity, cargo, maxTier] of [
      [550, 7, false],
      [600, 8, true],
    ] as const) {
      const body = getLogisticsBody("controller-carrier", capacity, maxTier);
      expect(body.filter((part) => part === CARRY)).toHaveLength(cargo);
      expect(body.filter((part) => part === MOVE)).toHaveLength(4);
      expect(body).not.toContain(WORK);
      expect(getBodyCost(body)).toBe(capacity);
    }
    expect(getCreepBody(CreepRole.CARRIER, 100)).toEqual([CARRY, MOVE]);
  });

  it("chooses affordable miners, upgraders and builders for the available tier", () => {
    expect(getLogisticsBody("mine-east", 550, false)).toEqual([WORK, WORK, WORK, WORK, WORK, MOVE]);
    expect(getLogisticsBody("mine-west", 600, true)).toEqual([WORK, WORK, WORK, WORK, WORK, CARRY, MOVE]);
    expect(getLogisticsBody("upgrade-west", 550, false)).toEqual([WORK, WORK, WORK, WORK, CARRY, MOVE]);
    expect(getLogisticsBody("upgrade-east", 600, true)).toEqual([WORK, WORK, WORK, WORK, WORK, CARRY, MOVE]);
    expect(getLogisticsBody(CreepRole.BUILDER, 450, false)).toEqual([WORK, WORK, WORK, CARRY, CARRY, MOVE]);
  });

  it("reserves withdrawals independently of the order in which scheduled actions are executed", () => {
    const first = refillAmount(55, 0, 42);
    const second = refillAmount(55, first, 42);
    expect([first, second]).toEqual([42, 13]);
    expect(refillAmount(205, 200 + 12, 50)).toBe(0);
  });
});

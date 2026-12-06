import { describe, expect, it } from "vitest";

import { CreepRole } from "../src/types";
import {
  getBodyCost,
  getControllerKeeperBody,
  getCreepBody,
  getEmptySwampMoveParts,
  getRoadSwampMoveParts,
  getWestMinerBody,
  getWorkerBody,
  WORKER_CARRY,
  WORKER_MAX_WORK,
  WORKER_SWAMP_TICKS,
  WEST_MINER_BODY_ENERGY,
} from "../src/utils/body";
import { tileTimeCost } from "../src/utils/path";

const basicBody: BodyPartConstant[] = ["work", "carry", "move"];
const fullBody: BodyPartConstant[] = ["work", "work", "work", "work", "carry", "carry", "carry", "carry", "move", "move", "move", "move"];

describe("getBodyCost", () => {
  it("matches the engine body part costs", () => {
    expect(getBodyCost(basicBody)).toBe(200);
    expect(getBodyCost(["work", "work", "carry", "move"])).toBe(300);
    expect(getBodyCost(fullBody)).toBe(800);
  });
});

describe("getEmptySwampMoveParts", () => {
  it("uses 10 fatigue per WORK and 2 recovery per MOVE", () => {
    expect(getEmptySwampMoveParts(1)).toBe(3);
    expect(getEmptySwampMoveParts(3)).toBe(8);
    expect(getEmptySwampMoveParts(5)).toBe(13);
    expect(getEmptySwampMoveParts(5, 1)).toBe(25);
  });
});

describe("getWestMinerBody", () => {
  it("uses 5W1C3M at 700 energy for one road-on-swamp tile per tick", () => {
    const body = getWestMinerBody(700);
    expect(body).toEqual(["work", "work", "work", "work", "work", "carry", "move", "move", "move"]);
    expect(WEST_MINER_BODY_ENERGY).toBe(700);
    expect(getRoadSwampMoveParts(6)).toBe(3);
    const pathfinderCost = tileTimeCost(3, "road", 6);
    expect(pathfinderCost).toBe(6);
    expect(pathfinderCost / (2 * 3)).toBe(1);
  });

  it("never returns a partial miner body", () => {
    expect(getWestMinerBody(699)).toEqual([]);
    expect(getWestMinerBody(1300)).toEqual(getWestMinerBody(700));
  });
});

describe("getWorkerBody", () => {
  it("builds the 5W2C13M worker when the budget allows", () => {
    const body = getWorkerBody(1300);
    expect(body).toEqual([
      ...Array.from({ length: WORKER_MAX_WORK }, () => "work"),
      ...Array.from({ length: WORKER_CARRY }, () => "carry"),
      ...Array.from({ length: 13 }, () => "move"),
    ]);
    expect(getBodyCost(body)).toBe(1250);
    expect(WORKER_SWAMP_TICKS).toBe(2);
  });

  it("keeps the empty-swamp speed target when the budget is lower", () => {
    const body = getWorkerBody(800);
    expect(body.filter((part) => part === "work")).toHaveLength(3);
    expect(body.filter((part) => part === "carry")).toHaveLength(2);
    expect(body.filter((part) => part === "move")).toHaveLength(8);
    expect(getBodyCost(body)).toBe(800);
  });

  it("returns no body when even one WORK cannot fit", () => {
    expect(getWorkerBody(349)).toEqual([]);
  });
});

describe("getControllerKeeperBody", () => {
  it("uses 1W2C2M at the 300 energy tier", () => {
    const body = getControllerKeeperBody(300);
    expect(body).toEqual(["work", "carry", "carry", "move", "move"]);
    expect(getBodyCost(body)).toBe(300);
    expect(getControllerKeeperBody(1300)).toEqual(body);
  });

  it("falls back to 1W1C1M at the 200 energy tier", () => {
    const body = getControllerKeeperBody(299);
    expect(body).toEqual(["work", "carry", "move"]);
    expect(getBodyCost(body)).toBe(200);
    expect(getControllerKeeperBody(200)).toEqual(body);
  });

  it("returns no body below 200 energy", () => {
    expect(getControllerKeeperBody(199)).toEqual([]);
  });
});

describe("getCreepBody", () => {
  it("returns the basic body below 300 energy", () => {
    expect(getCreepBody(CreepRole.HARVESTER, 0)).toEqual(basicBody);
    expect(getCreepBody(CreepRole.UPGRADER, 299)).toEqual(basicBody);
  });

  it("returns the 300 tier at exactly 300 energy", () => {
    expect(getCreepBody(CreepRole.BUILDER, 300)).toEqual(["work", "work", "carry", "move"]);
  });

  it("returns role-specific bodies at the 400 tier", () => {
    expect(getCreepBody(CreepRole.HARVESTER, 400)).toEqual(["work", "work", "carry", "move", "move"]);
    expect(getCreepBody(CreepRole.BUILDER, 400)).toEqual(["work", "work", "carry", "move", "move"]);
    expect(getCreepBody(CreepRole.UPGRADER, 400)).toEqual(["work", "work", "work", "carry", "move"]);
  });

  it("keeps the 400 tier just below 550", () => {
    expect(getCreepBody(CreepRole.HARVESTER, 549)).toEqual(["work", "work", "carry", "move", "move"]);
  });

  it("returns role-specific bodies at the 550 tier", () => {
    expect(getCreepBody(CreepRole.HARVESTER, 550)).toEqual(["work", "work", "work", "carry", "carry", "move", "move", "move"]);
    expect(getCreepBody(CreepRole.BUILDER, 550)).toEqual(["work", "work", "work", "carry", "carry", "move", "move", "move"]);
    expect(getCreepBody(CreepRole.UPGRADER, 550)).toEqual(["work", "work", "work", "carry", "carry", "move", "move", "move"]);
    expect(getCreepBody(CreepRole.UPGRADER, 799)).toEqual(["work", "work", "work", "carry", "carry", "move", "move", "move"]);
  });

  it("returns the 12-part 800 body for every role at 800 energy", () => {
    for (const role of [CreepRole.HARVESTER, CreepRole.BUILDER, CreepRole.UPGRADER]) {
      const body = getCreepBody(role, 800);
      expect(body).toEqual(fullBody);
      expect(getBodyCost(body)).toBe(800);
      // 2 * MOVE >= 非 MOVE 部件数，满速移动。
      expect(body.filter((part) => part === "move").length * 2).toBeGreaterThanOrEqual(body.filter((part) => part !== "move").length);
    }
    expect(getCreepBody(CreepRole.UPGRADER, 1300)).toEqual(fullBody);
  });
});

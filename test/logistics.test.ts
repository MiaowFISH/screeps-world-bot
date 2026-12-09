import { describe, expect, it } from "vitest";

import { getRoomBlueprint } from "../src/blueprints";
import { collectLogistics, getLogisticsBody, refillAmount } from "../src/room/logistics";
import type { RoomState } from "../src/room/roomState";
import { CreepRole } from "../src/types";
import { getBodyCost } from "../src/utils/body";

function makeReliefState(east: number, west: number, active?: true): RoomState {
  return {
    room: {
      name: "E28S57",
      controller: { my: true, level: 5 },
      memory: active ? { mineHaulRelief: true } : {},
      storage: undefined,
      getTerrain: () => ({ get: () => 0 }),
    },
    creeps: [],
    sources: [
      { id: "se", pos: { x: 34, y: 39 } },
      { id: "sw", pos: { x: 31, y: 40 } },
    ],
    structures: [],
    constructionSites: [],
    hostiles: [],
    spawns: [],
    towers: [],
    containers: [
      { id: "ce", pos: { x: 35, y: 38 }, store: { [RESOURCE_ENERGY]: east } },
      { id: "cw", pos: { x: 30, y: 39 }, store: { [RESOURCE_ENERGY]: west } },
    ],
    roads: [],
    droppedEnergy: [],
    tombstones: [],
    damagedStructures: [],
    spawningMemories: [],
  } as unknown as RoomState;
}

describe("unified fixed logistics", () => {
  it("computes road-speed carrier and stationary worker bodies per room blueprint", () => {
    const e28 = getRoomBlueprint("E28S57")!;
    const e27 = getRoomBlueprint("E27S57")!;

    expect(getLogisticsBody(e28, CreepRole.HARVESTER, "mine-east", 600)).toEqual([WORK, WORK, WORK, WORK, WORK, CARRY, MOVE]);
    expect(getLogisticsBody(e28, CreepRole.CARRIER, "mine-carrier", 600)).toEqual([CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE]);
    expect(getBodyCost(getLogisticsBody(e27, CreepRole.CARRIER, "mine-carrier", 1300))).toBe(1050);
    expect(getLogisticsBody(e27, CreepRole.CARRIER, "hub-carrier", 800)).toEqual([CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE]);
    expect(getBodyCost(getLogisticsBody(e27, CreepRole.BUILDER, undefined, 800))).toBe(800);
    expect(getBodyCost(getLogisticsBody(e27, CreepRole.UPGRADER, "upgrade-west", 700))).toBe(700);
  });

  it("caps hub withdrawals by reserved energy and free capacity", () => {
    expect(refillAmount(1000, 200, 350)).toBe(350);
    expect(refillAmount(350, 200, 350)).toBe(150);
    expect(refillAmount(200, 200, 350)).toBe(0);
  });

  it("migrates legacy westJob memory fields in place and reuses spare carriers", () => {
    const legacyMiner = {
      name: "m1",
      spawning: false,
      room: { name: "E27S57" },
      pos: { x: 7, y: 20 },
      ticksToLive: 500,
      memory: { role: CreepRole.HARVESTER, westJob: "miner", logisticsMine: "mine-west" } as CreepMemory,
      store: { [RESOURCE_ENERGY]: 0, getUsedCapacity: () => 0 },
      getActiveBodyparts: (p: BodyPartConstant) => (p === WORK ? 5 : 1),
    } as unknown as Creep;

    const spareCarrier = {
      name: "c1",
      spawning: false,
      room: { name: "E27S57" },
      pos: { x: 25, y: 20 },
      ticksToLive: 600,
      memory: { role: CreepRole.CARRIER } as CreepMemory,
      store: { [RESOURCE_ENERGY]: 0, getUsedCapacity: () => 0 },
      getActiveBodyparts: (p: BodyPartConstant) => (p === CARRY ? 8 : p === MOVE ? 4 : 0),
    } as unknown as Creep;

    const state = {
      room: { name: "E27S57", controller: { my: true, level: 4 }, memory: {}, storage: undefined, getTerrain: () => ({ get: () => 0 }) },
      creeps: [legacyMiner, spareCarrier],
      sources: [{ id: "s1", pos: { x: 8, y: 21 } }],
      structures: [],
      constructionSites: [],
      hostiles: [],
      spawns: [],
      towers: [],
      containers: [
        { id: "hub", pos: { x: 25, y: 19 }, store: { [RESOURCE_ENERGY]: 500 } },
        { id: "mw", pos: { x: 7, y: 20 }, store: { [RESOURCE_ENERGY]: 800 } },
      ],
      roads: [],
      droppedEnergy: [],
      tombstones: [],
      damagedStructures: [],
      spawningMemories: [],
    } as unknown as RoomState;

    const logistics = collectLogistics(state)!;
    expect(legacyMiner.memory.logisticsJob).toBe("mine-west");
    expect(legacyMiner.memory.westJob).toBeUndefined();
    expect(logistics.workers.get("mine-west")).toEqual([legacyMiner]);
    // 空闲 Carrier 被优先借调到最高优先级的空缺岗位 hub-carrier。
    expect(spareCarrier.memory.logisticsJob).toBe("hub-carrier");
  });

  it("applies 3600/2800 hysteresis for RCL5 mine-haul relief carrier", () => {
    expect(collectLogistics(makeReliefState(1800, 1800))!.mineHaulRelief).toBe(true);
    expect(collectLogistics(makeReliefState(1500, 1400, true))!.mineHaulRelief).toBe(true);
    expect(collectLogistics(makeReliefState(1400, 1400, true))!.mineHaulRelief).toBe(false);
  });
});

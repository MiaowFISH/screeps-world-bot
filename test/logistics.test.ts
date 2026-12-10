import { describe, expect, it, vi } from "vitest";

import { getRoomBlueprint } from "../src/blueprints";
import { collectLogistics, getLogisticsBody, refillAmount, runLogisticsSpawn } from "../src/room/logistics";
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

function makeCrew(role: CreepRole, job: string): Creep {
  return {
    name: `${role}_${job}`,
    spawning: false,
    room: { name: "E28S57" },
    pos: { x: 30, y: 39 },
    ticksToLive: 1000,
    memory: { role, logisticsJob: job },
    store: { [RESOURCE_ENERGY]: 0, getUsedCapacity: () => 0 },
    getActiveBodyparts: () => 5,
  } as unknown as Creep;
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

  it("spawns a fallback mobile upgrader when controllerBox is missing, and spawns tower-carrier from storage for any low tower", () => {
    const spawned: Array<{ body: BodyPartConstant[]; memory: CreepMemory }> = [];

    const baseState = (withFallbackUpgrader: boolean): RoomState => {
      const creeps = [makeCrew(CreepRole.HARVESTER, "mine-east"), makeCrew(CreepRole.HARVESTER, "mine-west"), makeCrew(CreepRole.CARRIER, "mine-carrier")];
      if (withFallbackUpgrader) {
        creeps.push({
          name: "Upgrader_fallback",
          spawning: false,
          room: { name: "E28S57" },
          pos: { x: 28, y: 33 },
          ticksToLive: 1000,
          memory: { role: CreepRole.UPGRADER },
          store: { [RESOURCE_ENERGY]: 0, getUsedCapacity: () => 0 },
          getActiveBodyparts: () => 4,
        } as unknown as Creep);
      }

      const state = {
        room: {
          name: "E28S57",
          controller: { my: true, level: 5 },
          memory: {},
          energyAvailable: 1800,
          energyCapacityAvailable: 1800,
          storage: { id: "st", pos: { x: 29, y: 33 }, store: { [RESOURCE_ENERGY]: 300_000 } },
          getTerrain: () => ({ get: () => 0 }),
        },
        creeps,
        sources: [
          { id: "se", pos: { x: 34, y: 39 } },
          { id: "sw", pos: { x: 31, y: 40 } },
        ],
        structures: [],
        constructionSites: [],
        hostiles: [],
        spawns: [
          {
            name: "Spawn1",
            spawning: null,
            isActive: () => true,
            spawnCreep: (body: BodyPartConstant[], _name: string, opts: { memory: CreepMemory }) => {
              spawned.push({ body, memory: opts.memory });
              return OK;
            },
          },
        ],
        towers: [
          { id: "t-north", pos: { x: 25, y: 21, getRangeTo: () => 10 }, store: { [RESOURCE_ENERGY]: 100 }, isActive: () => true },
          { id: "t-south", pos: { x: 29, y: 30, getRangeTo: () => 5 }, store: { [RESOURCE_ENERGY]: 9 }, isActive: () => true },
        ],
        containers: [
          { id: "ce", pos: { x: 35, y: 38 }, store: { [RESOURCE_ENERGY]: 200 } },
          { id: "cw", pos: { x: 30, y: 39 }, store: { [RESOURCE_ENERGY]: 200 } },
        ],
        roads: [],
        droppedEnergy: [],
        tombstones: [],
        damagedStructures: [{ structureType: STRUCTURE_WALL, hits: 1, hitsMax: 300_000_000 }],
        spawningMemories: [],
        defenseRepairCap: 500_000,
      } as unknown as RoomState;
      state.logistics = collectLogistics(state);
      return state;
    };

    vi.stubGlobal("Game", { time: 100 });
    try {
      // controllerBox 缺失且没有 Upgrader 时，优先孵化普通移动 Upgrader 保底升级。
      const first = baseState(false);
      expect(first.logistics?.towerSupply?.tower.id).toBe("t-south");
      expect(first.logistics?.towerSupply?.needsDefenseRepair).toBe(true);
      expect(runLogisticsSpawn(first)).toBe(true);
      expect(spawned[0]?.memory.role).toBe(CreepRole.UPGRADER);
      expect(spawned[0]?.memory.logisticsJob).toBeUndefined();

      // 保底 Upgrader 已存在后，即使 hub 缺失也会依靠 storage 孵化 tower-carrier 补低能量塔。
      spawned.length = 0;
      const second = baseState(true);
      expect(runLogisticsSpawn(second)).toBe(true);
      expect(spawned[0]?.memory.role).toBe(CreepRole.CARRIER);
      expect(spawned[0]?.memory.logisticsJob).toBe("tower-carrier");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

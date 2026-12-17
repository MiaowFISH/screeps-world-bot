import { describe, expect, it, vi } from "vitest";

import { getRoomBlueprint } from "../src/blueprints";
import { runFixedRole } from "../src/role/fixed";
import { collectLogistics, getLogisticsBody, refillAmount, runLogisticsSpawn } from "../src/room/logistics";
import type { RoomState } from "../src/room/roomState";
import { CreepRole } from "../src/types";
import { getBodyCost } from "../src/utils/body";
import { primeRoomPathCache } from "../src/utils/path";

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

function makePos(x: number, y: number) {
  return {
    x,
    y,
    roomName: "E28S57",
    isNearTo: (t: { pos?: { x: number; y: number }; x?: number; y?: number }) => {
      const tx = t.pos?.x ?? t.x ?? 0;
      const ty = t.pos?.y ?? t.y ?? 0;
      return Math.abs(x - tx) <= 1 && Math.abs(y - ty) <= 1;
    },
    getRangeTo: (t: { pos?: { x: number; y: number }; x?: number; y?: number }) => {
      const tx = t.pos?.x ?? t.x ?? 0;
      const ty = t.pos?.y ?? t.y ?? 0;
      return Math.max(Math.abs(x - tx), Math.abs(y - ty));
    },
    getDirectionTo: () => 1 as DirectionConstant,
  };
}

function makeCrew(role: CreepRole, job: string, carryParts = 8, ticksToLive = 1000): Creep {
  return {
    name: `${role}_${job}`,
    spawning: false,
    room: { name: "E28S57" },
    pos: { x: 30, y: 39 },
    ticksToLive,
    memory: { role, logisticsJob: job },
    store: { [RESOURCE_ENERGY]: 0, getUsedCapacity: () => 0 },
    getActiveBodyparts: (p: BodyPartConstant) => (p === CARRY ? carryParts : p === WORK ? 5 : 4),
  } as unknown as Creep;
}

describe("unified fixed logistics", () => {
  it("computes road-speed carrier and stationary worker bodies per room blueprint", () => {
    const e28 = getRoomBlueprint("E28S57")!;
    const e27 = getRoomBlueprint("E27S57")!;

    expect(getLogisticsBody(e28, CreepRole.HARVESTER, "mine-east", 600)).toEqual([WORK, WORK, WORK, WORK, WORK, CARRY, MOVE]);
    expect(getBodyCost(getLogisticsBody(e28, CreepRole.CARRIER, "mine-carrier", 900))).toBe(900);
    expect(getLogisticsBody(e28, CreepRole.CARRIER, "mine-carrier", 900).filter((p) => p === CARRY)).toHaveLength(12);
    expect(getLogisticsBody(e28, CreepRole.CARRIER, "controller-carrier", 600)).toEqual([
      CARRY,
      CARRY,
      CARRY,
      CARRY,
      CARRY,
      CARRY,
      CARRY,
      CARRY,
      MOVE,
      MOVE,
      MOVE,
      MOVE,
    ]);
    expect(getBodyCost(getLogisticsBody(e27, CreepRole.CARRIER, "mine-carrier", 1300))).toBe(1050);
    expect(getLogisticsBody(e27, CreepRole.CARRIER, "hub-carrier", 800)).toEqual([CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE]);
    expect(getBodyCost(getLogisticsBody(e28, CreepRole.SUPPLIER, "supplier", 900))).toBe(900);
    expect(getLogisticsBody(e28, CreepRole.SUPPLIER, "supplier", 900).filter((p) => p === CARRY)).toHaveLength(12);
    expect(getBodyCost(getLogisticsBody(e27, CreepRole.BUILDER, undefined, 800, 6))).toBe(800);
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
    const legacyBuilderCarrier = makeCrew(CreepRole.CARRIER, "builder-carrier", 6);
    const manualLegacyCarrier = makeCrew(CreepRole.CARRIER, "mine-carrier", 8);
    manualLegacyCarrier.name = "manual-carrier";
    manualLegacyCarrier.memory = { role: CreepRole.CARRIER, westJob: "mine-carrier", controlMode: "manual" } as CreepMemory;

    const state = {
      room: { name: "E27S57", controller: { my: true, level: 4 }, memory: {}, storage: undefined, getTerrain: () => ({ get: () => 0 }) },
      creeps: [legacyMiner, spareCarrier, legacyBuilderCarrier, manualLegacyCarrier],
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
    expect(legacyBuilderCarrier.memory).toMatchObject({ role: CreepRole.SUPPLIER, logisticsJob: "supplier" });
    expect(logistics.workers.get("supplier")).toEqual([legacyBuilderCarrier]);
    expect(manualLegacyCarrier.memory).toEqual({ role: CreepRole.CARRIER, westJob: "mine-carrier", controlMode: "manual" });
    expect(logistics.workers.get("mine-carrier")).toBeUndefined();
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
      const creeps = [makeCrew(CreepRole.HARVESTER, "mine-east"), makeCrew(CreepRole.HARVESTER, "mine-west"), makeCrew(CreepRole.CARRIER, "mine-carrier", 12)];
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

      // 保底 Upgrader 已存在后，E28S57 已由 controller-carrier/mine-carrier 顺带补塔，不再单独孵化 tower-carrier。
      spawned.length = 0;
      const second = baseState(true);
      expect(runLogisticsSpawn(second)).toBe(true);
      expect(spawned).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("pre-spawns replacement carriers before expiry and ignores undersized retiring carriers", () => {
    const spawned: Array<{ body: BodyPartConstant[]; memory: CreepMemory }> = [];
    const retiring4c = {
      name: "Carrier_old_4c",
      spawning: false,
      room: { name: "E28S57" },
      pos: { x: 31, y: 32 },
      ticksToLive: 900,
      memory: { role: CreepRole.CARRIER, logisticsJob: "tower-carrier", towerCarrierRetiring: true } as CreepMemory,
      store: { [RESOURCE_ENERGY]: 0, getUsedCapacity: () => 0 },
      getActiveBodyparts: (p: BodyPartConstant) => (p === CARRY ? 4 : p === MOVE ? 2 : 0),
    } as unknown as Creep;

    const dyingMineCarrier = makeCrew(CreepRole.CARRIER, "mine-carrier", 8, 70);
    const state = {
      room: {
        name: "E28S57",
        controller: { my: true, level: 5 },
        memory: {},
        energyAvailable: 1800,
        energyCapacityAvailable: 1800,
        storage: { id: "st", pos: { x: 29, y: 33 }, store: { [RESOURCE_ENERGY]: 100_000 } },
        getTerrain: () => ({ get: () => 0 }),
      },
      creeps: [makeCrew(CreepRole.HARVESTER, "mine-east"), makeCrew(CreepRole.HARVESTER, "mine-west"), dyingMineCarrier, retiring4c],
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
      towers: [],
      containers: [
        { id: "ce", pos: { x: 35, y: 38 }, store: { [RESOURCE_ENERGY]: 400 } },
        { id: "cw", pos: { x: 30, y: 39 }, store: { [RESOURCE_ENERGY]: 400 } },
        { id: "cb", pos: { x: 25, y: 14 }, store: { [RESOURCE_ENERGY]: 200 } },
      ],
      roads: [],
      droppedEnergy: [],
      tombstones: [],
      damagedStructures: [],
      spawningMemories: [],
    } as unknown as RoomState;
    state.logistics = collectLogistics(state);

    vi.stubGlobal("Game", { time: 200 });
    try {
      // 退役 4C 不会被借调去顶 controller-carrier 或 mine-carrier。
      expect(retiring4c.memory.logisticsJob).toBe("tower-carrier");
      expect(runLogisticsSpawn(state)).toBe(true);
      expect(spawned[0]?.memory.logisticsJob).toBe("mine-carrier");
      expect(spawned[0]?.body.filter((p) => p === CARRY)).toHaveLength(12);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("spawns a dedicated Supplier before a demand-sized high-WORK Builder", () => {
    const spawned: Array<{ body: BodyPartConstant[]; memory: CreepMemory }> = [];
    const state = {
      room: {
        name: "E28S57",
        controller: { my: true, level: 5 },
        memory: {},
        energyAvailable: 1300,
        energyCapacityAvailable: 1300,
        storage: { id: "st", pos: { x: 29, y: 33 }, store: { [RESOURCE_ENERGY]: 100_000 } },
        getTerrain: () => ({ get: () => 0 }),
      },
      creeps: [
        makeCrew(CreepRole.HARVESTER, "mine-east"),
        makeCrew(CreepRole.HARVESTER, "mine-west"),
        makeCrew(CreepRole.CARRIER, "mine-carrier", 12),
        makeCrew(CreepRole.CARRIER, "controller-carrier"),
        makeCrew(CreepRole.UPGRADER, "upgrade-east"),
        makeCrew(CreepRole.UPGRADER, "upgrade-west"),
      ],
      sources: [
        { id: "se", pos: { x: 34, y: 39 } },
        { id: "sw", pos: { x: 31, y: 40 } },
      ],
      structures: [],
      constructionSites: [{ my: true, progress: 0, progressTotal: 50_000 }],
      hostiles: [],
      spawns: [
        {
          name: "Spawn1",
          spawning: null,
          isActive: () => true,
          spawnCreep: (body: BodyPartConstant[], _name: string, options: { memory: CreepMemory }) => {
            spawned.push({ body, memory: options.memory });
            return OK;
          },
        },
      ],
      towers: [],
      containers: [
        { id: "hub", pos: { x: 31, y: 32 }, store: { [RESOURCE_ENERGY]: 1000 } },
        { id: "north", pos: { x: 30, y: 31 }, store: { [RESOURCE_ENERGY]: 1000 } },
        { id: "controller", pos: { x: 25, y: 14 }, store: { [RESOURCE_ENERGY]: 1000 } },
        { id: "east", pos: { x: 35, y: 38 }, store: { [RESOURCE_ENERGY]: 1000 } },
        { id: "west", pos: { x: 30, y: 39 }, store: { [RESOURCE_ENERGY]: 1000 } },
      ],
      roads: [],
      droppedEnergy: [],
      tombstones: [],
      damagedStructures: [],
      spawningMemories: [],
    } as unknown as RoomState;
    state.logistics = collectLogistics(state);

    vi.stubGlobal("Game", { time: 500 });
    try {
      runLogisticsSpawn(state);
      expect(spawned[0]?.memory).toMatchObject({ role: CreepRole.SUPPLIER, logisticsJob: "supplier" });
      expect(spawned[0]?.body.filter((part) => part === CARRY)).toHaveLength(12);

      state.spawningMemories = [spawned[0]!.memory];
      state.logistics = collectLogistics(state);
      runLogisticsSpawn(state);
      expect(spawned[1]?.memory).toMatchObject({ role: CreepRole.BUILDER, workParts: 7 });
      expect(spawned[1]?.body.filter((part) => part === WORK)).toHaveLength(7);
      expect(spawned[1]?.body.filter((part) => part === CARRY)).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("refills fixed Builders through the Supplier role", () => {
    const transfer = vi.fn<() => ScreepsReturnCode>(() => OK);
    const withdraw = vi.fn<() => ScreepsReturnCode>(() => OK);
    const builder = {
      id: "builder-1",
      name: "Builder_E28S57_1",
      spawning: false,
      pos: makePos(26, 37),
      memory: { role: CreepRole.BUILDER, workParts: 10 } as CreepMemory,
      store: { [RESOURCE_ENERGY]: 0, getFreeCapacity: () => 100 },
      getActiveBodyparts: (part: BodyPartConstant) => (part === WORK ? 10 : 0),
      say: vi.fn<() => void>(),
      build: vi.fn<() => ScreepsReturnCode>(() => OK),
    } as unknown as Creep;
    const supplier = {
      id: "supplier-1",
      name: "Supplier_E28S57_1",
      spawning: false,
      pos: makePos(26, 38),
      ticksToLive: 1200,
      memory: { role: CreepRole.SUPPLIER, logisticsJob: "supplier" } as CreepMemory,
      store: { [RESOURCE_ENERGY]: 600 },
      getActiveBodyparts: (part: BodyPartConstant) => (part === CARRY ? 12 : part === MOVE ? 6 : 0),
      transfer,
      withdraw,
    } as unknown as Creep;
    const depot = { id: "north", pos: { x: 30, y: 31 }, store: { [RESOURCE_ENERGY]: 1000 } } as StructureContainer;
    const logistics = {
      blueprint: getRoomBlueprint("E28S57")!,
      hub: depot,
      storage: undefined,
      builderStations: [{ builder, pos: { x: 26, y: 37 }, site: {}, depots: [] }],
      supplierTargetCount: 1,
      builderSupplyClaims: new Set<string>(),
      hubWithdrawn: 0,
      depotWithdrawals: new Map<string, number>(),
      workers: new Map([["supplier", [supplier]]]),
    } as unknown as NonNullable<RoomState["logistics"]>;
    const state = {
      room: { name: "E28S57", controller: { my: true, level: 5 }, getTerrain: () => ({ get: () => 0 }) },
      creeps: [builder, supplier],
      constructionSites: [{ my: true }],
      structures: [],
      containers: [depot],
      roads: [],
      hostiles: [],
      droppedEnergy: [],
      tombstones: [],
      spawns: [],
      sources: [],
      spawningMemories: [],
      damagedStructures: [],
      logistics,
    } as unknown as RoomState;

    expect(runFixedRole(builder, state)).toBe(true);
    expect(withdraw).not.toHaveBeenCalled();
    expect(runFixedRole(supplier, state)).toBe(true);
    expect(transfer).toHaveBeenCalledWith(builder, RESOURCE_ENERGY, 100);
  });

  it("transfers 70 energy to central tower on controller-carrier trip and naturally retires old tower-carrier", () => {
    const transfer = vi.fn<() => ScreepsReturnCode>(() => OK);
    const centralTower = {
      id: "t-center",
      pos: { x: 25, y: 21 },
      store: { [RESOURCE_ENERGY]: 400, getFreeCapacity: () => 600 },
      isActive: () => true,
    };
    const room = {
      name: "E28S57",
      controller: { my: true, level: 5, pos: { x: 24, y: 10 } },
      memory: {},
      energyAvailable: 1800,
      energyCapacityAvailable: 1800,
      storage: { id: "st", pos: { x: 29, y: 33 }, store: { [RESOURCE_ENERGY]: 100_000, getFreeCapacity: () => 900_000 } },
      find: () => [],
      getTerrain: () => ({ get: () => 0 }),
    };
    const controllerCarrier = {
      id: "c-ctrl",
      name: "Carrier_ctrl_8c",
      spawning: false,
      fatigue: 0,
      body: [
        { type: CARRY, hits: 100 },
        { type: CARRY, hits: 100 },
        { type: MOVE, hits: 100 },
      ],
      room,
      pos: makePos(26, 21),
      ticksToLive: 1200,
      memory: { role: CreepRole.CARRIER, logisticsJob: "controller-carrier" } as CreepMemory,
      store: { [RESOURCE_ENERGY]: 400, getUsedCapacity: () => 400, getFreeCapacity: () => 0 },
      getActiveBodyparts: (p: BodyPartConstant) => (p === CARRY ? 8 : p === MOVE ? 4 : 0),
      transfer,
      move: vi.fn<() => ScreepsReturnCode>(() => OK),
      moveByPath: vi.fn<() => ScreepsReturnCode>(() => OK),
      moveTo: vi.fn<() => ScreepsReturnCode>(() => OK),
    } as unknown as Creep;

    const oldTowerCarrier = {
      id: "c-old",
      name: "Carrier_old_tower",
      spawning: false,
      fatigue: 0,
      body: [
        { type: CARRY, hits: 100 },
        { type: MOVE, hits: 100 },
      ],
      room,
      pos: makePos(28, 32),
      ticksToLive: 1000,
      memory: { role: CreepRole.CARRIER, logisticsJob: "tower-carrier" } as CreepMemory,
      store: { [RESOURCE_ENERGY]: 0, getUsedCapacity: () => 0, getFreeCapacity: () => 200 },
      getActiveBodyparts: (p: BodyPartConstant) => (p === CARRY ? 4 : p === MOVE ? 2 : 0),
      move: vi.fn<() => ScreepsReturnCode>(() => OK),
    } as unknown as Creep;

    const state = {
      room,
      creeps: [controllerCarrier, oldTowerCarrier],
      sources: [],
      structures: [],
      constructionSites: [],
      hostiles: [],
      spawns: [{ name: "Spawn1", pos: { x: 27, y: 32 }, spawning: null, isActive: () => true }],
      towers: [centralTower],
      containers: [{ id: "cb", pos: { x: 25, y: 14 }, store: { [RESOURCE_ENERGY]: 100, getFreeCapacity: () => 1900 } }],
      roads: [],
      droppedEnergy: [],
      droppedResources: [],
      tombstones: [],
      damagedStructures: [],
      spawningMemories: [],
    } as unknown as RoomState;
    state.logistics = collectLogistics(state);

    vi.stubGlobal(
      "RoomPosition",
      class {
        constructor(
          public x: number,
          public y: number,
          public roomName: string,
        ) {}
      },
    );
    vi.stubGlobal("PathFinder", {
      search: () => ({ path: [{ x: 26, y: 20, roomName: "E28S57" }], incomplete: false }),
      CostMatrix: class {
        set() {}
        get() {
          return 0;
        }
        clone() {
          return this;
        }
      },
    });
    vi.stubGlobal("FIND_SOURCES", 105);
    vi.stubGlobal("FIND_MINERALS", 116);
    vi.stubGlobal("FIND_CREEPS", 101);
    vi.stubGlobal("FIND_POWER_CREEPS", 119);
    vi.stubGlobal("ERR_NOT_FOUND", -5);
    vi.stubGlobal("ERR_TIRED", -11);
    vi.stubGlobal("Game", { time: 300, rooms: { E28S57: state.room } });
    primeRoomPathCache("E28S57", [], [], []);
    try {
      expect(runFixedRole(controllerCarrier, state)).toBe(true);
      expect(transfer).toHaveBeenCalledWith(centralTower, RESOURCE_ENERGY, 70);
      expect(controllerCarrier.memory.controllerTowerSupplied).toBe(true);

      expect(runFixedRole(oldTowerCarrier, state)).toBe(true);
      expect(oldTowerCarrier.memory.towerCarrierRetiring).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("withdraws from storage for spawn/ext refill when mine boxes are low and tops up south mineTower", () => {
    const withdraw = vi.fn<() => ScreepsReturnCode>(() => OK);
    const transfer = vi.fn<() => ScreepsReturnCode>(() => OK);
    const storage = { id: "st", pos: { x: 29, y: 33 }, store: { [RESOURCE_ENERGY]: 50_000, getFreeCapacity: () => 950_000 } };
    const southTower = { id: "t-south", pos: { x: 29, y: 30 }, store: { [RESOURCE_ENERGY]: 460, getFreeCapacity: () => 540 }, isActive: () => true };

    const emptyMineCarrier = {
      id: "mc-1",
      name: "Carrier_mine_8c",
      spawning: false,
      fatigue: 0,
      room: { name: "E28S57" },
      pos: makePos(29, 32),
      ticksToLive: 1200,
      memory: { role: CreepRole.CARRIER, logisticsJob: "mine-carrier" } as CreepMemory,
      store: { [RESOURCE_ENERGY]: 0, getUsedCapacity: () => 0, getFreeCapacity: () => 400 },
      getActiveBodyparts: (p: BodyPartConstant) => (p === CARRY ? 8 : p === MOVE ? 4 : 0),
      withdraw,
      transfer,
    } as unknown as Creep;

    const loadedMineCarrier = {
      ...emptyMineCarrier,
      pos: makePos(30, 31),
      store: { [RESOURCE_ENERGY]: 400, getUsedCapacity: () => 400, getFreeCapacity: () => 0 },
    } as unknown as Creep;

    const buildState = (carrier: Creep, energyAvailable: number): RoomState => {
      const state = {
        room: {
          name: "E28S57",
          controller: { my: true, level: 5 },
          memory: {},
          energyAvailable,
          energyCapacityAvailable: 1800,
          storage,
          getTerrain: () => ({ get: () => 0 }),
        },
        creeps: [carrier],
        sources: [
          { id: "se", pos: { x: 34, y: 39 } },
          { id: "sw", pos: { x: 31, y: 40 } },
        ],
        structures: [],
        constructionSites: [],
        hostiles: [],
        spawns: [{ name: "Spawn1", pos: { x: 27, y: 32 }, spawning: null, isActive: () => true }],
        towers: [southTower],
        containers: [
          { id: "ce", pos: { x: 35, y: 38 }, store: { [RESOURCE_ENERGY]: 150 } },
          { id: "cw", pos: { x: 30, y: 39 }, store: { [RESOURCE_ENERGY]: 100 } },
        ],
        roads: [],
        droppedEnergy: [],
        droppedResources: [],
        tombstones: [],
        damagedStructures: [],
        spawningMemories: [],
      } as unknown as RoomState;
      state.logistics = collectLogistics(state);
      return state;
    };

    expect(runFixedRole(emptyMineCarrier, buildState(emptyMineCarrier, 1200))).toBe(true);
    expect(withdraw).toHaveBeenCalledWith(storage, RESOURCE_ENERGY, 400);

    expect(runFixedRole(loadedMineCarrier, buildState(loadedMineCarrier, 1800))).toBe(true);
    expect(transfer).toHaveBeenCalledWith(southTower, RESOURCE_ENERGY);
  });

  it("loads controller-carrier from storage when the north box cannot fill its remaining capacity", () => {
    const withdraw = vi.fn<() => ScreepsReturnCode>(() => OK);
    const storage = { id: "st", pos: { x: 29, y: 33 }, store: { [RESOURCE_ENERGY]: 50_000, getFreeCapacity: () => 950_000 } };
    const carrier = {
      id: "cc-1",
      name: "Carrier_controller_8c",
      spawning: false,
      fatigue: 0,
      body: [
        { type: CARRY, hits: 100 },
        { type: MOVE, hits: 100 },
      ],
      room: { name: "E28S57" },
      pos: makePos(29, 33),
      ticksToLive: 1200,
      memory: { role: CreepRole.CARRIER, logisticsJob: "controller-carrier" } as CreepMemory,
      store: { [RESOURCE_ENERGY]: 0, getUsedCapacity: () => 0, getFreeCapacity: () => 800 },
      getActiveBodyparts: (p: BodyPartConstant) => (p === CARRY ? 8 : p === MOVE ? 4 : 0),
      withdraw,
    } as unknown as Creep;
    const state = {
      room: {
        name: "E28S57",
        controller: { my: true, level: 5 },
        memory: {},
        energyAvailable: 1800,
        energyCapacityAvailable: 1800,
        storage,
        getTerrain: () => ({ get: () => 0 }),
      },
      creeps: [carrier],
      sources: [],
      structures: [],
      constructionSites: [],
      hostiles: [],
      spawns: [{ name: "Spawn1", pos: { x: 27, y: 32 }, spawning: null, isActive: () => true }],
      towers: [],
      containers: [
        { id: "north", pos: { x: 30, y: 31 }, store: { [RESOURCE_ENERGY]: 400 } },
        { id: "controller", pos: { x: 25, y: 14 }, store: { [RESOURCE_ENERGY]: 800 } },
        { id: "hub", pos: { x: 31, y: 32 }, store: { [RESOURCE_ENERGY]: 800 } },
      ],
      roads: [],
      droppedEnergy: [],
      droppedResources: [],
      tombstones: [],
      damagedStructures: [],
      spawningMemories: [],
    } as unknown as RoomState;
    state.logistics = collectLogistics(state);

    expect(runFixedRole(carrier, state)).toBe(true);
    expect(withdraw).toHaveBeenCalledWith(storage, RESOURCE_ENERGY, 800);
  });

  it("tops up the north box to 800 before storing east-mine overflow", () => {
    const transfer = vi.fn<() => ScreepsReturnCode>(() => OK);
    const carrier = {
      id: "mc-1",
      name: "Carrier_mine_8c",
      spawning: false,
      fatigue: 0,
      body: [
        { type: CARRY, hits: 100 },
        { type: MOVE, hits: 100 },
      ],
      room: { name: "E28S57" },
      pos: makePos(30, 32),
      ticksToLive: 1200,
      memory: {
        role: CreepRole.CARRIER,
        logisticsJob: "mine-carrier",
        logisticsCargoMine: "mine-east",
      } as CreepMemory,
      store: { [RESOURCE_ENERGY]: 800, getUsedCapacity: () => 800, getFreeCapacity: () => 0 },
      getActiveBodyparts: (p: BodyPartConstant) => (p === CARRY ? 8 : p === MOVE ? 4 : 0),
      transfer,
    } as unknown as Creep;
    const state = {
      room: {
        name: "E28S57",
        controller: { my: true, level: 5 },
        memory: {},
        energyAvailable: 1800,
        energyCapacityAvailable: 1800,
        getTerrain: () => ({ get: () => 0 }),
      },
      creeps: [carrier],
      sources: [
        { id: "se", pos: { x: 34, y: 39 } },
        { id: "sw", pos: { x: 31, y: 40 } },
      ],
      structures: [],
      constructionSites: [],
      hostiles: [],
      spawns: [{ name: "Spawn1", pos: { x: 27, y: 32 }, spawning: null, isActive: () => true }],
      towers: [],
      containers: [
        { id: "north", pos: { x: 30, y: 31 }, store: { [RESOURCE_ENERGY]: 400, getFreeCapacity: () => 1600 } },
        { id: "controller", pos: { x: 25, y: 14 }, store: { [RESOURCE_ENERGY]: 800 } },
        { id: "hub", pos: { x: 31, y: 32 }, store: { [RESOURCE_ENERGY]: 800, getFreeCapacity: () => 1200 } },
        { id: "east", pos: { x: 35, y: 38 }, store: { [RESOURCE_ENERGY]: 0 } },
        { id: "west", pos: { x: 30, y: 39 }, store: { [RESOURCE_ENERGY]: 0 } },
      ],
      roads: [],
      droppedEnergy: [],
      droppedResources: [],
      tombstones: [],
      damagedStructures: [],
      spawningMemories: [],
    } as unknown as RoomState;
    state.logistics = collectLogistics(state);

    expect(runFixedRole(carrier, state)).toBe(true);
    expect(transfer).toHaveBeenCalledWith(expect.objectContaining({ id: "north" }), RESOURCE_ENERGY, 400);
  });

  it("places stationary Builders on off-road tiles closest to storage to shorten Supplier trips", () => {
    const storage = {
      id: "storage",
      structureType: STRUCTURE_STORAGE,
      pos: makePos(29, 33),
      store: { [RESOURCE_ENERGY]: 100_000 },
    } as unknown as StructureStorage;
    const builder = {
      id: "b1",
      name: "Builder_E28S57_1",
      spawning: false,
      room: { name: "E28S57" },
      pos: makePos(22, 35),
      ticksToLive: 1200,
      memory: { role: CreepRole.BUILDER, workParts: 10 } as CreepMemory,
      store: { [RESOURCE_ENERGY]: 0, getFreeCapacity: () => 100 },
      getActiveBodyparts: (p: BodyPartConstant) => (p === WORK ? 10 : p === CARRY ? 2 : 3),
    } as unknown as Creep;

    const state = {
      room: {
        name: "E28S57",
        controller: { my: true, level: 6 },
        memory: {},
        storage,
        energyAvailable: 2300,
        energyCapacityAvailable: 2300,
        find: () => [],
        getTerrain: () => ({ get: () => 0 }),
      },
      creeps: [builder],
      sources: [],
      structures: [storage],
      constructionSites: [
        { id: "lab1", my: true, structureType: STRUCTURE_LAB, pos: makePos(25, 37), progress: 1000, progressTotal: 50_000 },
        { id: "lab2", my: true, structureType: STRUCTURE_LAB, pos: makePos(24, 36), progress: 0, progressTotal: 50_000 },
      ],
      hostiles: [],
      spawns: [],
      towers: [],
      containers: [],
      roads: [],
      droppedEnergy: [],
      droppedResources: [],
      tombstones: [],
      damagedStructures: [],
      spawningMemories: [],
    } as unknown as RoomState;

    vi.stubGlobal("Game", { time: 700 });
    try {
      const logistics = collectLogistics(state)!;
      const station = logistics.builderStations[0];
      expect(station).toBeDefined();
      // 选出的工位应比原来的 (22,35) 明显更靠近 Storage (29,33)，且在工地射程 <=3 内。
      const distToStorage = Math.max(Math.abs(station.pos.x - 29), Math.abs(station.pos.y - 33));
      const distToSite = Math.max(Math.abs(station.pos.x - 25), Math.abs(station.pos.y - 37));
      expect(distToSite).toBeLessThanOrEqual(3);
      expect(distToStorage).toBeLessThanOrEqual(4);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("lets a moving Builder build while en route to its station", () => {
    const build = vi.fn<() => ScreepsReturnCode>(() => OK);
    const site = { id: "lab1", pos: makePos(25, 37) } as unknown as ConstructionSite;
    const builder = {
      id: "b1",
      name: "Builder_E28S57_1",
      spawning: false,
      room: { name: "E28S57", find: () => [], getTerrain: () => ({ get: () => 0 }) },
      pos: makePos(25, 36),
      fatigue: 1,
      body: [{ type: WORK }, { type: CARRY }, { type: MOVE }],
      memory: { role: CreepRole.BUILDER, workParts: 9 } as CreepMemory,
      store: { [RESOURCE_ENERGY]: 50, getFreeCapacity: () => 0 },
      getActiveBodyparts: (p: BodyPartConstant) => (p === WORK ? 9 : 1),
      build,
      say: vi.fn<() => void>(),
    } as unknown as Creep;

    const state = {
      room: { name: "E28S57", controller: { my: true, level: 6 }, find: () => [], getTerrain: () => ({ get: () => 0 }) },
      creeps: [builder],
      constructionSites: [site],
      structures: [],
      containers: [],
      roads: [],
      hostiles: [],
      droppedEnergy: [],
      tombstones: [],
      spawns: [],
      sources: [],
      spawningMemories: [],
      damagedStructures: [],
      logistics: {
        blueprint: getRoomBlueprint("E28S57")!,
        storage: { id: "st", pos: makePos(29, 33), store: { [RESOURCE_ENERGY]: 100_000 } },
        builderStations: [{ builder, pos: { x: 24, y: 38 }, site, depots: [] }],
        builderSites: [site],
        supplierTargetCount: 1,
        builderSupplyClaims: new Set<string>(),
        hubWithdrawn: 0,
        depotWithdrawals: new Map<string, number>(),
        workers: new Map(),
      },
    } as unknown as RoomState;

    vi.stubGlobal("Game", { time: 701 });
    vi.stubGlobal("ERR_TIRED", -11);
    vi.stubGlobal(
      "RoomPosition",
      class {
        constructor(
          public x: number,
          public y: number,
          public roomName: string,
        ) {}
      },
    );
    try {
      expect(runFixedRole(builder, state)).toBe(true);
      expect(build).toHaveBeenCalledWith(site);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("repurposes spare redundant carriers to assist Builder supply without stalling", () => {
    const primaryMineCarrier = makeCrew(CreepRole.CARRIER, "mine-carrier", 12, 1400);
    const spareMineCarrier = makeCrew(CreepRole.CARRIER, "mine-carrier", 8, 1100);
    spareMineCarrier.name = "Carrier_E28S57_spare";
    const builder = {
      id: "b1",
      name: "Builder_E28S57_1",
      spawning: false,
      room: { name: "E28S57" },
      pos: makePos(24, 38),
      ticksToLive: 1200,
      memory: { role: CreepRole.BUILDER, workParts: 9, builderStation: { x: 24, y: 38 } } as CreepMemory,
      store: { [RESOURCE_ENERGY]: 0, getFreeCapacity: () => 50 },
      getActiveBodyparts: (p: BodyPartConstant) => (p === WORK ? 9 : 1),
    } as unknown as Creep;

    const state = {
      room: {
        name: "E28S57",
        controller: { my: true, level: 6 },
        memory: {},
        storage: { id: "st", structureType: STRUCTURE_STORAGE, pos: makePos(29, 33), store: { [RESOURCE_ENERGY]: 600_000 } },
        energyAvailable: 2300,
        energyCapacityAvailable: 2300,
        find: () => [],
        getTerrain: () => ({ get: () => 0 }),
      },
      creeps: [primaryMineCarrier, spareMineCarrier, builder],
      sources: [
        { id: "se", pos: makePos(34, 39) },
        { id: "sw", pos: makePos(31, 40) },
      ],
      structures: [],
      constructionSites: [{ id: "lab1", my: true, structureType: STRUCTURE_LAB, pos: makePos(25, 37), progress: 1000, progressTotal: 50_000 }],
      hostiles: [],
      spawns: [],
      towers: [],
      containers: [
        { id: "ce", pos: makePos(35, 38), store: { [RESOURCE_ENERGY]: 400 } },
        { id: "cw", pos: makePos(30, 39), store: { [RESOURCE_ENERGY]: 400 } },
      ],
      roads: [],
      droppedEnergy: [],
      droppedResources: [],
      tombstones: [],
      damagedStructures: [],
      spawningMemories: [],
    } as unknown as RoomState;

    vi.stubGlobal("Game", { time: 702 });
    try {
      const logistics = collectLogistics(state)!;
      expect(spareMineCarrier.memory.role).toBe(CreepRole.SUPPLIER);
      expect(spareMineCarrier.memory.logisticsJob).toBe("supplier");
      expect(logistics.workers.get("supplier")).toContain(spareMineCarrier);
      expect(logistics.workers.get("mine-carrier")).toEqual([primaryMineCarrier]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not treat northBox as a Builder self-supply depot when hub is retired", () => {
    const northBox = {
      id: "nb",
      structureType: STRUCTURE_CONTAINER,
      pos: makePos(30, 31),
      store: { [RESOURCE_ENERGY]: 220, getFreeCapacity: () => 1780 },
    };
    const storage = {
      id: "st",
      structureType: STRUCTURE_STORAGE,
      pos: makePos(29, 33),
      store: { [RESOURCE_ENERGY]: 600_000, getFreeCapacity: () => 400_000 },
    };
    const builder = {
      id: "b1",
      name: "Builder_E28S57_84910316",
      spawning: false,
      room: { name: "E28S57" },
      pos: makePos(31, 32),
      ticksToLive: 454,
      memory: { role: CreepRole.BUILDER, workParts: 10, builderStation: { x: 31, y: 32 } } as CreepMemory,
      store: { [RESOURCE_ENERGY]: 0, getFreeCapacity: () => 100 },
      getActiveBodyparts: (p: BodyPartConstant) => (p === WORK ? 10 : p === CARRY ? 2 : 3),
    } as unknown as Creep;

    const state = {
      room: {
        name: "E28S57",
        controller: { my: true, level: 6 },
        memory: {},
        storage,
        energyAvailable: 2300,
        energyCapacityAvailable: 2300,
        find: () => [],
        getTerrain: () => ({ get: () => 0 }),
      },
      creeps: [builder],
      sources: [
        { id: "se", pos: makePos(34, 39) },
        { id: "sw", pos: makePos(31, 40) },
      ],
      structures: [],
      constructionSites: [{ id: "link1", my: true, structureType: STRUCTURE_LINK, pos: makePos(29, 32), progress: 60, progressTotal: 5000 }],
      hostiles: [],
      spawns: [],
      towers: [],
      containers: [northBox],
      roads: [],
      droppedEnergy: [],
      droppedResources: [],
      tombstones: [],
      damagedStructures: [],
      spawningMemories: [],
    } as unknown as RoomState;

    vi.stubGlobal("Game", { time: 703 });
    try {
      const logistics = collectLogistics(state)!;
      const station = logistics.builderStations[0];
      expect(station).toBeDefined();
      expect(station.depots).toEqual([]);
      expect(logistics.supplierTargetCount).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("moves a Supplier off the road onto an off-road supply spot next to the Builder", () => {
    const transfer = vi.fn<() => ScreepsReturnCode>(() => OK);
    const moveByPath = vi.fn<() => ScreepsReturnCode>(() => OK);
    const builder = {
      id: "b1",
      name: "Builder_E28S57_84910316",
      spawning: false,
      room: { name: "E28S57" },
      pos: makePos(31, 32),
      ticksToLive: 454,
      memory: { role: CreepRole.BUILDER, workParts: 10, builderStation: { x: 31, y: 32 } } as CreepMemory,
      store: { [RESOURCE_ENERGY]: 0, getFreeCapacity: () => 100 },
      getActiveBodyparts: (p: BodyPartConstant) => (p === WORK ? 10 : p === CARRY ? 2 : 3),
    } as unknown as Creep;

    // Supplier 站在主干道/港口 (30,32) 上，紧邻 Builder (31,32)；应边喂能边挪到离路格 (30,31)。
    const supplier = {
      id: "s1",
      name: "Supplier_E28S57_84910262",
      spawning: false,
      room: {
        name: "E28S57",
        find: () => [],
        getTerrain: () => ({ get: () => 0 }),
      },
      pos: makePos(30, 32),
      fatigue: 0,
      ticksToLive: 400,
      body: [{ type: CARRY }, { type: MOVE }],
      memory: { role: CreepRole.SUPPLIER, logisticsJob: "supplier" } as CreepMemory,
      store: { [RESOURCE_ENERGY]: 600, getFreeCapacity: () => 0 },
      getActiveBodyparts: (p: BodyPartConstant) => (p === CARRY ? 12 : p === MOVE ? 6 : 0),
      transfer,
      moveByPath,
    } as unknown as Creep;

    const storage = {
      id: "st",
      structureType: STRUCTURE_STORAGE,
      pos: makePos(29, 33),
      store: { [RESOURCE_ENERGY]: 600_000, getFreeCapacity: () => 400_000 },
    };
    const extensions = [
      { id: "e1", structureType: STRUCTURE_EXTENSION, pos: makePos(32, 31) },
      { id: "e2", structureType: STRUCTURE_EXTENSION, pos: makePos(30, 33) },
      { id: "e3", structureType: STRUCTURE_EXTENSION, pos: makePos(32, 33) },
    ];
    const roads = [
      { structureType: STRUCTURE_ROAD, pos: makePos(30, 32) },
      { structureType: STRUCTURE_ROAD, pos: makePos(31, 31) },
      { structureType: STRUCTURE_ROAD, pos: makePos(31, 33) },
      { structureType: STRUCTURE_ROAD, pos: makePos(32, 32) },
    ];
    const room = {
      name: "E28S57",
      controller: { my: true, level: 6, pos: makePos(24, 10) },
      storage,
      find: (type: number) => (type === FIND_STRUCTURES ? [...extensions, ...roads, storage] : []),
      getTerrain: () => ({ get: () => 0 }),
    };
    (supplier as unknown as { room: typeof room }).room = room;

    const claimedStandKeys = new Set<string>();
    const state = {
      room,
      creeps: [builder, supplier],
      constructionSites: [{ id: "link1", my: true, structureType: STRUCTURE_LINK, pos: makePos(29, 32), progress: 60, progressTotal: 5000 }],
      structures: [...extensions, storage],
      containers: [{ id: "nb", structureType: STRUCTURE_CONTAINER, pos: makePos(30, 31), store: { [RESOURCE_ENERGY]: 220 } }],
      roads,
      roadKeys: new Set(["30,32", "31,31", "31,33", "32,32"]),
      hostiles: [],
      droppedEnergy: [],
      tombstones: [],
      spawns: [],
      sources: [],
      spawningMemories: [],
      damagedStructures: [],
      claimedStandKeys,
      logistics: {
        blueprint: getRoomBlueprint("E28S57")!,
        storage,
        builderStations: [{ builder, pos: { x: 31, y: 32 }, site: { pos: makePos(29, 32) }, depots: [] }],
        supplierTargetCount: 1,
        builderSupplyClaims: new Set<string>(),
        hubWithdrawn: 0,
        depotWithdrawals: new Map<string, number>(),
        workers: new Map([["supplier", [supplier]]]),
      },
    } as unknown as RoomState;

    vi.stubGlobal("Game", { time: 704 });
    vi.stubGlobal("ERR_NOT_FOUND", -5);
    vi.stubGlobal("FIND_SOURCES", 105);
    vi.stubGlobal("FIND_CONSTRUCTION_SITES", 111);
    vi.stubGlobal("FIND_CREEPS", 101);
    vi.stubGlobal("FIND_POWER_CREEPS", 119);
    vi.stubGlobal("OBSTACLE_OBJECT_TYPES", ["extension", "storage", "link"]);
    vi.stubGlobal("PathFinder", {
      CostMatrix: class {
        private data = new Uint8Array(2500);
        set(x: number, y: number, v: number) {
          this.data[y * 50 + x] = v;
        }
        get(x: number, y: number) {
          return this.data[y * 50 + x];
        }
        clone() {
          const copy = new (this.constructor as new () => this)();
          copy.data.set(this.data);
          return copy;
        }
      },
      search: (_origin: RoomPosition, goal: { pos: RoomPosition }) => ({ path: [goal.pos], incomplete: false }),
    });
    vi.stubGlobal(
      "RoomPosition",
      class {
        constructor(
          public x: number,
          public y: number,
          public roomName: string,
        ) {}
        getRangeTo(other: { x: number; y: number }) {
          return Math.max(Math.abs(this.x - other.x), Math.abs(this.y - other.y));
        }
      },
    );
    try {
      expect(runFixedRole(supplier, state)).toBe(true);
      expect(transfer).toHaveBeenCalledWith(builder, RESOURCE_ENERGY, 100);
      expect(claimedStandKeys.has("30,31")).toBe(true);
      expect(moveByPath).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

import { describe, expect, it, vi } from "vitest";

import { getRoomBlueprint } from "../src/blueprints";
import { runFixedRole } from "../src/role/fixed";
import { runRoomLinks } from "../src/room/link";
import { collectLogistics, getLogisticsBody, runLogisticsSpawn } from "../src/room/logistics";
import type { RoomState } from "../src/room/roomState";
import { CreepRole } from "../src/types";
import { getBodyCost, getMineralCarrierBody, getMineralMinerBody } from "../src/utils/body";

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

function makeStore(contents: Record<string, number>, cap = 1000) {
  const data = { ...contents };
  const store = Object.assign(data, {
    getUsedCapacity: (r?: ResourceConstant) => {
      if (r) return typeof data[r] === "number" ? data[r] : 0;
      return Object.values(data).reduce((sum, v) => sum + (typeof v === "number" ? v : 0), 0);
    },
    getFreeCapacity: (r?: ResourceConstant) => Math.max(0, cap - store.getUsedCapacity(r)),
  });
  return store;
}

describe("E28S57 RCL6 storage-direct logistics, links, labs, and mineral harvesting", () => {
  it("builds 16W8M mineral-miner, 6C6M mineral-carrier, and 12C6M mine-carrier/supplier for E28S57", () => {
    const e28 = getRoomBlueprint("E28S57")!;
    const miner = getMineralMinerBody(2300);
    expect(miner.filter((p) => p === WORK)).toHaveLength(16);
    expect(miner.filter((p) => p === MOVE)).toHaveLength(8);
    expect(getBodyCost(miner)).toBe(2000);

    const carrier = getMineralCarrierBody(2300);
    expect(carrier.filter((p) => p === CARRY)).toHaveLength(6);
    expect(carrier.filter((p) => p === MOVE)).toHaveLength(6);
    expect(getBodyCost(carrier)).toBe(600);

    const mineCarrier = getLogisticsBody(e28, CreepRole.CARRIER, "mine-carrier", 2300);
    expect(mineCarrier.filter((p) => p === CARRY)).toHaveLength(12);
    expect(mineCarrier.filter((p) => p === MOVE)).toHaveLength(6);

    const supplier = getLogisticsBody(e28, CreepRole.SUPPLIER, "supplier", 2300);
    expect(supplier.filter((p) => p === CARRY)).toHaveLength(12);
    expect(supplier.filter((p) => p === MOVE)).toHaveLength(6);
  });

  it("transfers energy from centerLink to controllerLink only when ready and needed", () => {
    const transferEnergy = vi.fn<(target: StructureLink) => ScreepsReturnCode>(() => OK);
    const centerLink = {
      id: "center",
      pos: makePos(29, 32),
      cooldown: 0,
      store: makeStore({ [RESOURCE_ENERGY]: 800 }, 800),
      transferEnergy,
    } as unknown as StructureLink;
    const controllerLink = {
      id: "ctrl",
      pos: makePos(24, 14),
      cooldown: 0,
      store: makeStore({ [RESOURCE_ENERGY]: 200 }, 800),
    } as unknown as StructureLink;

    const state = {
      logistics: { centerLink, controllerLink },
    } as unknown as RoomState;

    expect(runRoomLinks(state)).toBe(true);
    expect(transferEnergy).toHaveBeenCalledWith(controllerLink);

    centerLink.cooldown = 3;
    expect(runRoomLinks(state)).toBe(false);
  });

  it("uses single 12C6M mine-carrier for spawn, low towers, centerLink, and storage while retiring legacy hub-carrier", () => {
    const storage = {
      id: "storage",
      structureType: STRUCTURE_STORAGE,
      pos: makePos(29, 33),
      store: makeStore({ [RESOURCE_ENERGY]: 50000, [RESOURCE_OXYGEN]: 5000 }, 1_000_000),
    } as unknown as StructureStorage;
    const spawn = {
      id: "spawn1",
      structureType: STRUCTURE_SPAWN,
      pos: makePos(27, 32),
      spawning: null,
      isActive: () => true,
      store: makeStore({ [RESOURCE_ENERGY]: 100 }, 300),
    } as unknown as StructureSpawn;
    const centerLink = {
      id: "center",
      structureType: STRUCTURE_LINK,
      pos: makePos(29, 32),
      cooldown: 0,
      store: makeStore({ [RESOURCE_ENERGY]: 0 }, 800),
    } as unknown as StructureLink;
    const controllerLink = {
      id: "ctrl",
      structureType: STRUCTURE_LINK,
      pos: makePos(24, 14),
      cooldown: 0,
      store: makeStore({ [RESOURCE_ENERGY]: 100 }, 800),
    } as unknown as StructureLink;
    const lowTower = {
      id: "tower-north",
      structureType: STRUCTURE_TOWER,
      pos: makePos(25, 21),
      isActive: () => true,
      store: makeStore({ [RESOURCE_ENERGY]: 400 }, 1000),
    } as unknown as StructureTower;

    const mineTransfer = vi.fn<(target: AnyStoreStructure, resource: ResourceConstant) => ScreepsReturnCode>(() => OK);
    const mineCarrier = {
      name: "mine_c",
      spawning: false,
      room: { name: "E28S57" },
      pos: makePos(28, 32),
      ticksToLive: 1000,
      memory: { role: CreepRole.CARRIER, logisticsJob: "mine-carrier", logisticsCargoMine: "mine-east" },
      store: makeStore({ [RESOURCE_ENERGY]: 600 }, 600),
      getActiveBodyparts: (p: BodyPartConstant) => (p === CARRY ? 12 : 6),
      transfer: mineTransfer,
      moveTo: vi.fn<() => ScreepsReturnCode>(() => OK),
    } as unknown as Creep;

    const hubTransfer = vi.fn<(target: AnyStoreStructure, resource: ResourceConstant) => ScreepsReturnCode>(() => OK);
    const legacyHubCarrier = {
      name: "hub_c",
      spawning: false,
      room: { name: "E28S57" },
      pos: makePos(28, 32),
      ticksToLive: 1000,
      memory: { role: CreepRole.CARRIER, logisticsJob: "hub-carrier" },
      store: makeStore({ [RESOURCE_ENERGY]: 400 }, 400),
      getActiveBodyparts: (p: BodyPartConstant) => (p === CARRY ? 8 : 4),
      transfer: hubTransfer,
      withdraw: vi.fn<() => ScreepsReturnCode>(() => OK),
      moveTo: vi.fn<() => ScreepsReturnCode>(() => OK),
    } as unknown as Creep;

    const state = {
      room: {
        name: "E28S57",
        controller: { my: true, level: 6 },
        memory: {},
        storage,
        energyAvailable: 100,
        energyCapacityAvailable: 2300,
        getTerrain: () => ({ get: () => 0 }),
      },
      creeps: [mineCarrier, legacyHubCarrier],
      sources: [
        { id: "se", pos: makePos(34, 39) },
        { id: "sw", pos: makePos(31, 40) },
      ],
      structures: [spawn, centerLink, controllerLink, lowTower],
      constructionSites: [],
      hostiles: [],
      spawns: [spawn],
      towers: [lowTower],
      containers: [
        { id: "ce", pos: makePos(35, 38), store: makeStore({ [RESOURCE_ENERGY]: 1000 }, 2000) },
        { id: "cw", pos: makePos(30, 39), store: makeStore({ [RESOURCE_ENERGY]: 1000 }, 2000) },
      ],
      links: [centerLink, controllerLink],
      labs: [],
      mineral: { id: "min", pos: makePos(2, 41), mineralType: RESOURCE_OXYGEN, mineralAmount: 50000 },
      roads: [],
      droppedEnergy: [],
      droppedResources: [],
      tombstones: [],
      damagedStructures: [],
      spawningMemories: [],
    } as unknown as RoomState;

    state.logistics = collectLogistics(state);
    expect(state.logistics?.separateHubCarrier).toBe(false);
    expect(state.logistics?.controllerNeedsDelivery).toBe(false);

    // 遗留 hub-carrier 在 separateHubCarrier 关闭后自动交还余货给 Storage 自然退役。
    runFixedRole(legacyHubCarrier, state);
    expect(hubTransfer).toHaveBeenCalledWith(storage, RESOURCE_ENERGY);

    // 单矿驳优先补产兵（spawn）。
    runFixedRole(mineCarrier, state);
    expect(mineTransfer).toHaveBeenCalledWith(spawn, RESOURCE_ENERGY);

    // 产兵满后优先兜底低能塔。
    mineTransfer.mockClear();
    state.room.energyAvailable = 2300;
    spawn.store[RESOURCE_ENERGY] = 300;
    mineCarrier.pos = makePos(26, 21) as unknown as RoomPosition;
    runFixedRole(mineCarrier, state);
    expect(mineTransfer).toHaveBeenCalledWith(lowTower, RESOURCE_ENERGY);

    // 塔达标后自动给 Center Link 充能以供控制器 Link 输电。
    mineTransfer.mockClear();
    lowTower.store[RESOURCE_ENERGY] = 800;
    mineCarrier.pos = makePos(28, 32) as unknown as RoomPosition;
    runFixedRole(mineCarrier, state);
    expect(mineTransfer).toHaveBeenCalledWith(centerLink, RESOURCE_ENERGY);
  });

  it("spawns and runs mineral-miner only while mineralAmount > 0 and extractor cooldown is 0", () => {
    const storage = {
      id: "storage",
      structureType: STRUCTURE_STORAGE,
      pos: makePos(29, 33),
      store: makeStore({ [RESOURCE_ENERGY]: 50000 }, 1_000_000),
    } as unknown as StructureStorage;
    const spawnCreep = vi.fn<(body: BodyPartConstant[], name: string, opts?: SpawnOptions) => ScreepsReturnCode>(() => OK);
    const spawn = {
      id: "spawn1",
      name: "Spawn1",
      structureType: STRUCTURE_SPAWN,
      pos: makePos(27, 32),
      spawning: null,
      isActive: () => true,
      spawnCreep,
      store: makeStore({ [RESOURCE_ENERGY]: 300 }, 300),
    } as unknown as StructureSpawn;
    const mineral = { id: "min", pos: makePos(2, 41), mineralType: RESOURCE_OXYGEN, mineralAmount: 35000 } as unknown as Mineral;
    const extractor = { id: "ext", pos: makePos(2, 41), cooldown: 0 } as unknown as StructureExtractor;
    const mineralBox = { id: "mbox", pos: makePos(3, 42), store: makeStore({}, 2000) } as unknown as StructureContainer;
    const centerLink = { id: "c", pos: makePos(29, 32), cooldown: 0, store: makeStore({ [RESOURCE_ENERGY]: 800 }, 800) } as unknown as StructureLink;
    const controllerLink = { id: "cl", pos: makePos(24, 14), cooldown: 0, store: makeStore({ [RESOURCE_ENERGY]: 800 }, 800) } as unknown as StructureLink;

    const crew: Creep[] = [
      {
        name: "mc",
        spawning: false,
        room: { name: "E28S57" },
        pos: makePos(30, 32),
        ticksToLive: 900,
        memory: { role: CreepRole.CARRIER, logisticsJob: "mine-carrier" },
        store: makeStore({}, 600),
        getActiveBodyparts: (p: BodyPartConstant) => (p === CARRY ? 12 : 6),
      } as unknown as Creep,
      {
        name: "me",
        spawning: false,
        room: { name: "E28S57" },
        pos: makePos(35, 38),
        ticksToLive: 900,
        memory: { role: CreepRole.HARVESTER, logisticsJob: "mine-east" },
        store: makeStore({}, 50),
        getActiveBodyparts: () => 5,
      } as unknown as Creep,
      {
        name: "mw",
        spawning: false,
        room: { name: "E28S57" },
        pos: makePos(30, 39),
        ticksToLive: 900,
        memory: { role: CreepRole.HARVESTER, logisticsJob: "mine-west" },
        store: makeStore({}, 50),
        getActiveBodyparts: () => 5,
      } as unknown as Creep,
      {
        name: "uw",
        spawning: false,
        room: { name: "E28S57" },
        pos: makePos(24, 13),
        ticksToLive: 900,
        memory: { role: CreepRole.UPGRADER, logisticsJob: "upgrade-west" },
        store: makeStore({}, 50),
        getActiveBodyparts: () => 5,
      } as unknown as Creep,
      {
        name: "ue",
        spawning: false,
        room: { name: "E28S57" },
        pos: makePos(25, 13),
        ticksToLive: 900,
        memory: { role: CreepRole.UPGRADER, logisticsJob: "upgrade-east" },
        store: makeStore({}, 50),
        getActiveBodyparts: () => 5,
      } as unknown as Creep,
    ];

    const state = {
      room: {
        name: "E28S57",
        controller: { my: true, level: 6 },
        memory: {},
        storage,
        energyAvailable: 2300,
        energyCapacityAvailable: 2300,
        getTerrain: () => ({ get: () => 0 }),
      },
      creeps: crew,
      sources: [
        { id: "se", pos: makePos(34, 39) },
        { id: "sw", pos: makePos(31, 40) },
      ],
      structures: [spawn, centerLink, controllerLink],
      constructionSites: [],
      hostiles: [],
      spawns: [spawn],
      towers: [],
      containers: [
        { id: "ce", pos: makePos(35, 38), store: makeStore({ [RESOURCE_ENERGY]: 1000 }, 2000) },
        { id: "cw", pos: makePos(30, 39), store: makeStore({ [RESOURCE_ENERGY]: 1000 }, 2000) },
        mineralBox,
      ],
      links: [centerLink, controllerLink],
      labs: [],
      extractor,
      mineral,
      roads: [],
      droppedEnergy: [],
      droppedResources: [],
      tombstones: [],
      damagedStructures: [],
      spawningMemories: [],
    } as unknown as RoomState;

    vi.stubGlobal("Game", { time: 100 });
    try {
      // 矿点有储量时自动孵化 mineral-miner。
      state.logistics = collectLogistics(state);
      expect(state.logistics?.mineralActive).toBe(true);
      runLogisticsSpawn(state);
      expect(spawnCreep).toHaveBeenCalledTimes(1);
      expect(spawnCreep.mock.calls[0][2]).toMatchObject({ memory: { logisticsJob: "mineral-miner" } });

      // 矿点挖空（进入 50,000 ticks 再生期）后自动停产。
      spawnCreep.mockClear();
      mineral.mineralAmount = 0;
      state.logistics = collectLogistics(state);
      expect(state.logistics?.mineralActive).toBe(false);
      expect(state.logistics?.mineralHaulNeeded).toBe(false);
      runLogisticsSpawn(state);
      expect(spawnCreep).not.toHaveBeenCalled();

      // 矿工在冷却为 0 时采矿，冷却 > 0 时不浪费 harvest。
      mineral.mineralAmount = 1000;
      const harvest = vi.fn<(target: Mineral) => ScreepsReturnCode>(() => OK);
      const mMiner = {
        name: "mm",
        spawning: false,
        room: { name: "E28S57" },
        pos: makePos(3, 42),
        ticksToLive: 900,
        memory: { role: CreepRole.HARVESTER, logisticsJob: "mineral-miner" },
        store: makeStore({}, 0),
        getActiveBodyparts: (p: BodyPartConstant) => (p === WORK ? 16 : 8),
        harvest,
      } as unknown as Creep;
      state.creeps = [...crew, mMiner];
      state.logistics = collectLogistics(state);
      runFixedRole(mMiner, state);
      expect(harvest).toHaveBeenCalledWith(mineral);

      harvest.mockClear();
      extractor.cooldown = 5;
      runFixedRole(mMiner, state);
      expect(harvest).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

import { describe, expect, it, vi } from "vitest";

import { runFixedRole } from "../src/role/fixed";
import { collectLogistics } from "../src/room/logistics";
import type { RoomState } from "../src/room/roomState";
import { CreepRole } from "../src/types";

class MockRoomPosition {
  constructor(
    public x: number,
    public y: number,
    public roomName: string,
  ) {}

  isNearTo(target: { pos?: { x: number; y: number }; x?: number; y?: number }): boolean {
    const tx = target.pos?.x ?? target.x ?? 0;
    const ty = target.pos?.y ?? target.y ?? 0;
    return Math.abs(this.x - tx) <= 1 && Math.abs(this.y - ty) <= 1;
  }

  getRangeTo(target: { pos?: { x: number; y: number }; x?: number; y?: number }): number {
    const tx = target.pos?.x ?? target.x ?? 0;
    const ty = target.pos?.y ?? target.y ?? 0;
    return Math.max(Math.abs(this.x - tx), Math.abs(this.y - ty));
  }

  getDirectionTo(): DirectionConstant {
    return 1 as DirectionConstant;
  }

  isEqualTo(other: { x: number; y: number }): boolean {
    return this.x === other.x && this.y === other.y;
  }
}

class MockCostMatrix {
  private readonly grid = new Uint8Array(2500);
  set(x: number, y: number, val: number): void {
    this.grid[y * 50 + x] = val;
  }
  get(x: number, y: number): number {
    return this.grid[y * 50 + x];
  }
  clone(): MockCostMatrix {
    const copy = new MockCostMatrix();
    copy.grid.set(this.grid);
    return copy;
  }
}

function makeStore(contents: Record<string, number>, cap = 600) {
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

function makeRoom(name: string, overrides: Record<string, unknown> = {}) {
  return {
    name,
    controller: { my: true, level: 6, pos: new MockRoomPosition(25, 13, name) },
    memory: {},
    energyAvailable: 2300,
    energyCapacityAvailable: 2300,
    find: () => [],
    getTerrain: () => ({ get: () => 0 }),
    visual: { poly: () => undefined },
    ...overrides,
  };
}

describe("path-aware loose cargo pickup, sweeping, and stuck cleanup", () => {
  it("ignores a drop behind a wall when walking steps exceed opportunistic pickup range", () => {
    const movedTargets: Array<{ x: number; y: number }> = [];
    const moveByPath = vi.fn<(path: RoomPosition[]) => ScreepsReturnCode>((path) => {
      const last = path[path.length - 1];
      movedTargets.push({ x: last.x, y: last.y });
      return OK;
    });

    const storage = {
      id: "storage",
      structureType: STRUCTURE_STORAGE,
      pos: new MockRoomPosition(29, 33, "E28S57"),
      store: makeStore({ [RESOURCE_ENERGY]: 50000 }, 1_000_000),
    } as unknown as StructureStorage;
    const room = makeRoom("E28S57", { storage });

    const carrier = {
      id: "carrier-e28",
      name: "Carrier_E28S57_84960289",
      spawning: false,
      room,
      pos: new MockRoomPosition(34, 36, "E28S57"),
      fatigue: 0,
      ticksToLive: 1000,
      body: [...Array.from({ length: 12 }, () => ({ type: CARRY })), ...Array.from({ length: 6 }, () => ({ type: MOVE }))],
      memory: { role: CreepRole.CARRIER, room: "E28S57", logisticsJob: "mine-carrier", logisticsMine: "mine-east" } as CreepMemory,
      store: makeStore({}, 600),
      getActiveBodyparts: (p: BodyPartConstant) => (p === CARRY ? 12 : p === MOVE ? 6 : 0),
      moveByPath,
    } as unknown as Creep;

    // 东矿箱接近满仓 (>=1600)，只允许顺路 5 步内拾取，不允许专程绕 32 步远路。
    const dropBehindWall = {
      id: "drop-wall",
      pos: new MockRoomPosition(39, 36, "E28S57"),
      resourceType: RESOURCE_ENERGY,
      amount: 1450,
    } as unknown as Resource;

    const state = {
      room,
      creeps: [carrier],
      sources: [
        { id: "se", pos: new MockRoomPosition(34, 39, "E28S57") },
        { id: "sw", pos: new MockRoomPosition(31, 40, "E28S57") },
      ],
      structures: [storage],
      constructionSites: [],
      hostiles: [],
      spawns: [],
      towers: [],
      containers: [
        { id: "ce", pos: new MockRoomPosition(35, 38, "E28S57"), store: makeStore({ [RESOURCE_ENERGY]: 1700 }, 2000) },
        { id: "cw", pos: new MockRoomPosition(30, 39, "E28S57"), store: makeStore({ [RESOURCE_ENERGY]: 900 }, 2000) },
      ],
      roads: [],
      droppedEnergy: [dropBehindWall],
      droppedResources: [dropBehindWall],
      tombstones: [],
      damagedStructures: [],
      spawningMemories: [],
    } as unknown as RoomState;

    vi.stubGlobal("Game", { time: 9001 });
    vi.stubGlobal("RoomPosition", MockRoomPosition);
    vi.stubGlobal("PathFinder", {
      CostMatrix: MockCostMatrix,
      search: (_origin: RoomPosition, goal: { pos: RoomPosition; range: number }) => {
        // 模拟隔墙绕路 32 步去 (39,36)，而去东矿装货点 (35,37) 只需 1 步。
        if (goal.pos.x === 39 && goal.pos.y === 36) {
          const detour = Array.from({ length: 32 }, (_, idx) => new MockRoomPosition(33 - Math.min(idx, 5), 35, "E28S57"));
          return { path: detour, incomplete: false };
        }
        return { path: [new MockRoomPosition(35, 37, "E28S57")], incomplete: false };
      },
    });
    try {
      state.logistics = collectLogistics(state);
      expect(runFixedRole(carrier, state)).toBe(true);
      expect(movedTargets).toEqual([{ x: 35, y: 37 }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("sweeps large room-wide dropped energy in E28S57 when safe and mine boxes are not near overflow", () => {
    const movedTargets: Array<{ x: number; y: number }> = [];
    const moveByPath = vi.fn<(path: RoomPosition[]) => ScreepsReturnCode>((path) => {
      const last = path[path.length - 1];
      movedTargets.push({ x: last.x, y: last.y });
      return OK;
    });

    const storage = {
      id: "storage",
      structureType: STRUCTURE_STORAGE,
      pos: new MockRoomPosition(29, 33, "E28S57"),
      store: makeStore({ [RESOURCE_ENERGY]: 50000 }, 1_000_000),
    } as unknown as StructureStorage;
    const room = makeRoom("E28S57", { storage });

    const carrier = {
      id: "carrier-sweep",
      name: "Carrier_E28S57_sweep",
      spawning: false,
      room,
      pos: new MockRoomPosition(30, 32, "E28S57"),
      fatigue: 0,
      ticksToLive: 1000,
      body: [...Array.from({ length: 12 }, () => ({ type: CARRY })), ...Array.from({ length: 6 }, () => ({ type: MOVE }))],
      memory: { role: CreepRole.CARRIER, room: "E28S57", logisticsJob: "mine-carrier" } as CreepMemory,
      store: makeStore({}, 600),
      getActiveBodyparts: (p: BodyPartConstant) => (p === CARRY ? 12 : p === MOVE ? 6 : 0),
      moveByPath,
    } as unknown as Creep;

    const largeDrop = {
      id: "drop-large",
      pos: new MockRoomPosition(39, 36, "E28S57"),
      resourceType: RESOURCE_ENERGY,
      amount: 1200,
    } as unknown as Resource;

    const state = {
      room,
      creeps: [carrier],
      sources: [
        { id: "se", pos: new MockRoomPosition(34, 39, "E28S57") },
        { id: "sw", pos: new MockRoomPosition(31, 40, "E28S57") },
      ],
      structures: [storage],
      constructionSites: [],
      hostiles: [],
      spawns: [],
      towers: [],
      containers: [
        { id: "ce", pos: new MockRoomPosition(35, 38, "E28S57"), store: makeStore({ [RESOURCE_ENERGY]: 700 }, 2000) },
        { id: "cw", pos: new MockRoomPosition(30, 39, "E28S57"), store: makeStore({ [RESOURCE_ENERGY]: 800 }, 2000) },
      ],
      roads: [],
      droppedEnergy: [largeDrop],
      droppedResources: [largeDrop],
      tombstones: [],
      damagedStructures: [],
      spawningMemories: [],
    } as unknown as RoomState;

    vi.stubGlobal("Game", { time: 9002 });
    vi.stubGlobal("RoomPosition", MockRoomPosition);
    vi.stubGlobal("PathFinder", {
      CostMatrix: MockCostMatrix,
      search: (_origin: RoomPosition, goal: { pos: RoomPosition; range: number }) => ({
        path: [
          new MockRoomPosition(32, 34, "E28S57"),
          new MockRoomPosition(35, 36, "E28S57"),
          new MockRoomPosition(37, 37, "E28S57"),
          new MockRoomPosition(goal.pos.x - 1, goal.pos.y, "E28S57"),
        ],
        incomplete: false,
      }),
    });
    try {
      state.logistics = collectLogistics(state);
      expect(runFixedRole(carrier, state)).toBe(true);
      expect(movedTargets).toEqual([{ x: 38, y: 36 }]);

      // 若房间内有敌对 Creep，不进行全房清扫，改回正常矿车任务。
      movedTargets.length = 0;
      state.hostiles = [{ id: "invader" } as unknown as Creep];
      state.logistics = collectLogistics(state);
      expect(runFixedRole(carrier, state)).toBe(true);
      expect(movedTargets).not.toEqual([{ x: 38, y: 36 }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("lets separate hub-carrier in E27S57 sweep distant large drops when hub duties are idle", () => {
    const movedTargets: Array<{ x: number; y: number }> = [];
    const moveByPath = vi.fn<(path: RoomPosition[]) => ScreepsReturnCode>((path) => {
      const last = path[path.length - 1];
      movedTargets.push({ x: last.x, y: last.y });
      return OK;
    });

    const storage = {
      id: "storage27",
      structureType: STRUCTURE_STORAGE,
      pos: new MockRoomPosition(22, 26, "E27S57"),
      store: makeStore({ [RESOURCE_ENERGY]: 100_000 }, 1_000_000),
    } as unknown as StructureStorage;
    const room = makeRoom("E27S57", { storage, energyAvailable: 1800, energyCapacityAvailable: 1800 });

    const hubCarrier = {
      id: "hub-e27",
      name: "Carrier_E27S57_hub",
      spawning: false,
      room,
      pos: new MockRoomPosition(24, 22, "E27S57"),
      fatigue: 0,
      ticksToLive: 1000,
      body: [...Array.from({ length: 4 }, () => ({ type: CARRY })), ...Array.from({ length: 4 }, () => ({ type: MOVE }))],
      memory: { role: CreepRole.CARRIER, room: "E27S57", logisticsJob: "hub-carrier" } as CreepMemory,
      store: makeStore({}, 200),
      getActiveBodyparts: (p: BodyPartConstant) => (p === CARRY ? 4 : p === MOVE ? 4 : 0),
      moveByPath,
    } as unknown as Creep;

    const distantDrop = {
      id: "drop-far",
      pos: new MockRoomPosition(12, 20, "E27S57"),
      resourceType: RESOURCE_ENERGY,
      amount: 500,
    } as unknown as Resource;

    const state = {
      room,
      creeps: [hubCarrier],
      sources: [],
      structures: [storage],
      constructionSites: [],
      hostiles: [],
      spawns: [],
      towers: [],
      containers: [{ id: "hub27", pos: new MockRoomPosition(25, 19, "E27S57"), store: makeStore({ [RESOURCE_ENERGY]: 600 }, 2000) }],
      roads: [],
      droppedEnergy: [distantDrop],
      droppedResources: [distantDrop],
      tombstones: [],
      damagedStructures: [],
      spawningMemories: [],
    } as unknown as RoomState;

    vi.stubGlobal("Game", { time: 9003 });
    vi.stubGlobal("RoomPosition", MockRoomPosition);
    vi.stubGlobal("PathFinder", {
      CostMatrix: MockCostMatrix,
      search: () => ({
        path: [new MockRoomPosition(20, 21, "E27S57"), new MockRoomPosition(16, 20, "E27S57"), new MockRoomPosition(13, 20, "E27S57")],
        incomplete: false,
      }),
    });
    try {
      state.logistics = collectLogistics(state);
      expect(runFixedRole(hubCarrier, state)).toBe(true);
      expect(movedTargets).toEqual([{ x: 13, y: 20 }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("clears stale stuck memory once a stationary fixed creep reaches its tile", () => {
    const harvest = vi.fn<() => ScreepsReturnCode>(() => OK);
    const room = makeRoom("E28S57");
    const miner = {
      id: "miner-east",
      name: "Harvester_E28S57_1",
      spawning: false,
      room,
      pos: new MockRoomPosition(35, 38, "E28S57"),
      fatigue: 0,
      ticksToLive: 1000,
      body: [],
      memory: {
        role: CreepRole.HARVESTER,
        room: "E28S57",
        logisticsJob: "mine-east",
        stuck: { x: 35, y: 37, ticks: 1, attempts: 0 },
      } as CreepMemory,
      store: makeStore({ [RESOURCE_ENERGY]: 0 }, 50),
      getActiveBodyparts: (p: BodyPartConstant) => (p === WORK ? 5 : 1),
      harvest,
    } as unknown as Creep;

    const state = {
      room,
      creeps: [miner],
      sources: [{ id: "se", pos: new MockRoomPosition(34, 39, "E28S57"), energy: 3000 }],
      structures: [],
      constructionSites: [],
      hostiles: [],
      spawns: [],
      towers: [],
      containers: [
        { id: "ce", pos: new MockRoomPosition(35, 38, "E28S57"), hits: 250000, hitsMax: 250000, store: makeStore({ [RESOURCE_ENERGY]: 100 }, 2000) },
      ],
      roads: [],
      droppedEnergy: [],
      droppedResources: [],
      tombstones: [],
      damagedStructures: [],
      spawningMemories: [],
    } as unknown as RoomState;

    vi.stubGlobal("Game", { time: 9004 });
    try {
      state.logistics = collectLogistics(state);
      expect(runFixedRole(miner, state)).toBe(true);
      expect(miner.memory.stuck).toBeUndefined();
      expect(harvest).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

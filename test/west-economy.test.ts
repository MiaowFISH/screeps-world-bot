import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  pickWestMineForCarrier,
  runControllerCarrier,
  runWestBuilder,
  runWestBuilderCarrier,
  runWestMineCarrier,
  runWestUpgrader,
} from "../src/role/westWorkers";
import type { RoomState } from "../src/room/roomState";
import { pickWestPrimaryBuildSite, westBuilderTargetCount } from "../src/room/westBuilderStations";
import { runWestSpawn, type WestEconomy } from "../src/room/westEconomy";
import { collectWestExpansion } from "../src/room/westExpansion";
import {
  WEST_CONTROLLER,
  WEST_CONTROLLER_BOX,
  WEST_CONTROLLER_DOCK,
  WEST_HOME,
  WEST_HUB,
  WEST_MINE_CORRIDORS,
  WEST_MINES,
  WEST_PRODUCTION_ROADS,
  WEST_ROOM,
  WEST_SPAWN,
  WEST_UPGRADE_STANDS,
} from "../src/room/westLayout";
import { WEST_SUPPORT_ROADS } from "../src/room/westRoads";
import { CreepRole } from "../src/types";

function makeBox(id: string, pos: { x: number; y: number }, energy: number) {
  return {
    id,
    structureType: STRUCTURE_CONTAINER,
    pos,
    store: {
      [RESOURCE_ENERGY]: energy,
      getFreeCapacity: () => 2000 - energy,
    },
    hits: 250_000,
    hitsMax: 250_000,
  } as unknown as StructureContainer;
}

function makeCreep(
  name: string,
  pos: { x: number; y: number },
  memory: CreepMemory,
  energy: number,
  capacity: number,
  parts: Partial<Record<BodyPartConstant, number>> = {},
) {
  return {
    name,
    room: {
      name: WEST_ROOM,
      find: () => [],
      getTerrain: () => ({ get: () => 0 }),
    },
    pos: {
      ...pos,
      isNearTo: (target: { pos?: { x: number; y: number }; x?: number; y?: number }) => {
        const point = target.pos ?? target;
        return Math.max(Math.abs(pos.x - (point.x ?? 0)), Math.abs(pos.y - (point.y ?? 0))) <= 1;
      },
      inRangeTo: (target: { pos?: { x: number; y: number }; x?: number; y?: number }, range: number) => {
        const point = target.pos ?? target;
        return Math.max(Math.abs(pos.x - (point.x ?? 0)), Math.abs(pos.y - (point.y ?? 0))) <= range;
      },
      getRangeTo: (x: number, y: number) => Math.max(Math.abs(pos.x - x), Math.abs(pos.y - y)),
    },
    memory,
    spawning: false,
    ticksToLive: 1000,
    store: {
      [RESOURCE_ENERGY]: energy,
      getCapacity: () => capacity,
      getFreeCapacity: () => capacity - energy,
    },
    getActiveBodyparts: (type: BodyPartConstant) => parts[type] ?? 0,
    withdraw: vi.fn<() => number>(() => OK),
    transfer: vi.fn<() => number>(() => OK),
    build: vi.fn<() => number>(() => OK),
    upgradeController: vi.fn<() => number>(() => OK),
    move: vi.fn<() => number>(() => OK),
    moveTo: vi.fn<() => number>(() => OK),
    say: vi.fn<() => void>(),
  } as unknown as Creep;
}

function baseEconomy(overrides: Partial<WestEconomy> = {}): WestEconomy {
  return {
    mines: {
      "mine-west": {
        source: { id: "s-w", pos: WEST_MINES["mine-west"].source, energy: 3000 } as Source,
        box: makeBox("b-w", WEST_MINES["mine-west"].box, 600),
      },
      "mine-east": {
        source: { id: "s-e", pos: WEST_MINES["mine-east"].source, energy: 3000 } as Source,
        box: makeBox("b-e", WEST_MINES["mine-east"].box, 1200),
      },
    },
    hub: makeBox("hub", WEST_HUB, 1200),
    controllerBox: makeBox("ctrl", WEST_CONTROLLER_BOX, 800),
    buildSites: [],
    builderTargetCount: 0,
    builderStations: [],
    builders: [],
    upgraders: [],
    keepers: [],
    mineCarriers: [],
    hubCarriers: [],
    builderCarriers: [],
    controllerCarriers: [],
    ...overrides,
  };
}

describe("west economy optimization", () => {
  beforeEach(() => {
    Object.assign(globalThis, {
      Game: { time: 1000, rooms: {}, gcl: { level: 2 } },
      Memory: { config: {}, rooms: {} },
      FIND_HOSTILE_CREEPS: 103,
    });
  });

  it("prioritizes (17,34) container over central ring roads and scales builders 0/1/2 by remaining work", () => {
    const ringSite = {
      id: "ring-1",
      my: true,
      structureType: STRUCTURE_ROAD,
      pos: WEST_PRODUCTION_ROADS[0],
      progress: 0,
      progressTotal: 1500,
    } as ConstructionSite;
    const ringSite2 = {
      id: "ring-2",
      my: true,
      structureType: STRUCTURE_ROAD,
      pos: WEST_PRODUCTION_ROADS[1],
      progress: 0,
      progressTotal: 1500,
    } as ConstructionSite;
    const ctrlBoxSite = {
      id: "ctrl-box",
      my: true,
      structureType: STRUCTURE_CONTAINER,
      pos: WEST_CONTROLLER_BOX,
      progress: 4676,
      progressTotal: 5000,
    } as ConstructionSite;
    const state = { sources: [], spawns: [] } as unknown as RoomState;

    expect(pickWestPrimaryBuildSite(state, [ringSite, ctrlBoxSite])).toBe(ctrlBoxSite);
    expect(pickWestPrimaryBuildSite(state, [ringSite, ringSite2])).toBe(ringSite);
    expect(westBuilderTargetCount([])).toBe(0);
    expect(westBuilderTargetCount([ringSite])).toBe(1);
    expect(westBuilderTargetCount([ringSite, ringSite2])).toBe(2);
  });

  it("uses a single mine-carrier across both mines to feed hub and retires surplus carriers", () => {
    const primary = makeCreep("c1", WEST_MINES["mine-east"].load, { westJob: "mine-carrier" }, 0, 700, { [CARRY]: 14 });
    const surplus = makeCreep("c2", WEST_MINES["mine-west"].unload, { westJob: "mine-carrier" }, 300, 350, { [CARRY]: 7 });
    const economy = baseEconomy({ mineCarriers: [primary, surplus] });

    expect(pickWestMineForCarrier(primary, economy)).toBe("mine-east");
    runWestMineCarrier(primary, economy);
    expect(primary.withdraw).toHaveBeenCalledWith(economy.mines["mine-east"]!.box, RESOURCE_ENERGY, 700);
    expect(primary.memory.logisticsMine).toBe("mine-east");

    runWestMineCarrier(surplus, economy);
    expect(surplus.transfer).toHaveBeenCalledWith(economy.hub, RESOURCE_ENERGY);
  });

  it("keeps fixed builders on station supplied by dedicated builder-carrier and retires both when done", () => {
    const site = { id: "ring-1", my: true, structureType: STRUCTURE_ROAD, pos: WEST_PRODUCTION_ROADS[0], progress: 0, progressTotal: 1500 } as ConstructionSite;
    const stationPos = { x: 24, y: 21 };
    const builder = makeCreep("b1", stationPos, { role: CreepRole.BUILDER }, 50, 100, { [WORK]: 5, [CARRY]: 2 });
    const carrier = makeCreep("bc1", { x: 24, y: 20 }, { westJob: "builder-carrier" }, 350, 350, { [CARRY]: 7 });
    const activeEconomy = baseEconomy({
      buildSites: [site],
      builderTargetCount: 1,
      builders: [builder],
      builderCarriers: [carrier],
      builderStations: [{ builder, pos: stationPos, site, hubAdjacent: false }],
    });
    const state = { room: { name: WEST_ROOM } } as unknown as RoomState;

    runWestBuilder(builder, activeEconomy);
    expect(builder.build).toHaveBeenCalledWith(site);
    expect(builder.withdraw).not.toHaveBeenCalled();

    runWestBuilderCarrier(carrier, state, activeEconomy);
    expect(carrier.transfer).toHaveBeenCalledWith(builder, RESOURCE_ENERGY, 50);

    // No build sites left: both builder and dedicated carrier unload to hub and retire
    const builderRetiring = makeCreep("b2", { x: 24, y: 19 }, { role: CreepRole.BUILDER }, 50, 100, { [WORK]: 5, [CARRY]: 2 });
    const carrierRetiring = makeCreep("bc2", { x: 24, y: 19 }, { westJob: "builder-carrier" }, 200, 350, { [CARRY]: 7 });
    const doneEconomy = baseEconomy({ builders: [builderRetiring], builderCarriers: [carrierRetiring], builderStations: [] });

    runWestBuilder(builderRetiring, doneEconomy);
    runWestBuilderCarrier(carrierRetiring, state, doneEconomy);
    expect(builderRetiring.transfer).toHaveBeenCalledWith(doneEconomy.hub, RESOURCE_ENERGY);
    expect(carrierRetiring.transfer).toHaveBeenCalledWith(doneEconomy.hub, RESOURCE_ENERGY);
  });

  it("places two 5WORK upgraders at (16,34) and (17,35) and supplies controller box from dedicated carrier", () => {
    const controller = { id: "ctrl", my: true, level: 2, pos: WEST_CONTROLLER } as StructureController;
    const u1 = makeCreep("u1", WEST_UPGRADE_STANDS[0], { role: CreepRole.UPGRADER }, 5, 50, { [WORK]: 5, [CARRY]: 1 });
    const u2 = makeCreep("u2", WEST_UPGRADE_STANDS[1], { role: CreepRole.UPGRADER }, 50, 50, { [WORK]: 5, [CARRY]: 1 });
    const extra = makeCreep("u3", { x: 24, y: 19 }, { role: CreepRole.UPGRADER }, 20, 50, { [WORK]: 4, [CARRY]: 1 });
    const cc = makeCreep("cc1", WEST_CONTROLLER_DOCK, { westJob: "controller-carrier" }, 350, 350, { [CARRY]: 7 });
    const economy = baseEconomy({ upgraders: [u1, u2, extra], controllerCarriers: [cc] });
    const state = { room: { name: WEST_ROOM, controller } } as unknown as RoomState;

    runWestUpgrader(u1, state, economy);
    expect(u1.withdraw).toHaveBeenCalledWith(economy.controllerBox, RESOURCE_ENERGY, 45);
    expect(u1.upgradeController).toHaveBeenCalledWith(controller);

    runWestUpgrader(u2, state, economy);
    expect(u2.upgradeController).toHaveBeenCalledWith(controller);

    runWestUpgrader(extra, state, economy);
    expect(extra.transfer).toHaveBeenCalledWith(economy.hub, RESOURCE_ENERGY);

    runControllerCarrier(cc, state, economy);
    expect(cc.transfer).toHaveBeenCalledWith(economy.controllerBox, RESOURCE_ENERGY);
  });

  it("never spawns local miners or keepers in west room and spawns local builder-carrier/controller-carrier at RCL2", () => {
    const spawnCreep = vi.fn<() => number>(() => OK);
    const spawn = { name: "Spawn2", spawning: null, isActive: () => true, spawnCreep } as unknown as StructureSpawn;
    const hubCarrier = makeCreep("hc", { x: 24, y: 19 }, { westJob: "hub-carrier" }, 0, 200, { [CARRY]: 4 });
    const site = { id: "ring-1", my: true, structureType: STRUCTURE_ROAD, pos: WEST_PRODUCTION_ROADS[0], progress: 0, progressTotal: 1500 } as ConstructionSite;
    const state = {
      room: { name: WEST_ROOM, energyAvailable: 550, energyCapacityAvailable: 550, controller: { my: true, level: 2, ticksToDowngrade: 1000 } },
      spawns: [spawn],
      creeps: [hubCarrier],
      spawningMemories: [],
      west: baseEconomy({ hubCarriers: [hubCarrier], buildSites: [site], builderTargetCount: 1 }),
    } as unknown as RoomState;

    runWestSpawn(state);
    expect(spawnCreep).toHaveBeenCalledWith(
      [CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE],
      expect.stringContaining("Carrier_E27S57_"),
      expect.objectContaining({ memory: expect.objectContaining({ westJob: "builder-carrier" }) }),
    );

    // Without build sites, spawns controller-carrier instead of miner or keeper
    spawnCreep.mockClear();
    state.west = baseEconomy({ hubCarriers: [hubCarrier], buildSites: [], builderTargetCount: 0 });
    runWestSpawn(state);
    expect(spawnCreep).toHaveBeenCalledWith(
      [CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE],
      expect.stringContaining("Carrier_E27S57_"),
      expect.objectContaining({ memory: expect.objectContaining({ westJob: "controller-carrier" }) }),
    );

    // Once hub-carrier + controller-carrier exist at RCL2 (550 cap), west room spawns nothing (leaves 5W units & big mine-carrier to mother room)
    spawnCreep.mockClear();
    const cc = makeCreep("cc", { x: 24, y: 20 }, { westJob: "controller-carrier" }, 0, 350, { [CARRY]: 7 });
    state.creeps = [hubCarrier, cc];
    state.west = baseEconomy({ hubCarriers: [hubCarrier], controllerCarriers: [cc], buildSites: [], builderTargetCount: 0 });
    runWestSpawn(state);
    expect(spawnCreep).not.toHaveBeenCalled();
  });

  it("dispatches miners, single 14C7M mine-carrier, 5W builders, and 5W upgraders from mother room at RCL2 without keeper", () => {
    const allRoads = [...WEST_SUPPORT_ROADS, ...WEST_MINE_CORRIDORS["mine-west"], ...WEST_MINE_CORRIDORS["mine-east"]].map((pos) => ({ pos }));
    const containers = [
      makeBox("b-w", WEST_MINES["mine-west"].box, 1000),
      makeBox("b-e", WEST_MINES["mine-east"].box, 1000),
      makeBox("hub", WEST_HUB, 1000),
      makeBox("ctrl", WEST_CONTROLLER_BOX, 1000),
    ];
    const westRoomObj = {
      name: WEST_ROOM,
      energyCapacityAvailable: 550,
      controller: { my: true, level: 2, ticksToDowngrade: 1000 },
      memory: {},
      find: () => [],
    };
    const homeRoomObj = {
      name: WEST_HOME,
      energyCapacityAvailable: 1300,
      controller: { my: true, level: 4, owner: { username: "me" } },
      memory: { westExpansion: true },
    };
    Object.assign(globalThis, { Game: { time: 1000, rooms: { [WEST_HOME]: homeRoomObj, [WEST_ROOM]: westRoomObj }, gcl: { level: 2 } } });

    const ringSite = {
      id: "ring-1",
      my: true,
      structureType: STRUCTURE_ROAD,
      pos: WEST_PRODUCTION_ROADS[0],
      progress: 0,
      progressTotal: 1500,
    } as ConstructionSite;
    const makeStates = (westCreeps: Creep[], sites: ConstructionSite[] = [], westCap = 550) => {
      westRoomObj.energyCapacityAvailable = westCap;
      const westState = {
        room: westRoomObj,
        creeps: westCreeps,
        spawningMemories: [],
        spawns: [{ pos: WEST_SPAWN, isActive: () => true }],
        containers,
        roads: allRoads,
        hostiles: [],
        constructionSites: sites,
        west: baseEconomy({
          buildSites: sites,
          builderTargetCount: sites.length > 0 ? 1 : 0,
          builders: westCreeps.filter((c) => c.memory.role === CreepRole.BUILDER),
          upgraders: westCreeps.filter((c) => c.memory.role === CreepRole.UPGRADER),
          mineCarriers: westCreeps.filter((c) => c.memory.westJob === "mine-carrier"),
        }),
      } as unknown as RoomState;
      const homeState = {
        room: homeRoomObj,
        creeps: [],
        spawningMemories: [],
        roads: [],
        constructionSites: [],
      } as unknown as RoomState;
      return [homeState, westState];
    };

    // 1. Dispatches mine-west miner first (never controller-keeper even at low downgrade timer)
    expect(collectWestExpansion(makeStates([]))?.next).toEqual({ job: "miner", mine: "mine-west" });

    // 2. With both miners online, dispatches single mine-carrier
    const mWest = makeCreep("mw", WEST_MINES["mine-west"].box, { westJob: "miner", logisticsMine: "mine-west" }, 0, 50, { [WORK]: 5 });
    const mEast = makeCreep("me", WEST_MINES["mine-east"].box, { westJob: "miner", logisticsMine: "mine-east" }, 0, 50, { [WORK]: 5 });
    expect(collectWestExpansion(makeStates([mWest, mEast]))?.next).toEqual({ job: "mine-carrier" });

    // 3. With full 14C7M mine-carrier online and build site active, dispatches 5W west-builder
    const mc = makeCreep("mc", WEST_HUB, { westJob: "mine-carrier" }, 0, 700, { [CARRY]: 14 });
    expect(collectWestExpansion(makeStates([mWest, mEast, mc], [ringSite]))?.next).toEqual({ job: "west-builder" });

    // 4. With no build sites left, dispatches 5W west-upgrader until 2 are online
    expect(collectWestExpansion(makeStates([mWest, mEast, mc], []))?.next).toEqual({ job: "west-upgrader" });
    const u1 = makeCreep("u1", WEST_UPGRADE_STANDS[0], { role: CreepRole.UPGRADER }, 0, 50, { [WORK]: 5 });
    const u2 = makeCreep("u2", WEST_UPGRADE_STANDS[1], { role: CreepRole.UPGRADER }, 0, 50, { [WORK]: 5 });
    expect(collectWestExpansion(makeStates([mWest, mEast, mc, u1, u2], []))?.next).toBeUndefined();

    // 5. At RCL3 (800 cap), mother room stops dispatching west-builder and west-upgrader
    expect(collectWestExpansion(makeStates([mWest, mEast, mc], [ringSite], 800))?.next).toBeUndefined();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

import { runControllerKeeper } from "../src/role/westWorkers";
import type { RoomState } from "../src/room/roomState";
import { WEST_HUB, WEST_KEEPER_HARVEST, WEST_MINES } from "../src/room/westLayout";
import { CreepRole } from "../src/types";

function makeHub(energy = 1000) {
  return {
    id: "hub",
    structureType: STRUCTURE_CONTAINER,
    pos: { ...WEST_HUB },
    store: {
      [RESOURCE_ENERGY]: energy,
      getFreeCapacity: () => 2000 - energy,
    },
  };
}

function makeCreep(x: number, y: number, energy: number) {
  return {
    room: {
      name: "E27S57",
      find: () => [],
      getTerrain: () => ({ get: () => 0 }),
    },
    memory: { role: CreepRole.KEEPER, westJob: "controller-keeper", room: "E27S57" } as CreepMemory,
    pos: { x, y, inRangeTo: vi.fn<() => boolean>(() => true), isNearTo: vi.fn<() => boolean>(() => true) },
    store: {
      [RESOURCE_ENERGY]: energy,
      getFreeCapacity: () => 100 - energy,
    },
    harvest: vi.fn<() => number>(() => OK),
    upgradeController: vi.fn<() => number>(() => OK),
    transfer: vi.fn<() => number>(() => OK),
    move: vi.fn<() => number>(() => OK),
    moveTo: vi.fn<() => number>(() => OK),
  };
}

function makeState(hub = makeHub()): RoomState {
  const source = { id: "east-source", pos: { ...WEST_MINES["mine-east"].source }, energy: 3000 };
  return {
    room: { name: "E27S57", controller: { id: "controller", my: true, level: 2, ticksToDowngrade: 5000 } },
    sources: [source],
    creeps: [],
    spawningMemories: [],
    west: {
      mines: { "mine-east": { source } },
      hub,
      buildSites: [],
      builderTargetCount: 0,
      builderStations: [],
      upgraders: [],
      keepers: [],
      builders: [],
      mineCarriers: [],
      hubCarriers: [],
      builderCarriers: [],
      controllerCarriers: [],
    },
  } as unknown as RoomState;
}

describe("runControllerKeeper (retired)", () => {
  beforeEach(() => {
    Object.assign(globalThis, { Game: { time: 1000 } });
  });

  it("unloads remaining energy into hub instead of upgrading or harvesting", () => {
    const hub = makeHub(1000);
    const creep = makeCreep(WEST_HUB.x - 1, WEST_HUB.y, 100);

    runControllerKeeper(creep as unknown as Creep, makeState(hub));

    expect(creep.transfer).toHaveBeenCalledWith(hub, RESOURCE_ENERGY);
    expect(creep.harvest).not.toHaveBeenCalled();
    expect(creep.upgradeController).not.toHaveBeenCalled();
  });

  it("parks off-road once empty and never harvests or upgrades", () => {
    const creep = makeCreep(WEST_KEEPER_HARVEST.x, WEST_KEEPER_HARVEST.y, 0);

    runControllerKeeper(creep as unknown as Creep, makeState());

    expect(creep.harvest).not.toHaveBeenCalled();
    expect(creep.upgradeController).not.toHaveBeenCalled();
    expect(creep.transfer).not.toHaveBeenCalled();
  });
});

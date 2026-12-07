import { describe, expect, it, vi } from "vitest";

import { runWestSupport } from "../src/role/westSupport";
import type { RoomState } from "../src/room/roomState";
import { WEST_SUPPORT_ROLES, westSupportBody, type WestExpansion } from "../src/room/westExpansion";
import { WEST_HUB, WEST_MINES, WEST_ROOM } from "../src/room/westLayout";
import { CreepRole } from "../src/types";

function mineSource() {
  return { id: "west-source", pos: { ...WEST_MINES["mine-west"].source }, energy: 3000 };
}

function mineBox() {
  return {
    id: "west-box",
    structureType: STRUCTURE_CONTAINER,
    pos: { ...WEST_MINES["mine-west"].box },
    store: { [RESOURCE_ENERGY]: 0, getFreeCapacity: () => 2000 },
    hits: 250_000,
    hitsMax: 250_000,
  };
}

function westState(source: ReturnType<typeof mineSource>, box: ReturnType<typeof mineBox>): RoomState {
  return {
    room: { name: WEST_ROOM, memory: {} },
    sources: [source],
    containers: [box, { pos: WEST_HUB }],
    spawns: [],
    creeps: [],
    spawningMemories: [],
    constructionSites: [],
    west: {
      mines: { "mine-west": { source, box } },
      hub: { pos: WEST_HUB },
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

describe("west mining handoff", () => {
  it("dispatches fixed 5WORK roles and high-capacity single mine-carrier", () => {
    expect(WEST_SUPPORT_ROLES.miner).toBe(CreepRole.HARVESTER);
    expect(WEST_SUPPORT_ROLES["mine-carrier"]).toBe(CreepRole.CARRIER);
    expect(WEST_SUPPORT_ROLES["west-builder"]).toBe(CreepRole.BUILDER);
    expect(WEST_SUPPORT_ROLES["west-upgrader"]).toBe(CreepRole.UPGRADER);
    expect(westSupportBody("miner", 1300)).toEqual(["work", "work", "work", "work", "work", "carry", "move", "move", "move"]);
    expect(westSupportBody("miner", 699)).toEqual([]);
    expect(westSupportBody("west-builder", 1300)).toEqual(["work", "work", "work", "work", "work", "carry", "carry", "move", "move", "move", "move"]);
    expect(westSupportBody("west-builder", 799)).toEqual([]);
    expect(westSupportBody("west-upgrader", 1300)).toEqual(["work", "work", "work", "work", "work", "carry", "move", "move", "move"]);
    expect(westSupportBody("mine-carrier", 1300).filter((part) => part === CARRY)).toHaveLength(14);
    expect(westSupportBody("mine-carrier", 1300).filter((part) => part === MOVE)).toHaveLength(7);
  });

  it("keeps the old Worker mining after traffic handoff instead of sending it home", () => {
    const source = mineSource();
    const box = mineBox();
    const state = westState(source, box);
    const plan: WestExpansion = {
      state,
      open: false,
      handedOff: true,
      miningReady: true,
      entranceActive: false,
    };
    const creep = {
      room: { name: WEST_ROOM },
      pos: { x: source.pos.x, y: source.pos.y - 1, isNearTo: vi.fn<() => boolean>(() => true) },
      memory: {
        room: "E28S57",
        role: CreepRole.WORKER,
        westSupport: "worker",
        logisticsMine: "mine-west",
        sourceId: source.id,
        building: false,
      } as CreepMemory,
      store: {
        [RESOURCE_ENERGY]: 0,
        getFreeCapacity: () => 100,
      },
      harvest: vi.fn<() => ScreepsReturnCode>(() => OK),
      drop: vi.fn<() => ScreepsReturnCode>(() => OK),
      say: vi.fn<() => void>(),
    };

    runWestSupport(creep as unknown as Creep, {} as RoomState, plan);

    expect(creep.harvest).toHaveBeenCalledWith(source);
    expect(creep.memory.westSupport).toBe("worker");
    expect(creep.memory.westJob).toBeUndefined();
  });
});

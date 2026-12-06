import { describe, expect, it, vi } from "vitest";

import { runWestEntranceBuilder } from "../src/role/westEntranceBuilder";
import { westGateStep, westLandingStep } from "../src/role/westTravel";
import type { RoomState } from "../src/room/roomState";
import {
  getWestEntranceBuilderBody,
  getWestEntranceCarrierBody,
  nextWestEntranceDispatch,
  nextWestEntranceProject,
  WEST_ENTRANCE_CARRIER_MAX,
  westEntranceCarrierTarget,
  westEntranceComplete,
  westEntranceProgress,
} from "../src/room/westEntrance";
import type { WestExpansion } from "../src/room/westExpansion";
import { WEST_ENTRANCE_ROADS, WEST_HOME, WEST_ROOM, westTileKey } from "../src/room/westLayout";
import { getBodyCost } from "../src/utils/body";

describe("west gate travel", () => {
  it("moves through the gate and the exit tile in two steps", () => {
    expect(westGateStep(WEST_HOME, { x: 1, y: 7 }, WEST_ROOM)).toBe("left");
    expect(westGateStep(WEST_HOME, { x: 0, y: 7 }, WEST_ROOM)).toBe("left");
    expect(westGateStep(WEST_ROOM, { x: 48, y: 7 }, WEST_HOME)).toBe("right");
    expect(westGateStep(WEST_ROOM, { x: 49, y: 7 }, WEST_HOME)).toBe("right");
  });

  it("does not force a gate step away from the fixed door", () => {
    expect(westGateStep(WEST_HOME, { x: 5, y: 7 }, WEST_ROOM)).toBeUndefined();
    expect(westGateStep(WEST_ROOM, { x: 5, y: 7 }, WEST_HOME)).toBeUndefined();
  });

  it("steps inward after landing on the destination exit tile", () => {
    expect(westLandingStep(WEST_ROOM, { x: 49, y: 7 })).toBe("left");
    expect(westLandingStep(WEST_HOME, { x: 0, y: 7 })).toBe("right");
    expect(westLandingStep(WEST_ROOM, { x: 48, y: 7 })).toBeUndefined();
    expect(westLandingStep(WEST_HOME, { x: 1, y: 7 })).toBeUndefined();
  });
});

function makeEntrancePlan(): WestExpansion {
  const site = {
    id: "entrance-48-7",
    my: true,
    structureType: STRUCTURE_ROAD,
    pos: { x: 48, y: 7 },
  } as ConstructionSite;
  const state = {
    roads: [],
    constructionSites: [site],
  } as unknown as RoomState;
  return { state, open: true, handedOff: false, entranceActive: true };
}

function makeEntranceBuilder(x: number, energy: number): Creep {
  return {
    room: { name: WEST_ROOM },
    pos: {
      x,
      y: 7,
      inRangeTo: vi.fn<() => boolean>(() => true),
    },
    store: {
      [RESOURCE_ENERGY]: energy,
      getFreeCapacity: () => 100 - energy,
    },
    move: vi.fn<(direction: DirectionConstant) => ScreepsReturnCode>(() => OK),
    say: vi.fn<() => void>(),
    build: vi.fn<() => ScreepsReturnCode>(() => OK),
  } as unknown as Creep;
}

describe("west entrance builder landing", () => {
  it("leaves the west exit tile before waiting for energy", () => {
    const creep = makeEntranceBuilder(49, 0);
    runWestEntranceBuilder(creep, {} as RoomState, makeEntrancePlan());

    expect(creep.move).toHaveBeenCalledWith(LEFT);
    expect(creep.say).not.toHaveBeenCalled();
    expect(creep.build).not.toHaveBeenCalled();
  });

  it("waits on the first site once it is inside the room", () => {
    const creep = makeEntranceBuilder(48, 0);
    runWestEntranceBuilder(creep, {} as RoomState, makeEntrancePlan());

    expect(creep.move).not.toHaveBeenCalled();
    expect(creep.say).toHaveBeenCalledWith("⏳");
    expect(creep.build).not.toHaveBeenCalled();
  });
});

describe("west entrance bodies", () => {
  it("uses 8W2C8M at 1300 energy", () => {
    const body = getWestEntranceBuilderBody(1300);
    expect(body.filter((part) => part === "work")).toHaveLength(8);
    expect(body.filter((part) => part === "carry")).toHaveLength(2);
    expect(body.filter((part) => part === "move")).toHaveLength(8);
    expect(getBodyCost(body)).toBe(1300);
  });

  it("uses 13C13M at 1300 energy and falls back with the budget", () => {
    const full = getWestEntranceCarrierBody(1300);
    expect(full.filter((part) => part === "carry")).toHaveLength(13);
    expect(full.filter((part) => part === "move")).toHaveLength(13);
    expect(getBodyCost(full)).toBe(1300);

    const mid = getWestEntranceCarrierBody(800);
    expect(mid.filter((part) => part === "carry")).toHaveLength(8);
    expect(mid.filter((part) => part === "move")).toHaveLength(8);
    expect(getWestEntranceCarrierBody(199)).toEqual([]);
  });
});

describe("nextWestEntranceDispatch", () => {
  it("grows the carrier target with construction progress", () => {
    expect(westEntranceCarrierTarget(0)).toBe(3);
    expect(westEntranceCarrierTarget(0.049)).toBe(3);
    expect(westEntranceCarrierTarget(0.05)).toBe(5);
    expect(westEntranceCarrierTarget(0.1)).toBe(7);
    expect(westEntranceCarrierTarget(0.2)).toBe(8);
    expect(westEntranceCarrierTarget(1)).toBe(WEST_ENTRANCE_CARRIER_MAX);
  });

  it("starts with one builder, then fills only the current carrier target", () => {
    expect(nextWestEntranceDispatch(0, 0, 0)).toBe("entrance-builder");
    expect(nextWestEntranceDispatch(1, 0, 0)).toBe("entrance-carrier");
    expect(nextWestEntranceDispatch(1, 2, 0)).toBe("entrance-carrier");
    expect(nextWestEntranceDispatch(1, 3, 0)).toBeUndefined();
    expect(nextWestEntranceDispatch(1, 3, 0.05)).toBe("entrance-carrier");
    expect(nextWestEntranceDispatch(1, 5, 0.05)).toBeUndefined();
    expect(nextWestEntranceDispatch(1, 5, 0.1)).toBe("entrance-carrier");
    expect(nextWestEntranceDispatch(1, 7, 0.1)).toBeUndefined();
    expect(nextWestEntranceDispatch(1, 7, 0.2)).toBe("entrance-carrier");
    expect(nextWestEntranceDispatch(1, 8, 0.2)).toBeUndefined();
  });
});

describe("west entrance projects", () => {
  it("walks the blueprint from the home gate to the hub", () => {
    const built = new Set<string>();
    const sites = new Set<string>();
    const picked = [];
    for (let index = 0; index < WEST_ENTRANCE_ROADS.length; index += 1) {
      const project = nextWestEntranceProject(built, sites);
      expect(project).toBeDefined();
      picked.push(westTileKey(project!));
      built.add(westTileKey(project!));
    }
    expect(picked).toEqual(WEST_ENTRANCE_ROADS.map(westTileKey));
    expect(nextWestEntranceProject(built, sites)).toBeUndefined();
  });

  it("skips tiles that already have a road site", () => {
    const built = new Set<string>();
    const first = WEST_ENTRANCE_ROADS[0];
    const sites = new Set([westTileKey(first)]);
    expect(westTileKey(nextWestEntranceProject(built, sites)!)).toBe(westTileKey(WEST_ENTRANCE_ROADS[1]));
  });

  it("detects completion from built roads", () => {
    const roads = WEST_ENTRANCE_ROADS.map((tile) => ({ pos: { x: tile.x, y: tile.y } }));
    const state = { roads } as unknown as RoomState;
    expect(westEntranceComplete(state)).toBe(true);
    expect(westEntranceComplete({ roads: roads.slice(0, -1) } as unknown as RoomState)).toBe(false);
  });

  it("counts current site progress toward the entrance ratio", () => {
    const first = WEST_ENTRANCE_ROADS[0];
    const second = WEST_ENTRANCE_ROADS[1];
    const state = {
      roads: [{ pos: first }],
      constructionSites: [{ my: true, structureType: STRUCTURE_ROAD, pos: second, progress: 750 }],
      room: { getTerrain: () => ({ get: () => 2 }) },
    } as unknown as RoomState;
    expect(westEntranceProgress(state)).toBeCloseTo((1500 + 750) / (WEST_ENTRANCE_ROADS.length * 1500));
  });
});

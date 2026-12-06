import { describe, expect, it } from "vitest";

import { pickSharedSupplyTile } from "../src/role/expansionSupply";
import { blueprintRoadKeys, nextBlueprintAction, type RoomBlueprint } from "../src/room/blueprints";
import {
  E28S57_EXPANSION_ROAD,
  EXPANSION_CARRIER_COUNT,
  EXPANSION_BUILDER_COUNT,
  expansionBuilders,
  expansionRoadActive,
  expansionRoadNextTile,
  expansionRoadSites,
  getExpansionBuilderBody,
  getExpansionCarrierBody,
  nextExpansionCrew,
} from "../src/room/expansionRoad";
import type { RoomState } from "../src/room/roomState";
import { getBodyCost } from "../src/utils/body";

function makeState(overrides: Partial<RoomState> & { expansionRoad?: true } = {}): RoomState {
  const { expansionRoad, ...rest } = overrides;
  return {
    room: {
      name: "E28S57",
      memory: expansionRoad ? { expansionRoad } : {},
      storage: undefined,
      getTerrain: () => ({ get: () => 0 }),
    } as unknown as Room,
    creeps: [],
    sources: [],
    structures: [],
    constructionSites: [],
    hostiles: [],
    spawns: [],
    towers: [],
    containers: [],
    roads: [],
    droppedEnergy: [],
    tombstones: [],
    damagedStructures: [],
    spawningMemories: [],
    ...rest,
  } as RoomState;
}

function site(x: number, y: number): ConstructionSite {
  return { id: `site-${x}-${y}`, structureType: STRUCTURE_ROAD, pos: { x, y }, my: true } as unknown as ConstructionSite;
}

function supplyTileCost({ y }: { y: number }): number {
  return y === 17 ? Infinity : y === 18 ? 10 : 0;
}

describe("expansion road", () => {
  it("completes each supply pair before adding another builder", () => {
    expect(nextExpansionCrew(0, 0)).toBe("carrier");
    expect(nextExpansionCrew(0, 1)).toBe("builder");
    expect(nextExpansionCrew(1, 1)).toBe("carrier");
    expect(nextExpansionCrew(1, 2)).toBe("builder");
    expect(nextExpansionCrew(2, 2)).toBeUndefined();
    expect(nextExpansionCrew(2, 0)).toBe("carrier");
    expect(nextExpansionCrew(0, 2)).toBe("builder");
  });

  it("uses a high-WORK low-CARRY/MOVE builder and a high-MOVE carrier", () => {
    expect(EXPANSION_BUILDER_COUNT).toBe(2);
    expect(EXPANSION_CARRIER_COUNT).toBe(2);
    expect(getExpansionBuilderBody(1300)).toEqual([WORK, WORK, WORK, WORK, WORK, WORK, CARRY, CARRY, MOVE, MOVE, MOVE]);
    expect(getBodyCost(getExpansionBuilderBody(1300))).toBe(850);
    expect(getExpansionCarrierBody(1300)).toEqual([CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE, MOVE]);
    expect(getBodyCost(getExpansionCarrierBody(1300))).toBe(800);
  });

  it("is active until every route tile is built and exposes sites in route order", () => {
    const state = makeState({
      expansionRoad: true,
      roads: [{ pos: { x: 26, y: 30 } } as StructureRoad],
      constructionSites: [site(25, 29), site(24, 28)],
    });
    expect(expansionRoadActive(state)).toBe(true);
    expect(expansionRoadSites(state).map(({ pos }) => `${pos.x},${pos.y}`)).toEqual(["25,29", "24,28"]);
    expect(expansionRoadNextTile(state)).toEqual({ x: 23, y: 27 });
    expect(expansionBuilders(state)).toEqual([]);

    const complete = makeState({
      expansionRoad: true,
      roads: E28S57_EXPANSION_ROAD.map((point) => ({ pos: point }) as StructureRoad),
    });
    expect(expansionRoadActive(complete)).toBe(false);
  });

  it("keeps expansion road sites out of blueprint cleanup only when passed as extra keys", () => {
    const custom: RoomBlueprint = { rcl: 2, spawn: { x: 1, y: 1 }, sources: [], extensions: [], roads: [] };
    const terrain = { plain: new Set(["25,29"]), swamp: new Set<string>(), wall: new Set<string>() };
    const sites = [{ id: "expansion", x: 25, y: 29, structureType: "road" }];
    expect(nextBlueprintAction(custom, new Set(), sites, terrain, 1).kind).toBe("remove");
    expect(nextBlueprintAction(custom, new Set(), sites, terrain, 1, undefined, blueprintRoadKeys("E28S57")).kind).not.toBe("remove");
  });

  it("finds a stand adjacent to both builders and avoids roads and blocked tiles", () => {
    const carrier = { x: 24, y: 18 };
    const first = { x: 23, y: 18 };
    const second = { x: 25, y: 18 };
    expect(pickSharedSupplyTile(carrier, first, second, supplyTileCost)).toEqual({ x: 24, y: 19 });
    expect(pickSharedSupplyTile(carrier, first, { x: 26, y: 18 }, supplyTileCost)).toBeUndefined();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildMovementMatrix, movementTileCost, tileTimeCost } from "../src/utils/path";

class FakeCostMatrix {
  private readonly costs = new Map<string, number>();

  set(x: number, y: number, value: number): void {
    this.costs.set(`${x},${y}`, value);
  }

  get(x: number, y: number): number {
    return this.costs.get(`${x},${y}`) ?? 0;
  }
}

const FIND_STRUCTURES = 101;
const FIND_CONSTRUCTION_SITES = 102;
const FIND_SOURCES = 103;
const FIND_MINERALS = 104;

interface FakeStructure {
  structureType: string;
  pos: { x: number; y: number };
}

interface FakeSite extends FakeStructure {
  id: string;
  my: boolean;
}

interface FakeRoomOptions {
  terrainAt?: (x: number, y: number) => number;
  structures?: FakeStructure[];
  sites?: FakeSite[];
  terrainCalls?: { count: number };
}

function makeRoom(name: string, options: FakeRoomOptions = {}): Room {
  const terrainAt = options.terrainAt ?? (() => 0);
  const terrainCalls = options.terrainCalls;
  return {
    name,
    controller: undefined,
    getTerrain: () => ({
      get: (x: number, y: number) => {
        if (terrainCalls) terrainCalls.count += 1;
        return terrainAt(x, y);
      },
    }),
    find: (type: number) => {
      if (type === FIND_STRUCTURES) return options.structures ?? [];
      if (type === FIND_CONSTRUCTION_SITES) return options.sites ?? [];
      return [];
    },
  } as unknown as Room;
}

let gameTime = 1000;

beforeEach(() => {
  gameTime += 1;
  vi.stubGlobal("Game", { time: gameTime, creeps: {} });
  vi.stubGlobal("PathFinder", { CostMatrix: FakeCostMatrix });
  vi.stubGlobal("FIND_STRUCTURES", FIND_STRUCTURES);
  vi.stubGlobal("FIND_CONSTRUCTION_SITES", FIND_CONSTRUCTION_SITES);
  vi.stubGlobal("FIND_SOURCES", FIND_SOURCES);
  vi.stubGlobal("FIND_MINERALS", FIND_MINERALS);
  vi.stubGlobal("OBSTACLE_OBJECT_TYPES", ["extension"]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("buildMovementMatrix road tie-break", () => {
  it("uses the discounted road cost while plain keeps its real time", () => {
    const room = makeRoom("W1N1", { structures: [{ structureType: "road", pos: { x: 1, y: 0 } }] });
    const matrix = buildMovementMatrix(room, 2);

    expect(tileTimeCost(2, "road")).toBe(4);
    expect(matrix.get(1, 0)).toBe(movementTileCost(2, "road"));
    expect(matrix.get(1, 0)).toBe(3);
    expect(matrix.get(2, 0)).toBe(4);
    expect(matrix.get(1, 0)).toBeLessThan(matrix.get(2, 0));
  });
});

describe("buildMovementMatrix sharing", () => {
  it("reuses one matrix per room and body in the same tick and reads terrain once", () => {
    const terrainCalls = { count: 0 };
    const room = makeRoom("W2N1", { terrainCalls });

    const first = buildMovementMatrix(room, 2, 4);
    const readsAfterFirst = terrainCalls.count;

    const second = buildMovementMatrix(room, 2, 4);
    expect(second).toBe(first);
    expect(terrainCalls.count).toBe(readsAfterFirst);

    // 不同 body 需要新矩阵，但地形 mask 永久缓存，不再读 terrain。
    const otherBody = buildMovementMatrix(room, 2, 8);
    expect(otherBody).not.toBe(first);
    expect(terrainCalls.count).toBe(readsAfterFirst);
  });

  it("blocks terrain walls and structures", () => {
    const room = makeRoom("W3N1", {
      terrainAt: (x, y) => (x === 1 && y === 1 ? TERRAIN_MASK_WALL : 0),
      structures: [{ structureType: "spawn", pos: { x: 5, y: 1 } }],
    });
    const matrix = buildMovementMatrix(room, 2, 1);

    expect(matrix.get(1, 1)).toBe(255);
    expect(matrix.get(5, 1)).toBe(255);
  });

  it("reuses the cached matrix across ticks when room structures do not change", () => {
    const terrainCalls = { count: 0 };
    const room = makeRoom("W3N5", { terrainCalls });

    const first = buildMovementMatrix(room, 1, 1);
    const readsAfterFirst = terrainCalls.count;

    vi.stubGlobal("Game", { time: gameTime + 1, creeps: {} });
    const second = buildMovementMatrix(room, 1, 1);

    expect(second).toBe(first);
    expect(terrainCalls.count).toBe(readsAfterFirst);
  });
});

describe("buildMovementMatrix construction sites", () => {
  it("blocks owned extension sites and keeps road sites and foreign sites walkable", () => {
    const room = makeRoom("W3N3", {
      sites: [
        { id: "ext", structureType: "extension", pos: { x: 1, y: 1 }, my: true },
        { id: "road", structureType: "road", pos: { x: 2, y: 1 }, my: true },
        { id: "foreign", structureType: "extension", pos: { x: 3, y: 1 }, my: false },
      ],
    });

    const matrix = buildMovementMatrix(room, 2, 1);
    const plain = movementTileCost(2, "plain", 1);

    expect(matrix.get(1, 1)).toBe(255);
    expect(matrix.get(2, 1)).toBe(plain);
    expect(matrix.get(3, 1)).toBe(plain);
  });
});

describe("buildMovementMatrix body fatigue", () => {
  it("uses the non-MOVE part count for terrain costs", () => {
    const room = makeRoom("W3N4", { terrainAt: (x, y) => (x === 1 && y === 1 ? TERRAIN_MASK_SWAMP : 0) });

    const matrix = buildMovementMatrix(room, 2, 4);

    expect(matrix.get(1, 1)).toBe(tileTimeCost(2, "swamp", 4));
    expect(matrix.get(2, 1)).toBe(tileTimeCost(2, "plain", 4));
  });
});

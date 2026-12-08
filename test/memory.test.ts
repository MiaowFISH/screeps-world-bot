import { describe, expect, it } from "vitest";

import { CURRENT_MEMORY_VERSION, cleanInactiveRoomMemory, findDeadCreepMemoryNames, migrateMemory } from "../src/memory";

function memoryWith(partial: Partial<Memory> = {}): Memory {
  return { creeps: {}, powerCreeps: {}, flags: {}, rooms: {}, spawns: {}, ...partial };
}

describe("migrateMemory", () => {
  it("treats missing version as 0 and upgrades to the current version", () => {
    const memory = memoryWith();

    expect(migrateMemory(memory)).toBe(CURRENT_MEMORY_VERSION);
    expect(memory.version).toBe(CURRENT_MEMORY_VERSION);
    expect(memory.config).toEqual({});
  });

  it("is idempotent and preserves existing config", () => {
    const memory = memoryWith({
      version: CURRENT_MEMORY_VERSION,
      config: { rooms: { W9N9: { enabled: false } } },
    });

    migrateMemory(memory);
    migrateMemory(memory);

    expect(memory.version).toBe(CURRENT_MEMORY_VERSION);
    expect(memory.config?.rooms?.W9N9).toEqual({ enabled: false });
  });

  it("drops legacy dismantle plans when upgrading", () => {
    const memory = memoryWith({
      version: 1,
      rooms: { W9N9: { dismantle: [{ id: "wall-a", x: 1, y: 1, since: 1 }] } } as unknown as Memory["rooms"],
    });

    migrateMemory(memory);

    const room = memory.rooms?.W9N9 as (RoomMemory & { dismantle?: unknown }) | undefined;

    expect(room?.dismantle).toBeUndefined();
  });

  it("does not touch existing creep memory fields", () => {
    const memory = memoryWith({ creeps: { Harvester1: { role: "Harvester", sourceId: "abc" } } });

    migrateMemory(memory);

    expect(memory.creeps.Harvester1).toEqual({ role: "Harvester", sourceId: "abc" });
  });

  it("clears the west reinforcement schedule and keeps legacy creeps available for transition", () => {
    const home = { rcl4LayoutComplete: true as const, expansionRoad: true, westExpansion: true, westEntranceSupply: { nextDeparture: 30 } };
    const west = { manualLayout: true, westEntrance: true, westLocalSupply: true };
    const carrier = { role: "Carrier", room: "E28S57", logisticsJob: "expansion-carrier", westEntranceDeparted: true };
    const miner: CreepMemory = { room: "E27S57", role: "Harvester", logisticsMine: "mine-east", westJob: "miner" };
    const memory = memoryWith({
      version: 2,
      rooms: { E28S57: home, E27S57: west },
      creeps: { carrier: carrier as unknown as CreepMemory, miner },
    });

    migrateMemory(memory);

    expect(memory.rooms).toEqual({ E28S57: { rcl4LayoutComplete: true }, E27S57: { manualLayout: true } });
    expect(memory.creeps).toEqual({ carrier: { role: "Carrier", room: "E28S57", westSupport: "carrier" }, miner });
  });
});

describe("findDeadCreepMemoryNames", () => {
  it("keeps spawning-creep memory when Game.creeps does not contain it (MMO behaviour)", () => {
    const dead = findDeadCreepMemoryNames(["Harvester1", "Harvester2"], new Set(["Harvester1"]), new Set(["Harvester2"]));

    expect(dead).toEqual([]);
  });

  it("keeps spawning memory when the engine also lists it in Game.creeps (private server behaviour)", () => {
    const dead = findDeadCreepMemoryNames(["Harvester1", "Harvester2"], new Set(["Harvester1", "Harvester2"]), new Set(["Harvester2"]));

    expect(dead).toEqual([]);
  });

  it("returns only names that are neither live nor spawning", () => {
    const dead = findDeadCreepMemoryNames(["Harvester1", "Dead1", "Dead2"], new Set(["Harvester1"]), new Set());

    expect(dead).toEqual(["Dead1", "Dead2"]);
  });

  it("returns an empty list when Memory.creeps is empty", () => {
    expect(findDeadCreepMemoryNames([], new Set(), new Set())).toEqual([]);
  });
});

describe("cleanInactiveRoomMemory", () => {
  it("clears spawn wait markers only for rooms no longer processed", () => {
    const memory = memoryWith({
      rooms: {
        W9N9: { spawnWaitSince: 100 },
        W10N11: { spawnWaitSince: 200 },
      },
    });

    cleanInactiveRoomMemory(memory, ["W9N9"]);

    expect(memory.rooms).toEqual({ W9N9: { spawnWaitSince: 100 } });
  });

  it("deletes empty room entries but keeps other fields", () => {
    const memory = memoryWith({
      rooms: {
        W1N1: {},
        W2N2: { spawnWaitSince: 300 },
      },
    });

    cleanInactiveRoomMemory(memory, []);

    expect(memory.rooms).toEqual({});
  });
});

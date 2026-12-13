import { describe, expect, it } from "vitest";

import { collectBlockingStructureKeys, collectBlockingStructures, collectCountedMemories, collectSpawningMemories } from "../src/room/roomState";
import { pickSource } from "../src/room/spawn";
import { CreepRole } from "../src/types";

describe("collectBlockingStructures", () => {
  it("keeps walls and blocking structures, drops walkable ones", () => {
    const structures = [
      { structureType: "constructedWall", pos: { x: 32, y: 39 } },
      { structureType: "spawn", pos: { x: 41, y: 44 } },
      { structureType: "road", pos: { x: 28, y: 40 } },
      { structureType: "container", pos: { x: 34, y: 33 } },
      { structureType: "rampart", pos: { x: 40, y: 44 } },
      { structureType: "extractor", pos: { x: 41, y: 15 } },
    ];

    const blocking = collectBlockingStructures(structures);
    expect(blocking.map((structure) => structure.structureType)).toEqual(["constructedWall", "spawn"]);
    expect([...collectBlockingStructureKeys(blocking)].sort()).toEqual(["32,39", "41,44"]);
  });
});

describe("collectSpawningMemories", () => {
  it("aligns spawning names with Memory.creeps and skips missing entries", () => {
    const spawns = [{ spawning: { name: "H1" } }, { spawning: null }, { spawning: { name: "H2" } }, { spawning: { name: "Missing" } }];
    const memories = {
      H1: { role: CreepRole.HARVESTER, sourceId: "a" },
      H2: { role: CreepRole.BUILDER },
    };

    expect(collectSpawningMemories(spawns, memories)).toEqual([memories.H1, memories.H2]);
  });

  it("returns an empty list when nothing is spawning", () => {
    expect(collectSpawningMemories([{ spawning: null }], {})).toEqual([]);
  });
});

describe("collectCountedMemories", () => {
  it("combines hatched creeps with spawning memories", () => {
    const hatched = [{ spawning: false, memory: { role: CreepRole.BUILDER } }];
    const pending = [{ role: CreepRole.HARVESTER, sourceId: "a" }];

    expect(collectCountedMemories(hatched, pending)).toEqual([hatched[0].memory, pending[0]]);
  });

  it("does not double count a spawning creep that already appears in Game.creeps", () => {
    const pendingMemory = { role: CreepRole.HARVESTER, sourceId: "a" };
    const creeps = [{ spawning: true, memory: pendingMemory }];

    expect(collectCountedMemories(creeps, [pendingMemory])).toEqual([pendingMemory]);
  });

  it("excludes manually controlled creeps from automatic role counts", () => {
    const automatic = { role: CreepRole.BUILDER };
    const manual = { role: CreepRole.BUILDER, controlMode: "manual" as const };

    expect(
      collectCountedMemories(
        [
          { spawning: false, memory: automatic },
          { spawning: false, memory: manual },
        ],
        [manual],
      ),
    ).toEqual([automatic]);
  });
});

describe("harvester source reservation across spawning", () => {
  it("counts a spawning harvester's source when picking the next one", () => {
    const pending = collectSpawningMemories([{ spawning: { name: "Harvester1" } }], {
      Harvester1: { role: CreepRole.HARVESTER, sourceId: "upper" },
    });
    const assigned = pending.filter((memory) => memory.role === CreepRole.HARVESTER && memory.sourceId).length;

    // upper 只有 1 个站位且已被待孵化 harvester 占用，下一个应去 lower。
    expect(
      pickSource([
        { id: "upper", cost: 2, capacity: 1, assigned, assignedWork: assigned, incomplete: false },
        { id: "lower", cost: 5, capacity: 3, assigned: 0, assignedWork: 0, incomplete: false },
      ]),
    ).toBe("lower");
  });
});

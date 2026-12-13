import { describe, expect, it } from "vitest";

import { SPAWN_ENERGY_RESERVE } from "../src/room/energy";
import type { RoomState } from "../src/room/roomState";
import {
  SOURCE_WORK_CAP,
  type RoleCounts,
  BODY_WAIT_TICKS,
  countRoles,
  countSourceWork,
  countWalkableNeighbors,
  getRoleTargets,
  pickIdleSpawn,
  pickRole,
  pickSource,
  runSpawn,
  shouldWaitForBody,
} from "../src/room/spawn";
import { CreepRole } from "../src/types";

function zeroCounts(): RoleCounts {
  return {
    [CreepRole.HARVESTER]: 0,
    [CreepRole.BUILDER]: 0,
    [CreepRole.UPGRADER]: 0,
  };
}

describe("getRoleTargets", () => {
  it("uses 2H/1B/1U at or below 300 capacity", () => {
    expect(getRoleTargets(0)).toEqual({ harvester: 2, builder: 1, upgrader: 1 });
    expect(getRoleTargets(300)).toEqual({ harvester: 2, builder: 1, upgrader: 1 });
  });

  it("uses 4H/1B/1U from 301 to 550 capacity", () => {
    expect(getRoleTargets(301)).toEqual({ harvester: 4, builder: 1, upgrader: 1 });
    expect(getRoleTargets(550)).toEqual({ harvester: 4, builder: 1, upgrader: 1 });
  });

  it("uses 4H/2B/2U above 550 capacity", () => {
    expect(getRoleTargets(551)).toEqual({ harvester: 4, builder: 2, upgrader: 2 });
  });
});

describe("shouldWaitForBody", () => {
  const base = { energyAvailable: 300, targetBodyCost: 800, harvesterCount: 1, waitSince: undefined, now: 500 };

  it("waits when the room can afford a bigger body and harvesters are alive", () => {
    expect(shouldWaitForBody(base)).toBe(true);
  });

  it("does not wait once the target body is affordable", () => {
    expect(shouldWaitForBody({ ...base, energyAvailable: 800 })).toBe(false);
    expect(shouldWaitForBody({ ...base, energyAvailable: 900 })).toBe(false);
  });

  it("spawns immediately when no harvester is alive (recovery boundary)", () => {
    expect(shouldWaitForBody({ ...base, harvesterCount: 0 })).toBe(false);
  });

  it("stops waiting after the bounded wait window", () => {
    expect(shouldWaitForBody({ ...base, waitSince: 0, now: BODY_WAIT_TICKS - 1 })).toBe(true);
    expect(shouldWaitForBody({ ...base, waitSince: 0, now: BODY_WAIT_TICKS })).toBe(false);
    expect(shouldWaitForBody({ ...base, waitSince: 0, now: BODY_WAIT_TICKS + 50 })).toBe(false);
  });
});

describe("shouldWaitForBody 与身体成本联动", () => {
  it("waits for the 800 body at a 1300-capacity room but not at 550", () => {
    // 1300 容量统一取 800 满编，550 容量的目标身体是 550。
    expect(shouldWaitForBody({ energyAvailable: 550, targetBodyCost: 800, harvesterCount: 1, waitSince: undefined, now: 1 })).toBe(true);
    expect(shouldWaitForBody({ energyAvailable: 550, targetBodyCost: 800, harvesterCount: 0, waitSince: undefined, now: 1 })).toBe(false);
  });
});

describe("countRoles", () => {
  it("counts the three known roles and ignores unknown ones", () => {
    const counts = countRoles([
      { role: CreepRole.HARVESTER },
      { role: CreepRole.HARVESTER },
      { role: CreepRole.BUILDER },
      { role: CreepRole.UPGRADER },
      { role: "Scout" },
      {},
    ]);

    expect(counts).toEqual({
      [CreepRole.HARVESTER]: 2,
      [CreepRole.BUILDER]: 1,
      [CreepRole.UPGRADER]: 1,
    });
  });
});

describe("countSourceWork", () => {
  it("sums WORK parts per source and falls back to one part for old memories", () => {
    const work = countSourceWork([
      { role: CreepRole.HARVESTER, sourceId: "a", workParts: 4 },
      { role: CreepRole.HARVESTER, sourceId: "a" },
      { role: CreepRole.HARVESTER, sourceId: "b", workParts: 3 },
      { role: CreepRole.BUILDER, sourceId: "b", workParts: 4 },
      { role: CreepRole.HARVESTER },
    ]);

    expect(work.get("a")).toBe(5);
    expect(work.get("b")).toBe(3);
  });
});

describe("pickRole", () => {
  it("fills harvesters before builders and upgraders", () => {
    const targets = { harvester: 2, builder: 1, upgrader: 1 };

    expect(pickRole(zeroCounts(), targets)).toBe(CreepRole.HARVESTER);
    expect(pickRole({ ...zeroCounts(), [CreepRole.HARVESTER]: 2 }, targets)).toBe(CreepRole.BUILDER);
    expect(pickRole({ ...zeroCounts(), [CreepRole.HARVESTER]: 2, [CreepRole.BUILDER]: 1 }, targets)).toBe(CreepRole.UPGRADER);
    expect(pickRole({ ...zeroCounts(), [CreepRole.HARVESTER]: 2, [CreepRole.BUILDER]: 1, [CreepRole.UPGRADER]: 1 }, targets)).toBeUndefined();
  });
});

describe("pickIdleSpawn", () => {
  it("returns the first spawn that is not spawning", () => {
    const spawns = [
      { name: "Spawn1", spawning: { name: "Harvester1" } },
      { name: "Spawn2", spawning: null },
      { name: "Spawn3", spawning: null },
    ];

    expect(pickIdleSpawn(spawns)?.name).toBe("Spawn2");
  });

  it("returns undefined when every spawn is busy or none exist", () => {
    expect(pickIdleSpawn([{ spawning: { name: "Harvester1" } }])).toBeUndefined();
    expect(pickIdleSpawn([])).toBeUndefined();
  });
});

describe("countWalkableNeighbors", () => {
  const source = { x: 31, y: 40 };
  const neighbors = ["30,39", "31,39", "32,39", "30,40", "32,40", "30,41", "31,41", "32,41"];

  it("counts non-wall tiles in the 8-neighborhood", () => {
    expect(countWalkableNeighbors({ wall: new Set(neighbors.slice(0, 5)) }, source)).toBe(3);
    expect(countWalkableNeighbors({ wall: new Set(neighbors.slice(0, 6)) }, source)).toBe(2);
    expect(countWalkableNeighbors({ wall: new Set(neighbors.slice(0, 7)) }, source)).toBe(1);
  });

  it("returns 0 when every neighbor is a wall", () => {
    expect(countWalkableNeighbors({ wall: new Set(neighbors) }, source)).toBe(0);
  });

  it("does not count neighbors occupied by blocking structures", () => {
    // 只剩 (32,39) 不是地形墙；若它被 constructedWall 占用，则容量为 0。
    const wall = new Set(neighbors.filter((key) => key !== "32,39"));

    expect(countWalkableNeighbors({ wall }, source)).toBe(1);
    expect(countWalkableNeighbors({ wall }, source, new Set(["32,39"]))).toBe(0);
  });

  it("does not count blocked or wall tiles twice", () => {
    expect(countWalkableNeighbors({ wall: new Set(["30,39"]) }, source, new Set(["30,39", "31,39"]))).toBe(6);
  });
});

describe("pickSource", () => {
  it("excludes sources that are already at capacity", () => {
    expect(
      pickSource([
        { id: "upper", cost: 41, capacity: 1, assigned: 1, assignedWork: 4, incomplete: false },
        { id: "lower", cost: 2, capacity: 3, assigned: 0, assignedWork: 0, incomplete: false },
      ]),
    ).toBe("lower");
  });

  it("gives every usable source one harvester before filling the cheap one", () => {
    const candidates = [
      { id: "upper", cost: 41, capacity: 1, assigned: 0, assignedWork: 0, incomplete: false },
      { id: "lower", cost: 2, capacity: 3, assigned: 0, assignedWork: 0, incomplete: false },
    ];

    const picks: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const picked = pickSource(candidates);
      picks.push(picked ?? "none");
      const chosen = candidates.find((candidate) => candidate.id === picked);
      if (chosen) {
        chosen.assigned += 1;
        chosen.assignedWork += 1;
      }
    }

    expect(picks).toEqual(["lower", "upper", "lower"]);
  });

  it("assigns the farther reachable source on the second pick", () => {
    const candidates = [
      { id: "upper", cost: 12, capacity: 1, assigned: 0, assignedWork: 0, incomplete: false },
      { id: "lower", cost: 4, capacity: 5, assigned: 0, assignedWork: 0, incomplete: false },
    ];

    const picks: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const picked = pickSource(candidates);
      picks.push(picked ?? "none");
      const chosen = candidates.find((candidate) => candidate.id === picked);
      if (chosen) {
        chosen.assigned += 1;
        chosen.assignedWork += 1;
      }
    }

    expect(picks).toEqual(["lower", "upper", "lower"]);
  });

  it("skips a source whose assigned WORK already reaches the cap", () => {
    expect(
      pickSource(
        [
          { id: "capped", cost: 1, capacity: 5, assigned: 2, assignedWork: SOURCE_WORK_CAP, incomplete: false },
          { id: "open", cost: 50, capacity: 5, assigned: 1, assignedWork: 2, incomplete: false },
        ],
        4,
      ),
    ).toBe("open");
  });

  it("counts incoming WORK when deciding whether a source still has room", () => {
    // 近处 source 只剩 2 WORK 余量，4W 大 harvester 应去远处（余量 5）。
    expect(
      pickSource(
        [
          { id: "near", cost: 2, capacity: 5, assigned: 1, assignedWork: 4, incomplete: false },
          { id: "far", cost: 40, capacity: 5, assigned: 1, assignedWork: 1, incomplete: false },
        ],
        4,
      ),
    ).toBe("far");
  });

  it("falls back to the least WORK-loaded source when all are full", () => {
    expect(
      pickSource([
        { id: "upper", cost: 41, capacity: 1, assigned: 1, assignedWork: 4, incomplete: false },
        { id: "lower", cost: 2, capacity: 3, assigned: 3, assignedWork: 6, incomplete: false },
      ]),
    ).toBe("upper");
  });

  it("keeps the first source on a full-capacity tie", () => {
    expect(
      pickSource([
        { id: "a", cost: 1, capacity: 2, assigned: 2, assignedWork: 6, incomplete: false },
        { id: "b", cost: 1, capacity: 2, assigned: 2, assignedWork: 6, incomplete: false },
      ]),
    ).toBe("a");
  });

  it("returns undefined for an empty candidate list", () => {
    expect(pickSource([])).toBeUndefined();
  });

  it("skips sources whose path is incomplete", () => {
    expect(
      pickSource([
        { id: "upper", cost: 41, capacity: 3, assigned: 0, assignedWork: 0, incomplete: true },
        { id: "lower", cost: 50, capacity: 3, assigned: 0, assignedWork: 0, incomplete: false },
      ]),
    ).toBe("lower");
  });

  it("falls back to the least WORK-loaded source when every path is incomplete", () => {
    expect(
      pickSource([
        { id: "upper", cost: 41, capacity: 3, assigned: 2, assignedWork: 8, incomplete: true },
        { id: "lower", cost: 50, capacity: 3, assigned: 1, assignedWork: 2, incomplete: true },
      ]),
    ).toBe("lower");
  });

  it("prefers a full reachable source over an incomplete one", () => {
    expect(
      pickSource([
        { id: "upper", cost: 41, capacity: 1, assigned: 0, assignedWork: 0, incomplete: true },
        { id: "lower", cost: 2, capacity: 3, assigned: 3, assignedWork: 6, incomplete: false },
      ]),
    ).toBe("lower");
  });

  it("distributes four 3W harvesters two per source", () => {
    const candidates = [
      { id: "a", cost: 2, capacity: 8, assigned: 0, assignedWork: 0, incomplete: false },
      { id: "b", cost: 3, capacity: 8, assigned: 0, assignedWork: 0, incomplete: false },
    ];
    const assigned: Record<string, number> = { a: 0, b: 0 };
    const work: Record<string, number> = { a: 0, b: 0 };

    for (let index = 0; index < 4; index += 1) {
      const id = pickSource(
        candidates.map((candidate) => ({ ...candidate, assigned: assigned[candidate.id], assignedWork: work[candidate.id] })),
        3,
      );
      if (!id) throw new Error("expected a source");
      assigned[id] += 1;
      work[id] += 3;
    }

    expect(assigned).toEqual({ a: 2, b: 2 });
  });
});

function withGameGlobals<T>(fn: () => T): T {
  const globals = globalThis as unknown as { Game?: unknown; Memory?: unknown };
  const previousGame = globals.Game;
  const previousMemory = globals.Memory;
  globals.Game = { time: 500, creeps: {} };
  globals.Memory = { creeps: {}, rooms: {} };
  try {
    return fn();
  } finally {
    globals.Game = previousGame;
    globals.Memory = previousMemory;
  }
}

describe("runSpawn busy-spawn reserve", () => {
  const busySpawn = { name: "Spawn1", spawning: { name: "Harvester1" } };

  it("reserves the next target body cost while the only spawn is busy", () => {
    const state = {
      room: { name: "E1N1", energyCapacityAvailable: 550, energyAvailable: 0 },
      creeps: [],
      spawningMemories: [],
      spawns: [busySpawn],
    } as unknown as RoomState;

    withGameGlobals(() => runSpawn(state));
    expect(state.spawnReserve).toBe(550);
  });

  it("keeps the spawn floor when the population target is already met", () => {
    const memories = [
      { role: CreepRole.HARVESTER, sourceId: "a" },
      { role: CreepRole.HARVESTER, sourceId: "a" },
      { role: CreepRole.HARVESTER, sourceId: "b" },
      { role: CreepRole.HARVESTER, sourceId: "b" },
      { role: CreepRole.BUILDER },
      { role: CreepRole.UPGRADER },
    ];
    const state = {
      room: { name: "E1N1", energyCapacityAvailable: 550, energyAvailable: 0 },
      creeps: memories.map((memory) => ({ spawning: false, memory })),
      spawningMemories: [],
      spawns: [busySpawn],
    } as unknown as RoomState;

    withGameGlobals(() => runSpawn(state));
    expect(state.spawnReserve).toBe(SPAWN_ENERGY_RESERVE);
  });

  it("sizes a generic Builder from remaining construction work", () => {
    let spawned: { body: BodyPartConstant[]; memory: CreepMemory } | undefined;
    const roles = [CreepRole.HARVESTER, CreepRole.HARVESTER, CreepRole.HARVESTER, CreepRole.HARVESTER, CreepRole.UPGRADER, CreepRole.UPGRADER];
    const state = {
      room: { name: "E1N1", energyCapacityAvailable: 1300, energyAvailable: 1300 },
      creeps: roles.map((role) => ({ spawning: false, memory: { role } })),
      spawningMemories: [],
      constructionSites: [{ my: true, progress: 0, progressTotal: 50_000 }],
      spawns: [
        {
          spawning: null,
          spawnCreep: (body: BodyPartConstant[], _name: string, options: { memory: CreepMemory }) => {
            spawned = { body, memory: options.memory };
            return OK;
          },
        },
      ],
    } as unknown as RoomState;

    withGameGlobals(() => runSpawn(state));

    expect(spawned?.memory).toMatchObject({ role: CreepRole.BUILDER, workParts: 7 });
    expect(spawned?.body.filter((part) => part === WORK)).toHaveLength(7);
    expect(spawned?.body.filter((part) => part === CARRY)).toHaveLength(1);
  });
});

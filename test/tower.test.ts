import { describe, expect, it } from "vitest";

import {
  DEFENSE_EMERGENCY_CAP,
  DEFENSE_REPAIR_CAP,
  TOWER_DEFENSE_REPAIR_MIN_ENERGY,
  TOWER_REPAIR_MIN_ENERGY,
  chooseTowerAction,
  computeRoomDefenseCap,
  getDefenseRepairCap,
  pickRepairTarget,
} from "../src/room/tower";

describe("chooseTowerAction", () => {
  it("always attacks when a hostile exists", () => {
    expect(chooseTowerAction(0, true, true)).toBe("attack");
    expect(chooseTowerAction(1000, true, false)).toBe("attack");
  });

  it("repairs only at or above the energy floor", () => {
    expect(chooseTowerAction(TOWER_REPAIR_MIN_ENERGY - 1, false, true)).toBe("idle");
    expect(chooseTowerAction(TOWER_REPAIR_MIN_ENERGY, false, true)).toBe("repair");
    expect(chooseTowerAction(1000, false, true)).toBe("repair");
  });

  it("idles without a repair target", () => {
    expect(chooseTowerAction(1000, false, false)).toBe("idle");
  });
});

describe("pickRepairTarget", () => {
  it("picks the structure with the lowest hits ratio", () => {
    const structures = [
      { id: "healthy", hits: 100, hitsMax: 100 },
      { id: "half", hits: 50, hitsMax: 100 },
      { id: "critical", hits: 10, hitsMax: 100 },
      { id: "mostly", hits: 90, hitsMax: 100 },
    ];

    expect(pickRepairTarget(structures)?.id).toBe("critical");
  });

  it("ignores undamaged structures and returns undefined when all are full", () => {
    expect(pickRepairTarget([{ id: "a", hits: 100, hitsMax: 100 }])).toBeUndefined();
    expect(pickRepairTarget([])).toBeUndefined();
  });

  it("compares ratios, not absolute hits", () => {
    const structures = [
      { id: "big", hits: 1000, hitsMax: 5000 },
      { id: "small", hits: 200, hitsMax: 500 },
    ];

    expect(pickRepairTarget(structures)?.id).toBe("big");
  });
});

describe("pickRepairTarget tiers", () => {
  it("keeps repairing roads and extensions instead of a starving wall", () => {
    // 墙比例更低，但 Tier 1 有受损结构时 tower 不应去修墙。
    expect(
      pickRepairTarget([
        { id: "wall", structureType: STRUCTURE_WALL, hits: 100, hitsMax: 100_000 },
        { id: "road", structureType: STRUCTURE_ROAD, hits: 4000, hitsMax: 5000 },
      ])?.id,
    ).toBe("road");

    expect(
      pickRepairTarget(
        [
          { id: "rampart", structureType: STRUCTURE_RAMPART, hits: RAMPART_DECAY_AMOUNT + 1, hitsMax: 1_000_000 },
          { id: "spawn", structureType: STRUCTURE_SPAWN, hits: 4500, hitsMax: 5000 },
        ],
        { energy: 1000 },
      )?.id,
    ).toBe("spawn");
  });

  it("repairs a rampart that would disappear at the next decay before other maintenance", () => {
    const rampart = { structureType: STRUCTURE_RAMPART, hits: RAMPART_DECAY_AMOUNT, hitsMax: 1_000_000 };
    const road = { structureType: STRUCTURE_ROAD, hits: 4000, hitsMax: 5000 };
    expect(pickRepairTarget([road, rampart], { energy: TOWER_REPAIR_MIN_ENERGY })).toBe(rampart);
    expect(pickRepairTarget([road, rampart], { energy: TOWER_REPAIR_MIN_ENERGY - 1 })).toBe(road);
  });

  it("repairs wall/rampart only with enough energy and below the defense cap", () => {
    const walls = [
      { id: "rampart", structureType: STRUCTURE_RAMPART, hits: 10_000, hitsMax: 1_000_000 },
      { id: "wall", structureType: STRUCTURE_WALL, hits: 40_000, hitsMax: 200_000 },
    ];

    expect(pickRepairTarget(walls, { energy: TOWER_DEFENSE_REPAIR_MIN_ENERGY - 1 })).toBeUndefined();
    expect(pickRepairTarget(walls, { energy: TOWER_DEFENSE_REPAIR_MIN_ENERGY })?.id).toBe("rampart");
    // 达到 cap 的防御设施不再占用 tower。
    expect(
      pickRepairTarget([{ id: "full-wall", structureType: STRUCTURE_WALL, hits: DEFENSE_REPAIR_CAP, hitsMax: 200_000 }], { energy: 1000 }),
    ).toBeUndefined();
  });

  it("uses an RCL-based defense cap and honors an explicit override", () => {
    expect(getDefenseRepairCap(1)).toBe(50_000);
    expect(getDefenseRepairCap(4)).toBe(DEFENSE_REPAIR_CAP);
    expect(getDefenseRepairCap(8)).toBeGreaterThan(DEFENSE_REPAIR_CAP);

    const wall = { id: "wall", structureType: STRUCTURE_WALL, hits: 60_000, hitsMax: 200_000 };
    expect(pickRepairTarget([wall], { energy: 1000, defenseCap: getDefenseRepairCap(3) })).toBeUndefined();
    expect(pickRepairTarget([wall], { energy: 1000, defenseCap: getDefenseRepairCap(5) })?.id).toBe("wall");
  });

  it("repairs walls and ramparts by lowest absolute hits so 1-hit walls are pulled up with ramparts", () => {
    const structures = [
      { id: "rampart", structureType: STRUCTURE_RAMPART, hits: 2_000, hitsMax: 3_000_000 },
      { id: "new-wall", structureType: STRUCTURE_WALL, hits: 1, hitsMax: 300_000_000 },
      { id: "old-wall", structureType: STRUCTURE_WALL, hits: 6_500_000, hitsMax: 300_000_000 },
    ];
    expect(pickRepairTarget(structures, { energy: 700, defenseCap: 10_000 })?.id).toBe("new-wall");

    // 墙 100k、Rampart 5k 时虽然墙的 hits/hitsMax 比例更低，但按绝对血量应先补薄弱的 Rampart。
    const uneven = [
      { id: "thick-wall", structureType: STRUCTURE_WALL, hits: 100_000, hitsMax: 300_000_000 },
      { id: "thin-rampart", structureType: STRUCTURE_RAMPART, hits: 5_000, hitsMax: 3_000_000 },
    ];
    expect(pickRepairTarget(uneven, { energy: 700, defenseCap: 200_000 })?.id).toBe("thin-rampart");
  });

  it("scales defense repair cap progressively by room state, energy reserve, and RCL ceiling", () => {
    // 有工地或基础设施积压时限制在应急保底档（10k），优先拉起 1 hit 墙与新 Rampart。
    expect(
      computeRoomDefenseCap({
        rcl: 5,
        energyReserve: 350_000,
        hasConstructionSites: true,
        damagedStructures: [],
      }),
    ).toBe(DEFENSE_EMERGENCY_CAP);

    expect(
      computeRoomDefenseCap({
        rcl: 5,
        energyReserve: 350_000,
        hasConstructionSites: false,
        damagedStructures: [{ structureType: STRUCTURE_ROAD, hits: 2_000, hitsMax: 5_000 }],
      }),
    ).toBe(DEFENSE_EMERGENCY_CAP);

    // 基建稳定后按储能逐步抬升，并受 RCL 封顶约束。
    expect(getDefenseRepairCap(4, { energyReserve: 135_000 })).toBe(200_000);
    expect(getDefenseRepairCap(4, { energyReserve: 500_000 })).toBe(300_000);
    expect(getDefenseRepairCap(5, { energyReserve: 344_000 })).toBe(500_000);
    expect(getDefenseRepairCap(5, { energyReserve: 500_000 })).toBe(1_000_000);
  });
});

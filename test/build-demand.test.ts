import { describe, expect, it } from "vitest";

import { calculateBuilderDemand, targetSupplierCount } from "../src/room/buildDemand";

describe("construction workforce demand", () => {
  it("caps active fixed Builders at one per room even with large remaining progress", () => {
    const demand = calculateBuilderDemand(
      [{ progress: 0, progressTotal: 150_000 }],
      [
        { workParts: 10, ticksToLive: 900 },
        { workParts: 9, ticksToLive: 600 },
      ],
      [],
      10,
      45,
    );

    expect(demand).toEqual({
      remainingProgress: 150_000,
      workPartsToSpawn: 0,
      buildersToSpawn: 0,
      activeBuilderLimit: 1,
      targetBuilderCount: 1,
    });
  });

  it("pre-spawns a single replacement Builder when the active one enters replacementLead", () => {
    const demand = calculateBuilderDemand([{ progress: 0, progressTotal: 100_000 }], [{ workParts: 10, ticksToLive: 40 }], [], 10, 45);

    expect(demand.workPartsToSpawn).toBe(10);
    expect(demand.buildersToSpawn).toBe(1);
    expect(demand.activeBuilderLimit).toBe(1);
    expect(demand.targetBuilderCount).toBe(2);
  });

  it("does not spawn an extra Builder while one is already spawning", () => {
    const demand = calculateBuilderDemand([{ progress: 0, progressTotal: 100_000 }], [{ workParts: 5, ticksToLive: 30 }], [10], 10, 45);

    expect(demand.workPartsToSpawn).toBe(0);
    expect(demand.buildersToSpawn).toBe(0);
    expect(demand.targetBuilderCount).toBe(2);
  });

  it("sizes a fresh Builder from remaining work with a minimum of 5 WORK when budget allows", () => {
    const demand = calculateBuilderDemand([{ progress: 0, progressTotal: 1000 }], [], [], 10, 45);

    expect(demand.workPartsToSpawn).toBe(5);
    expect(demand.buildersToSpawn).toBe(1);
    expect(demand.targetBuilderCount).toBe(1);
  });

  it("returns no workforce for an empty queue and sizes suppliers four builders at a time", () => {
    expect(calculateBuilderDemand([], [], [], 10).targetBuilderCount).toBe(0);
    expect(targetSupplierCount(0)).toBe(0);
    expect(targetSupplierCount(1)).toBe(1);
    expect(targetSupplierCount(5)).toBe(2);
  });
});

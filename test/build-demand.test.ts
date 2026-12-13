import { describe, expect, it } from "vitest";

import { calculateBuilderDemand, targetSupplierCount } from "../src/room/buildDemand";

describe("construction workforce demand", () => {
  it("subtracts active and spawning builder lifetime from total remaining work", () => {
    const demand = calculateBuilderDemand([{ progress: 0, progressTotal: 100_000 }], [{ workParts: 5, ticksToLive: 1000 }], [2], 10);

    expect(demand).toEqual({
      remainingProgress: 100_000,
      workPartsToSpawn: 0,
      buildersToSpawn: 0,
      activeBuilderLimit: 1,
      targetBuilderCount: 2,
    });
  });

  it("replaces nearly expired builders only for uncovered work", () => {
    const demand = calculateBuilderDemand([{ progress: 0, progressTotal: 1000 }], [{ workParts: 1, ticksToLive: 100 }], [], 10);

    expect(demand.workPartsToSpawn).toBe(5);
    expect(demand.buildersToSpawn).toBe(1);
    expect(demand.targetBuilderCount).toBe(2);
  });

  it("keeps concurrent builder WORK within the room-sized workforce budget", () => {
    const demand = calculateBuilderDemand([{ progress: 0, progressTotal: 1_000_000 }], [{ workParts: 5, ticksToLive: 100 }], [], 11);

    expect(demand.workPartsToSpawn).toBe(6);
    expect(demand.buildersToSpawn).toBe(1);
    expect(demand.targetBuilderCount).toBe(2);
  });

  it("waits for a minimum WORK batch when fewer parts remain in the room budget", () => {
    const demand = calculateBuilderDemand([{ progress: 0, progressTotal: 1000 }], [{ workParts: 8, ticksToLive: 10 }], [], 10);

    expect(demand.workPartsToSpawn).toBe(0);
    expect(demand.buildersToSpawn).toBe(0);
  });

  it("returns no workforce for an empty queue and sizes suppliers four builders at a time", () => {
    expect(calculateBuilderDemand([], [], [], 10).targetBuilderCount).toBe(0);
    expect(targetSupplierCount(0)).toBe(0);
    expect(targetSupplierCount(1)).toBe(1);
    expect(targetSupplierCount(5)).toBe(2);
  });
});

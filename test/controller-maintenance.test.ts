import { describe, expect, it } from "vitest";

import { CONTROLLER_DOWNGRADE_RESTORE, keeperEnergyNeeded, needsControllerMaintenance, shouldKeepUpgrading } from "../src/room/controllerMaintenance";

describe("needsControllerMaintenance", () => {
  it("triggers at or below half of the downgrade window", () => {
    expect(needsControllerMaintenance(10_000, 20_000)).toBe(true);
    expect(needsControllerMaintenance(10_001, 20_000)).toBe(false);
    expect(needsControllerMaintenance(5_000, 10_000)).toBe(true);
  });

  it("never triggers for an invalid cap", () => {
    expect(needsControllerMaintenance(0, 0)).toBe(false);
  });
});

describe("shouldKeepUpgrading", () => {
  it("stops exactly at the downgrade cap", () => {
    expect(shouldKeepUpgrading(19_999, 20_000)).toBe(true);
    expect(shouldKeepUpgrading(20_000, 20_000)).toBe(false);
    expect(shouldKeepUpgrading(20_001, 20_000)).toBe(false);
  });
});

describe("keeperEnergyNeeded", () => {
  it("uses one energy per 100 restored ticks", () => {
    expect(CONTROLLER_DOWNGRADE_RESTORE).toBe(100);
    expect(keeperEnergyNeeded(10_000, 20_000)).toBe(100);
    expect(keeperEnergyNeeded(15_000, 20_000)).toBe(50);
    expect(keeperEnergyNeeded(19_999, 20_000)).toBe(1);
  });

  it("needs no energy once the timer is full", () => {
    expect(keeperEnergyNeeded(20_000, 20_000)).toBe(0);
    expect(keeperEnergyNeeded(20_001, 20_000)).toBe(0);
  });
});

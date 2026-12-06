import { describe, expect, it } from "vitest";

import { selectWestEntranceCarrier, westEntranceServiceTicks } from "../src/room/westEntranceSupply";

describe("west entrance supply ownership", () => {
  const candidates = [
    { name: "first", energy: 300, range: 1 },
    { name: "second", energy: 650, range: 1 },
    { name: "third", energy: 100, range: 3 },
  ];

  it("keeps feeding from the active carrier regardless of iteration order or distance", () => {
    expect(selectWestEntranceCarrier(candidates, "second")).toBe("second");
    expect(selectWestEntranceCarrier([...candidates].reverse(), "second")).toBe("second");
    expect(selectWestEntranceCarrier(candidates, "third")).toBe("third");
  });

  it("starts with a nearby partly consumed carrier", () => {
    expect(selectWestEntranceCarrier(candidates)).toBe("first");
  });

  it("releases empty or dead carriers and selects a successor", () => {
    expect(selectWestEntranceCarrier([{ name: "first", energy: 0, range: 1 }, ...candidates.slice(1)], "first")).toBe("second");
    expect(selectWestEntranceCarrier(candidates, "dead")).toBe("first");
    expect(selectWestEntranceCarrier([], "dead")).toBeUndefined();
    expect(selectWestEntranceCarrier([{ name: "empty", energy: 0, range: 1 }])).toBeUndefined();
  });
});

describe("west entrance departure spacing", () => {
  it("spaces full loads by the builder's consumption window", () => {
    expect(westEntranceServiceTicks(650, 40)).toBe(17);
    expect(westEntranceServiceTicks(400, 40)).toBe(10);
    expect(westEntranceServiceTicks(650, 15)).toBe(44);
  });

  it("rejects carriers without capacity and builders without active WORK", () => {
    expect(() => westEntranceServiceTicks(0, 40)).toThrow("Entrance supply requires positive capacity and build energy consumption");
    expect(() => westEntranceServiceTicks(650, 0)).toThrow("Entrance supply requires positive capacity and build energy consumption");
  });
});

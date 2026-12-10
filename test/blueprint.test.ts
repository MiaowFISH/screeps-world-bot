import { describe, expect, it, vi } from "vitest";

import { blueprintRoadKeys, compileBlueprint, getRoomBlueprint, ROOM_BLUEPRINTS } from "../src/blueprints";
import { nextBlueprintProject, resetBlueprintBuildCache, runBlueprintBuild } from "../src/room/blueprintBuild";
import type { RoomState } from "../src/room/roomState";
import { coordKey, typedCoordKey } from "../src/utils/coord";

describe("incremental room blueprints", () => {
  it("compiles E28S57 incrementally from RCL2 to RCL5 without exceeding controller limits", () => {
    const bp = getRoomBlueprint("E28S57")!;
    const countType = (rcl: number, type: BuildableStructureConstant) => compileBlueprint(bp, rcl).items.filter((i) => i.type === type).length;

    expect(countType(2, "extension")).toBe(5);
    expect(countType(3, "extension")).toBe(10);
    expect(countType(4, "extension")).toBe(20);
    expect(countType(5, "extension")).toBe(30);
    expect(countType(4, "storage")).toBe(1);
    expect(countType(5, "tower")).toBe(2);
    expect(countType(5, "rampart")).toBe(6);

    const rcl4 = compileBlueprint(bp, 4);
    expect(rcl4.retired.some((r) => r.type === "extension" && r.x === 28 && r.y === 29)).toBe(true);
    expect(rcl4.extensionKeys.has("28,29")).toBe(false);

    const rcl5 = compileBlueprint(bp, 5);
    expect(rcl5.retired.some((r) => r.type === "tower" && r.x === 25 && r.y === 22)).toBe(true);
    expect(rcl5.roadKeys.has("30,37")).toBe(false);
    expect(rcl5.roadKeys.has("18,24")).toBe(true);
  });

  it("compiles E27S57 incrementally from RCL1 to RCL4", () => {
    const bp = getRoomBlueprint("E27S57")!;
    const countType = (rcl: number, type: BuildableStructureConstant) => compileBlueprint(bp, rcl).items.filter((i) => i.type === type).length;

    expect(countType(1, "spawn")).toBe(1);
    expect(countType(1, "container")).toBe(3);
    expect(countType(2, "extension")).toBe(5);
    expect(countType(3, "extension")).toBe(10);
    expect(countType(3, "tower")).toBe(1);
    expect(countType(4, "extension")).toBe(20);
    expect(countType(4, "storage")).toBe(1);
  });

  it("holds afterRoad rampart until the road on the same tile is built", () => {
    const bp = getRoomBlueprint("E28S57")!;
    const compiled = compileBlueprint(bp, 5);
    const built = new Set(compiled.items.filter((i) => !(i.x === 18 && i.y === 24)).map((i) => typedCoordKey(i.type, i)));

    // 西门路未建时先选西门路，不放西门 Rampart。
    const first = nextBlueprintProject(bp, 5, built, new Set());
    expect(first).toMatchObject({ type: "road", x: 18, y: 24 });

    // 西门路建成后，下一步才放同格 Rampart。
    built.add("road:18,24");
    const second = nextBlueprintProject(bp, 5, built, new Set(["18,24"]));
    expect(second).toMatchObject({ type: "rampart", x: 18, y: 24 });
  });

  it("exposes planned road keys and keeps every room blueprint duplicate-free per type/tile", () => {
    for (const bp of Object.values(ROOM_BLUEPRINTS)) {
      const compiled = compileBlueprint(bp, 8);
      const seen = new Set<string>();
      for (const item of compiled.items) {
        const key = typedCoordKey(item.type, item);
        expect(seen.has(key)).toBe(false);
        seen.add(key);
        expect(item.x).toBeGreaterThanOrEqual(0);
        expect(item.x).toBeLessThanOrEqual(49);
        expect(item.y).toBeGreaterThanOrEqual(0);
        expect(item.y).toBeLessThanOrEqual(49);
      }
      expect(blueprintRoadKeys(bp.room).size).toBeGreaterThan(0);
      expect(compiled.roadKeys.has(coordKey(bp.mines["mine-east"].load))).toBe(true);
    }
    expect(blueprintRoadKeys("W99N99").size).toBe(0);
  });

  it("still places missing blueprint sites when manualLayout is set on room memory", () => {
    resetBlueprintBuildCache();
    vi.stubGlobal("CONTROLLER_STRUCTURES", {
      extension: { 2: 5 },
      tower: { 2: 0 },
    });
    vi.stubGlobal("LOOK_STRUCTURES", "structure");
    try {
      const bp = getRoomBlueprint("E28S57")!;
      const created: Array<{ x: number; y: number; type: BuildableStructureConstant }> = [];
      const state = {
        room: {
          name: "E28S57",
          controller: { my: true, level: 2 },
          memory: { manualLayout: true },
          lookForAt: () => [],
          createConstructionSite: (x: number, y: number, type: BuildableStructureConstant) => {
            created.push({ x, y, type });
            return OK;
          },
        },
        structures: [],
        containers: [],
        roads: [],
        constructionSites: [],
        hostiles: [],
      } as unknown as RoomState;

      runBlueprintBuild(state, bp);
      expect(created.length).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

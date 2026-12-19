import { describe, expect, it, vi } from "vitest";

import { blueprintRoadKeys, compileBlueprint, getRoomBlueprint, ROOM_BLUEPRINTS } from "../src/blueprints";
import { blocksBlueprintConstruction, nextBlueprintProject, resetBlueprintBuildCache, runBlueprintBuild } from "../src/room/blueprintBuild";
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

    const rcl6 = compileBlueprint(bp, 6);
    expect(countType(6, "extension")).toBe(40);
    expect(countType(6, "terminal")).toBe(1);
    expect(countType(6, "link")).toBe(2);
    expect(countType(6, "extractor")).toBe(1);
    expect(countType(6, "lab")).toBe(3);
    expect(countType(6, "container")).toBe(4);
    expect(rcl6.retired.some((r) => r.type === "container" && r.x === 31 && r.y === 32)).toBe(true);
    expect(rcl6.retired.some((r) => r.type === "container" && r.x === 30 && r.y === 31)).toBe(true);
    expect(rcl6.retired.some((r) => r.type === "extension" && r.x === 28 && r.y === 33)).toBe(true);
    expect(rcl6.retired.some((r) => r.type === "extension" && r.x === 29 && r.y === 32)).toBe(true);
    expect(rcl6.retired.some((r) => r.type === "constructedWall" && r.x === 37 && r.y === 37)).toBe(true);
    expect(rcl6.items.some((i) => i.type === "rampart" && i.x === 37 && i.y === 37)).toBe(true);
    expect(rcl6.items.some((i) => i.type === "container" && i.x === 3 && i.y === 42)).toBe(true);
    expect(rcl6.items.some((i) => i.type === "link" && i.x === 29 && i.y === 32)).toBe(true);
    expect(rcl6.items.some((i) => i.type === "link" && i.x === 24 && i.y === 14)).toBe(true);
  });

  it("destroys retired blockers and containers when RCL6 needs the tile or container quota", () => {
    const bp = getRoomBlueprint("E28S57")!;
    const destroyExt = vi.fn<() => ScreepsReturnCode>(() => OK);
    const retiredExt = { structureType: STRUCTURE_EXTENSION, pos: { x: 28, y: 33 }, my: true, destroy: destroyExt };
    const rcl6 = compileBlueprint(bp, 6);
    // 除 Terminal(28,33) 与其上旧 Extension 外，其余建筑均已就位。
    const built = rcl6.items
      .filter((i) => i.type !== STRUCTURE_ROAD && i.type !== STRUCTURE_CONTAINER && !(i.type === STRUCTURE_TERMINAL && i.x === 28 && i.y === 33))
      .map((i) => ({ structureType: i.type, pos: { x: i.x, y: i.y }, my: true, isActive: () => true }));
    built.push(retiredExt as unknown as (typeof built)[number]);
    const containers = rcl6.items.filter((i) => i.type === STRUCTURE_CONTAINER).map((i) => ({ structureType: STRUCTURE_CONTAINER, pos: { x: i.x, y: i.y } }));
    const roads = rcl6.items.filter((i) => i.type === STRUCTURE_ROAD).map((i) => ({ pos: { x: i.x, y: i.y } }));

    const room = {
      name: "E28S57",
      controller: { my: true, level: 6 },
      lookForAt: (_type: string, x: number, y: number) => built.filter((s) => s.pos.x === x && s.pos.y === y),
      createConstructionSite: vi.fn<() => ScreepsReturnCode>(() => OK),
    };
    const state = {
      room,
      structures: built,
      containers,
      roads,
      constructionSites: [],
      hostiles: [],
    } as unknown as RoomState;

    resetBlueprintBuildCache();
    vi.stubGlobal("CONTROLLER_STRUCTURES", { extension: { 6: 40 }, tower: { 6: 2 }, container: { 6: 5 } });
    vi.stubGlobal("LOOK_STRUCTURES", "structure");
    try {
      runBlueprintBuild(state, bp);
      expect(destroyExt).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("compiles E27S57 incrementally from RCL1 to RCL5", () => {
    const bp = getRoomBlueprint("E27S57")!;
    const countType = (rcl: number, type: BuildableStructureConstant) => compileBlueprint(bp, rcl).items.filter((i) => i.type === type).length;

    expect(countType(1, "spawn")).toBe(1);
    expect(countType(1, "container")).toBe(3);
    expect(countType(2, "extension")).toBe(5);
    expect(countType(3, "extension")).toBe(10);
    expect(countType(3, "tower")).toBe(1);
    expect(countType(4, "extension")).toBe(20);
    expect(countType(4, "storage")).toBe(1);
    expect(countType(5, "extension")).toBe(30);
    expect(countType(5, "tower")).toBe(2);
    expect(countType(5, "rampart")).toBe(3);

    const rcl5 = compileBlueprint(bp, 5);
    expect(rcl5.roadKeys.has("23,29")).toBe(true);
    expect(rcl5.roadKeys.has("24,30")).toBe(true);
    expect(rcl5.roadKeys.has("25,31")).toBe(true);
    expect(rcl5.items.filter((item) => item.type === "tower").map(coordKey)).toEqual(["23,27", "23,19"]);
    expect(rcl5.items.filter((item) => item.type === "rampart").map(coordKey)).toEqual(["23,19", "24,23", "23,27"]);
    expect(nextBlueprintProject(bp, 5, compileBlueprint(bp, 4).allowedTypedKeys)).toEqual({ type: "road", x: 23, y: 29 });
  });

  it("allows ramparts over owned spawns and towers while respecting blocked tiles", () => {
    expect(blocksBlueprintConstruction("rampart", "spawn", true)).toBe(false);
    expect(blocksBlueprintConstruction("rampart", "tower", true)).toBe(false);
    expect(blocksBlueprintConstruction("rampart", "extension", true)).toBe(false);
    expect(blocksBlueprintConstruction("rampart", "tower", false)).toBe(true);
    expect(blocksBlueprintConstruction("rampart", "constructedWall", false)).toBe(true);
    expect(blocksBlueprintConstruction("extension", "spawn", true)).toBe(true);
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

  it("rebuilds an expired planned rampart over its surviving tower", () => {
    const bp = getRoomBlueprint("E28S57")!;
    const target = { type: STRUCTURE_RAMPART, x: 25, y: 21 };
    const items = compileBlueprint(bp, 5).items;
    const built = items
      .filter((item) => item.type !== STRUCTURE_ROAD && item.type !== STRUCTURE_CONTAINER)
      .map((item) => ({
        structureType: item.type,
        pos: { x: item.x, y: item.y },
        my: true,
        isActive: () => true,
      }));
    const containers = items.filter((item) => item.type === STRUCTURE_CONTAINER).map((item) => ({ pos: { x: item.x, y: item.y } }) as StructureContainer);
    const roads = items.filter((item) => item.type === STRUCTURE_ROAD).map((item) => ({ pos: { x: item.x, y: item.y } }) as StructureRoad);
    const created: BuildableStructureConstant[] = [];
    const room = {
      name: "E28S57",
      controller: { my: true, level: 5 },
      lookForAt: (_type: string, x: number, y: number) => built.filter((structure) => structure.pos.x === x && structure.pos.y === y),
      createConstructionSite: (_x: number, _y: number, type: BuildableStructureConstant) => {
        created.push(type);
        return OK;
      },
    };
    const state = {
      room,
      structures: built,
      containers,
      roads,
      constructionSites: [],
      hostiles: [],
    } as unknown as RoomState;

    resetBlueprintBuildCache();
    vi.stubGlobal("CONTROLLER_STRUCTURES", { extension: { 5: 30 }, tower: { 5: 2 } });
    vi.stubGlobal("LOOK_STRUCTURES", "structure");
    try {
      runBlueprintBuild(state, bp);
      const rampartIndex = built.findIndex(
        (structure) => structure.structureType === target.type && structure.pos.x === target.x && structure.pos.y === target.y,
      );
      expect(rampartIndex).toBeGreaterThanOrEqual(0);

      built.splice(rampartIndex, 1);
      built.push({ structureType: STRUCTURE_WALL, pos: { x: 1, y: 1 }, my: true, isActive: () => true });
      state.structures = built as unknown as RoomState["structures"];
      runBlueprintBuild(state, bp);

      expect(created).toEqual([STRUCTURE_RAMPART]);
      expect(built.some((structure) => structure.structureType === STRUCTURE_TOWER && structure.pos.x === target.x && structure.pos.y === target.y)).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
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

  it("replaces retired E28S57 east wall at (37,37) with a passable rampart", () => {
    const bp = getRoomBlueprint("E28S57")!;
    const rcl6 = compileBlueprint(bp, 6);
    const destroyWall = vi.fn<() => ScreepsReturnCode>(() => OK);
    const eastWall = { structureType: STRUCTURE_WALL, pos: { x: 37, y: 37 }, destroy: destroyWall };
    const built = rcl6.items
      .filter((i) => i.type !== STRUCTURE_ROAD && i.type !== STRUCTURE_CONTAINER && !(i.type === STRUCTURE_RAMPART && i.x === 37 && i.y === 37))
      .map((i) => ({ structureType: i.type, pos: { x: i.x, y: i.y }, my: true, isActive: () => true }));
    const containers = rcl6.items.filter((i) => i.type === STRUCTURE_CONTAINER).map((i) => ({ structureType: STRUCTURE_CONTAINER, pos: { x: i.x, y: i.y } }));
    const roads = rcl6.items.filter((i) => i.type === STRUCTURE_ROAD).map((i) => ({ pos: { x: i.x, y: i.y } }));
    const allAtTile = [...built, eastWall];
    const created: Array<{ x: number; y: number; type: BuildableStructureConstant }> = [];

    const room = {
      name: "E28S57",
      controller: { my: true, level: 6 },
      lookForAt: (_type: string, x: number, y: number) => allAtTile.filter((s) => s.pos.x === x && s.pos.y === y),
      createConstructionSite: (x: number, y: number, type: BuildableStructureConstant) => {
        created.push({ x, y, type });
        return OK;
      },
    };
    const state = {
      room,
      structures: built,
      containers,
      roads,
      constructionSites: [],
      hostiles: [],
    } as unknown as RoomState;

    resetBlueprintBuildCache();
    vi.stubGlobal("CONTROLLER_STRUCTURES", { extension: { 6: 40 }, tower: { 6: 2 }, container: { 6: 5 } });
    vi.stubGlobal("LOOK_STRUCTURES", "structure");
    try {
      // 第一 tick 拆除退役的 (37,37) 墙体。
      runBlueprintBuild(state, bp);
      expect(destroyWall).toHaveBeenCalledTimes(1);
      expect(created).toEqual([]);

      // 墙体拆除后的下一 tick 在 (37,37) 放置 Rampart 工地。
      allAtTile.pop();
      runBlueprintBuild(state, bp);
      expect(created).toEqual([{ x: 37, y: 37, type: STRUCTURE_RAMPART }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

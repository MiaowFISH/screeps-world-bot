import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { compileBlueprint, getRoomBlueprint } from "../src/blueprints";
import { E28S55_CAT_ART_WALLS, E28S55_EXIT_WALLS, E28S55_MEOW_WALLS } from "../src/blueprints/E28S55/meta";
import { findForeignStructuresToClear, resetBlueprintBuildCache, runBlueprintBuild } from "../src/room/blueprintBuild";
import { DEFAULT_EXPANSION, getExpansionPlan, isExpansionComplete, pickExpansionAssignment, type ExpansionTargetSnapshot } from "../src/room/expansion";
import type { RoomState } from "../src/room/roomState";
import { CreepRole } from "../src/types";
import { getBodyCost, getClaimerBody, getCreepBody, getPioneerBody } from "../src/utils/body";
import { chebyshev, coordKey } from "../src/utils/coord";

function keysOf(list: ReadonlyArray<{ x: number; y: number }>): string[] {
  return [...new Set(list.map(coordKey))].sort();
}

function makeWall(x: number, y: number) {
  return { structureType: STRUCTURE_WALL, pos: { x, y }, destroy: vi.fn<() => ScreepsReturnCode>(() => OK) };
}

describe("E28S55 blueprint and expansion", () => {
  it("compiles E28S55 incrementally from RCL1 to RCL8 matching plans/maps/E28S55.json", () => {
    const bp = getRoomBlueprint("E28S55")!;
    expect(bp).toBeDefined();
    const countType = (rcl: number, type: BuildableStructureConstant) => compileBlueprint(bp, rcl).items.filter((i) => i.type === type).length;

    // 逐级核对官方配额上限。
    expect(countType(1, "spawn")).toBe(1);
    expect(countType(1, "container")).toBe(3);
    expect(countType(2, "extension")).toBe(5);
    expect(countType(2, "container")).toBe(4);
    expect(countType(2, "constructedWall")).toBe(16);
    expect(countType(3, "extension")).toBe(10);
    expect(countType(3, "tower")).toBe(1);
    expect(countType(4, "extension")).toBe(20);
    expect(countType(4, "storage")).toBe(1);
    expect(countType(4, "rampart")).toBe(10);
    expect(countType(5, "extension")).toBe(30);
    expect(countType(5, "tower")).toBe(2);
    expect(countType(5, "link")).toBe(2);
    expect(countType(5, "container")).toBe(3);
    expect(countType(5, "rampart")).toBe(18);
    expect(countType(6, "extension")).toBe(40);
    expect(countType(6, "terminal")).toBe(1);
    expect(countType(6, "extractor")).toBe(1);
    expect(countType(6, "lab")).toBe(3);
    expect(countType(6, "link")).toBe(3);
    expect(countType(6, "container")).toBe(3);
    expect(countType(6, "rampart")).toBe(26);
    expect(countType(7, "spawn")).toBe(2);
    expect(countType(7, "factory")).toBe(1);
    expect(countType(7, "tower")).toBe(3);
    expect(countType(7, "lab")).toBe(6);
    expect(countType(7, "link")).toBe(4);
    expect(countType(7, "extension")).toBe(50);
    expect(countType(7, "rampart")).toBe(36);
    expect(countType(8, "spawn")).toBe(3);
    expect(countType(8, "tower")).toBe(6);
    expect(countType(8, "lab")).toBe(10);
    expect(countType(8, "link")).toBe(6);
    expect(countType(8, "extension")).toBe(60);
    expect(countType(8, "observer")).toBe(1);
    expect(countType(8, "powerSpawn")).toBe(1);
    expect(countType(8, "nuker")).toBe(1);
    expect(countType(8, "rampart")).toBe(38);

    // 核对前两座输入 Lab 距全部 8 座输出 Lab 均 <= 2。
    const labs = bp.labs!;
    expect(labs.length).toBe(10);
    for (let i = 2; i < labs.length; i += 1) {
      expect(chebyshev(labs[i], labs[0])).toBeLessThanOrEqual(2);
      expect(chebyshev(labs[i], labs[1])).toBeLessThanOrEqual(2);
    }

    // 核对 RCL8 编译坐标与定稿 plans/maps/E28S55.json 严格一致。
    const mapJson = JSON.parse(readFileSync(path.resolve("plans/maps/E28S55.json"), "utf8")) as {
      buildings: Record<string, Array<{ x: number; y: number }>>;
    };
    const rcl8 = compileBlueprint(bp, 8);
    for (const type of [
      "spawn",
      "extension",
      "tower",
      "storage",
      "terminal",
      "factory",
      "lab",
      "link",
      "extractor",
      "observer",
      "powerSpawn",
      "nuker",
      "rampart",
      "road",
    ] as const) {
      const actual = keysOf(rcl8.items.filter((i) => i.type === type));
      const expected = keysOf(mapJson.buildings[type]);
      expect(actual, `mismatch for ${type}`).toEqual(expected);
    }
    expect(keysOf(bp.protectedWalls!)).toEqual(keysOf(mapJson.buildings.constructedWall));
  });

  it("clears legacy foreign structures and obstructing walls while protecting MEOW, cat art, and exit walls", () => {
    const bp = getRoomBlueprint("E28S55")!;
    const meowSample = makeWall(E28S55_MEOW_WALLS[0].x, E28S55_MEOW_WALLS[0].y);
    const catSample = makeWall(E28S55_CAT_ART_WALLS[0].x, E28S55_CAT_ART_WALLS[0].y);
    const exitSample = makeWall(E28S55_EXIT_WALLS[0].x, E28S55_EXIT_WALLS[0].y);
    const junkWall = makeWall(30, 28);
    const legacySpawn = { structureType: STRUCTURE_SPAWN, pos: { x: 33, y: 18 }, my: false, destroy: vi.fn<() => ScreepsReturnCode>(() => OK) };
    const legacyExt = { structureType: STRUCTURE_EXTENSION, pos: { x: 33, y: 16 }, my: false, destroy: vi.fn<() => ScreepsReturnCode>(() => OK) };
    const controller = { structureType: STRUCTURE_CONTROLLER, pos: { x: 43, y: 8 }, my: true, destroy: vi.fn<() => ScreepsReturnCode>(() => OK) };
    const mySpawn = { structureType: STRUCTURE_SPAWN, pos: { x: 34, y: 19 }, my: true, destroy: vi.fn<() => ScreepsReturnCode>(() => OK) };

    const allStructures = [meowSample, catSample, exitSample, junkWall, legacySpawn, legacyExt, controller, mySpawn] as unknown as AnyStructure[];
    const toClear = findForeignStructuresToClear(allStructures, bp);
    expect(toClear).toEqual([junkWall, legacySpawn, legacyExt]);

    // 未配置 protectedWalls 的母房（如 E28S57）不触发蓝图外旧墙清理。
    expect(findForeignStructuresToClear(allStructures, getRoomBlueprint("E28S57")!)).toEqual([]);

    // 集成进 runBlueprintBuild：首次 tick 一次性清掉全部 3 个阻挡遗迹，不误伤保护墙。
    const createConstructionSite = vi.fn<() => ScreepsReturnCode>(() => OK);
    const state = {
      room: { name: "E28S55", controller: { my: true, level: 1 }, lookForAt: () => [], createConstructionSite },
      structures: [mySpawn],
      allStructures,
      containers: [],
      roads: [],
      constructionSites: [],
      hostiles: [],
    } as unknown as RoomState;
    resetBlueprintBuildCache();
    runBlueprintBuild(state, bp);
    expect(junkWall.destroy).toHaveBeenCalledTimes(1);
    expect(legacySpawn.destroy).toHaveBeenCalledTimes(1);
    expect(legacyExt.destroy).toHaveBeenCalledTimes(1);
    expect(meowSample.destroy).not.toHaveBeenCalled();
    expect(catSample.destroy).not.toHaveBeenCalled();
    expect(exitSample.destroy).not.toHaveBeenCalled();
    expect(mySpawn.destroy).not.toHaveBeenCalled();
    expect(controller.destroy).not.toHaveBeenCalled();
  });

  it("builds valid Claimer and Pioneer bodies within energy budget", () => {
    expect(getClaimerBody(2300)).toEqual([CLAIM, MOVE, MOVE]);
    expect(getBodyCost(getClaimerBody(2300))).toBe(700);
    expect(getClaimerBody(650)).toEqual([CLAIM, MOVE]);
    expect(getClaimerBody(600)).toEqual([]);

    const pioneer = getPioneerBody(2300);
    expect(pioneer.filter((p) => p === WORK).length).toBe(5);
    expect(pioneer.filter((p) => p === CARRY).length).toBe(5);
    expect(pioneer.filter((p) => p === MOVE).length).toBe(10);
    expect(getBodyCost(pioneer)).toBe(1250);
    expect(getCreepBody(CreepRole.CLAIMER, 700)).toEqual([CLAIM, MOVE, MOVE]);
    expect(getCreepBody(CreepRole.PIONEER, 500)).toEqual([WORK, WORK, CARRY, CARRY, MOVE, MOVE, MOVE, MOVE]);
  });

  it("schedules Claimer before claim, 3 Pioneers until RCL2 bootstrap, then auto-stops", () => {
    const unowned: ExpansionTargetSnapshot = { owned: false, rcl: 0, hasSpawn: false, hasLocalMiners: false };
    // GCL 不足时不派 Claimer。
    expect(pickExpansionAssignment(DEFAULT_EXPANSION, unowned, 2, 2, [])).toBeUndefined();
    // GCL 3 时派 1 只 Claimer，已有在途/孵化中不重复派。
    expect(pickExpansionAssignment(DEFAULT_EXPANSION, unowned, 3, 2, [])).toEqual({ role: CreepRole.CLAIMER });
    expect(pickExpansionAssignment(DEFAULT_EXPANSION, unowned, 3, 2, [{ role: CreepRole.CLAIMER, targetRoom: "E28S55", spawning: true }])).toBeUndefined();

    // 占领后依次补齐 west -> east -> builder 三只 Pioneer。
    const rcl1: ExpansionTargetSnapshot = { owned: true, rcl: 1, hasSpawn: false, hasLocalMiners: false };
    expect(pickExpansionAssignment(DEFAULT_EXPANSION, rcl1, 3, 3, [])).toEqual({ role: CreepRole.PIONEER, pioneerSlot: "west" });
    expect(
      pickExpansionAssignment(DEFAULT_EXPANSION, rcl1, 3, 3, [{ role: CreepRole.PIONEER, targetRoom: "E28S55", pioneerSlot: "west", ticksToLive: 1000 }]),
    ).toEqual({ role: CreepRole.PIONEER, pioneerSlot: "east" });
    expect(
      pickExpansionAssignment(DEFAULT_EXPANSION, rcl1, 3, 3, [
        { role: CreepRole.PIONEER, targetRoom: "E28S55", pioneerSlot: "west", ticksToLive: 1000 },
        { role: CreepRole.PIONEER, targetRoom: "E28S55", pioneerSlot: "east", ticksToLive: 1000 },
      ]),
    ).toEqual({ role: CreepRole.PIONEER, pioneerSlot: "builder" });

    // 任意岗位 TTL 低于提前接班线时补新。
    expect(
      pickExpansionAssignment(DEFAULT_EXPANSION, rcl1, 3, 3, [
        { role: CreepRole.PIONEER, targetRoom: "E28S55", pioneerSlot: "west", ticksToLive: 100 },
        { role: CreepRole.PIONEER, targetRoom: "E28S55", pioneerSlot: "east", ticksToLive: 1000 },
        { role: CreepRole.PIONEER, targetRoom: "E28S55", pioneerSlot: "builder", ticksToLive: 1000 },
      ]),
    ).toEqual({ role: CreepRole.PIONEER, pioneerSlot: "west" });

    // 达成 RCL2 + 本地 Spawn + 本地矿工后自动收敛停止。
    const bootstrapped: ExpansionTargetSnapshot = { owned: true, rcl: 2, hasSpawn: true, hasLocalMiners: true };
    expect(isExpansionComplete(bootstrapped)).toBe(true);
    expect(pickExpansionAssignment(DEFAULT_EXPANSION, bootstrapped, 3, 3, [])).toBeUndefined();

    // Memory.config.expansion.enabled = false 一键暂停。
    const disabled = getExpansionPlan({ config: { expansion: { enabled: false } } } as Memory);
    expect(pickExpansionAssignment(disabled, unowned, 3, 2, [])).toBeUndefined();
  });
});

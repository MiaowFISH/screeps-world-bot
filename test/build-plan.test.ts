import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { ROOM_BLUEPRINTS, type RoomBlueprint } from "../src/room/blueprints";
import { planConstruction } from "../src/room/build";
import { diamondLattice } from "../src/room/layout";
import { RCL4_EXTENSIONS } from "../src/room/rcl4Layout";
import type { RoomState } from "../src/room/roomState";

type CreateSiteMock = Mock<(x: number, y: number, structureType: string) => number>;

interface FakeStructure {
  id: string;
  structureType: string;
  pos: { x: number; y: number };
  hits?: number;
}

interface FakeSite extends FakeStructure {
  my: boolean;
  remove: () => number;
}

interface FakeRoom {
  name: string;
  memory: RoomMemory;
  controller: { level: number; my: boolean; pos: { x: number; y: number } };
  find: (type: number, options?: { filter?: (structure: FakeStructure) => boolean }) => FakeStructure[];
  getTerrain: () => { get: (x: number, y: number) => number };
  createConstructionSite: CreateSiteMock;
}

const search = vi.fn<(from: unknown, to: unknown, options: unknown) => { path: Array<{ x: number; y: number }>; cost: number; incomplete: boolean }>();
let gameTime = 0;

function position(x: number, y: number): { x: number; y: number } {
  return { x, y };
}

function structure(structureType: string, x: number, y: number, id = `${structureType}-${x}-${y}`): FakeStructure {
  return { id, structureType, pos: position(x, y) };
}

function site(structureType: string, x: number, y: number, id = `site-${structureType}-${x}-${y}`): FakeSite {
  return { id, structureType, pos: position(x, y), my: true, remove: vi.fn<() => number>(() => OK) };
}

function makeRoom(name: string, structures: FakeStructure[], terrainGet: (x: number, y: number) => number = () => 0): FakeRoom {
  return {
    name,
    memory: {},
    controller: { level: 3, my: true, pos: position(20, 20) },
    find: (type, options) => {
      if (type !== FIND_STRUCTURES) return [];
      return options?.filter ? structures.filter(options.filter) : structures;
    },
    getTerrain: () => ({ get: terrainGet }),
    createConstructionSite: vi.fn<(x: number, y: number, structureType: string) => number>(() => OK),
  };
}

function makeState(room: FakeRoom, structures: FakeStructure[], sites: FakeSite[] = []): RoomState {
  return {
    room: room as unknown as Room,
    creeps: [],
    sources: [{ id: "source-a", pos: position(30, 30) } as unknown as Source],
    structures: structures as unknown as AnyOwnedStructure[],
    constructionSites: sites as unknown as ConstructionSite[],
    hostiles: [],
    spawns: [{ id: "spawn-a", pos: position(10, 10) } as unknown as StructureSpawn],
    towers: [],
    containers: [],
    droppedEnergy: [],
    tombstones: [],
    damagedStructures: [],
    spawningMemories: [],
  };
}

/** RCL3 目标：10 extension + 1 tower；全部建成。 */
function builtTargets(): FakeStructure[] {
  const structures: FakeStructure[] = [];
  for (let index = 0; index < 10; index += 1) structures.push(structure(STRUCTURE_EXTENSION, 11 + index, 10));
  structures.push(structure(STRUCTURE_TOWER, 11, 12));
  return structures;
}

/** 缺 1 个 extension 的 RCL3 输入：规划会完整跑一遍，但创建工地的 mock 可拒绝。 */
function partialTargets(): FakeStructure[] {
  return builtTargets().slice(1);
}

/** 预先把 spawn 周边菱形骨架（含 8 邻接访问环）全部铺成 road，用于验证“无产出时缓存签名”。 */
function pavedLattice(): FakeStructure[] {
  const cells = diamondLattice({ x: 10, y: 10 }, 7, 7, 3);
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx !== 0 || dy !== 0) cells.push({ x: 10 + dx, y: 10 + dy });
    }
  }
  return cells.map((cell) => structure(STRUCTURE_ROAD, cell.x, cell.y));
}

function blueprintData(): RoomBlueprint {
  const blueprint = ROOM_BLUEPRINTS.E28S57;
  if (!blueprint) throw new Error("missing E28S57 blueprint");
  return blueprint;
}

/** 蓝图内全部 extension + road + container 的已建成结构；id 前缀用于隔离各测试的签名缓存。 */
function blueprintStructures(idPrefix: string, extra: FakeStructure[] = [], rcl = 3): FakeStructure[] {
  const blueprint = blueprintData();
  return [
    ...blueprint.extensions.map((point, index) => structure(STRUCTURE_EXTENSION, point.x, point.y, `${idPrefix}-ext-${index}`)),
    ...blueprint.roads.map((point, index) => structure(STRUCTURE_ROAD, point.x, point.y, `${idPrefix}-road-${index}`)),
    ...(blueprint.containers ?? []).map((point, index) => structure(STRUCTURE_CONTAINER, point.x, point.y, `${idPrefix}-container-${index}`)),
    ...(rcl >= 3 ? (blueprint.rcl3Extensions ?? []) : []).map((point, index) =>
      structure(STRUCTURE_EXTENSION, point.x, point.y, `${idPrefix}-rcl3-ext-${index}`),
    ),
    ...(rcl >= 3 ? (blueprint.rcl3Roads ?? []) : []).map((point, index) => structure(STRUCTURE_ROAD, point.x, point.y, `${idPrefix}-rcl3-road-${index}`)),
    ...(rcl >= 3 ? (blueprint.rcl3Containers ?? []) : []).map((point, index) =>
      structure(STRUCTURE_CONTAINER, point.x, point.y, `${idPrefix}-rcl3-container-${index}`),
    ),
    ...extra,
  ];
}

/** 蓝图外的填充 road：只用于让每个测试的结构数量唯一，避免房间级签名缓存串场。 */
function fillerRoads(idPrefix: string, count: number): FakeStructure[] {
  const roads: FakeStructure[] = [];
  for (let index = 0; index < count; index += 1) {
    roads.push(structure(STRUCTURE_ROAD, 1 + index, 1, `${idPrefix}-filler-${index}`));
  }
  return roads;
}

/** 蓝图房：spawn/source 与蓝图一致，controller 仍用 makeRoom 默认的 (20,20)。 */
function blueprintState(room: FakeRoom, structures: FakeStructure[], sites: FakeSite[] = []): RoomState {
  const blueprint = blueprintData();
  const state = makeState(room, structures, sites);
  state.spawns = [{ id: "spawn-a", pos: position(blueprint.spawn.x, blueprint.spawn.y) } as unknown as StructureSpawn];
  state.sources = blueprint.sources.map((point, index) => ({ id: `source-${index}`, pos: position(point.x, point.y) }) as unknown as Source);
  state.containers = structures.filter(({ structureType }) => structureType === STRUCTURE_CONTAINER) as unknown as StructureContainer[];
  return state;
}

function createdTypes(room: FakeRoom): string[] {
  return room.createConstructionSite.mock.calls.map((call) => call[2]);
}

beforeEach(() => {
  gameTime += 1;
  Object.assign(globalThis, {
    FIND_STRUCTURES: 5,
    FIND_MINERALS: 6,
    STRUCTURE_STORAGE: "storage",
    STRUCTURE_ROAD: "road",
    STRUCTURE_CONTAINER: "container",
    TERRAIN_MASK_WALL: 1,
    TERRAIN_MASK_SWAMP: 2,
    OK: 0,
    ERR_RCL_NOT_ENOUGH: -14,
    ERR_INVALID_TARGET: -7,
    ERR_INVALID_ARGS: -10,
    Game: { time: gameTime },
    Memory: { config: {} },
    PathFinder: {
      CostMatrix: class {
        set(): void {
          // 测试不关心矩阵内容。
        }
      },
      search: search.mockReset().mockReturnValue({ path: [], cost: 0, incomplete: false }),
    },
  });
});

describe("planConstruction 输入未变时跳过重复规划", () => {
  it("同一输入下只在第一个 tick 跑 PathFinder", () => {
    const structures = [...partialTargets(), ...pavedLattice()];
    const room = makeRoom("W1N1", structures);
    room.createConstructionSite.mockReturnValue(ERR_INVALID_TARGET);
    const state = makeState(room, structures);

    planConstruction(state);
    expect(search).toHaveBeenCalledTimes(3);

    planConstruction(state);
    expect(search).toHaveBeenCalledTimes(3);
  });

  it("结构数量变化后重新规划", () => {
    const structures = [...partialTargets(), ...pavedLattice()];
    const room = makeRoom("W2N2", structures);
    room.createConstructionSite.mockReturnValue(ERR_INVALID_TARGET);
    const state = makeState(room, structures);

    planConstruction(state);
    expect(search).toHaveBeenCalledTimes(3);

    structures.push(structure(STRUCTURE_ROAD, 30, 30));
    planConstruction(state);
    expect(search).toHaveBeenCalledTimes(6);
  });

  it("结构数量不变但身份/位置变化后重新规划", () => {
    const structures = [...partialTargets(), ...pavedLattice()];
    const room = makeRoom("W4N4", structures);
    room.createConstructionSite.mockReturnValue(ERR_INVALID_TARGET);
    const state = makeState(room, structures);

    planConstruction(state);
    expect(search).toHaveBeenCalledTimes(3);

    structures[0] = structure(STRUCTURE_EXTENSION, 25, 25, "extension-moved");
    planConstruction(state);
    expect(search).toHaveBeenCalledTimes(6);
  });

  it("工地数量不变但身份/位置变化后重新规划", () => {
    const structures = [
      ...partialTargets()
        .filter((item) => item.structureType === STRUCTURE_EXTENSION)
        .slice(0, 9),
      ...pavedLattice(),
    ];
    const sites = [site(STRUCTURE_EXTENSION, 40, 40)];
    const room = makeRoom("W5N5", structures);
    room.createConstructionSite.mockReturnValue(ERR_INVALID_TARGET);
    const state = makeState(room, structures, sites);

    planConstruction(state);
    expect(search).toHaveBeenCalledTimes(3);

    sites[0] = site(STRUCTURE_EXTENSION, 41, 41, "site-moved");
    planConstruction(state);
    expect(search).toHaveBeenCalledTimes(6);
  });

  it("does not create road sites automatically", () => {
    const structures = builtTargets();
    const room = makeRoom("W8N8", structures);
    const state = makeState(room, structures);

    planConstruction(state);

    expect(room.createConstructionSite).not.toHaveBeenCalled();
    expect(search).not.toHaveBeenCalled();
  });

  it("skips everything when the room is manually laid out", () => {
    const structures = partialTargets();
    const room = makeRoom("W9N9", structures);
    room.memory.manualLayout = true;
    const state = makeState(room, structures);

    planConstruction(state);

    expect(search).not.toHaveBeenCalled();
    expect(room.createConstructionSite).not.toHaveBeenCalled();
  });

  it("does not plan dismantling or pave through a wall", () => {
    const structures = partialTargets();
    structures.push({ id: "wall-a", structureType: "constructedWall", pos: position(15, 15), hits: 1000 });
    const room = makeRoom("W9N9", structures);
    const state = makeState(room, structures);

    search.mockImplementation((from) => {
      const origin = from as { x: number; y: number };
      if (origin.x === 10 && origin.y === 10) return { path: [position(15, 15)], cost: 5, incomplete: false };
      return { path: [], cost: 0, incomplete: false };
    });

    planConstruction(state);

    expect(Memory.rooms?.W9N9).toBeUndefined();
    for (const call of room.createConstructionSite.mock.calls) {
      expect(call[2]).not.toBe("road");
    }
  });

  it("成功创建工地后下一 tick 继续规划，不缓存", () => {
    const room = makeRoom("W3N3", []);
    room.controller.level = 2;
    const state = makeState(room, []);

    planConstruction(state);
    expect(room.createConstructionSite).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledTimes(3);

    planConstruction(state);
    expect(room.createConstructionSite).toHaveBeenCalledTimes(2);
    expect(search).toHaveBeenCalledTimes(6);
  });
});

describe("planConstruction 工地可达性", () => {
  it("删掉四周无可站立邻格的 extension 工地", () => {
    const structures = builtTargets();
    const sites = [site(STRUCTURE_EXTENSION, 20, 20)];
    // 除工地自身外全部是墙：四周没有可站立的邻格，creep 永远无法靠近。
    const room = makeRoom("W6N6", structures, (x, y) => (x === 20 && y === 20 ? 0 : 1));
    const state = makeState(room, structures, sites);

    planConstruction(state);

    expect(sites[0].remove).toHaveBeenCalledTimes(1);
    expect(room.createConstructionSite).not.toHaveBeenCalled();
  });

  it("保留有可站立邻格的 extension 工地", () => {
    const structures = builtTargets();
    const sites = [site(STRUCTURE_EXTENSION, 20, 20)];
    const room = makeRoom("W7N7", structures);
    const state = makeState(room, structures, sites);

    planConstruction(state);

    expect(sites[0].remove).not.toHaveBeenCalled();
  });
});

describe("planConstruction tower 工地清理", () => {
  it("删掉落在禁止区（controller 8 邻域）的 tower 工地", () => {
    const structures = builtTargets()
      .filter((item) => item.structureType === STRUCTURE_EXTENSION)
      .slice(0, 9);
    const sites = [site(STRUCTURE_TOWER, 21, 20)];
    const room = makeRoom("W8N8", structures);
    const state = makeState(room, structures, sites);

    planConstruction(state);

    expect(sites[0].remove).toHaveBeenCalledTimes(1);
  });
});

describe("planConstruction 蓝图 road 掉落后补建", () => {
  it("已建成 road 从房间消失后签名变化并补建工地", () => {
    const blueprint = ROOM_BLUEPRINTS.E28S57;
    if (!blueprint) throw new Error("missing E28S57 blueprint");
    const extensions = blueprint.extensions.map((point, index) => structure(STRUCTURE_EXTENSION, point.x, point.y, `decay-ext-${index}`));
    const roads = blueprint.roads.map((point, index) => structure(STRUCTURE_ROAD, point.x, point.y, `decay-road-${index}`));
    const containers = (blueprint.containers ?? []).map((point, index) => structure(STRUCTURE_CONTAINER, point.x, point.y, `decay-container-${index}`));
    const room = makeRoom("E28S57", [...extensions, ...roads, ...containers]);
    // RCL2 无 tower/storage 目标，把断言限定在蓝图行为本身。
    room.controller.level = 2;
    const intact = makeState(room, [...extensions, ...roads, ...containers]);
    intact.roads = roads as unknown as StructureRoad[];

    planConstruction(intact);
    expect(room.createConstructionSite).not.toHaveBeenCalled();

    const lost = blueprint.roads[0];
    if (!lost) throw new Error("missing blueprint road");
    const remainingRoads = roads.filter((road) => road.pos.x !== lost.x || road.pos.y !== lost.y);
    const decayed = makeState(room, [...extensions, ...remainingRoads, ...containers]);
    decayed.roads = remainingRoads as unknown as StructureRoad[];

    planConstruction(decayed);

    expect(room.createConstructionSite).toHaveBeenCalledWith(lost.x, lost.y, STRUCTURE_ROAD);
  });
});

describe("planConstruction 蓝图模式输入未变时跳过重复扫描", () => {
  it("蓝图无动作时缓存签名，工地数量变化后重新扫描并清理", () => {
    const blueprint = ROOM_BLUEPRINTS.E28S57;
    if (!blueprint) throw new Error("missing E28S57 blueprint");
    // 蓝图内所有格子都已建成：nextBlueprintAction 返回 none，规划应缓存签名。
    const structures = [
      ...blueprint.extensions.map((point, index) => structure(STRUCTURE_EXTENSION, point.x, point.y, `bp-ext-${index}`)),
      ...blueprint.roads.map((point, index) => structure(STRUCTURE_ROAD, point.x, point.y, `bp-road-${index}`)),
      ...(blueprint.containers ?? []).map((point, index) => structure(STRUCTURE_CONTAINER, point.x, point.y, `bp-container-${index}`)),
    ];
    const sites: FakeSite[] = [];
    const room = makeRoom("E28S57", structures);
    // RCL2 没有 tower/storage 目标：本测试只验证蓝图签名缓存。
    room.controller.level = 2;
    const state = makeState(room, structures, sites);
    const findSpy = vi.spyOn(room, "find");

    planConstruction(state);
    const scansAfterFirst = findSpy.mock.calls.length;
    expect(scansAfterFirst).toBeGreaterThan(0);
    expect(room.createConstructionSite).not.toHaveBeenCalled();

    planConstruction(state);
    expect(findSpy.mock.calls.length).toBe(scansAfterFirst);

    // 出现蓝图外的己方工地：签名变化，必须重新扫描并清掉它。
    const stray = site(STRUCTURE_EXTENSION, 40, 40, "stray");
    sites.push(stray);
    planConstruction(state);

    expect(findSpy.mock.calls.length).toBeGreaterThan(scansAfterFirst);
    expect(stray.remove).toHaveBeenCalledTimes(1);
  });
});

describe("planConstruction 蓝图完成后的 tower/storage 维护", () => {
  it("蓝图 extension+road 全部建成后，RCL3 规划 tower 工地", () => {
    const structures = blueprintStructures("bp3");
    const room = makeRoom("E28S57", structures);
    room.controller.level = 3;
    const state = blueprintState(room, structures);

    planConstruction(state);

    expect(createdTypes(room)).toEqual([STRUCTURE_TOWER]);
  });

  it("RCL2 蓝图完成后不规划任何工地", () => {
    const structures = blueprintStructures("bp2", [], 2);
    const room = makeRoom("E28S57", structures);
    room.controller.level = 2;
    const state = blueprintState(room, structures);

    planConstruction(state);

    expect(room.createConstructionSite).not.toHaveBeenCalled();
  });

  it("RCL4 优先铺剩余 Extension，完成后按 RAW 规划 Storage", () => {
    const tower = structure(STRUCTURE_TOWER, 22, 25, "bp4-tower");
    const structures = blueprintStructures("bp4", [tower]);
    const room = makeRoom("E28S57", structures);
    room.controller.level = 4;
    const state = blueprintState(room, structures);

    planConstruction(state);

    expect(createdTypes(room)).toEqual([STRUCTURE_EXTENSION]);

    const rawExtensions = RCL4_EXTENSIONS.map(({ x, y }) => structure(STRUCTURE_EXTENSION, x, y));
    planConstruction(makeState(room, [...rawExtensions, tower]));
    expect(room.createConstructionSite).toHaveBeenLastCalledWith(29, 33, STRUCTURE_STORAGE);
  });

  it("RCL4 取消旧 Storage 工地，替换 Extension 时每次只腾一个名额", () => {
    const extensions = RCL4_EXTENSIONS.slice(0, 18).map(({ x, y }) => structure(STRUCTURE_EXTENSION, x, y));
    const firstRetired = { ...structure(STRUCTURE_EXTENSION, 28, 29), destroy: vi.fn<() => number>(() => OK) };
    const secondRetired = { ...structure(STRUCTURE_EXTENSION, 29, 30), destroy: vi.fn<() => number>(() => OK) };
    const structures = [...extensions, firstRetired, secondRetired];
    const room = makeRoom("E28S57", structures);
    room.controller.level = 4;
    const oldStorage = site(STRUCTURE_STORAGE, 25, 32);

    planConstruction(makeState(room, structures, [oldStorage]));
    expect(oldStorage.remove).toHaveBeenCalledOnce();
    expect(firstRetired.destroy).not.toHaveBeenCalled();

    planConstruction(makeState(room, structures));
    expect(firstRetired.destroy).toHaveBeenCalledOnce();
    expect(secondRetired.destroy).not.toHaveBeenCalled();

    planConstruction(makeState(room, [...extensions, secondRetired]));
    expect(room.createConstructionSite).toHaveBeenLastCalledWith(32, 33, STRUCTURE_EXTENSION);
    room.createConstructionSite.mockClear();
    planConstruction(makeState(room, [...extensions, secondRetired], [site(STRUCTURE_EXTENSION, 32, 33)]));
    expect(secondRetired.destroy).not.toHaveBeenCalled();
    expect(room.createConstructionSite).not.toHaveBeenCalled();
  });

  it("蓝图仍有工地待建时不规划 tower", () => {
    const blueprint = blueprintData();
    const unfinished = blueprint.roads.slice(2);
    const missing = blueprint.roads[0];
    const missingLater = blueprint.roads[1];
    // 缺 2 条蓝图 road：一条已有工地，另一条仍待建 → 本 tick 只能继续蓝图动作。
    const structures = [
      ...blueprint.extensions.map((point, index) => structure(STRUCTURE_EXTENSION, point.x, point.y, `bpbusy-ext-${index}`)),
      ...unfinished.map((point, index) => structure(STRUCTURE_ROAD, point.x, point.y, `bpbusy-road-${index}`)),
      ...fillerRoads("bpbusy", 4),
    ];
    const sites = [site(STRUCTURE_ROAD, missing.x, missing.y, "bpbusy-site")];
    const room = makeRoom("E28S57", structures);
    room.controller.level = 3;
    const state = blueprintState(room, structures, sites);

    planConstruction(state);

    expect(createdTypes(room)).toEqual([STRUCTURE_ROAD]);
    expect(room.createConstructionSite).toHaveBeenCalledWith(missingLater.x, missingLater.y, STRUCTURE_ROAD);
    expect(createdTypes(room)).not.toContain(STRUCTURE_TOWER);
  });

  it("蓝图外的 extension 工地仍由蓝图清理", () => {
    const structures = blueprintStructures("bpstray", fillerRoads("bpstray", 5));
    const stray = site(STRUCTURE_EXTENSION, 40, 40, "bpstray-stray");
    const room = makeRoom("E28S57", structures);
    room.controller.level = 3;
    const state = blueprintState(room, structures, [stray]);

    planConstruction(state);

    expect(stray.remove).toHaveBeenCalledTimes(1);
    expect(room.createConstructionSite).not.toHaveBeenCalled();
  });

  it("蓝图施工完成后下一 tick 由通用规划器补 tower", () => {
    const blueprint = blueprintData();
    const missingRoad = blueprint.roads[0];
    const structures = blueprintStructures("bptrans").filter(
      (item) => item.structureType !== STRUCTURE_ROAD || item.pos.x !== missingRoad.x || item.pos.y !== missingRoad.y,
    );
    const sites: FakeSite[] = [];
    const room = makeRoom("E28S57", structures);
    room.controller.level = 3;
    const state = blueprintState(room, structures, sites);

    planConstruction(state);
    expect(createdTypes(room)).toEqual([STRUCTURE_ROAD]);

    // 引擎下一 tick 才会出现工地：手工补进快照，蓝图此时应为 none。
    const created = room.createConstructionSite.mock.calls[0];
    if (!created) throw new Error("missing blueprint road site");
    sites.push(site(STRUCTURE_ROAD, created[0], created[1], "bptrans-site"));

    planConstruction(state);

    expect(createdTypes(room)).toEqual([STRUCTURE_ROAD, STRUCTURE_TOWER]);
  });

  it("蓝图 none 签名命中缓存时仍执行 tower 维护", () => {
    const tower = structure(STRUCTURE_TOWER, 22, 25, "bpcache-tower");
    const structures = blueprintStructures("bpcache", [tower, ...fillerRoads("bpcache", 4)]);
    const room = makeRoom("E28S57", structures);
    room.controller.level = 3;
    const state = blueprintState(room, structures);

    // 蓝图完成且已有 tower：缓存蓝图 “none”，通用规划器无待办。
    planConstruction(state);
    expect(room.createConstructionSite).not.toHaveBeenCalled();

    // 拆 tower、补一个非蓝图结构（数量不变）：蓝图签名命中缓存，但 tower 目标重新缺失。
    structures[structures.indexOf(tower)] = structure("constructedWall", 15, 15, "bpcache-wall");

    planConstruction(state);

    expect(createdTypes(room)).toEqual([STRUCTURE_TOWER]);
  });
});

describe("planConstruction 跨房增援路", () => {
  it("从 (26,30) 近端向远端逐格创建 road 工地", () => {
    const start = structure(STRUCTURE_ROAD, 26, 30, "expansion-start");
    const room = makeRoom("E28S57", [start]);
    room.memory.expansionRoad = true;
    const state = makeState(room, [start]);
    state.roads = [start] as unknown as StructureRoad[];

    planConstruction(state);
    expect(room.createConstructionSite).toHaveBeenCalledWith(25, 29, STRUCTURE_ROAD);

    const first = site(STRUCTURE_ROAD, 25, 29, "expansion-first");
    const next = makeState(room, [start], [first]);
    next.roads = [start] as unknown as StructureRoad[];
    planConstruction(next);
    expect(room.createConstructionSite).toHaveBeenLastCalledWith(24, 28, STRUCTURE_ROAD);
  });
});

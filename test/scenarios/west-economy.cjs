const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createRequire } = require("node:module");

const serverRequire = createRequire(`${process.cwd()}/package.json`);
process.env.DRIVER_MODULE = serverRequire.resolve("@screeps/driver");
const ivm = serverRequire("isolated-vm");
const vm = serverRequire("@screeps/driver/lib/runtime/user-vm");
const pathfinder = serverRequire("@screeps/driver/lib/path-finder");
const nativePathfinder = serverRequire("@screeps/driver/native/build/Release/native.node");
const bulk = serverRequire("@screeps/driver/lib/bulk");
const load = (file) => serverRequire(`@screeps/engine/dist/processor/intents/${file}`);
const movement = load("movement");
const creepIntents = load("creeps/intents");
const roomIntents = load("room/intents");
const spawnIntents = load("spawns/intents");
const ticks = Object.fromEntries(["creep", "spawn", "source", "road", "container", "controller"].map((type) => [type, load(`${type}s/tick`)]));

const [bundle, homeTerrainFile, westTerrainFile, snapshotFile] = process.argv.slice(2);
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const code = fs.readFileSync(bundle, "utf8");
const home = "E28S57";
const west = "E27S57";
const userId = "west-economy-scenario";
const tileKey = ({ x, y }) => `${x},${y}`;
const terrain = { [home]: read(homeTerrainFile).terrain, [west]: read(westTerrainFile).terrain };
const terrainBuffer = new SharedArrayBuffer(5000);
const roomOffsets = { [home]: 0, [west]: 2500 };
for (const [name, offset] of Object.entries(roomOffsets)) new Uint8Array(terrainBuffer, offset, 2500).set(Uint8Array.from(terrain[name], Number));
pathfinder.init(
  nativePathfinder,
  Object.entries(terrain).map(([room, tiles]) => ({ room, terrain: tiles })),
);

const BUILT_ROADS = [
  [48, 7],
  [47, 7],
  [46, 7],
  [45, 7],
  [44, 7],
  [43, 7],
  [42, 7],
  [41, 7],
  [40, 7],
  [39, 7],
  [38, 7],
  [37, 8],
  [36, 9],
  [35, 10],
  [34, 11],
  [33, 12],
  [32, 13],
  [31, 14],
  [30, 15],
  [29, 16],
  [28, 17],
  [27, 18],
  [26, 19],
  [8, 19],
  [9, 18],
  [10, 17],
  [11, 16],
  [12, 16],
  [13, 16],
  [14, 16],
  [15, 16],
  [16, 16],
  [17, 16],
  [18, 16],
  [19, 16],
  [20, 16],
  [21, 16],
  [22, 17],
  [23, 18],
  [24, 19],
  [38, 24],
  [37, 24],
  [36, 24],
  [35, 24],
  [34, 24],
  [33, 24],
  [32, 24],
  [31, 24],
  [30, 24],
  [29, 24],
  [28, 23],
  [27, 22],
  [26, 21],
  [25, 20],
  [27, 24],
  [26, 25],
  [25, 26],
  [24, 27],
  [23, 28],
  [22, 29],
  [21, 30],
  [20, 31],
  [19, 32],
  [18, 33],
  [17, 34],
  [16, 35],
  [15, 36],
];

const RING_SITES = [
  [23, 20],
  [22, 21],
  [21, 22],
  [23, 22],
  [25, 22],
  [23, 23],
  [25, 23],
  [21, 24],
  [23, 24],
  [25, 24],
  [22, 25],
  [23, 26],
];

const ALL_ROAD_KEYS = new Set([...BUILT_ROADS, ...RING_SITES].map(([x, y]) => `${x},${y}`));

function unit(name, x, y, body, energy = 0, ageTime = 1600) {
  return {
    type: "creep",
    name,
    x,
    y,
    user: userId,
    body: body.map((type) => ({ type, hits: 100 })),
    hits: 100 * body.length,
    hitsMax: 100 * body.length,
    fatigue: 0,
    ageTime,
    store: { energy },
    storeCapacity: body.filter((part) => part === "carry").length * 50,
  };
}

function fixture() {
  const world = { [home]: {}, [west]: {} };
  const memory = { creeps: {}, rooms: { [home]: { westExpansion: true, rcl4LayoutComplete: true }, [west]: { westLocalSupply: true } } };
  const add = (room, id, object) => (world[room][id] = { ...object, _id: id, room });

  for (const object of read(snapshotFile).objects) {
    if (object.type === "creep" || object.type === "constructionSite") continue;
    const item = add(home, object._id, object);
    if (item.user) item.user = userId;
    if (item.type === "spawn" || item.type === "extension") {
      item.store = { energy: item.type === "spawn" ? 300 : 50 };
      delete item.spawning;
    }
    if (item.type === "source") {
      item.energy = item.energyCapacity;
      delete item.nextRegenerationTime;
    }
    if (item.type === "controller") item.downgradeTime = 40000;
  }

  const homeMiner = ["work", "work", "work", "work", "work", "carry", "move"];
  const homeCarrier = [...Array.from({ length: 8 }, () => "carry"), ...Array.from({ length: 4 }, () => "move")];
  for (const [job, role, x, y, body, energy] of [
    ["mine-west", "Harvester", 30, 39, homeMiner, 0],
    ["mine-east", "Harvester", 35, 38, homeMiner, 0],
    ["mine-carrier", "Carrier", 31, 33, homeCarrier, 400],
    ["controller-carrier", "Carrier", 25, 15, homeCarrier, 0],
    ["upgrade-west", "Upgrader", 24, 13, homeMiner, 0],
    ["upgrade-east", "Upgrader", 25, 13, homeMiner, 0],
  ]) {
    add(home, job, unit(job, x, y, body, energy, 5000));
    memory.creeps[job] = { role, logisticsJob: job, room: home };
  }

  add(west, "west-controller", { type: "controller", x: 14, y: 37, level: 2, user: userId, progress: 0, downgradeTime: 10000 });
  add(west, "west-source", { type: "source", x: 8, y: 21, energy: 3000, energyCapacity: 3000 });
  add(west, "east-source", { type: "source", x: 40, y: 26, energy: 3000, energyCapacity: 3000 });
  add(west, "west-spawn", {
    type: "spawn",
    user: userId,
    name: "Spawn2",
    x: 24,
    y: 23,
    store: { energy: 300 },
    storeCapacityResource: { energy: 300 },
    hits: 5000,
    hitsMax: 5000,
  });
  for (const [index, [x, y]] of [
    [26, 22],
    [26, 24],
    [27, 23],
    [26, 23],
    [25, 25],
  ].entries()) {
    add(west, `west-ext-${index}`, {
      type: "extension",
      user: userId,
      x,
      y,
      store: { energy: 50 },
      storeCapacityResource: { energy: 50 },
      hits: 1000,
      hitsMax: 1000,
    });
  }
  add(west, "west-box", { type: "container", x: 7, y: 20, store: { energy: 1800 }, storeCapacity: 2000, hits: 250000, hitsMax: 250000 });
  add(west, "east-box", { type: "container", x: 39, y: 25, store: { energy: 1900 }, storeCapacity: 2000, hits: 250000, hitsMax: 250000 });
  add(west, "hub-box", { type: "container", x: 25, y: 19, store: { energy: 1800 }, storeCapacity: 2000, hits: 250000, hitsMax: 250000 });
  for (const [index, [x, y]] of BUILT_ROADS.entries()) {
    add(west, `west-road-${index}`, { type: "road", x, y, hits: 5000, hitsMax: 5000 });
  }
  add(west, "ctrl-box-site", {
    type: "constructionSite",
    structureType: "container",
    x: 17,
    y: 34,
    progress: 4676,
    progressTotal: 5000,
    user: userId,
  });
  for (const [index, [x, y]] of RING_SITES.entries()) {
    add(west, `ring-site-${index}`, {
      type: "constructionSite",
      structureType: "road",
      x,
      y,
      progress: 0,
      progressTotal: 1500,
      user: userId,
    });
  }

  // Mirror current live creeps including surplus legacy mine-carriers & a legacy keeper
  const minerBody = ["work", "work", "work", "work", "work", "carry", "move", "move", "move"];
  const oldC7 = [...Array.from({ length: 7 }, () => "carry"), ...Array.from({ length: 4 }, () => "move")];
  const oldC6 = [...Array.from({ length: 6 }, () => "carry"), ...Array.from({ length: 3 }, () => "move")];
  const hubBody = ["carry", "carry", "carry", "carry", "move", "move", "move", "move"];
  const legacyBuilder = ["work", "work", "work", "carry", "carry", "move", "move", "move"];
  const legacyUpgrader = ["work", "work", "work", "work", "carry", "move", "move"];
  const keeperBody = ["work", "carry", "carry", "move", "move"];

  add(west, "m-west", unit("m-west", 7, 20, minerBody, 10, 1400));
  memory.creeps["m-west"] = { room: west, role: "Harvester", westJob: "miner", logisticsMine: "mine-west" };
  add(west, "m-east", unit("m-east", 39, 25, minerBody, 10, 1400));
  memory.creeps["m-east"] = { room: west, role: "Harvester", westJob: "miner", logisticsMine: "mine-east" };
  add(west, "hub-c", unit("hub-c", 26, 20, hubBody, 0, 1400));
  memory.creeps["hub-c"] = { room: west, role: "Carrier", westJob: "hub-carrier" };
  add(west, "legacy-mc-1", unit("legacy-mc-1", 14, 16, oldC7, 350, 900));
  memory.creeps["legacy-mc-1"] = { room: west, role: "Carrier", westJob: "mine-carrier", logisticsMine: "mine-west" };
  add(west, "legacy-mc-2", unit("legacy-mc-2", 29, 24, oldC7, 300, 850));
  memory.creeps["legacy-mc-2"] = { room: west, role: "Carrier", westJob: "mine-carrier", logisticsMine: "mine-east" };
  add(west, "legacy-mc-3", unit("legacy-mc-3", 25, 18, oldC6, 200, 800));
  memory.creeps["legacy-mc-3"] = { room: west, role: "Carrier", westJob: "mine-carrier", logisticsMine: "mine-west" };
  add(west, "legacy-boot", unit("legacy-boot", 27, 24, legacyBuilder, 100, 700));
  memory.creeps["legacy-boot"] = { room: west, role: "Harvester", westJob: "bootstrap-harvester" };
  add(west, "legacy-builder", unit("legacy-builder", 19, 32, legacyBuilder, 100, 700));
  memory.creeps["legacy-builder"] = { room: west, role: "Builder" };
  add(west, "legacy-upgrader", unit("legacy-upgrader", 20, 31, legacyUpgrader, 0, 700));
  memory.creeps["legacy-upgrader"] = { room: west, role: "Upgrader" };
  add(west, "legacy-keeper", unit("legacy-keeper", 17, 36, keeperBody, 50, 500));
  memory.creeps["legacy-keeper"] = { room: west, role: "Keeper", westJob: "controller-keeper" };

  return { world, memory };
}

function processRoom(name, world, time, intents, users) {
  const roomObjects = world[name];
  const roomController = Object.values(roomObjects).find(({ type }) => type === "controller");
  for (const object of Object.values(roomObjects)) object.actionLog = {};
  const changes = bulk("rooms.objects");
  const inserted = new Set();
  const removed = new Set();
  const { insert, remove } = changes;
  changes.insert = (object) => {
    inserted.add(object);
    return insert(object);
  };
  changes.remove = (id) => {
    removed.add(id);
    return remove(id);
  };
  const scope = {
    roomObjects,
    roomController,
    roomTerrain: terrain[name],
    gameTime: time,
    bulk: changes,
    bulkUsers: bulk("users"),
    roomInfo: { _id: name },
    flags: [],
    eventLog: [],
    users,
    stats: { inc() {} },
  };
  const local = Object.fromEntries(Object.entries(intents.room ?? {}).map(([key, list]) => [key, list.filter(({ roomName }) => roomName === name)]));
  roomIntents(userId, local, scope);
  movement.init(roomObjects, terrain[name]);
  for (const [id, object] of Object.entries(roomObjects)) {
    if (removed.has(id) || object.user !== userId) continue;
    if (object.type === "creep") creepIntents(object, intents[id] ?? {}, scope);
    if (object.type === "spawn") spawnIntents(object, intents[id] ?? {}, scope);
  }
  movement.check();
  scope.energyAvailable = Object.values(roomObjects)
    .filter((object) => object.user === userId && ["extension", "spawn"].includes(object.type))
    .reduce((sum, object) => sum + (object.store.energy ?? 0), 0);
  for (const [id, object] of Object.entries(roomObjects)) {
    if (!removed.has(id) && !inserted.has(object)) ticks[object.type]?.(object, scope);
  }
  for (const [id, object] of Object.entries(roomObjects)) {
    if (removed.has(id) || inserted.has(object)) delete roomObjects[id];
  }
  for (const [index, object] of [...inserted].entries()) {
    const id = object._id ?? `${name}-${time}-${index}`;
    roomObjects[id] = { ...object, _id: id, room: name };
  }
  return Object.values(roomObjects).filter(({ interRoom }) => interRoom);
}

async function main() {
  const { world, memory } = fixture();
  const user = { _id: userId, username: userId, cpu: 100, gcl: 6000000, rooms: [home, west] };
  const users = { [userId]: user };
  let userMemory = { userId, data: JSON.stringify(memory) };
  await vm.create({ userId, staticTerrainData: { buffer: terrainBuffer, roomOffsets }, staticTerrainDataSize: 5000, codeTimestamp: 1 });
  const { start } = vm.get(userId);

  let ctrlBoxBuiltAt;
  let allRingBuiltAt;
  let bigCarrierName;
  const bigCarrierSources = new Set();
  let bigCarrierHubDeliveries = 0;
  let builderCarrierDeliveries = 0;
  let controllerCarrierDeliveries = 0;
  const fiveWorkBuilders = new Set();
  const fiveWorkUpgradersAtStands = new Set();
  let buildersSpawnedAfterRing = 0;
  let builderCarriersSpawnedAfterRing = 0;
  let keepersSpawned = 0;
  let localMinersSpawned = 0;
  const seenSpawns = new Set();

  for (let time = 100; time < 100 + 2000; time += 1) {
    const roomObjects = { ...world[home], ...world[west] };
    const userObjects = Object.fromEntries(Object.entries(roomObjects).filter(([, object]) => object.user === userId && object.type !== "constructionSite"));
    const tick = await start.apply(undefined, [
      new ivm.ExternalCopy({
        time,
        user,
        users,
        userObjects,
        roomObjects,
        userMemory,
        rooms: { [home]: { _id: home }, [west]: { _id: west } },
        userCode: { main: code },
        userCodeTimestamp: 1,
        roomStatusData: {},
        roomEventLog: {},
        accessibleRooms: JSON.stringify([home, west]),
        flags: [],
        consoleCommands: [],
        cpu: 100,
        cpuBucket: 10000,
        userPowerCreeps: {},
        transactions: { incoming: [], outgoing: [] },
        market: { orders: {}, history: {}, myOrders: [] },
      }).copyInto({ release: true }),
    ]);
    const result = await tick.apply(undefined, [], { result: { copy: true } });
    tick.release();
    assert.equal(result.type, "done", result.error);

    for (const actions of Object.values(result.intentsList)) {
      assert.equal(actions.suicide, undefined, `tick ${time}: creep suicide intent`);
      assert.equal(actions.recycleCreep, undefined, `tick ${time}: spawn recycle intent`);
    }

    const parsed = JSON.parse(result.memory.data);
    for (const [name, unitMem] of Object.entries(parsed.creeps)) {
      if (seenSpawns.has(name)) continue;
      seenSpawns.add(name);
      if (name.startsWith("Keeper_") || unitMem.westSupport === "controller-keeper" || (unitMem.westJob === "controller-keeper" && name !== "legacy-keeper")) {
        keepersSpawned += 1;
      }
      if (name.startsWith("Harvester_E27S57_") && unitMem.westJob === "miner") localMinersSpawned += 1;
      if (allRingBuiltAt !== undefined && time > allRingBuiltAt) {
        if (unitMem.westSupport === "west-builder" || (unitMem.room === west && unitMem.role === "Builder")) buildersSpawnedAfterRing += 1;
        if (unitMem.room === west && unitMem.westJob === "builder-carrier") builderCarriersSpawnedAfterRing += 1;
      }
    }

    const westObjects = Object.values(world[west]);
    const ctrlBox = westObjects.find((object) => object.type === "container" && object.x === 17 && object.y === 34);
    if (ctrlBox && ctrlBoxBuiltAt === undefined) ctrlBoxBuiltAt = time;
    const builtRoadKeys = new Set(westObjects.filter((object) => object.type === "road").map(tileKey));
    if (allRingBuiltAt === undefined && RING_SITES.every(([x, y]) => builtRoadKeys.has(`${x},${y}`))) {
      allRingBuiltAt = time;
    }

    for (const object of westObjects) {
      if (object.type !== "creep") continue;
      const mem = parsed.creeps[object.name];
      if (!mem) continue;
      const actions = result.intentsList[object._id] ?? {};
      const workParts = object.body.filter((p) => p.type === "work").length;
      const carryParts = object.body.filter((p) => p.type === "carry").length;

      if (object.name === "legacy-keeper") {
        assert.equal(actions.harvest, undefined, `tick ${time}: retired keeper harvested`);
        assert.equal(actions.upgradeController, undefined, `tick ${time}: retired keeper upgraded`);
      }

      if (mem.westJob === "mine-carrier" && carryParts === 14) {
        bigCarrierName ??= object.name;
        if (actions.withdraw) {
          if (actions.withdraw.id === "west-box") bigCarrierSources.add("mine-west");
          if (actions.withdraw.id === "east-box") bigCarrierSources.add("mine-east");
        }
        if (actions.transfer) {
          assert.equal(actions.transfer.id, "hub-box", `tick ${time}: mine-carrier diverted energy to ${actions.transfer.id}`);
          bigCarrierHubDeliveries += 1;
        }
      }

      if (mem.room === west && mem.role === "Builder" && workParts === 5) fiveWorkBuilders.add(object.name);
      if (mem.westJob === "builder-carrier" && actions.transfer && actions.transfer.id !== "hub-box") builderCarrierDeliveries += 1;
      if (mem.westJob === "controller-carrier" && ctrlBox && actions.transfer?.id === ctrlBox._id) controllerCarrierDeliveries += 1;
      if (
        mem.room === west &&
        mem.role === "Upgrader" &&
        workParts === 5 &&
        actions.upgradeController &&
        ((object.x === 16 && object.y === 34) || (object.x === 17 && object.y === 35))
      ) {
        fiveWorkUpgradersAtStands.add(`${object.x},${object.y}`);
      }
    }

    userMemory = result.memory;
    const crossing = Object.keys(world).flatMap((name) => processRoom(name, world, time, result.intentsList, users));
    for (const unitObj of crossing) {
      const { interRoom } = unitObj;
      delete world[unitObj.room][unitObj._id];
      delete unitObj.interRoom;
      Object.assign(unitObj, interRoom);
      world[unitObj.room][unitObj._id] = unitObj;
    }

    if (allRingBuiltAt !== undefined && time >= allRingBuiltAt + 150 && fiveWorkUpgradersAtStands.size === 2 && bigCarrierSources.size === 2) {
      // Verify all builders & builder-carriers retired off-road after ring completion
      const lingeringOnRoad = Object.values(world[west]).filter((obj) => {
        if (obj.type !== "creep") return false;
        const mem = parsed.creeps[obj.name];
        if (!mem) return false;
        const isBuildCrew = mem.role === "Builder" || mem.westJob === "builder-carrier";
        return isBuildCrew && (obj.store.energy ?? 0) === 0 && ALL_ROAD_KEYS.has(tileKey(obj));
      });
      if (lingeringOnRoad.length === 0) break;
    }
  }

  vm.clear(userId);
  const ctrl = world[west]["west-controller"];
  const summary = {
    ctrlBoxBuiltAt,
    allRingBuiltAt,
    bigCarrierName,
    bigCarrierSources: [...bigCarrierSources],
    bigCarrierHubDeliveries,
    fiveWorkBuilders: [...fiveWorkBuilders],
    builderCarrierDeliveries,
    controllerCarrierDeliveries,
    fiveWorkUpgradersAtStands: [...fiveWorkUpgradersAtStands],
    controllerLevel: ctrl.level,
    controllerProgress: ctrl.progress,
    keepersSpawned,
    localMinersSpawned,
    buildersSpawnedAfterRing,
    builderCarriersSpawnedAfterRing,
  };
  console.log(JSON.stringify(summary, null, 2));

  assert.equal(keepersSpawned, 0, "no new keeper should spawn");
  assert.equal(localMinersSpawned, 0, "west room should never spawn local miners");
  assert(ctrlBoxBuiltAt !== undefined, "controller box (17,34) should finish");
  assert(allRingBuiltAt !== undefined, "all 12 central ring roads should finish");
  assert(ctrlBoxBuiltAt < allRingBuiltAt, "(17,34) container should finish before ring roads");
  assert(bigCarrierName, "14C7M single mine-carrier should be dispatched");
  assert.equal(bigCarrierSources.size, 2, "single mine-carrier should collect from both mines");
  assert(bigCarrierHubDeliveries > 0, "mine-carrier should deliver to hub");
  assert(fiveWorkBuilders.size >= 1 && fiveWorkBuilders.size <= 2, "1-2 fixed 5W builders should work");
  assert(builderCarrierDeliveries > 0, "builder-carrier should supply builders");
  assert(controllerCarrierDeliveries > 0, "controller-carrier should supply (17,34)");
  assert.equal(fiveWorkUpgradersAtStands.size, 2, "both (16,34) and (17,35) stands should have 5W upgraders");
  assert.equal(buildersSpawnedAfterRing, 0, "no builder spawned after build completion");
  assert.equal(builderCarriersSpawnedAfterRing, 0, "no builder-carrier spawned after build completion");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

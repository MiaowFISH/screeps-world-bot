const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const checkEntranceSupply = require("./west-entrance-supply.cjs");
const checkWestRoads = require("./west-roads.cjs");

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

const [bundle, homeTerrainFile, westTerrainFile, blueprintFile, snapshotFile, scenario, roadWorkFile] = process.argv.slice(2);
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const roadData = roadWorkFile && read(roadWorkFile);
const code = fs.readFileSync(bundle, "utf8");
const home = "E28S57";
const west = "E27S57";
const userId = "west-expansion-scenario";
const foreignId = "former-owner";
const blueprint = read(blueprintFile).buildings;
const tileKey = ({ x, y }) => `${x},${y}`;
const terrain = { [home]: read(homeTerrainFile).terrain, [west]: read(westTerrainFile).terrain };
const entranceRoads = [
  { x: 48, y: 7 },
  { x: 47, y: 7 },
  { x: 46, y: 7 },
  { x: 45, y: 7 },
  { x: 44, y: 7 },
  { x: 43, y: 7 },
  { x: 42, y: 7 },
  { x: 41, y: 7 },
  { x: 40, y: 7 },
  { x: 39, y: 7 },
  { x: 38, y: 7 },
  { x: 37, y: 8 },
  { x: 36, y: 9 },
  { x: 35, y: 10 },
  { x: 34, y: 11 },
  { x: 33, y: 12 },
  { x: 32, y: 13 },
  { x: 31, y: 14 },
  { x: 30, y: 15 },
  { x: 29, y: 16 },
  { x: 28, y: 17 },
  { x: 27, y: 18 },
  { x: 26, y: 19 },
];
const entranceKeys = new Set(entranceRoads.map(tileKey));
const entranceEnergy = entranceRoads.reduce((sum, tile) => sum + (Number(terrain[west][50 * tile.y + tile.x]) & 2 ? 1500 : 300), 0);
const terrainBuffer = new SharedArrayBuffer(5000);
const roomOffsets = { [home]: 0, [west]: 2500 };
for (const [name, offset] of Object.entries(roomOffsets)) new Uint8Array(terrainBuffer, offset, 2500).set(Uint8Array.from(terrain[name], Number));
pathfinder.init(
  nativePathfinder,
  Object.entries(terrain).map(([room, tiles]) => ({ room, terrain: tiles })),
);

function unit(name, x, y, body, energy = 0) {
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
    ageTime: 1700,
    store: { energy },
    storeCapacity: body.filter((part) => part === "carry").length * 50,
  };
}

function fixture(owned) {
  const world = { [home]: {}, [west]: {} };
  const memory = { creeps: {}, rooms: { [home]: { westExpansion: true, rcl4LayoutComplete: true } } };
  const add = (room, id, object) => (world[room][id] = { ...object, _id: id, room });
  const residents = read(snapshotFile).objects;
  for (const object of residents) {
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
    if (item.type === "controller") item.downgradeTime = 30000;
  }
  function homeWorker(job, role, x, y, body, energy) {
    add(home, job, unit(job, x, y, body, energy));
    memory.creeps[job] = { role, logisticsJob: job, room: home };
  }
  const miner = ["work", "work", "work", "work", "work", "carry", "move"];
  const carrier = [...Array.from({ length: 8 }, () => "carry"), ...Array.from({ length: 4 }, () => "move")];
  homeWorker("mine-west", "Harvester", 30, 39, miner);
  homeWorker("mine-east", "Harvester", 35, 38, miner);
  homeWorker("mine-carrier", "Carrier", 31, 33, carrier, 400);
  homeWorker("controller-carrier", "Carrier", 25, 15, carrier);
  homeWorker("upgrade-west", "Upgrader", 24, 13, miner);
  homeWorker("upgrade-east", "Upgrader", 25, 13, miner);

  add(west, "west-controller", { type: "controller", x: 14, y: 37, level: owned ? 1 : 0, user: owned ? userId : null, progress: 0, downgradeTime: 20000 });
  const capacity = owned ? 3000 : 1500;
  for (const [label, x, y] of [
    ["west-mine", 8, 21],
    ["east-mine", 40, 26],
  ]) {
    add(west, label, { type: "source", x, y, energy: capacity, energyCapacity: capacity });
  }
  add(west, "legacy-spawn", {
    type: "spawn",
    user: foreignId,
    name: "OldSpawn",
    x: 24,
    y: 23,
    store: { energy: 300 },
    storeCapacityResource: { energy: 300 },
    hits: 5000,
    hitsMax: 5000,
  });
  if (owned) {
    for (const [index, box] of blueprint.container.slice(0, 3).entries()) {
      add(west, `box-${index}`, { ...box, type: "container", store: { energy: 1800 }, storeCapacity: 2000, hits: 250000, hitsMax: 250000 });
    }
    for (const [index, road] of blueprint.road.entries()) add(west, `road-${index}`, { ...road, type: "road", hits: 5000, hitsMax: 5000 });
    for (const [name, x, y, role, body, energy] of [
      ["alpha", 22, 22, "builder", ["work", "work", "work", "carry", "carry", "move", "move", "move"], 0],
      ["beta", 24, 22, "builder", ["work", "work", "work", "carry", "carry", "move", "move", "move"], 0],
      ["supply", 23, 21, "carrier", [...Array.from({ length: 8 }, () => "carry"), ...Array.from({ length: 8 }, () => "move")], 400],
    ]) {
      add(west, name, unit(name, x, y, body, energy));
      memory.creeps[name] = { room: home, role: role === "builder" ? "Builder" : "Carrier", westSupport: role };
    }
  }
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

async function run(owned, maxTicks, inspect, prepare, beforeTick) {
  const { world, memory } = fixture(owned);
  prepare?.(world, memory);
  const user = { _id: userId, username: userId, cpu: 100, gcl: 6000000, rooms: owned ? [home, west] : [home] };
  const users = { [userId]: user, [foreignId]: { _id: foreignId, username: foreignId } };
  let userMemory = { userId, data: JSON.stringify(memory) };
  await vm.create({ userId, staticTerrainData: { buffer: terrainBuffer, roomOffsets }, staticTerrainDataSize: 5000, codeTimestamp: 1 });
  const { start } = vm.get(userId);
  for (let time = 100; time < 100 + maxTicks; time += 1) {
    if (beforeTick) {
      const memory = JSON.parse(userMemory.data);
      beforeTick(memory, time);
      userMemory.data = JSON.stringify(memory);
    }
    const westVisible = Object.values(world[west]).some(({ user: owner }) => owner === userId);
    const roomObjects = { ...world[home], ...(westVisible ? world[west] : {}) };
    const userObjects = Object.fromEntries(Object.entries(roomObjects).filter(([, object]) => object.user === userId && object.type !== "constructionSite"));
    const rooms = Object.fromEntries((westVisible ? [home, west] : [home]).map((name) => [name, { _id: name }]));
    const tick = await start.apply(undefined, [
      new ivm.ExternalCopy({
        time,
        user,
        users,
        userObjects,
        roomObjects,
        userMemory,
        rooms,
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
    userMemory = result.memory;
    const crossing = Object.keys(world).flatMap((name) => processRoom(name, world, time, result.intentsList, users));
    for (const unit of crossing) {
      const { interRoom } = unit;
      assert(world[interRoom.room], `unexpected destination ${interRoom.room}`);
      delete world[unit.room][unit._id];
      delete unit.interRoom;
      Object.assign(unit, interRoom);
      world[unit.room][unit._id] = unit;
    }
    if (inspect(time, world, JSON.parse(userMemory.data), result.intentsList)) break;
  }
  vm.clear(userId);
}

async function checkOpening() {
  const dispatched = new Map();
  const progress = new Map();
  const harvestPositions = new Map();
  const previousPositions = new Map();
  const previousCargo = new Map();
  const startedWork = new Set();
  const stationary = new Set();
  const swamps = new Set();
  let claim;
  let last;
  await run(false, 1400, (time, world, memory, intents) => {
    for (const [name, creep] of Object.entries(memory.creeps)) {
      if (creep.westSupport?.startsWith("entrance-")) continue;
      if (creep.westSupport && !dispatched.has(name)) dispatched.set(name, { role: creep.westSupport, mine: creep.logisticsMine, time });
    }
    if (world[west]["west-controller"].user === userId) claim ??= time;
    for (const object of Object.values(world[west])) {
      const { name, x, y, type } = object;
      if (type === "constructionSite" && object.progress > 0) progress.set(tileKey(object), object.progress);
      const worker = name && memory.creeps[name];
      if (type !== "creep" || worker?.westSupport !== "worker") continue;

      const parts = object.body.map(({ type }) => type);
      assert.equal(parts.filter((part) => part === "work").length, 5);
      assert.equal(parts.filter((part) => part === "carry").length, 2);
      const moveParts = parts.filter((part) => part === "move").length;
      assert.equal(moveParts, 13);
      const position = tileKey(object);
      const actions = intents[object._id] ?? {};
      if (actions.harvest) {
        assert.equal(actions.harvest.id, worker.logisticsMine === "mine-west" ? "west-mine" : "east-mine");
        assert.equal(actions.build, undefined);
        harvestPositions.set(name, position);
      }
      if (actions.build && !startedWork.has(name)) {
        assert.equal(previousCargo.get(name), 100, "First build should use a full load");
        startedWork.add(name);
      }
      if (actions.build && harvestPositions.get(name) === position) stationary.add(worker.logisticsMine);
      const swamp = (Number(terrain[west][50 * y + x]) & 2) !== 0;
      if (swamp && previousPositions.has(name) && previousPositions.get(name) !== position && !object.store.energy) {
        const detail = `${name} at ${position} tick=${time} fatigue=${object.fatigue} body=${parts.join(",")}`;
        assert(object.fatigue <= 2 * moveParts, `${detail}: empty swamp step should need at most one rest tick`);
        swamps.add(worker.logisticsMine);
      }
      previousPositions.set(name, position);
      previousCargo.set(name, object.store.energy ?? 0);
    }
    last = {
      time,
      home: memory.stats?.rooms?.[home],
      units: Object.entries(memory.creeps).map(([name, unit]) => [name, unit.westSupport, unit.logisticsMine]),
    };
    return !!claim && progress.has("7,20") && progress.has("39,25") && stationary.size === 2 && swamps.size === 2;
  });
  const order = [...dispatched.values()];
  assert.deepEqual(
    order.map(({ role, mine }) => [role, mine]),
    [
      ["scout", undefined],
      ["claimer", undefined],
      ["worker", "mine-west"],
      ["worker", "mine-east"],
    ],
    JSON.stringify({ order, claim, last }),
  );
  assert(
    claim && progress.has("7,20") && progress.has("39,25") && stationary.size === 2 && swamps.size === 2,
    JSON.stringify({ order, last, progress: [...progress], stationary: [...stationary], swamps: [...swamps] }),
  );
  console.log(
    `Claim=${claim}, both Workers started their builds full, same-tile harvest/build and empty swamp movement verified, mine box progress=${JSON.stringify([...progress])}`,
  );
}

async function checkMineRoads() {
  await checkWestRoads({ run, unit, findCreep, home, west, terrain, works: roadData?.supportWorks });
}

async function checkHandoff() {
  assert(roadData?.mineCorridors, "Pass the exported west road data to the handoff scenario");
  const corridors = roadData.mineCorridors;
  const workers = [
    { name: "alpha", mine: "mine-west", box: "7,20" },
    { name: "beta", mine: "mine-east", box: "39,25" },
  ];
  const routeBuiltAt = {};
  const legacyMissingAt = {};
  const legacyMinedAfterRoute = new Set();
  const minerAt = {};
  const carrierAt = {};
  const minerBodies = new Set();
  const carrierBodies = new Set();
  const createdRoutes = new Set();
  const sitesById = new Map();
  let routesReadyAt;
  let hubSiteAt;
  let hubBuiltAt;
  let spawnSiteAt;
  let spawnBuiltAt;
  let supportClearedAt;
  let supportStartedAt;
  let last;

  await run(
    true,
    16000,
    (time, world, memory, intents) => {
      const objects = Object.values(world[west]);
      for (const site of objects.filter(({ type }) => type === "constructionSite")) sitesById.set(site._id, site);
      if (memory.rooms[west]?.westEntrance) supportStartedAt ??= time;
      const namesById = new Map();
      for (const room of [home, west]) {
        for (const object of Object.values(world[room])) {
          if (object.type === "creep") namesById.set(object._id, object.name);
        }
      }

      const built = new Set(objects.filter(({ type }) => type === "road").map(tileKey));
      for (const { mine } of workers) {
        if (corridors[mine].every((tile) => built.has(tileKey(tile)))) routeBuiltAt[mine] ??= time;
      }
      if (workers.every(({ mine }) => routeBuiltAt[mine] !== undefined)) routesReadyAt ??= Math.max(...Object.values(routeBuiltAt));

      for (const site of objects.filter(({ type }) => type === "constructionSite")) {
        if (site.structureType === "container" && tileKey(site) === "25,19") hubSiteAt ??= time;
        if (site.structureType === "spawn" && tileKey(site) === "24,23" && site.user === userId) spawnSiteAt ??= time;
      }
      if (objects.some((object) => object.type === "container" && tileKey(object) === "25,19")) hubBuiltAt ??= time;
      if (objects.some((object) => object.type === "spawn" && object.user === userId && tileKey(object) === "24,23")) spawnBuiltAt ??= time;
      if (spawnBuiltAt !== undefined && memory.rooms[west] && !memory.rooms[west].westEntrance) supportClearedAt ??= time;

      for (const { name, mine, box } of workers) {
        const creep = findCreep(world, name);
        const unitMemory = memory.creeps[name];
        if (!creep || !unitMemory) {
          legacyMissingAt[mine] ??= time;
          continue;
        }
        const actions = intents[creep._id] ?? {};
        if (actions.build) {
          const site = sitesById.get(actions.build.id);
          assert(site, `tick ${time}: ${name} built unknown site ${actions.build.id}`);
          const key = tileKey(site);
          const routeIndex = corridors[mine].findIndex((tile) => tileKey(tile) === key);
          const ownsBox = site.structureType === "container" && key === box;
          assert(ownsBox || routeIndex >= 0, `tick ${time}: ${name} left ${mine} to build ${key}`);
          if (routeIndex >= 0) {
            createdRoutes.add(`${mine}:${key}`);
            assert(
              corridors[mine].slice(0, routeIndex).every((tile) => built.has(tileKey(tile))),
              `tick ${time}: ${mine} built ${key} before its mine-side predecessor`,
            );
          }
        }
        if (routesReadyAt !== undefined && time >= routesReadyAt && (actions.harvest || actions.transfer)) legacyMinedAfterRoute.add(mine);
      }

      for (const [name, unit] of Object.entries(memory.creeps)) {
        if ((unit.westSupport === "miner" || unit.westJob === "miner") && unit.logisticsMine) {
          minerAt[unit.logisticsMine] ??= time;
          const creep = findCreep(world, name);
          if (creep) {
            const parts = creep.body.map(({ type }) => type);
            if (parts.filter((part) => part === "work").length === 5) {
              assert.equal(parts.filter((part) => part === "carry").length, 1, `${name} carry parts`);
              assert.equal(parts.filter((part) => part === "move").length, 3, `${name} move parts`);
              assert.equal(unit.role, "Harvester", `${name} role`);
              minerBodies.add(unit.logisticsMine);
            }
          }
        }
        if ((unit.westSupport === "mine-carrier" || unit.westJob === "mine-carrier") && unit.logisticsMine) {
          carrierAt[unit.logisticsMine] ??= time;
          const creep = findCreep(world, name);
          if (creep && !creep.body.some(({ type }) => type === "work")) carrierBodies.add(unit.logisticsMine);
        }
      }

      last = {
        time,
        routeBuiltAt,
        legacyMissingAt,
        minerAt,
        carrierAt,
        hubSiteAt,
        hubBuiltAt,
        spawnSiteAt,
        spawnBuiltAt,
        supportStartedAt,
        supportClearedAt,
        minerBodies: [...minerBodies],
        carrierBodies: [...carrierBodies],
      };
      if (time % 500 === 0) console.log(`[handoff] ${JSON.stringify(last)}`);
      return (
        workers.every(({ mine }) => routeBuiltAt[mine] && legacyMissingAt[mine] && minerAt[mine] && minerBodies.has(mine)) &&
        workers.every(({ mine }) => carrierAt[mine] !== undefined && carrierBodies.has(mine)) &&
        hubBuiltAt !== undefined &&
        spawnBuiltAt !== undefined &&
        supportClearedAt !== undefined
      );
    },
    (world, memory) => {
      for (const [id, object] of Object.entries(world[west])) {
        if (object.type === "road" || object.type === "container") delete world[west][id];
      }
      for (const { name, mine, box } of workers) {
        const creep = findCreep(world, name);
        const [x, y] = box.split(",").map(Number);
        creep.x = x;
        creep.y = y;
        creep.store.energy = 0;
        creep.ageTime = 12000;
        memory.creeps[name] = {
          room: home,
          role: "Worker",
          westSupport: "worker",
          logisticsMine: mine,
          building: false,
        };
      }
    },
  );

  for (const { mine } of workers) {
    assert(routeBuiltAt[mine] !== undefined, JSON.stringify({ mine, last }));
    assert(legacyMinedAfterRoute.has(mine), `${mine} Worker stopped mining after traffic connected: ${JSON.stringify(last)}`);
    assert(legacyMissingAt[mine] !== undefined, `${mine} Worker did not expire naturally: ${JSON.stringify(last)}`);
    assert(minerAt[mine] >= legacyMissingAt[mine], `${mine} Harvester dispatched before Worker expired: ${JSON.stringify(last)}`);
    assert(carrierAt[mine] !== undefined, `${mine} has no independent Carrier: ${JSON.stringify(last)}`);
  }
  assert(hubSiteAt >= routesReadyAt, JSON.stringify(last));
  assert(spawnSiteAt >= hubBuiltAt, JSON.stringify(last));
  assert(supportClearedAt >= spawnBuiltAt, JSON.stringify(last));
  assert.equal(minerBodies.size, workers.length, JSON.stringify(last));
  assert.equal(carrierBodies.size, workers.length, JSON.stringify(last));
  console.log(`Mine corridors and natural handoff verified: ${JSON.stringify(last)}`);
}

async function checkMineBoxes() {
  const boxes = new Map([
    ["mine-west", "7,20"],
    ["mine-east", "39,25"],
  ]);
  const harvested = new Set();
  const deposited = new Set();
  let last;
  await run(
    true,
    160,
    (time, world, memory, intents) => {
      const boxEnergy = {};
      for (const [mine, key] of boxes) {
        const box = Object.values(world[west]).find((object) => object.type === "container" && tileKey(object) === key);
        boxEnergy[mine] = box?.store?.energy ?? 0;
      }
      for (const [name, unit] of Object.entries(memory.creeps)) {
        if (unit.westSupport !== "worker" || !unit.logisticsMine) continue;
        const creep = findCreep(world, name);
        if (!creep) continue;
        const actions = intents[creep._id] ?? {};
        if (actions.harvest?.id === (unit.logisticsMine === "mine-west" ? "west-mine" : "east-mine")) harvested.add(unit.logisticsMine);
        const box = Object.values(world[west]).find((object) => object.type === "container" && tileKey(object) === boxes.get(unit.logisticsMine));
        if (box && actions.transfer?.id === box._id) deposited.add(unit.logisticsMine);
      }
      last = { time, boxEnergy, harvested: [...harvested], deposited: [...deposited] };
      return harvested.size === boxes.size && deposited.size === boxes.size;
    },
    (world, memory) => {
      for (const key of boxes.values()) {
        const box = Object.values(world[west]).find((object) => object.type === "container" && tileKey(object) === key);
        box.store.energy = 0;
      }
      for (const [name, mine, key] of [
        ["alpha", "mine-west", "7,20"],
        ["beta", "mine-east", "39,25"],
      ]) {
        const creep = findCreep(world, name);
        const [x, y] = key.split(",").map(Number);
        creep.x = x;
        creep.y = y;
        creep.store.energy = creep.storeCapacity;
        memory.creeps[name].logisticsMine = mine;
        memory.creeps[name].building = true;
      }
    },
  );
  assert.equal(harvested.size, boxes.size, JSON.stringify(last));
  assert.equal(deposited.size, boxes.size, JSON.stringify(last));
  console.log(`Both mine boxes received a full load and resumed harvesting: ${JSON.stringify(last)}`);
}

function keeperReport(memory) {
  return Object.entries(memory.creeps)
    .filter(([, unit]) => unit.westSupport === "controller-keeper" || unit.westJob === "controller-keeper")
    .map(([name, unit]) => ({ name, role: unit.role, westSupport: unit.westSupport, westJob: unit.westJob }));
}

function prepareMotherKeeper(world) {
  world[west]["west-controller"].downgradeTime = 100 + 10_000;
}

function prepareLocalKeeper(world, memory) {
  delete world[west]["legacy-spawn"];
  const spawn = {
    _id: "west-spawn",
    type: "spawn",
    x: 24,
    y: 23,
    user: userId,
    room: west,
    name: "WestSpawn",
    store: { energy: 300 },
    storeCapacityResource: { energy: 300 },
    hits: 5000,
    hitsMax: 5000,
  };
  world[west][spawn._id] = spawn;
  const bootstrap = unit("west-bootstrap", 25, 19, ["work", "carry", "move"], 0);
  bootstrap._id = "west-bootstrap";
  bootstrap.room = west;
  world[west][bootstrap._id] = bootstrap;
  memory.creeps["west-bootstrap"] = { room: west, role: "Harvester", westJob: "bootstrap-harvester" };
  world[west]["west-controller"].downgradeTime = 100 + 10_000;
}

function prepareUpgraderKeeper(world, memory) {
  prepareLocalKeeper(world, memory);
  const upgrader = unit("west-upgrader", 22, 30, ["work", "carry", "move"], 50);
  upgrader._id = "west-upgrader";
  upgrader.room = west;
  world[west][upgrader._id] = upgrader;
  memory.creeps["west-upgrader"] = { room: west, role: "Upgrader" };
}

async function checkKeeperMother() {
  let keeperName;
  let keeperId;
  let harvestAt;
  let upgradeAt;
  let healthyAt;
  let last;
  await run(
    true,
    1800,
    (time, world, memory, intents) => {
      const report = keeperReport(memory);
      const keeper = report.find(({ westSupport }) => westSupport === "controller-keeper");
      if (keeper) {
        keeperName ??= keeper.name;
        const creep = findCreep(world, keeper.name);
        if (creep) {
          keeperId ??= creep._id;
          const actions = intents[creep._id] ?? {};
          if (actions.harvest?.id === "east-mine") harvestAt ??= time;
          if (actions.upgradeController?.id === "west-controller") upgradeAt ??= time;
        }
      }
      const controller = world[west]["west-controller"];
      const remaining = controller.downgradeTime - time;
      if (remaining > 10_000) healthyAt ??= time;
      last = { time, report, harvestAt, upgradeAt, healthyAt, level: controller.level, remaining };
      return Boolean(keeperName && harvestAt !== undefined && upgradeAt !== undefined && healthyAt !== undefined);
    },
    prepareMotherKeeper,
  );
  assert(keeperName && keeperId, JSON.stringify({ keeperName, keeperId, last }));
  assert(harvestAt !== undefined && upgradeAt !== undefined && healthyAt !== undefined, JSON.stringify({ last }));
  assert(upgradeAt > harvestAt, JSON.stringify({ last }));
  assert.equal(last.level, 1, JSON.stringify({ last }));
  console.log(`Mother keeper ${keeperName} harvested at ${harvestAt}, upgraded at ${upgradeAt}, healthy at ${healthyAt}; level=${last.level}`);
}

async function checkKeeperLocal() {
  let keeperName;
  let harvestAt;
  let upgradeAt;
  let healthyAt;
  let last;
  await run(
    true,
    1800,
    (time, world, memory, intents) => {
      const report = keeperReport(memory);
      const keeper = report.find(({ westJob }) => westJob === "controller-keeper");
      if (keeper) {
        keeperName ??= keeper.name;
        const creep = findCreep(world, keeper.name);
        if (creep) {
          const actions = intents[creep._id] ?? {};
          if (actions.harvest?.id === "east-mine") harvestAt ??= time;
          if (actions.upgradeController?.id === "west-controller") upgradeAt ??= time;
        }
      }
      const controller = world[west]["west-controller"];
      const remaining = controller.downgradeTime - time;
      if (remaining > 10_000) healthyAt ??= time;
      last = { time, report, harvestAt, upgradeAt, healthyAt, level: controller.level, remaining };
      return Boolean(keeperName && harvestAt !== undefined && upgradeAt !== undefined && healthyAt !== undefined);
    },
    prepareLocalKeeper,
  );
  assert(keeperName, JSON.stringify({ keeperName, last }));
  assert(
    last.report.every(({ westSupport }) => westSupport !== "controller-keeper"),
    JSON.stringify({ last }),
  );
  assert(harvestAt !== undefined && upgradeAt !== undefined && healthyAt !== undefined, JSON.stringify({ last }));
  assert(upgradeAt > harvestAt, JSON.stringify({ last }));
  assert.equal(last.level, 1, JSON.stringify({ last }));
  console.log(`Local keeper ${keeperName} harvested at ${harvestAt}, upgraded at ${upgradeAt}, healthy at ${healthyAt}; level=${last.level}`);
}

async function checkKeeperUpgraderHandoff() {
  let last;
  await run(
    true,
    400,
    (time, world, memory) => {
      const controller = world[west]["west-controller"];
      const report = keeperReport(memory);
      const upgrader = Object.values(memory.creeps).some((unit) => unit.room === west && unit.role === "Upgrader");
      last = { time, report, upgrader, level: controller.level, remaining: controller.downgradeTime - time };
      return Boolean(report.length);
    },
    prepareUpgraderKeeper,
  );
  assert.equal(last.report.length, 0, JSON.stringify({ last }));
  assert(last.upgrader, JSON.stringify({ last }));
  assert(last.level >= 1, JSON.stringify({ last }));
  console.log(`Upgrader online: no keeper dispatched through ${last.time} ticks; level=${last.level}`);
}

function prepareEntrance(world) {
  for (const [id, object] of Object.entries(world[west])) {
    if (object.type === "road" || object.type === "container") delete world[west][id];
  }
  for (const road of blueprint.road.filter((tile) => !entranceKeys.has(tileKey(tile)))) {
    const id = `completed-local-road-${tileKey(road)}`;
    world[west][id] = { ...road, _id: id, room: west, type: "road", hits: 5000, hitsMax: 5000 };
  }
  for (const [index, [x, y]] of [
    [7, 20],
    [39, 25],
  ].entries()) {
    const id = `box-site-${index}`;
    world[west][id] = {
      _id: id,
      type: "constructionSite",
      structureType: "container",
      x,
      y,
      progress: 0,
      progressTotal: 5000,
      user: userId,
      room: west,
    };
  }
}

function findCreep(world, name) {
  for (const room of [home, west]) {
    const creep = Object.values(world[room]).find((object) => object.type === "creep" && object.name === name);
    if (creep) return creep;
  }
}

function expectedBody(creep, role) {
  const count = (type) => creep.body.filter((part) => part.type === type).length;
  if (role === "builder") {
    assert.equal(count("work"), 8);
    assert.equal(count("carry"), 2);
    assert.equal(count("move"), 8);
  } else {
    assert.equal(count("carry"), 13);
    assert.equal(count("move"), 13);
  }
}

async function checkEntrance() {
  const created = [];
  const createdKeys = new Set();
  const carrierNames = new Set();
  const builderNames = new Set();
  const withdrawNames = new Set();
  const transferNames = new Set();
  const localBuildNames = new Set();
  const checkedBodies = new Set();
  const roleStartedAt = new Map();
  let builderName;
  let builderId;
  let firstBuilderName;
  let startedAt;
  let completedAt;
  let clearedAt;
  let expiredAt;
  let firstDeliveryAt;
  let firstBuilderMissingAt;
  let transferRequests = 0;
  let builderBuilds = 0;
  let localBuilds = 0;
  let maxCarriers = 0;
  let last;

  await run(
    true,
    3600,
    (time, world, memory, intents) => {
      const westMemory = memory.rooms[west] ?? {};
      if (westMemory.westEntrance) startedAt ??= time;

      for (const site of Object.values(world[west])) {
        if (site.type !== "constructionSite" || site.structureType !== "road") continue;
        const key = tileKey(site);
        if (!entranceKeys.has(key) || createdKeys.has(key)) continue;
        createdKeys.add(key);
        created.push({ key, time, total: site.progressTotal, user: site.user });
      }

      let currentCarriers = 0;
      for (const [name, unit] of Object.entries(memory.creeps)) {
        if (unit.westSupport === "entrance-builder") {
          if (!roleStartedAt.has(name)) {
            roleStartedAt.set(name, time);
            console.log(`[entrance] ${time} builder memory ${name}`);
          }
          builderNames.add(name);
          firstBuilderName ??= name;
          builderName ??= name;
        } else if (unit.westSupport === "entrance-carrier") {
          const carrier = findCreep(world, name);
          if (westMemory.westEntrance && carrier?.room === west) {
            assert(
              entranceKeys.has(tileKey(carrier)) || (carrier.x === 49 && carrier.y === 7),
              `tick ${time}: ${name} left entrance lane at ${tileKey(carrier)}`,
            );
          }
          if (!roleStartedAt.has(name)) {
            roleStartedAt.set(name, time);
            console.log(`[entrance] ${time} carrier memory ${name}`);
          }
          carrierNames.add(name);
          currentCarriers += 1;
        }
      }
      maxCarriers = Math.max(maxCarriers, currentCarriers);
      if (firstBuilderName && !memory.creeps[firstBuilderName] && firstBuilderMissingAt === undefined) {
        firstBuilderMissingAt = time;
        console.log(`[entrance] ${time} first builder memory gone ${firstBuilderName}`);
      }

      for (const name of [...builderNames, ...carrierNames]) {
        if (checkedBodies.has(name)) continue;
        const creep = findCreep(world, name);
        if (!creep) continue;
        console.log(`[entrance] ${time} ${builderNames.has(name) ? "builder" : "carrier"} born ${name}`);
        expectedBody(creep, builderNames.has(name) ? "builder" : "carrier");
        checkedBodies.add(name);
      }

      const builder = builderName && findCreep(world, builderName);
      if (builder) builderId ??= builder._id;

      const storageId = Object.values(world[home]).find((object) => object.type === "storage")?._id;
      const namesById = new Map();
      for (const room of [home, west]) {
        for (const object of Object.values(world[room])) {
          if (object.type === "creep") namesById.set(object._id, object.name);
        }
      }
      for (const [id, actions] of Object.entries(intents)) {
        const name = namesById.get(id);
        const unit = name && memory.creeps[name];
        if (!unit?.westSupport) continue;
        if (storageId && actions.withdraw?.id === storageId) withdrawNames.add(name);
        if (builderId && actions.transfer?.id === builderId) {
          transferNames.add(name);
          transferRequests += actions.transfer.amount ?? 0;
        }
        if (!actions.build?.id) continue;
        const site = Object.values(world[west]).find((object) => object._id === actions.build.id);
        if (!site || !entranceKeys.has(tileKey(site))) continue;
        if (unit.westSupport === "entrance-builder") builderBuilds += 1;
        else {
          localBuilds += 1;
          localBuildNames.add(name);
        }
      }
      if (transferRequests > 0 && firstDeliveryAt === undefined) {
        firstDeliveryAt = time;
        console.log(`[entrance] ${time} first carrier transfer request, total=${transferRequests}`);
      }

      const built = new Set(
        Object.values(world[west])
          .filter((object) => object.type === "road")
          .map(tileKey),
      );
      const builtKeys = [...entranceKeys].filter((key) => built.has(key));
      if (builtKeys.length === entranceKeys.size) completedAt ??= time;
      if (startedAt && completedAt && !westMemory.westEntrance) clearedAt ??= time;
      const stillActive = Object.values(memory.creeps).some((unit) => unit.westSupport === "entrance-builder" || unit.westSupport === "entrance-carrier");
      if (completedAt && !stillActive) expiredAt ??= time;

      last = {
        time,
        built: builtKeys.length,
        sites: created.length,
        carriers: currentCarriers,
        transferRequests,
        startedAt,
        completedAt,
        clearedAt,
        expiredAt,
        westEntrance: westMemory.westEntrance,
        supply: memory.rooms[home]?.westEntranceSupply,
      };
      if (time % 100 === 0) {
        const builder = builderName && findCreep(world, builderName);
        const westVisible = Object.values(world[west]).some((object) => object.type === "creep" && object.user === userId);
        console.log(
          `[entrance] ${time} built=${last.built} ${builtKeys.slice(-3).join("|")} sites=${created.length} site0=${created[0]?.key ?? "-"} user=${created[0]?.user ?? "-"} carriers=${currentCarriers} transferRequests=${transferRequests} builderBuilds=${builderBuilds} localBuilds=${localBuilds} local=${[...localBuildNames].join(",")} builder=${builder?.name ?? "-"}@${builder ? tileKey(builder) : "-"} energy=${builder?.store?.energy ?? "-"} westVisible=${westVisible} flag=${westMemory.westEntrance ?? "-"}`,
        );
      }
      return Boolean(expiredAt);
    },
    prepareEntrance,
  );

  assert.equal(created.length, entranceRoads.length, JSON.stringify({ created, last }));
  assert.deepEqual(
    created.map(({ key }) => key),
    entranceRoads.map(tileKey),
    JSON.stringify({ created, last }),
  );
  assert.equal(
    created.reduce((sum, entry) => sum + (entry.total ?? 0), 0),
    entranceEnergy,
    JSON.stringify({ created, entranceEnergy, last }),
  );
  assert.equal(builderNames.size, 1, JSON.stringify({ builderNames: [...builderNames], last }));
  assert(carrierNames.size <= 8, JSON.stringify({ carrierNames: [...carrierNames], last }));
  assert.equal(carrierNames.size, 8, JSON.stringify({ carrierNames: [...carrierNames], last }));
  assert(maxCarriers <= 8, JSON.stringify({ maxCarriers, last }));
  assert(builderBuilds > 0, JSON.stringify({ builderBuilds, last }));
  assert.equal(localBuilds, 0, JSON.stringify({ localBuilds, last }));
  assert(withdrawNames.size > 0, JSON.stringify({ withdrawNames: [...withdrawNames], last }));
  assert(transferNames.size > 0, JSON.stringify({ transferNames: [...transferNames], last }));
  assert(startedAt && completedAt && clearedAt && expiredAt, JSON.stringify(last));
  assert.equal(last.supply, undefined, JSON.stringify(last));
  console.log(
    `Entrance builder + ${carrierNames.size} staged carriers completed ${created.length} roads (${entranceEnergy} energy): started=${startedAt}, firstTransfer=${firstDeliveryAt}, completed=${completedAt}, cleared=${clearedAt}, builderExpired=${firstBuilderMissingAt}, expired=${expiredAt}, transferRequests=${transferRequests}, maxCarriers=${maxCarriers}`,
  );
}

(async () => {
  if (!scenario || scenario === "opening") await checkOpening();
  if (!scenario || scenario === "mine-roads") await checkMineRoads();
  if (!scenario || scenario === "handoff") await checkHandoff();
  if (!scenario || scenario === "mine-boxes") await checkMineBoxes();
  if (scenario === "entrance") await checkEntrance();
  if (scenario === "entrance-supply") await checkEntranceSupply({ run, prepareEntrance, unit, findCreep, home, west, terrain });
  if (["roads", "roads-dispatch", "roads-cancel"].includes(scenario)) {
    await checkWestRoads({
      run,
      unit,
      findCreep,
      home,
      west,
      terrain,
      works: roadData?.supportWorks,
      reuse: scenario !== "roads-dispatch",
      cancel: scenario === "roads-cancel",
    });
  }
  if (scenario === "keeper") {
    await checkKeeperMother();
    await checkKeeperLocal();
    await checkKeeperUpgraderHandoff();
  }
})();

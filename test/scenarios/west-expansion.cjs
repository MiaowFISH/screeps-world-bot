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

const [bundle, homeTerrainFile, westTerrainFile, blueprintFile, snapshotFile, scenario] = process.argv.slice(2);
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const code = fs.readFileSync(bundle, "utf8");
const home = "E28S57";
const west = "E27S57";
const userId = "west-expansion-scenario";
const foreignId = "former-owner";
const blueprint = read(blueprintFile).buildings;
const tileKey = ({ x, y }) => `${x},${y}`;
const terrain = { [home]: read(homeTerrainFile).terrain, [west]: read(westTerrainFile).terrain };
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

async function run(owned, maxTicks, inspect, prepare) {
  const { world, memory } = fixture(owned);
  prepare?.(world);
  const user = { _id: userId, username: userId, cpu: 100, gcl: 6000000, rooms: owned ? [home, west] : [home] };
  const users = { [userId]: user, [foreignId]: { _id: foreignId, username: foreignId } };
  let userMemory = { userId, data: JSON.stringify(memory) };
  await vm.create({ userId, staticTerrainData: { buffer: terrainBuffer, roomOffsets }, staticTerrainDataSize: 5000, codeTimestamp: 1 });
  const { start } = vm.get(userId);
  for (let time = 100; time < 100 + maxTicks; time += 1) {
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
  const paths = new Map([
    ["mine-west", ["8,19", "9,18"]],
    ["mine-east", ["38,24", "37,24"]],
  ]);
  const roadKeys = new Set([...paths.values()].flat());
  const worked = new Set();
  let built = new Set();
  let parallel = false;
  await run(
    true,
    700,
    (_time, world, memory, intents) => {
      const objects = Object.values(world[west]);
      const sites = objects.filter(({ type, structureType }) => type === "constructionSite" && structureType === "road");
      built = new Set(objects.filter(({ type }) => type === "road").map(tileKey));
      for (const [first, second] of paths.values()) {
        const active = sites.map(tileKey).filter((key) => key === first || key === second);
        assert(active.length <= 1, "A corridor should only have one active road site");
        if (active.includes(second)) assert(built.has(first), "The next tile should open after the previous tile is built");
      }
      parallel ||= sites.filter((site) => roadKeys.has(tileKey(site))).length === 2;
      for (const id of ["alpha", "beta"]) {
        const target = world[west][intents[id]?.build?.id];
        if (!target || !roadKeys.has(tileKey(target))) continue;
        assert(paths.get(memory.creeps[id].logisticsMine).includes(tileKey(target)), "Worker should build its assigned corridor");
        worked.add(tileKey(target));
      }
      return [...roadKeys].every((key) => built.has(key));
    },
    (world) => {
      for (const [id, object] of Object.entries(world[west])) {
        if (object.type === "road" && roadKeys.has(tileKey(object))) delete world[west][id];
      }
    },
  );
  assert(parallel && [...roadKeys].every((key) => built.has(key) && worked.has(key)), JSON.stringify({ parallel, worked: [...worked] }));
  console.log(`Both mine corridors advanced one tile at a time: ${[...worked].join(" ")}`);
}

async function checkHandoff() {
  let carrierReturned = false;
  let spawnBuilt;
  let localSupply;
  let adopted;
  let firstExtension;
  let last;
  await run(true, 5500, (time, world, memory, intents) => {
    const transfer = intents.supply?.transfer;
    assert(!transfer || (transfer.id !== "alpha" && transfer.id !== "beta"), "Legacy Carrier delivered to a Worker");
    carrierReturned ||= Boolean(world[home].supply);
    if (!world[west]["legacy-spawn"] && Object.values(world[west]).some((object) => object.type === "spawn" && object.user === userId)) spawnBuilt ??= time;
    if (memory.rooms[west]?.westLocalSupply) localSupply ??= time;
    if (
      Object.entries(memory.creeps).some(
        ([name, creep]) =>
          (name === "alpha" || name === "beta" || name.startsWith("Worker_E28S57_")) && creep.room === west && creep.role === "Builder" && !creep.westSupport,
      )
    )
      adopted ??= time;
    if (Object.values(world[west]).some(({ structureType, x, y }) => structureType === "extension" && x === 26 && y === 22)) firstExtension ??= time;
    last = Object.values(world[west])
      .filter(({ type }) => ["controller", "spawn", "constructionSite", "creep", "container"].includes(type))
      .map(({ type, x, y, name, progress, level, store }) => ({ type, x, y, name, progress, level, energy: store?.energy }));
    return !!spawnBuilt && !!localSupply && !!adopted && !!firstExtension && carrierReturned;
  });
  assert(carrierReturned, "Legacy support Carrier should return to the home room");
  assert(
    spawnBuilt && localSupply > spawnBuilt && adopted >= localSupply && firstExtension > adopted,
    JSON.stringify({ spawnBuilt, localSupply, adopted, firstExtension, last }),
  );
  console.log(
    `Legacy Carrier returned home, rebuilt spawn=${spawnBuilt}, local delivery=${localSupply}, adoption=${adopted}, first swamp extension=${firstExtension}`,
  );
}

(async () => {
  if (!scenario || scenario === "opening") await checkOpening();
  if (!scenario || scenario === "mine-roads") await checkMineRoads();
  if (!scenario || scenario === "handoff") await checkHandoff();
})();

const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createRequire } = require("node:module");

// 从私有服安装目录加载引擎，场景全程在内存中运行。
const serverRequire = createRequire(`${process.cwd()}/package.json`);
process.env.DRIVER_MODULE = serverRequire.resolve("@screeps/driver");
const ivm = serverRequire("isolated-vm");
const vm = serverRequire("@screeps/driver/lib/runtime/user-vm");
const pathfinder = serverRequire("@screeps/driver/lib/path-finder");
const nativePathfinder = serverRequire("@screeps/driver/native/build/Release/native.node");
const bulk = serverRequire("@screeps/driver/lib/bulk");
const movement = serverRequire("@screeps/engine/dist/processor/intents/movement");
const creepIntents = serverRequire("@screeps/engine/dist/processor/intents/creeps/intents");
const fatigue = serverRequire("@screeps/engine/dist/processor/intents/creeps/_add-fatigue");
const towerRepair = serverRequire("@screeps/engine/dist/processor/intents/towers/repair");
const roomIntents = serverRequire("@screeps/engine/dist/processor/intents/room/intents");
const spawnIntents = serverRequire("@screeps/engine/dist/processor/intents/spawns/intents");
const roomTicks = Object.fromEntries(
  Object.entries({
    creep: "creeps",
    spawn: "spawns",
    source: "sources",
    road: "roads",
    container: "containers",
    rampart: "ramparts",
    energy: "energy",
    tombstone: "tombstones",
  }).map(([type, path]) => [type, serverRequire(`@screeps/engine/dist/processor/intents/${path}/tick`)]),
);

const code = fs.readFileSync(process.argv[2], "utf8");
const room = "E28S57";
const userId = "logistics-scenario";
const user = { _id: userId, username: userId, cpu: 100 };
const tileKey = ({ x, y }) => `${x},${y}`;
const liveRoom = ["live-migration", "live-rcl5"].includes(process.argv[3]) ? JSON.parse(fs.readFileSync(process.argv[4], "utf8")) : undefined;
const terrain = liveRoom?.terrain ?? "0".repeat(2500);
const terrainBuffer = new SharedArrayBuffer(2500);
new Uint8Array(terrainBuffer).set(Uint8Array.from(terrain, Number));
const mobileBody = ["work", "work", "work", "work", "carry", "carry", "carry", "carry", "move", "move", "move", "move"];
const builderBody = ["work", "work", "work", "carry", "carry", "move"];
const upgraderBody = ["work", "work", "work", "work", "work", "carry", "move"];
const towerCarrierBody = ["carry", "carry", "move"];
const longBody = [...Array.from({ length: 8 }, () => "carry"), ...Array.from({ length: 4 }, () => "move")];

function creep(name, x, y, parts, energy) {
  return {
    name,
    type: "creep",
    user: userId,
    x,
    y,
    body: parts.map((type) => ({ type, hits: 100 })),
    hits: parts.length * 100,
    hitsMax: parts.length * 100,
    fatigue: 0,
    ageTime: 1500,
    store: { energy },
    storeCapacity: parts.filter((part) => part === "carry").length * 50,
  };
}

function container(x, y, energy) {
  return { type: "container", x, y, hits: 250000, hitsMax: 250000, store: { energy }, storeCapacity: 2000 };
}

function site(structureType, x, y, progress) {
  return { type: "constructionSite", structureType, user: userId, x, y, progress, progressTotal: 5000 };
}

function productionStructure(type, x, y, capacity) {
  return { type, x, y, user: userId, hits: 1000, hitsMax: 1000, store: { energy: capacity }, storeCapacityResource: { energy: capacity } };
}

function fixture() {
  const objects = {
    controller: { type: "controller", user: userId, x: 24, y: 10, level: 3 },
    spawn: { ...productionStructure("spawn", 27, 32, 300), name: "Spawn1" },
    hub: container(31, 32, 200),
    feed: container(25, 14, 0),
    west: { type: "source", x: 31, y: 40, energy: 3000, energyCapacity: 3000 },
    east: { type: "source", x: 34, y: 39, energy: 3000, energyCapacity: 3000 },
  };
  for (let index = 0; index < 10; index += 1) objects[`extension${index}`] = productionStructure("extension", 15 + index, 31, 50);
  for (let y = 15; y <= 27; y += 1) objects[`road${y}`] = { type: "road", x: 26, y, hits: 5000, hitsMax: 5000 };
  return objects;
}

function findBox(objects, x, y) {
  return Object.values(objects).find((object) => object.type === "container" && object.x === x && object.y === y);
}

async function run(roomObjects, memory, ticks, inspect, roomMemory = {}, startTime) {
  let userMemory = { userId, data: JSON.stringify({ creeps: memory, rooms: { [room]: roomMemory } }) };
  const codeTimestamp = 1;
  await vm.create({ userId, staticTerrainData: { buffer: terrainBuffer, roomOffsets: { [room]: 0 } }, staticTerrainDataSize: 2500, codeTimestamp });
  const { start } = vm.get(userId);
  const totals = new Map();
  const stats = { inc: (key, owner, amount) => totals.set(`${owner}:${key}`, (totals.get(`${owner}:${key}`) ?? 0) + amount) };
  for (let index = 0; index < ticks; index += 1) {
    const time = (startTime ?? 100) + index;
    for (const [id, object] of Object.entries(roomObjects)) Object.assign(object, { _id: id, room, actionLog: {} });
    const userObjects = Object.fromEntries(Object.entries(roomObjects).filter(([, object]) => object.user === userId && object.type !== "constructionSite"));
    const tick = await start.apply(undefined, [
      new ivm.ExternalCopy({
        time,
        user,
        users: { [userId]: user },
        userObjects,
        roomObjects,
        userMemory,
        userCode: { main: code },
        userCodeTimestamp: codeTimestamp,
        rooms: { [room]: { _id: room } },
        roomStatusData: {},
        roomEventLog: {},
        accessibleRooms: JSON.stringify([room]),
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

    const eventLog = [];
    // 私有服引擎的批处理会就地更新已有对象。独立场景把新增和删除提交到自己的房间快照。
    const changes = bulk("rooms.objects");
    const inserted = new Set();
    const removed = new Set();
    if (startTime !== undefined) {
      const { insert, remove } = changes;
      changes.insert = (object) => {
        inserted.add(object);
        return insert(object);
      };
      changes.remove = (id) => {
        removed.add(id);
        remove(id);
      };
    }
    const scope = {
      roomObjects,
      roomTerrain: terrain,
      roomController: roomObjects.controller,
      gameTime: time,
      bulk: changes,
      bulkUsers: bulk("users"),
      roomInfo: { _id: room },
      users: { [userId]: user },
      flags: [],
      stats,
      eventLog,
    };
    if (startTime !== undefined) roomIntents(userId, result.intentsList.room ?? {}, scope);
    const creeps = Object.values(userObjects).filter(({ type }) => type === "creep");
    for (const [id, object] of Object.entries(userObjects)) {
      const repair = result.intentsList[id]?.repair;
      if (object.type === "tower" && repair) towerRepair(object, repair, scope);
      if (startTime !== undefined && object.type === "spawn") spawnIntents(object, result.intentsList[id] ?? {}, scope);
    }
    movement.init(roomObjects, terrain);
    for (const object of creeps) {
      if (roomObjects[object._id]) creepIntents(object, result.intentsList[object._id] ?? {}, scope);
    }
    movement.check();
    if (startTime !== undefined) {
      scope.energyAvailable = Object.values(roomObjects)
        .filter(({ type }) => type === "spawn" || type === "extension")
        .reduce((total, object) => total + (object.store.energy ?? 0), 0);
      for (const object of Object.values(roomObjects)) {
        if (!removed.has(object._id) && !inserted.has(object)) roomTicks[object.type]?.(object, scope);
      }
      for (const [id, object] of Object.entries(roomObjects)) {
        if (removed.has(id) || inserted.has(object)) delete roomObjects[id];
      }
      let insertIndex = 0;
      for (const object of inserted) roomObjects[`object-${time}-${insertIndex++}`] = object;
    } else {
      for (const object of creeps) {
        movement.execute(object, scope);
        fatigue(object, -2 * object.body.filter(({ type }) => type === "move").length, scope);
        delete object._fatigue;
        delete object._oldFatigue;
      }
    }
    if (inspect(index, result.intentsList, JSON.parse(userMemory.data))) break;
  }
  vm.clear(userId);
}

async function checkConstruction() {
  const objects = {
    ...fixture(),
    westBox: site("container", 30, 39, 4780),
    eastBox: site("container", 35, 38, 4779),
    tower: site("tower", 25, 21, 0),
    western: creep("western", 30, 40, mobileBody, 184),
    eastern: creep("eastern", 35, 39, mobileBody, 192),
    westHauler: creep("westHauler", 30, 32, mobileBody, 200),
    eastHauler: creep("eastHauler", 31, 33, mobileBody, 200),
    builder: creep("builder", 26, 22, builderBody, 100),
  };
  const mobile = (sourceId) => ({ role: "Harvester", room, sourceId, workParts: 4 });
  const memory = {
    western: mobile("west"),
    eastern: mobile("east"),
    westHauler: mobile("west"),
    eastHauler: mobile("east"),
    builder: { role: "Builder", room },
  };
  let shortCarrierOrdered = false;
  await run(objects, memory, 90, (tick, intents, snapshot) => {
    if (tick === 0) {
      assert.equal(objects.westBox.progress, 4780, "半仓时应继续采矿");
      assert.equal(objects.western.store.energy, 192);
      assert.equal(objects.eastBox.progress, 4779, "西矿优先收尾");
      assert.equal(objects.tower.progress, 15, "Builder 应建 Tower");
      assert.equal(objects.hub.store.energy, 600, "其他矿工应继续给基地供能");
    }
    if (tick === 1) {
      assert.equal(objects.westBox.progress, 4780);
      assert.equal(objects.western.store.energy, 200, "矿工应先采满");
    }
    if (tick >= 2 && tick <= 11) {
      assert.equal(objects.westBox.progress, 4780 + 20 * (tick - 1), "满仓后每 tick 持续建造");
      assert.equal(objects.western.store.energy, 200 - 20 * (tick - 1));
    }
    if (tick === 12) {
      assert.equal(objects.westBox.progress, 4980);
      assert.equal(objects.western.store.energy, 8, "用完后应恢复采矿");
    }
    const order = intents.spawn?.createCreep;
    if (snapshot.creeps[order?.name]?.logisticsJob === "mine-carrier") shortCarrierOrdered = true;
  });
  assert.ok(findBox(objects, 30, 39) && findBox(objects, 35, 38), "两座矿箱应依次完工");
  assert.ok(shortCarrierOrdered, "矿箱建成后应下达短驳产兵指令");
  console.log("construction: local builds west then east, hub fed, Tower built by Builder, short carrier ordered");
}

async function checkDelivery(controllerEnergy) {
  const shortBody = [...Array.from({ length: 6 }, () => "carry"), ...Array.from({ length: 3 }, () => "move")];
  const objects = {
    ...fixture(),
    feed: container(25, 14, controllerEnergy),
    tower: productionStructure("tower", 25, 21, 1000),
    long: creep("long", 26, 22, longBody, 400),
    westBox: container(30, 39, 300),
    short: creep("short", 30, 38, shortBody, 0),
  };
  objects.tower.store.energy = 500;
  const memory = { long: { role: "Carrier", room, logisticsJob: "controller-carrier" }, short: { role: "Carrier", room, logisticsJob: "mine-carrier" } };
  await run(objects, memory, 16, (tick) => {
    if (tick === 0) {
      assert.equal(objects.short.store.energy, 300, "短驳应从矿箱取货");
      assert.notEqual(objects.long.y, 22, "长驳顺路投递时也应继续前行");
    }
  });
  const towerDelivery = controllerEnergy >= 350 ? 50 : 0;
  assert.equal(objects.tower.store.energy, 500 + towerDelivery, "长驳每趟最多给 Tower 50，紧急补给时给 0");
  assert.equal(objects.feed.store.energy, controllerEnergy + 400 - towerDelivery, "剩余能量应送到控制器箱");
  assert.equal(objects.hub.store.energy, 500, "短驳应把矿箱能量送到基地箱");
  console.log(`delivery: tower +${towerDelivery}, controller +${400 - towerDelivery}, hub +300`);
}

function towerFixture() {
  const objects = {
    ...fixture(),
    hub: container(31, 32, 1200),
    feed: container(25, 14, 200),
    tower: productionStructure("tower", 25, 21, 1000),
    upWest: creep("upWest", 24, 13, upgraderBody, 50),
    upEast: creep("upEast", 25, 13, upgraderBody, 50),
    long: creep("long", 26, 22, longBody, 400),
  };
  objects.controller.progress = 0;
  objects.tower.store.energy = 290;
  for (let xy = 27; xy <= 31; xy += 1) objects[`north${xy}`] = { type: "road", x: xy, y: xy, hits: 5000, hitsMax: 5000 };
  const memory = {
    upWest: { role: "Upgrader", room, logisticsJob: "upgrade-west" },
    upEast: { role: "Upgrader", room, logisticsJob: "upgrade-east" },
    long: { role: "Carrier", room, logisticsJob: "controller-carrier" },
  };
  return { objects, memory };
}

async function checkTowerBudget(roundTrip, expected) {
  const { objects, memory } = towerFixture();
  memory.long.controllerRoundTrip = roundTrip;
  await run(objects, memory, 1, () => {
    assert.equal(objects.tower.store.energy, 290 + expected, `往返 ${roundTrip} tick 时给 Tower 的能量`);
    assert.equal(objects.long.store.energy, 400 - expected);
    assert.deepEqual([objects.long.x, objects.long.y], [26, 21], "顺路补塔时长驳继续移动");
  });
}

async function checkRecurringTowerSupply() {
  const { objects, memory } = towerFixture();
  objects.long = creep("long", 31, 31, longBody, 0);
  const deliveryTicks = [];
  const towerAmounts = [];
  await run(objects, memory, 56, (tick, intents, snapshot) => {
    const transfer = intents.long?.transfer;
    if (transfer?.id === "tower") towerAmounts.push(transfer.amount);
    if (transfer?.id === "feed") {
      deliveryTicks.push(tick);
      if (deliveryTicks.length === 2) assert.equal(snapshot.creeps.long.controllerRoundTrip, 34);
    }
  });
  assert.deepEqual(towerAmounts, [50, 50]);
  assert.equal(deliveryTicks.length, 2);
  assert.equal(deliveryTicks[1] - deliveryTicks[0], 34);
  assert.equal(objects.controller.progress, 560, "两名 Upgrader 应保持每 tick 10 点进度");
}

async function checkTowerCarrierSpawn(feedHits, hubEnergy, expected, alreadyAssigned = false) {
  const { objects, memory } = towerFixture();
  objects.feed.hits = feedHits;
  objects.hub.store.energy = hubEnergy;
  for (const [side, x, y] of [
    ["west", 30, 39],
    ["east", 35, 38],
  ]) {
    objects[`${side}Box`] = container(x, y, 1800);
    objects[`${side}Miner`] = creep(`${side}Miner`, x, y, upgraderBody, 0);
    memory[`${side}Miner`] = { role: "Harvester", room, logisticsJob: `mine-${side}` };
  }
  objects.short = creep("short", 31, 33, ["carry", "carry", "move"], 0);
  memory.short = { role: "Carrier", room, logisticsJob: "mine-carrier" };
  if (alreadyAssigned) {
    objects.small = creep("small", 32, 32, towerCarrierBody, 0);
    memory.small = { role: "Carrier", room, logisticsJob: "tower-carrier" };
  }
  await run(objects, memory, 1, (_tick, intents, snapshot) => {
    const order = intents.spawn?.createCreep;
    assert.equal(snapshot.creeps[order?.name]?.logisticsJob, expected ? "tower-carrier" : undefined);
    if (expected) assert.deepEqual(order.body, towerCarrierBody);
  });
}

async function checkTowerCarrierWork() {
  const { objects, memory } = towerFixture();
  objects.feed.hits = 170000;
  objects.small = creep("small", 32, 32, towerCarrierBody, 0);
  memory.small = { role: "Carrier", room, logisticsJob: "tower-carrier" };
  let delivered = false;
  let retired = false;
  await run(objects, memory, 65, (tick, intents, snapshot) => {
    if (tick === 0) assert.equal(objects.small.store.energy, 100, "小 Carrier 应从独立站位取满 100");
    if (!delivered && intents.small?.transfer?.id === "tower") {
      assert.deepEqual([objects.small.x, objects.small.y], [25, 22], "小 Carrier 应在路外卸货");
      delivered = true;
    }
    assert.equal(intents.spawn?.recycleCreep, undefined);
    assert.equal(intents.small?.suicide, undefined);
    if (snapshot.creeps.small.towerCarrierRetiring) {
      assert.ok(objects.feed.hits >= 178000, "实际维修应把缺口降到退出线");
      assert.ok(objects.small, "退役 Carrier 应保持存活，等待自然到期");
      retired = true;
    }
  });
  assert.ok(delivered, "小 Carrier 应完成补塔");
  assert.ok(retired, "维修缺口收敛后应进入自然退役");
}

async function checkIdleBuilder(remoteMaintenance = false) {
  const objects = {
    ...fixture(),
    builder: creep("builder", 26, 21, builderBody, 100),
    long: creep("long", 26, 22, longBody, 400),
  };
  if (remoteMaintenance) objects.feed.hits = 141520;
  const memory = { builder: { role: "Builder", room }, long: { role: "Carrier", room, logisticsJob: "controller-carrier" } };
  let parking;
  await run(objects, memory, 9, (tick, intents) => {
    assert.ok(!intents.builder?.build && !intents.builder?.repair, "场景中的 Builder 应无工作可做");
    const pos = [objects.builder.x, objects.builder.y];
    if (tick === 0) {
      assert.notEqual(objects.builder.x, 26, "空闲 Builder 应让出 Road");
      assert.deepEqual([objects.long.x, objects.long.y], [26, 21], "长驳应立即沿 Road 前进");
      parking = pos;
      return;
    }
    assert.deepEqual(pos, parking, "Builder 让路后应留在原地等任务");
    assert.equal(intents.builder?.move, undefined, "空闲 Builder 不应再发出移动意图");
  });
  assert.equal(objects.feed.store.energy, 400, "长驳应把整车能量送到控制器箱");
  console.log(`${remoteMaintenance ? "remote-maintenance" : "idle-builder"}: Builder parked off road, long carrier delivered 400`);
}

async function checkBaseMaintenance() {
  const objects = {
    ...fixture(),
    builder: creep("builder", 31, 32, builderBody, 100),
  };
  objects.feed.hits = 141520;
  objects.hub.hits = 141540;
  const memory = { builder: { role: "Builder", room } };
  await run(objects, memory, 2, (_tick, intents) => {
    assert.equal(intents.builder?.repair?.id, "hub", "Builder 应优先维修站位射程内的基地箱");
    assert.equal(intents.builder?.move, undefined, "基地维修应原地完成");
  });
  assert.ok(objects.hub.hits > 141540);
  console.log("base-maintenance: Builder repaired from its base stand");
}

async function checkRcl4Migration(careNeeded) {
  const objects = {
    ...fixture(),
    builder: creep("builder", 31, 32, builderBody, 100),
    long: creep("long", 26, 15, longBody, 400),
    short: careNeeded ? creep("short", 26, 15, longBody, 400) : creep("short", 32, 33, longBody, 0),
    westUp: creep("westUp", 24, 13, upgraderBody, 10),
    eastUp: creep("eastUp", 25, 13, upgraderBody, 10),
    rawExtension: { ...site("extension", 32, 33, 0), progressTotal: 3000 },
    partlyBuiltRoad: site("road", 32, 32, 250),
  };
  if (careNeeded) Object.assign(objects.long, { x: 30, y: 32 });
  Object.assign(objects.controller, { level: 4, progress: 0, downgradeTime: careNeeded ? 1100 : 10100 });
  const memory = {
    builder: { role: "Builder", room },
    long: { role: "Carrier", room, logisticsJob: "controller-carrier" },
    short: { role: "Carrier", room, logisticsJob: "mine-carrier" },
    westUp: { role: "Upgrader", room, logisticsJob: "upgrade-west" },
    eastUp: { role: "Upgrader", room, logisticsJob: "upgrade-east" },
  };
  await run(objects, memory, 3, (tick, intents) => {
    assert.ok(!intents.eastUp?.upgradeController, "迁移期间只允许一名 Upgrader 工作");
    assert.equal(!!intents.westUp?.upgradeController, careNeeded, "按降级计时决定是否升级");
    if (tick > 0 || careNeeded) assert.equal(intents.builder?.build?.id, "rawExtension", "优先建 Extension，哪怕道路接近完工");
    assert.equal(objects.partlyBuiltRoad.progress, 250);
    assert.equal(objects.rawExtension.progress, (tick + Number(careNeeded)) * 15);
    if (tick === 0) {
      if (!careNeeded) assert.deepEqual([objects.short.x, objects.short.y], [33, 33], "短驳让出 RAW 的 Extension 格");
      else assert.equal(intents.short?.transfer?.id, "feed", "由矿驳负责补控制器箱");
      assert.equal(objects.feed.store.energy, careNeeded ? 50 : 0, "保底补给最多 50 energy");
    }
  });
}

async function checkMigrationParking() {
  const objects = { ...fixture(), feeder: creep("feeder", 27, 33, longBody, 0) };
  objects.controller.level = 4;
  objects.hub.store.energy = 50;
  const memory = { feeder: { role: "Carrier", room, logisticsJob: "builder-carrier" } };
  await run(objects, memory, 1, (_, intents) => {
    assert.ok(intents.feeder?.move, "空载供料员必须让出尚未建成的 RCL4 道路");
    assert.notDeepEqual([objects.feeder.x, objects.feeder.y], [27, 33]);
  });
}

function rcl4SupplyFixture(northEnergy, hubEnergy) {
  const objects = {
    ...fixture(),
    north: container(30, 31, northEnergy),
    storage: { ...productionStructure("storage", 29, 33, 1000), storeCapacity: 1000000 },
  };
  delete objects.storage.storeCapacityResource;
  objects.controller.level = 4;
  objects.feed.store.energy = 500;
  objects.hub.store.energy = hubEnergy;
  for (let y = 27; y <= 31; y += 1) objects[`diagonal${y}`] = { type: "road", x: y, y, hits: 5000, hitsMax: 5000 };
  return objects;
}

async function checkRcl4Supply() {
  const alternatives = [
    { north: 400, hub: 200, dock: [30, 30], targets: ["north"] },
    { north: 150, hub: 450, dock: [31, 31], targets: ["north", "hub"] },
    { north: 80, hub: 300, dock: [30, 32], targets: ["storage"] },
  ];
  for (const { north, hub, dock, targets } of alternatives) {
    const objects = rcl4SupplyFixture(north, hub);
    objects.long = creep("long", ...dock, longBody, 0);
    const memory = { long: { role: "Carrier", room, logisticsJob: "controller-carrier" } };
    await run(
      objects,
      memory,
      targets.length,
      (tick, intents) => {
        assert.equal(intents.long?.withdraw?.id, targets[tick], `长驳在 ${dock} 的取货来源`);
        if (tick === targets.length - 1) assert.equal(objects.long.store.energy, 400);
      },
      { rcl4LayoutComplete: true },
    );
  }

  const objects = rcl4SupplyFixture(400, 800);
  objects.newExtension = productionStructure("extension", 27, 34, 50);
  objects.newExtension.store.energy = 0;
  objects.short = creep("short", 28, 34, longBody, 200);
  const memory = { short: { role: "Carrier", room, logisticsJob: "mine-carrier", logisticsCargoMine: "mine-west" } };
  await run(
    objects,
    memory,
    2,
    (tick, intents) => {
      assert.equal(intents.short?.transfer?.id, tick === 0 ? "newExtension" : "storage");
      assert.equal(objects.newExtension.store.energy, 50);
    },
    { rcl4LayoutComplete: true },
  );
}

async function checkShortCarrierUnloading() {
  const eastObjects = {
    ...fixture(),
    north: container(30, 31, 350),
    storage: { ...productionStructure("storage", 29, 33, 0), storeCapacity: 1000000 },
    short: creep("short", 30, 32, longBody, 400),
  };
  delete eastObjects.storage.storeCapacityResource;
  eastObjects.controller.level = 4;
  eastObjects.hub.store.energy = 700;
  const eastMemory = { short: { role: "Carrier", room, logisticsJob: "mine-carrier", logisticsCargoMine: "mine-east" } };
  const eastTargets = ["north", "hub", "storage"];
  await run(
    eastObjects,
    eastMemory,
    eastTargets.length,
    (tick, intents) => {
      assert.equal(intents.short?.transfer?.id, eastTargets[tick], "东矿在同一卸货位依次补容器和 Storage");
      assert.deepEqual([eastObjects.short.x, eastObjects.short.y], [30, 32], "东矿卸货不应绕到旧的短驳卸货位");
    },
    { rcl4LayoutComplete: true },
  );

  const westObjects = {
    ...fixture(),
    storage: { ...productionStructure("storage", 29, 33, 0), storeCapacity: 1000000 },
    short: creep("short", 28, 34, longBody, 400),
  };
  delete westObjects.storage.storeCapacityResource;
  westObjects.controller.level = 4;
  const westMemory = { short: { role: "Carrier", room, logisticsJob: "mine-carrier", logisticsCargoMine: "mine-west" } };
  await run(
    westObjects,
    westMemory,
    1,
    (_, intents) => {
      assert.equal(intents.short?.transfer?.id, "storage", "西矿在专用卸货位把整车能量交给 Storage");
      assert.deepEqual([westObjects.short.x, westObjects.short.y], [28, 34], "西矿卸货使用 28,34");
    },
    { rcl4LayoutComplete: true },
  );
}

async function checkRcl4Recovery() {
  const recoveryBody = [...Array.from({ length: 6 }, () => "carry"), ...Array.from({ length: 6 }, () => "move")];
  const objects = {
    ...fixture(),
    westBox: container(30, 39, 1000),
    eastBox: container(35, 38, 1000),
    westMiner: creep("westMiner", 30, 39, upgraderBody, 0),
    eastMiner: creep("eastMiner", 35, 38, upgraderBody, 0),
    short: creep("short", 35, 37, longBody, 0),
    builder: creep("builder", 25, 33, builderBody, 0),
    helper: creep("helper", 24, 32, builderBody, 0),
    westUp: creep("westUp", 24, 13, upgraderBody, 0),
    recovery: creep("recovery", 26, 32, recoveryBody, 0),
    pile: { type: "energy", resourceType: "energy", x: 25, y: 32, energy: 7554 },
    extension: { ...site("extension", 25, 32, 0), progressTotal: 3000 },
  };
  Object.assign(objects.controller, { level: 4, downgradeTime: 10100 });
  objects.spawn.store.energy = 250;
  const memory = {
    westMiner: { role: "Harvester", room, logisticsJob: "mine-west" },
    eastMiner: { role: "Harvester", room, logisticsJob: "mine-east" },
    short: { role: "Carrier", room, logisticsJob: "mine-carrier" },
    builder: { role: "Builder", room },
    helper: { role: "Builder", room },
    westUp: { role: "Upgrader", room, logisticsJob: "upgrade-west" },
    recovery: { role: "Carrier", room, logisticsJob: "recovery-carrier" },
  };
  await run(objects, memory, 2, (tick, intents) => {
    if (tick === 0) {
      for (const name of ["builder", "helper", "recovery"]) assert.equal(intents[name]?.pickup?.id, "pile");
      assert.equal(objects.pile.energy, 7054, "三名 creep 从同一堆能量同时取货");
      assert.equal(intents.spawn?.createCreep, undefined, "有一名回收 Carrier 时不再增派");
      objects.pile.energy = 1000;
    } else {
      assert.equal(objects.extension.progress, 30, "两名 Builder 同 tick 建造 RAW Extension");
      assert.equal(intents.recovery?.transfer?.id, "spawn", "抢救能量优先补 Spawn");
      assert.equal(intents.spawn?.createCreep, undefined, "余量低时停止追加施工与运输人手");
    }
  });
}

async function checkMigrationStaffing(hubEnergy) {
  const objects = {
    ...fixture(),
    westBox: container(30, 39, 1994),
    eastBox: container(35, 38, 1998),
    westMiner: creep("westMiner", 30, 39, upgraderBody, 0),
    eastMiner: creep("eastMiner", 35, 38, upgraderBody, 0),
    short: creep("short", 35, 37, longBody, 0),
    long: creep("long", 26, 15, longBody, 0),
    westUp: creep("westUp", 24, 13, upgraderBody, 45),
    builder: creep("builder", 31, 32, builderBody, 90),
    loadedRecovery: creep("loadedRecovery", 30, 31, longBody, 30),
    emptyRecovery: creep("emptyRecovery", 26, 32, longBody, 0),
    tomb: { type: "tombstone", x: 25, y: 32, store: { energy: 291 }, deathTime: 100, decayTime: 200 },
    extension: { ...site("extension", 32, 33, 950), progressTotal: 3000 },
  };
  Object.assign(objects.controller, { level: 4, downgradeTime: 40100 });
  objects.hub.store.energy = hubEnergy;
  objects.feed.store.energy = 520;
  const memory = {
    westMiner: { role: "Harvester", room, logisticsJob: "mine-west" },
    eastMiner: { role: "Harvester", room, logisticsJob: "mine-east" },
    short: { role: "Carrier", room, logisticsJob: "mine-carrier" },
    long: { role: "Carrier", room, logisticsJob: "controller-carrier" },
    westUp: { role: "Upgrader", room, logisticsJob: "upgrade-west" },
    builder: { role: "Builder", room },
    loadedRecovery: { role: "Carrier", room, logisticsJob: "recovery-carrier" },
    emptyRecovery: { role: "Carrier", room, logisticsJob: "recovery-carrier" },
  };
  await run(objects, memory, 3, (tick, intents, snapshot) => {
    const order = intents.spawn?.createCreep;
    assert.equal(snapshot.creeps[order?.name]?.role, "Builder", "中转库存不影响第二名 Builder 孵化");
    assert.deepEqual(order.body, ["work", "work", "work", "work", "work", "carry", "move"]);
    if (tick === 0) {
      assert.equal(intents.loadedRecovery?.transfer?.id, "builder", "回收员先把余货交给工位");
      assert.ok(!intents.emptyRecovery?.withdraw, "空载退场时将墓碑留给常规运输");
    }
    if (tick === 2) assert.equal(objects.loadedRecovery.store.energy, 0, "回收员交完货再退场");
  });
}

async function checkLiveMigration() {
  assert.ok(!liveRoom.roomMemory?.rcl4LayoutComplete, "起点必须是尚未迁移完成的房间");
  const owner = liveRoom.objects.find(({ type }) => type === "spawn").user;
  const objects = Object.fromEntries(
    liveRoom.objects.map((object) => {
      if (object.user === owner) object.user = userId;
      return [object.type === "controller" ? "controller" : object._id, object];
    }),
  );
  let completedAt;
  let retiredAt;
  let simultaneousBuilds = 0;
  const mined = new Set();
  const supplied = new Set();
  const fullMineTicks = new Map();
  const mines = [
    [30, 39, "mine-west"],
    [35, 38, "mine-east"],
  ];
  await run(
    objects,
    liveRoom.memory,
    7000,
    (tick, intents, snapshot) => {
      const creeps = Object.values(objects).filter(({ type }) => type === "creep");
      const active = creeps.filter(({ spawning }) => !spawning);
      const builders = creeps.filter((creep) => snapshot.creeps[creep.name]?.role === "Builder");
      assert.ok(builders.length <= 2, "孵化中的 Builder 也应计入配额");
      const mineCarrier = active.find((creep) => snapshot.creeps[creep.name]?.logisticsJob === "mine-carrier");
      const builderCarrier = creeps.find((creep) => snapshot.creeps[creep.name]?.logisticsJob === "builder-carrier");
      if (builders.filter((creep) => intents[creep._id]?.build).length === 2) simultaneousBuilds++;
      for (const [x, y, job] of mines) {
        const box = findBox(objects, x, y);
        if (box && intents[mineCarrier?._id]?.withdraw?.id === box._id) mined.add(job);
        if (tick < 300 || completedAt !== undefined || !box || box.store.energy < 1990) continue;
        const miner = active.find((creep) => snapshot.creeps[creep.name]?.logisticsJob === job);
        if (miner && objects[snapshot.creeps[miner.name].sourceId]?.energy > 0 && !intents[miner._id]?.harvest) {
          fullMineTicks.set(job, (fullMineTicks.get(job) ?? 0) + 1);
        }
      }
      const delivery = intents[builderCarrier?._id]?.transfer?.id;
      if (delivery && builders.some((creep) => creep._id === delivery)) supplied.add(delivery);
      if (snapshot.rooms?.[room]?.rcl4LayoutComplete) {
        completedAt ??= tick;
        if (!builderCarrier && builders.length <= 1) retiredAt = tick;
      }
      if (tick > 0 && tick % 1000 === 0) {
        const sites = Object.values(objects)
          .filter(({ type }) => type === "constructionSite")
          .map(({ structureType, x, y, progress }) => ({ structureType, x, y, progress }));
        console.log(JSON.stringify({ tick, sites, fullMineTicks: Object.fromEntries(fullMineTicks) }));
      }
      return retiredAt !== undefined;
    },
    liveRoom.roomMemory ?? {},
    liveRoom.time,
  );
  console.log(
    JSON.stringify({
      completedAt,
      retiredAt,
      simultaneousBuilds,
      mined: [...mined],
      buildersSupplied: supplied.size,
      fullMineTicks: Object.fromEntries(fullMineTicks),
    }),
  );
  assert.equal(mined.size, 2, "矿驳必须收两矿");
  assert.ok(supplied.size >= 2 && simultaneousBuilds > 0, "供料 Carrier 必须服务两名 Builder，且两人能同时施工");
  assert.equal(fullMineTicks.size, 0, "运输稳定后，矿工应能继续开采而不因满箱停工");
  assert.ok(retiredAt !== undefined, "布局完工后须收回额外 Builder 和供料 Carrier");
}

async function checkLiveRcl5() {
  const plan = JSON.parse(fs.readFileSync(process.argv[5], "utf8")).buildings;
  const owner = liveRoom.objects.find(({ type }) => type === "spawn").user;
  const objects = Object.fromEntries(
    liveRoom.objects.map((object) => [
      object.type === "controller" ? "controller" : object._id,
      { ...object, user: object.user === owner ? userId : object.user },
    ]),
  );
  const westGate = { x: 18, y: 24 };
  const oldCrossing = { x: 20, y: 24 };
  const oldTower = { x: 25, y: 22 };
  const southTower = { x: 29, y: 30 };
  const gateWall = Object.values(objects).find((object) => object.type === "constructedWall" && tileKey(object) === tileKey(westGate));
  assert.ok(gateWall, "snapshot must contain the west gate wall");
  assert.equal(objects.controller.level, 5);
  const insideRoads = plan.road.filter((point) => tileKey(point) !== tileKey(westGate));
  const insideRamparts = plan.rampart.filter((point) => tileKey(point) !== tileKey(westGate));
  const lastStage = {};
  let completedAt;
  let towerRefilled = false;
  let gatesReadySince;
  await run(
    objects,
    liveRoom.memory,
    12000,
    (tick, intents, memory) => {
      const byType = new Map();
      for (const object of Object.values(objects)) byType.set(`${object.type}:${tileKey(object)}`, object);
      const built = (type, point) => byType.get(`${type}:${tileKey(point)}`);
      const ready = (type, points) => points.every((point) => built(type, point));
      assert.ok(memory.rooms[room].rcl4LayoutComplete, "RCL5 building keeps the mature logistics mode");
      assert.ok(built("road", oldCrossing), "the older crossing stays open during construction");
      assert.ok(built("tower", plan.tower[0]), "one existing tower stays online throughout construction");
      for (const actions of Object.values(intents)) {
        assert.equal(actions.suicide, undefined);
        assert.equal(actions.recycleCreep, undefined);
      }
      const roadCount = insideRoads.filter((point) => built("road", point)).length;
      const extensionCount = plan.extension.filter((point) => built("extension", point)).length;
      const towerCount = plan.tower.filter((point) => built("tower", point)).length;
      const rampartCount = plan.rampart.filter((point) => built("rampart", point)).length;
      if (extensionCount > 20) assert.equal(roadCount, insideRoads.length, "interior roads finish before new extensions");
      if (!built("tower", oldTower)) {
        assert.equal(extensionCount, plan.extension.length, "tower relocation follows extension construction");
        lastStage.oldTowerRetiredAt ??= tick;
      }
      const tower = built("tower", southTower);
      if (tower?.store.energy > 0) towerRefilled = true;
      if (lastStage.gateClearedAt === undefined) {
        assert.ok(objects[gateWall._id]);
        assert.equal(built("road", westGate), undefined);
        if (ready("rampart", insideRamparts)) {
          lastStage.gateClearedAt = tick;
          delete objects[gateWall._id];
        }
      }
      if (tick % 1000 === 0) console.log(JSON.stringify({ tick, roadCount, extensionCount, towerCount, rampartCount, towerRefilled }));
      const gatesReady = plan.rampart.every((point) => built("rampart", point)?.hits > 300);
      if (gatesReady) gatesReadySince ??= tick;
      else gatesReadySince = undefined;
      if (roadCount === insideRoads.length && built("road", westGate) && gatesReadySince !== undefined && tick >= gatesReadySince + 100 && towerRefilled) {
        assert.equal(extensionCount, plan.extension.length);
        assert.equal(towerCount, plan.tower.length);
        assert.equal(built("road", { x: 30, y: 37 }), undefined);
        completedAt = tick;
        return true;
      }
    },
    liveRoom.roomMemory ?? {},
    liveRoom.time,
  );
  console.log(JSON.stringify({ ...lastStage, completedAt, towerRefilled }));
  assert.ok(completedAt !== undefined, "RCL5 roads, extensions, towers and maintained ramparts must finish");
}

async function checkCarrierSupport() {
  const objects = rcl4SupplyFixture(400, 800);
  objects.long = creep("long", 26, 32, longBody, 0);
  objects.short = creep("short", 26, 31, longBody, 0);
  objects.pile = { type: "energy", resourceType: "energy", x: 25, y: 32, energy: 184 };
  objects.tomb = { type: "tombstone", x: 25, y: 31, store: { energy: 45 }, deathTime: 100, decayTime: 200 };
  objects.nearExtension = productionStructure("extension", 26, 33, 50);
  objects.nearExtension.store.energy = 0;
  objects.feed.store.energy = 1000;
  const memory = {
    long: { role: "Carrier", room, logisticsJob: "controller-carrier" },
    short: { role: "Carrier", room, logisticsJob: "mine-carrier" },
  };
  let delivered = false;
  await run(
    objects,
    memory,
    31,
    (tick, intents) => {
      if (tick === 0) {
        assert.equal(intents.long?.pickup?.id, "pile");
        assert.equal(intents.short?.withdraw?.id, "tomb", "另一个 Carrier 回收不足 50 的墓碑能量");
        assert.equal(objects.short.store.energy, 45);
      } else if (tick === 1) {
        assert.equal(intents.long?.transfer?.id, "nearExtension");
        assert.equal(objects.nearExtension.store.energy, 50);
        objects.feed.store.energy = 100;
      } else if (intents.long?.transfer?.id === "feed") delivered = true;
    },
    { rcl4LayoutComplete: true },
  );
  assert.ok(delivered, "控制器重新缺能时长驳恢复配送");

  const supply = rcl4SupplyFixture(400, 700);
  supply.long = creep("long", 30, 32, longBody, 0);
  supply.feed.store.energy = 1000;
  supply.nearExtension = productionStructure("extension", 30, 33, 50);
  supply.nearExtension.store.energy = 0;
  await run(
    supply,
    { long: memory.long },
    2,
    (tick, intents) => {
      if (tick === 0) {
        assert.equal(intents.long?.withdraw?.id, "hub");
        assert.equal(supply.long.store.energy, 50, "只从中央箱取够补 Extension 的能量");
      } else assert.equal(supply.nearExtension.store.energy, 50);
    },
    { rcl4LayoutComplete: true },
  );

  const minerals = rcl4SupplyFixture(400, 800);
  minerals.long = creep("long", 28, 32, longBody, 0);
  minerals.feed.store.energy = 1000;
  minerals.pile = { type: "energy", resourceType: "H", x: 28, y: 31, H: 37 };
  await run(
    minerals,
    { long: memory.long },
    2,
    (tick, intents) => {
      if (tick === 0) assert.equal(intents.long?.pickup?.id, "pile");
      else assert.equal(minerals.storage.store.H, 37, "非能量掉落送入 Storage");
    },
    { rcl4LayoutComplete: true },
  );
}

async function checkStationaryBuilder() {
  const body = ["work", "work", "work", "work", "work", "carry", "move"];
  const core = rcl4SupplyFixture(400, 800);
  core.builder = creep("builder", 31, 32, body, 0);
  core.helper = creep("helper", 32, 31, body, 0);
  core.extension = { ...site("extension", 32, 33, 0), progressTotal: 3000 };
  const builders = { builder: { role: "Builder", room }, helper: { role: "Builder", room } };
  await run(core, builders, 4, (tick, intents) => {
    for (const name of Object.keys(builders)) {
      assert.equal(intents[name]?.move, undefined, "靠箱的单 MOVE Builder 始终原地施工");
      if (tick === 0) assert.equal(intents[name]?.withdraw?.id, "hub");
    }
    if (tick > 0) assert.equal(core.extension.progress, tick * 50, "没有掉落时两名 Builder 也能在不同工位持续施工");
  });

  const outpost = rcl4SupplyFixture(400, 800);
  outpost.builder = creep("builder", 25, 33, body, 0);
  outpost.long = creep("long", 24, 33, longBody, 300);
  outpost.extension = { ...site("extension", 25, 32, 0), progressTotal: 3000 };
  const memory = { builder: { role: "Builder", room }, long: { role: "Carrier", room, logisticsJob: "controller-carrier" } };
  await run(outpost, memory, 5, (tick, intents) => {
    assert.equal(intents.builder?.move, undefined, "缺箱的单 MOVE Builder 留在工位等 Carrier");
    assert.equal(intents.long?.move, undefined, "Carrier 连续在工位旁补给");
    assert.equal(outpost.extension.progress, tick * 25);
    if (tick === 0 || tick > 1) assert.equal(intents.long?.transfer?.id, "builder");
  });
}

function rcl5LogisticsFixture(westEnergy, eastEnergy) {
  return {
    ...rcl4SupplyFixture(400, 800),
    controller: { ...fixture().controller, level: 5 },
    westBox: container(30, 39, westEnergy),
    eastBox: container(35, 38, eastEnergy),
    westMiner: creep("westMiner", 30, 39, upgraderBody, 0),
    eastMiner: creep("eastMiner", 35, 38, upgraderBody, 0),
    short: creep("short", 35, 37, longBody, 0),
    long: creep("long", 26, 15, longBody, 400),
    westUp: creep("westUp", 24, 13, upgraderBody, 40),
    eastUp: creep("eastUp", 25, 13, upgraderBody, 40),
  };
}

const rcl5LogisticsMemory = {
  westMiner: { role: "Harvester", room, logisticsJob: "mine-west" },
  eastMiner: { role: "Harvester", room, logisticsJob: "mine-east" },
  short: { role: "Carrier", room, logisticsJob: "mine-carrier" },
  long: { role: "Carrier", room, logisticsJob: "controller-carrier" },
  westUp: { role: "Upgrader", room, logisticsJob: "upgrade-west" },
  eastUp: { role: "Upgrader", room, logisticsJob: "upgrade-east" },
};

async function checkRcl5BuilderCrew() {
  const makeRoom = () => ({
    ...rcl5LogisticsFixture(1500, 1500),
    builder: creep("builder", 21, 25, upgraderBody, 0),
    project: { ...site("road", 18, 24, 0), progressTotal: 300 },
  });
  const memory = { ...rcl5LogisticsMemory, builder: { role: "Builder", room } };
  const roomMemory = { rcl4LayoutComplete: true };

  await run(
    makeRoom(),
    memory,
    2,
    (tick, intents, snapshot) => {
      const order = intents.spawn?.createCreep;
      if (tick > 0) {
        assert.equal(order, undefined, "施工车在孵化时不下第二单");
        return;
      }
      assert.equal(snapshot.creeps[order?.name]?.logisticsJob, "builder-carrier", "RCL5 有施工工位且无空车时新增专车");
      assert.equal(order.body.filter((part) => part === "carry").length, 6);
    },
    roomMemory,
    100,
  );

  const objects = makeRoom();
  objects.standby = creep("standby", 28, 32, longBody, 0);
  objects.spawn.store.energy = 250;
  objects.extension0 = productionStructure("extension", 32, 36, 50);
  objects.extension0.store.energy = 0;
  objects.feed.store.energy = 100;
  const refilled = new Set();
  let mineCollected = false;
  let builderSupplied = false;
  let finished;
  let returned = false;
  let builderReturned = false;
  await run(
    objects,
    { ...memory, standby: { role: "Carrier", room } },
    160,
    (tick, intents, snapshot) => {
      assert.equal(snapshot.creeps.standby.logisticsJob, "builder-carrier", "有合适的本房空车先派它");
      const order = intents.spawn?.createCreep;
      assert.notEqual(snapshot.creeps[order?.name]?.logisticsJob, "builder-carrier", "已有施工车时不重复孵化");
      assert.equal(snapshot.creeps.long.logisticsJob, "controller-carrier", "保留控制器长驳");
      assert.equal(intents.spawn?.recycleCreep, undefined);
      assert.equal(intents.standby?.suicide, undefined);
      mineCollected ||= ["westBox", "eastBox"].includes(intents.short?.withdraw?.id);
      const target = intents.short?.transfer?.id;
      if (target === "spawn" || target === "extension0") refilled.add(target);
      assert.notEqual(target, "builder", "矿驳不分流去施工工位");
      if (finished !== undefined) {
        assert.equal(intents.standby?.withdraw, undefined, "完工后不再取施工能量");
        assert.notEqual(intents.standby?.transfer?.id, "builder", "完工后停止给 Builder 补能");
        assert.equal(intents.builder?.repair, undefined, "施工结束后 Builder 不转为常驻维修");
        assert.equal(intents.builder?.suicide, undefined);
        builderReturned ||= !!intents.builder?.transfer && objects.builder.store.energy === 0;
        returned ||= objects.standby.store.energy === 0;
        if (returned && builderReturned && refilled.size === 2) return true;
      } else {
        builderSupplied ||= intents.standby?.transfer?.id === "builder";
        if (!objects.project || objects.project.progress >= objects.project.progressTotal) {
          finished = tick;
          assert(objects.builder.store.energy > 0, "Builder 完工时还有余货可归还");
          assert(objects.standby.store.energy > 0, "施工车完工时还有余货可归还");
          delete objects.project;
        }
      }
    },
    roomMemory,
  );
  assert(
    mineCollected && refilled.size === 2,
    `矿驳应取矿箱能量并补充 Spawn 和 Extension：取矿 ${mineCollected}，投递 ${[...refilled]}，库存 ${objects.spawn.store.energy}/${objects.extension0.store.energy}`,
  );
  assert(builderSupplied && finished !== undefined && returned, "施工车应给 Builder 供料、完工后交还余货");
  assert(builderReturned, "最后一个工地完工后 Builder 也应交还余货");

  const idle = makeRoom();
  delete idle.project;
  delete idle.builder;
  idle.hub.hits = 100000;
  await run(
    idle,
    memory,
    1,
    (_tick, intents, snapshot) => {
      const order = snapshot.creeps[intents.spawn?.createCreep?.name];
      assert.notEqual(order?.role, "Builder", "RCL5 只有受损基地箱时不补施工 Builder");
      assert.notEqual(order?.logisticsJob, "builder-carrier", "没有工地时不补施工车");
    },
    roomMemory,
  );
  console.log(`rcl5-builder-crew: mine refill, builder delivery and both cargo returns verified, site completed at +${finished} ticks`);
}

async function checkRcl5MineRelief() {
  const roomMemory = { rcl4LayoutComplete: true };
  for (const [stock, needed] of [
    [3599, false],
    [3600, true],
  ]) {
    const objects = rcl5LogisticsFixture(1800, stock - 1800);
    objects.extension0.store.energy = 0;
    await run(
      objects,
      rcl5LogisticsMemory,
      needed ? 2 : 1,
      (tick, intents, snapshot) => {
        if (!needed || tick > 0) {
          assert.notEqual(snapshot.creeps[intents.spawn?.createCreep?.name]?.logisticsJob, "mine-relief-carrier", "低于门槛或已有孵化订单时不再增援");
          return;
        }
        const order = intents.spawn?.createCreep;
        assert.equal(snapshot.creeps[order?.name]?.logisticsJob, "mine-relief-carrier", "双箱达到 3600 时增援矿驳");
        assert.deepEqual([order.body.filter((part) => part === "carry").length, order.body.filter((part) => part === "move").length], [6, 3]);
        assert.equal(objects.spawn.spawning?.name, order.name, "Spawn 实际开始孵化增援");
      },
      roomMemory,
      100,
    );
  }

  const objects = rcl5LogisticsFixture(2000, 1900);
  Object.assign(objects.short, { x: 30, y: 38 });
  objects.standby = creep("standby", 35, 37, longBody, 0);
  objects.nearExtension = productionStructure("extension", 34, 36, 50);
  objects.nearExtension.store.energy = 0;
  let relievedAt;
  let returnedAt;
  let refilled = false;
  await run(
    objects,
    { ...rcl5LogisticsMemory, standby: { role: "Carrier", room, logisticsJob: "builder-carrier" } },
    200,
    (tick, intents, snapshot) => {
      assert.equal(snapshot.creeps.standby.logisticsJob, "mine-relief-carrier", "优先让空载退班施工车接岗");
      assert.equal(snapshot.creeps.short.logisticsJob, "mine-carrier", "常驻矿驳保留原岗");
      assert.notEqual(snapshot.creeps[intents.spawn?.createCreep?.name]?.logisticsJob, "mine-relief-carrier", "有增援时不再孵化");
      if (tick === 0) {
        assert.equal(intents.short?.withdraw?.id, "westBox");
        assert.equal(intents.standby?.withdraw?.id, "eastBox", "两辆矿驳分开装货");
      }
      refilled ||= intents.standby?.transfer?.id === "nearExtension" && objects.nearExtension.store.energy === 50;
      if (snapshot.rooms[room]?.mineHaulRelief) return;
      relievedAt ??= tick;
      assert.equal(intents.standby?.withdraw, undefined, "退班后停止取矿");
      assert.equal(intents.standby?.suicide, undefined);
      assert.equal(intents.spawn?.recycleCreep, undefined);
      if (objects.standby.store.energy !== 0) return;
      const parked = !Object.values(objects).some(({ type, x, y }) => type === "road" && x === objects.standby.x && y === objects.standby.y);
      if (!parked) return;
      returnedAt = tick;
      return true;
    },
    roomMemory,
  );
  assert(refilled, "增援矿驳实际给 Extension 补能");
  assert(relievedAt !== undefined && returnedAt !== undefined, "库存回落后增援应交货并离开道路");
  console.log(`rcl5-mine-relief: spawn, reuse and split loads verified, parked at +${returnedAt} ticks after relief stopped at +${relievedAt}`);
}

async function main() {
  pathfinder.init(nativePathfinder, [{ room, terrain }]);
  const scenario = process.argv[3];
  if (!scenario || scenario === "construction") await checkConstruction();
  if (!scenario || scenario === "delivery") {
    await checkDelivery(650);
    await checkDelivery(0);
  }
  if (!scenario || scenario === "tower-supply") {
    await checkTowerBudget(34, 50);
    await checkTowerBudget(36, 30);
    await checkTowerBudget(40, 0);
    await checkRecurringTowerSupply();
    await checkTowerCarrierSpawn(50000, 1200, true);
    await checkTowerCarrierSpawn(200000, 1200, false);
    await checkTowerCarrierSpawn(50000, 900, false);
    await checkTowerCarrierSpawn(50000, 1200, false, true);
    await checkTowerCarrierWork();
    console.log("tower-supply: route budget, temporary staffing and retirement verified");
  }
  if (!scenario || scenario === "idle-builder") await checkIdleBuilder();
  if (!scenario || scenario === "remote-maintenance") await checkIdleBuilder(true);
  if (!scenario || scenario === "base-maintenance") await checkBaseMaintenance();
  if (!scenario || scenario === "rcl4-migration") {
    await checkRcl4Migration(false);
    await checkRcl4Migration(true);
    await checkMigrationParking();
    await checkRcl4Supply();
    await checkShortCarrierUnloading();
    console.log("rcl4-migration: extension priority, parking, controller upkeep and short-carrier unloading verified");
  }
  if (!scenario || scenario === "rcl4-recovery") {
    await checkRcl4Recovery();
    await checkMigrationStaffing(50);
    await checkMigrationStaffing(2000);
    console.log("rcl4-recovery: concurrent pickup, building, spawn refill and staffing limit verified");
  }
  if (!scenario || scenario === "carrier-support") {
    await checkCarrierSupport();
    console.log("carrier-support: distinct salvage targets, mineral storage, extension refill and controller return verified");
  }
  if (!scenario || scenario === "stationary-builder") {
    await checkStationaryBuilder();
    console.log("stationary-builder: one MOVE, container refill and repeat carrier delivery verified");
  }
  if (!scenario || scenario === "rcl5-builder-crew") await checkRcl5BuilderCrew();
  if (!scenario || scenario === "rcl5-mine-relief") await checkRcl5MineRelief();
  if (scenario === "live-migration") await checkLiveMigration();
  if (scenario === "live-rcl5") await checkLiveRcl5();
}

main();

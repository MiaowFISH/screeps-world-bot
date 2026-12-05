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

const code = fs.readFileSync(process.argv[2], "utf8");
const room = "E28S57";
const userId = "logistics-scenario";
const user = { _id: userId, username: userId, cpu: 100 };
const terrain = "0".repeat(2500);
const terrainBuffer = new SharedArrayBuffer(2500);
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

async function run(roomObjects, memory, ticks, inspect) {
  let userMemory = { userId, data: JSON.stringify({ creeps: memory }) };
  const codeTimestamp = 1;
  await vm.create({ userId, staticTerrainData: { buffer: terrainBuffer, roomOffsets: { [room]: 0 } }, staticTerrainDataSize: 2500, codeTimestamp });
  const { start } = vm.get(userId);
  const totals = new Map();
  const stats = { inc: (key, owner, amount) => totals.set(`${owner}:${key}`, (totals.get(`${owner}:${key}`) ?? 0) + amount) };
  for (let index = 0; index < ticks; index += 1) {
    const time = 100 + index;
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
    const scope = {
      roomObjects,
      roomTerrain: terrain,
      roomController: roomObjects.controller,
      gameTime: time,
      bulk: bulk("rooms.objects"),
      bulkUsers: bulk("users"),
      stats,
      eventLog,
    };
    const creeps = Object.values(userObjects).filter(({ type }) => type === "creep");
    for (const [id, object] of Object.entries(userObjects)) {
      const repair = result.intentsList[id]?.repair;
      if (object.type === "tower" && repair) towerRepair(object, repair, scope);
    }
    movement.init(roomObjects, terrain);
    for (const object of creeps) creepIntents(object, result.intentsList[object._id] ?? {}, scope);
    movement.check();
    for (const object of creeps) {
      movement.execute(object, scope);
      fatigue(object, -2 * object.body.filter(({ type }) => type === "move").length, scope);
      delete object._fatigue;
      delete object._oldFatigue;
    }
    inspect(index, result.intentsList, JSON.parse(userMemory.data));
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
  let recycled = false;
  await run(objects, memory, 65, (tick, intents, snapshot) => {
    if (tick === 0) assert.equal(objects.small.store.energy, 100, "小 Carrier 应从独立站位取满 100");
    if (!delivered && intents.small?.transfer?.id === "tower") {
      assert.deepEqual([objects.small.x, objects.small.y], [25, 22], "小 Carrier 应在路外卸货");
      delivered = true;
    }
    if (intents.spawn?.recycleCreep?.id === "small") {
      assert.equal(snapshot.creeps.small.towerCarrierRetiring, true);
      assert.ok(objects.feed.hits >= 178000, "实际维修应把缺口降到退出线");
      recycled = true;
    }
  });
  assert.ok(delivered, "小 Carrier 应完成补塔");
  assert.ok(recycled, "维修缺口收敛后应下达回收指令");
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
}

main();

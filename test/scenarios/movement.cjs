const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createRequire } = require("node:module");

const serverRequire = createRequire(`${process.cwd()}/package.json`);
process.env.DRIVER_MODULE = serverRequire.resolve("@screeps/driver");
const ivm = serverRequire("isolated-vm");
const driver = serverRequire("@screeps/driver");
const vm = serverRequire("@screeps/driver/lib/runtime/user-vm");
const pathfinder = serverRequire("@screeps/driver/lib/path-finder");
const nativePathfinder = serverRequire("@screeps/driver/native/build/Release/native.node");
const bulk = serverRequire("@screeps/driver/lib/bulk");
const movement = serverRequire("@screeps/engine/dist/processor/intents/movement");
const move = serverRequire("@screeps/engine/dist/processor/intents/creeps/move");
const fatigue = serverRequire("@screeps/engine/dist/processor/intents/creeps/_add-fatigue");

const roomName = "W8N8";
const terrain = "0".repeat(2500);
const terrainBuffer = new SharedArrayBuffer(2500);
const userId = "movement-scenario";
const user = { _id: userId, username: userId, cpu: 100 };
const code = fs.readFileSync(process.argv[2], "utf8");

function creep(name, x, y = 20) {
  return {
    _id: name,
    name,
    x,
    y,
    room: roomName,
    user: userId,
    type: "creep",
    body: [driver.constants.MOVE, driver.constants.WORK, driver.constants.WORK].map((type) => ({ type, hits: 100 })),
    hits: 300,
    hitsMax: 300,
    fatigue: 0,
    ageTime: 1500,
    store: {},
  };
}

async function run(name, ticks, codeTimestamp) {
  const road = Array.from({ length: 15 }, (_, index) => ({
    _id: `road${index}`,
    type: "road",
    room: roomName,
    x: 10 + index,
    y: 20,
    hits: 5000,
    hitsMax: 5000,
    nextDecayTime: 10000,
  }));
  const creeps = [creep("a", 16), creep("b", 17)];
  if (name === "terrain") creeps.push(creep("plain", 18, 19));
  if (name === "vacated") {
    for (let x = 18; x <= 21; x += 1) creeps.push(creep(`blocker${x}`, x));
  }
  const userObjects = Object.fromEntries(creeps.map((object) => [object._id, object]));
  const roomObjects = { ...userObjects, ...Object.fromEntries(road.map((object) => [object._id, object])) };
  let userMemory = { data: JSON.stringify({ scenario: name, creeps: {} }), userId };
  await vm.create({
    userId,
    staticTerrainData: { buffer: terrainBuffer, roomOffsets: { [roomName]: 0 } },
    staticTerrainDataSize: 2500,
    codeTimestamp,
  });
  const { start } = vm.get(userId);
  const trace = [];
  for (let time = 100; time < 100 + ticks; time += 1) {
    const data = {
      time,
      user,
      users: { [userId]: user },
      userObjects,
      roomObjects,
      userMemory,
      userCode: { main: code },
      userCodeTimestamp: codeTimestamp,
      rooms: { [roomName]: { _id: roomName } },
      roomStatusData: {},
      roomEventLog: {},
      accessibleRooms: JSON.stringify([roomName]),
      flags: [],
      consoleCommands: [],
      cpu: 100,
      cpuBucket: 10000,
      userPowerCreeps: {},
      transactions: { incoming: [], outgoing: [] },
      market: { orders: {}, history: {}, myOrders: [] },
      terminalConnectivity: null,
    };
    const tick = await start.apply(undefined, [new ivm.ExternalCopy(data).copyInto({ release: true })]);
    const result = await tick.apply(undefined, [], { result: { copy: true } });
    tick.release();
    assert.equal(result.type, "done", result.error);
    userMemory = result.memory;
    // 批量对象更新直接作用于场景数据，只有调用 execute 才会写入存储。
    const scope = { roomObjects, gameTime: time, bulk: bulk("rooms.objects") };
    movement.init(roomObjects, terrain);
    for (const object of creeps) {
      const intent = result.intentsList[object._id]?.move;
      if (intent) move(object, intent, scope);
    }
    movement.check();
    for (const object of creeps) {
      movement.execute(object, scope);
      fatigue(object, -2, scope);
      delete object._fatigue;
      delete object._oldFatigue;
    }
    trace.push(creeps.map(({ x, y }) => [x, y]));
  }
  console.log(name, JSON.stringify(trace.map(([a, b]) => [a, b])));
  return trace;
}

async function main() {
  pathfinder.init(nativePathfinder, [{ room: roomName, terrain }]);
  const swapped = [
    [17, 20],
    [16, 20],
  ];
  assert.deepEqual((await run("swap", 2, 1))[1], swapped);
  assert.deepEqual((await run("stalled-swap", 4, 2))[3], swapped);
  assert.deepEqual((await run("reverse-swap", 4, 3))[3], swapped);

  const vacated = await run("vacated", 6, 4);
  assert.deepEqual(
    vacated.slice(0, 3).map(([a]) => a),
    [
      [16, 20],
      [16, 20],
      [16, 20],
    ],
  );
  assert.notEqual(vacated[3][0][1], 20);
  assert.deepEqual(vacated[4][0], vacated[3][0]);
  assert.ok(vacated[4].slice(1).every(([, y]) => y !== 20));
  assert.deepEqual(vacated[5][0], [18, 20]);

  const reserved = await run("reserved", 3, 5);
  assert.notEqual(reserved[0][0][1], 20);
  assert.equal(reserved[2][0][1], 20);
  await run("terrain", 1, 6);
  vm.clear(userId);
}

main();

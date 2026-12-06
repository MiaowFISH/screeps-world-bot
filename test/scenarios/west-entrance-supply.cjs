const assert = require("node:assert/strict");

module.exports = async function checkEntranceSupply({ run, prepareEntrance, unit, findCreep, home, west, terrain }) {
  const names = Array.from({ length: 3 }, (_, index) => `entrance-carrier-${index}`);
  function prepareSupply(world, memory) {
    prepareEntrance(world);
    delete world[west].supply;
    delete memory.creeps.supply;
    const builder = unit("entrance-builder", 39, 7, [...Array.from({ length: 8 }, () => "work"), "carry", "carry", ...Array.from({ length: 8 }, () => "move")]);
    world[west][builder.name] = { ...builder, _id: builder.name, room: west };
    memory.creeps[builder.name] = { room: home, role: "Builder", westSupport: "entrance-builder" };
    for (const [index, name] of names.entries()) {
      const carrier = unit(name, 40 + index, 7, [...Array.from({ length: 13 }, () => "carry"), ...Array.from({ length: 13 }, () => "move")], 650);
      world[west][name] = { ...carrier, _id: name, room: west };
      memory.creeps[name] = { room: home, role: "Carrier", westSupport: "entrance-carrier" };
    }
    for (let tileX = 40; tileX <= 48; tileX += 1) {
      const roadId = `entrance-road-${tileX}`;
      world[west][roadId] = { _id: roadId, room: west, type: "road", x: tileX, y: 7, hits: 5000, hitsMax: 5000 };
    }
  }

  let active;
  let transfers = 0;
  const emptied = new Set();
  const positions = new Map(names.map((name, index) => [name, `${40 + index},7`]));
  let swaps = 0;
  await run(
    true,
    180,
    (time, world, memory, intents) => {
      const donors = Object.entries(intents).filter(([, actions]) => actions.transfer?.id === "entrance-builder");
      assert(donors.length <= 1, `tick ${time}: multiple carriers feeding builder: ${JSON.stringify(donors)}`);
      if (donors.length) {
        const [name] = donors[0];
        assert(!active || active === name || emptied.has(active), `tick ${time}: switched from ${active} to ${name} before emptying`);
        active = name;
        transfers += 1;
      }
      for (const name of names) {
        const creep = findCreep(world, name);
        if (creep?.store.energy === 0) emptied.add(name);
        if (creep?.room === west) {
          assert.equal(creep.y, 7, `tick ${time}: ${name} left the road to wait at ${creep.x},${creep.y}`);
          for (const other of names) {
            const predecessor = findCreep(world, other);
            if (other === name || predecessor?.room !== west) continue;
            if (positions.get(name) === `${predecessor.x},${predecessor.y}` && positions.get(other) === `${creep.x},${creep.y}`) swaps += 1;
          }
        }
      }
      for (const name of names) {
        const creep = findCreep(world, name);
        positions.set(name, creep?.room === west ? `${creep.x},${creep.y}` : undefined);
      }
      return emptied.size === names.length;
    },
    prepareSupply,
  );
  assert.equal(emptied.size, names.length, `only ${emptied.size} carriers emptied; transfers=${transfers}`);
  assert(swaps >= 4, `expected at least 2 position swaps, got ${swaps / 2}`);
  console.log(`Entrance road queue: ${transfers} transfers, all 3 carriers emptied in sequence, ${swaps / 2} position swaps`);

  const strandedName = "Carrier_E28S57_84710014";
  let recoveredAt;
  await run(
    true,
    60,
    (time, world) => {
      const creep = findCreep(world, strandedName);
      assert(creep, `${strandedName} disappeared before joining the road queue`);
      if (creep.y === 7) recoveredAt ??= time;
      if (recoveredAt !== undefined) assert.equal(creep.y, 7, `tick ${time}: ${strandedName} left the road again`);
      return recoveredAt !== undefined && time >= recoveredAt + 20;
    },
    (world, memory) => {
      prepareSupply(world, memory);
      const original = world[west][names[1]];
      delete world[west][names[1]];
      world[west][strandedName] = { ...original, name: strandedName, _id: strandedName, x: 40, y: 6 };
      memory.creeps[strandedName] = memory.creeps[names[1]];
      delete memory.creeps[names[1]];
      memory.rooms[home].westEntranceSupply = { activeCarrier: names[0] };
    },
  );
  assert(recoveredAt !== undefined, `${strandedName} remained in the swamp`);
  console.log(`Recovered ${strandedName} from 40,6 at tick ${recoveredAt}; it stayed in the road queue`);

  const departures = [];
  const arrivals = [];
  const departed = new Set();
  const previousRooms = new Map();
  const previousCargo = new Map(names.map((name) => [name, 650]));
  previousCargo.set(names[2], 150);
  const cycles = new Map();
  let cycleActive;
  await run(
    true,
    1000,
    (time, world, memory, intents) => {
      for (const [name, state] of Object.entries(memory.creeps)) {
        if (state.westSupport !== "entrance-carrier") continue;
        const creep = findCreep(world, name);
        if (!creep || creep.spawning) continue;
        if (state.westEntranceDeparted && !departed.has(name)) {
          const previous = departures.at(-1);
          assert(!previous || time - previous.time >= 17, `departures too close: ${JSON.stringify([previous, { name, time }])}`);
          assert.equal(previousCargo.get(name), 650, `tick ${time}: ${name} left before loading fully`);
          departures.push({ name, time });
          cycles.set(name, (cycles.get(name) ?? 0) + 1);
        }
        if (creep.room === west && previousRooms.get(name) === home) arrivals.push({ name, time });
        if (creep.room === home && previousRooms.get(name) === west) {
          assert.equal(creep.store.energy, 0, `tick ${time}: loaded carrier ${name} bounced back home`);
        }
        if (state.westEntranceDeparted) departed.add(name);
        else departed.delete(name);
        previousRooms.set(name, creep.room);
        previousCargo.set(name, creep.store.energy);
      }
      const donors = Object.entries(intents).filter(([, actions]) => actions.transfer?.id === "entrance-builder");
      assert(donors.length <= 1, `tick ${time}: multiple carriers feeding builder`);
      if (donors.length) {
        const [name] = donors[0];
        assert(!cycleActive || cycleActive === name, `tick ${time}: switched from ${cycleActive} to ${name} before emptying`);
        cycleActive = name;
      }
      if (cycleActive && !findCreep(world, cycleActive)?.store.energy) cycleActive = undefined;
      return names.every((name) => (cycles.get(name) ?? 0) >= 2);
    },
    (world, memory) => {
      prepareSupply(world, memory);
      const storage = Object.values(world[home]).find(({ type }) => type === "storage");
      const positions = [];
      for (let tileY = storage.y - 1; tileY <= storage.y + 1; tileY += 1) {
        for (let tileX = storage.x - 1; tileX <= storage.x + 1; tileX += 1) {
          if (Number(terrain[home][50 * tileY + tileX]) & 1) continue;
          if (Object.values(world[home]).some((object) => object.x === tileX && object.y === tileY && !["road", "rampart", "container"].includes(object.type)))
            continue;
          positions.push({ x: tileX, y: tileY });
        }
      }
      assert(positions.length >= names.length, "not enough home storage loading tiles");
      for (const [index, name] of names.entries()) {
        const creep = world[west][name];
        delete world[west][name];
        world[home][name] = { ...creep, ...positions[index], room: home };
        if (index === 2) world[home][name].store.energy = 150;
      }
    },
  );
  for (const name of names) assert((cycles.get(name) ?? 0) >= 2, `${name} failed to complete a supply cycle: ${JSON.stringify(departures)}`);
  assert(arrivals.length >= names.length, `not enough west arrivals: ${JSON.stringify(arrivals)}`);
  console.log(`Entrance recurring supply: departures=${JSON.stringify(departures)}, arrivals=${JSON.stringify(arrivals)}`);
};

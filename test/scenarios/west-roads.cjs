const assert = require("node:assert/strict");
const key = ({ x, y }) => `${x},${y}`;

module.exports = async function checkWestRoads({ run, unit, findCreep, home, west, terrain, works, reuse = true, cancel = false }) {
  assert(works, "Pass the exported WEST_ROAD_WORKS JSON after the scenario name");
  const followup = works.slice(1);
  const targets = new Set(followup.flatMap(({ roads }) => roads.map(key)));
  const existing = new Set(["8,19", "9,18", "38,24", "37,24"]);
  const builderBody = [...Array.from({ length: 8 }, () => "work"), "carry", "carry", ...Array.from({ length: 8 }, () => "move")];
  const carrierBody = [...Array.from({ length: 13 }, () => "carry"), ...Array.from({ length: 13 }, () => "move")];
  const initialNames = ["road-builder", ...Array.from({ length: 8 }, (_, index) => `road-carrier-${index}`)];
  const builtAt = new Map();
  const sites = new Map();
  const delivered = new Set();
  const worked = new Set();
  const retired = new Map();
  const expired = new Set();
  const namesById = new Map();
  let active;
  let activeObject;
  let completedAt;
  let cleanedAt;
  let cancelAt;
  let last;
  let originalBuilderWorks = 0;
  const inspect = (time, world, memory, intents) => {
    const objects = Object.values(world[west]);
    for (const room of [home, west]) {
      for (const object of Object.values(world[room])) {
        if (object.type === "creep") namesById.set(object._id, object.name);
      }
    }
    const built = new Set(objects.filter(({ type }) => type === "road").map(key));
    for (const work of followup) {
      if (work.roads.every((tile) => built.has(key(tile)))) builtAt.set(work.phase, builtAt.get(work.phase) ?? time);
    }
    for (const site of objects.filter(({ type }) => type === "constructionSite")) sites.set(site._id, site);
    const units = Object.entries(memory.creeps).filter(([, memory]) => memory.westSupport?.startsWith("entrance-"));
    const builders = units.filter(([, memory]) => memory.westSupport === "entrance-builder");
    for (const [name] of builders) {
      const builder = findCreep(world, name);
      const site = sites.get(intents[builder?._id]?.build?.id);
      if (!site || !targets.has(key(site))) continue;
      const phase = followup.find(({ roads }) => roads.some((tile) => key(tile) === key(site))).phase;
      worked.add(phase);
      if (name === "road-builder") originalBuilderWorks += 1;
      for (const previous of followup.slice(
        0,
        followup.findIndex((work) => work.phase === phase),
      )) {
        assert(builtAt.has(previous.phase), `tick ${time}: ${phase} started before ${previous.phase} completed`);
      }
    }
    for (const [id, actions] of Object.entries(intents)) {
      if (!actions.build) continue;
      const site = sites.get(actions.build.id);
      if (site && targets.has(key(site)) && memory.rooms[west]?.westEntrance) {
        assert.equal(memory.creeps[namesById.get(id)]?.westSupport, "entrance-builder", `local Worker took ${key(site)}`);
      }
    }
    if (activeObject?.store.energy === 0 || (activeObject && !findCreep(world, activeObject.name))) active = undefined;
    const builderIds = new Set(builders.map(([name]) => findCreep(world, name)?._id));
    const donors = Object.entries(intents).filter(([, actions]) => actions.transfer && builderIds.has(actions.transfer.id));
    assert(donors.length <= 1, `tick ${time}: multiple donors`);
    if (donors.length) {
      const [donor] = donors[0];
      if (active && active !== donor && activeObject && findCreep(world, activeObject.name)) {
        assert.equal(activeObject.store.energy, 0, `tick ${time}: changed donor before unloading ${active}`);
      }
      active = donor;
      activeObject = [...Object.values(world[home]), ...objects].find((object) => object._id === donor);
      delivered.add(activeObject.name);
    }
    if (cancel && worked.size > 0 && delivered.size > 0 && !cancelAt) {
      // 下一 tick 在 VM 输入里撤销开拓，模拟用户关闭开关。
      cancelAt = time;
    }
    if (!cancel && [...targets].every((tile) => built.has(tile))) completedAt ??= time;
    const done = completedAt || cancelAt;
    if (done && !memory.rooms[west]?.westEntrance && !memory.rooms[home]?.westEntranceSupply) cleanedAt ??= time;
    if (cleanedAt) {
      for (const [name] of units) {
        const creep = findCreep(world, name);
        if (creep?.room === home && creep.store.energy === 0 && !creep.spawning) retired.set(name, retired.get(name) ?? creep.ageTime);
      }
      for (const [name, expiry] of retired) {
        const creep = findCreep(world, name);
        if (time < expiry - 1) assert(creep, `retired ${name} destroyed early at ${time}, expiry=${expiry}`);
        if (!creep && time >= expiry - 1) expired.add(name);
      }
    }
    last = {
      time,
      built: [...targets].filter((tile) => built.has(tile)).length,
      builtAt: Object.fromEntries(builtAt),
      worked: [...worked],
      completedAt,
      cleanedAt,
      cancelAt,
      active: units.length,
      retired: retired.size,
      expired: expired.size,
      builder: builders.map(([name]) => {
        const creep = findCreep(world, name);
        return [name, creep?.room, creep && key(creep), creep?.store.energy];
      }),
      carriers: units
        .filter(([, memory]) => memory.westSupport === "entrance-carrier")
        .map(([name]) => {
          const creep = findCreep(world, name);
          return [name, creep?.room, creep && key(creep), creep?.store.energy];
        }),
    };
    if (time % 200 === 0) console.log(`[roads] ${JSON.stringify(last)}`);
    return Boolean(cleanedAt && retired.size > 0 && expired.size === retired.size && units.length === 0);
  };
  const prepare = (world, memory) => {
    for (const [id, object] of Object.entries(world[west])) {
      if (object.type === "road" && targets.has(key(object)) && !existing.has(key(object))) delete world[west][id];
    }
    for (const work of followup.slice(0, 2)) {
      for (const tile of work.roads) {
        if (existing.has(key(tile))) continue;
        const id = `existing-road-site-${key(tile)}`;
        const progressTotal = Number(terrain[west][50 * tile.y + tile.x]) & 2 ? 1500 : 300;
        world[west][id] = {
          _id: id,
          room: west,
          user: "west-expansion-scenario",
          type: "constructionSite",
          structureType: "road",
          ...tile,
          progress: 0,
          progressTotal,
        };
      }
    }
    if (!reuse) return;
    for (const [index, name] of initialNames.entries()) {
      const tile = works[0].lane[works[0].lane.length - 2 - index];
      const creep = unit(name, tile.x, tile.y, index === 0 ? builderBody : carrierBody, index === 0 ? 100 : 650);
      world[west][name] = { ...creep, _id: name, room: west };
      memory.creeps[name] = {
        room: home,
        role: index === 0 ? "Builder" : "Carrier",
        westSupport: index === 0 ? "entrance-builder" : "entrance-carrier",
        westEntranceDeparted: true,
      };
    }
    if (cancel) memory.rooms[home].westExpansion = true;
  };
  await run(true, 6500, inspect, prepare, (memory, time) => {
    if (cancelAt && time > cancelAt) memory.rooms[home].westExpansion = false;
  });
  assert(cleanedAt && retired.size > 0 && expired.size === retired.size, JSON.stringify(last));
  assert(delivered.size > 0, JSON.stringify(last));
  if (!cancel) {
    assert.equal(last.built, targets.size, JSON.stringify(last));
    assert.equal(worked.size, followup.length, JSON.stringify(last));
    if (reuse) assert(originalBuilderWorks > 0, "existing Builder did not continue working");
  }
  console.log(`Roads ${cancel ? "cancelled" : reuse ? "reused crew" : "new dispatch"}: ${JSON.stringify(last)}`);
};

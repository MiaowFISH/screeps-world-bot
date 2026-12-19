import { spawnSync } from "node:child_process";

import { CURRENT_MEMORY_VERSION } from "../src/memory.ts";
import { isRecord } from "./guards.ts";
import { loadDestination, uploadCode, type ScreepsConfig } from "./push.ts";
import { errorMessage, getGameTime, getMemory, getRoomObjects, requestJson, type MemoryLike, type RoomObject } from "./screeps-api.ts";

const ALLOWED_ROLES = ["Harvester", "Builder", "Upgrader", "Carrier", "Supplier", "Worker", "Claimer", "Pioneer"];
const ALLOWED_ROLE_SET = new Set(ALLOWED_ROLES);
const BODY_PART_COST: Readonly<Record<string, number>> = {
  tough: 10,
  move: 50,
  work: 100,
  carry: 50,
  attack: 80,
  ranged_attack: 150,
  heal: 250,
  claim: 600,
};

interface Options {
  dest: string;
  ticks: number;
  pollMs: number;
  rooms: string[];
  minBodyCost: number;
  minBodyParts: number;
  help: boolean;
}

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

interface CreepCountSample {
  time: number;
  count: number;
}

interface SpawnEnergySample {
  room: string;
  time: number;
  energy: number | null;
  spawning: string | null;
}

interface RoomEnergySample {
  room: string;
  time: number;
  energyAvailable: number | null;
  energyCapacityAvailable: number | null;
}

interface CreepBodySample {
  room: string;
  name: string;
  parts: number;
  cost: number;
}

interface BootstrapHarvester {
  name: string;
  room?: string;
  sourceId?: string;
  logisticsJob?: string;
  miningSpotSourceId?: string;
}

interface E2eReport {
  ok: boolean;
  destination: string;
  branch?: string;
  ticksRequested: number;
  roomsRequested: string[];
  stage: string;
  error?: string;
  build?: { durationMs: number; output: string };
  upload?: { bytes: number };
  timing?: { startedAt: string; durationMs: number };
  game?: {
    startTime: number;
    endTime: number;
    elapsedTicks: number;
    samples: CreepCountSample[];
  };
  memory?: {
    creepCount: number;
    roles: Record<string, number>;
    rooms: string[];
    invalidRoles: Array<{ name: string; role?: string }>;
    version?: number;
    stats?: {
      time?: number;
      cpu?: { used?: number; limit?: number; bucket?: number };
      creeps?: number;
      rooms?: Record<string, unknown>;
    };
    bootstraps: Array<{ room: string; harvesters: BootstrapHarvester[] }>;
  };
  spawn?: {
    found: boolean;
    rooms: string[];
    details: Array<{ room?: string; name?: string; spawning: string | null }>;
    energySamples: SpawnEnergySample[];
  };
  roomEnergySamples: RoomEnergySample[];
  bodies: CreepBodySample[];
  checks: Check[];
}

function parseOptions(argv: string[]): Options {
  const options: Options = {
    dest: "pserver",
    ticks: 30,
    pollMs: 500,
    rooms: [],
    minBodyCost: 800,
    minBodyParts: 12,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const next = (): string => {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`${argument} requires a value`);
      index += 1;
      return value;
    };
    if (argument === "--dest") {
      options.dest = next();
    } else if (argument === "--room") {
      options.rooms.push(next());
    } else if (argument === "--ticks") {
      const value = Number(next());
      if (!Number.isInteger(value) || value <= 0) throw new Error(`--ticks must be a positive integer`);
      options.ticks = value;
    } else if (argument === "--poll-ms") {
      const value = Number(next());
      if (!Number.isInteger(value) || value <= 0) throw new Error(`--poll-ms must be a positive integer`);
      options.pollMs = value;
    } else if (argument === "--min-body-cost") {
      const value = Number(next());
      if (!Number.isFinite(value) || value < 0) throw new Error(`--min-body-cost must be a non-negative number`);
      options.minBodyCost = value;
    } else if (argument === "--min-body-parts") {
      const value = Number(next());
      if (!Number.isInteger(value) || value < 0) throw new Error(`--min-body-parts must be a non-negative integer`);
      options.minBodyParts = value;
    } else if (argument === "--help" || argument === "-h") {
      options.help = true;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }
  return options;
}

function printUsage(): void {
  console.log(`Usage: bun scripts/e2e.ts [options]

Builds the bot, uploads it to a Screeps server, waits for Game.time to advance,
then asserts the live Memory, room energy, spawn energy and creep body state.

Options:
  --dest <name>            Destination from screeps.json (default: pserver)
  --ticks <n>              Ticks to wait for (default: 30)
  --poll-ms <n>            Poll interval in milliseconds (default: 500)
  --room <name>            Assert room state; repeatable
  --min-body-cost <n>      Minimum observed creep body cost (default: 800)
  --min-body-parts <n>     Minimum observed creep body part count (default: 12)
  --help, -h               Show this help

Never push to the public MMO from automation; verify on pserver first.`);
}

function getCreeps(memory: MemoryLike): Record<string, unknown> {
  return isRecord(memory.creeps) ? memory.creeps : {};
}

function countCreeps(memory: MemoryLike): number {
  return Object.keys(getCreeps(memory)).length;
}

function countRoles(memory: MemoryLike): { roles: Record<string, number>; invalidRoles: Array<{ name: string; role?: string }> } {
  const roles: Record<string, number> = {};
  const invalidRoles: Array<{ name: string; role?: string }> = [];
  for (const [name, value] of Object.entries(getCreeps(memory))) {
    const role = isRecord(value) && typeof value.role === "string" ? value.role : undefined;
    if (role) {
      roles[role] = (roles[role] ?? 0) + 1;
    }
    if (!role || !ALLOWED_ROLE_SET.has(role)) {
      invalidRoles.push({ name, role });
    }
  }
  return { roles, invalidRoles };
}

function addRoom(rooms: Set<string>, value: unknown): void {
  if (typeof value === "string" && value.length > 0) rooms.add(value);
}

function collectRooms(memory: MemoryLike): string[] {
  const rooms = new Set<string>();
  for (const value of Object.values(getCreeps(memory))) {
    if (!isRecord(value)) continue;
    addRoom(rooms, value.room);
    const move = value._move;
    if (isRecord(move)) {
      addRoom(rooms, move.room);
      if (isRecord(move.dest)) addRoom(rooms, move.dest.room);
    }
  }
  if (isRecord(memory.rooms)) {
    for (const room of Object.keys(memory.rooms)) addRoom(rooms, room);
  }
  return [...rooms].sort();
}

async function collectObservedRooms(config: ScreepsConfig, memory: MemoryLike): Promise<string[]> {
  const rooms = collectRooms(memory);
  if (rooms.length > 0) return rooms;

  const payload = await requestJson<unknown>(config, "api/user/world-start-room");
  if (!isRecord(payload) || payload.ok !== 1 || !Array.isArray(payload.room)) {
    throw new Error(`world-start-room API returned an unexpected payload: ${JSON.stringify(payload).slice(0, 500)}`);
  }
  const discovered = new Set<string>();
  for (const room of payload.room) addRoom(discovered, room);
  return [...discovered].sort();
}

function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

function runBuild(report: E2eReport): void {
  const started = performance.now();
  const result = spawnSync(process.execPath, ["run", "build"], { encoding: "utf8" });
  const durationMs = Math.round(performance.now() - started);
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  if (result.error) {
    throw new Error(`Failed to start build: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`Build failed with exit code ${result.status}:\n${output}`);
  }
  if (output) process.stderr.write(`${output}\n`);
  report.build = { durationMs, output };
  report.checks.push({ name: "build", ok: true, detail: `${durationMs} ms` });
}

function formatRoles(roles: Record<string, number>): string {
  const entries = Object.entries(roles).sort(([left], [right]) => left.localeCompare(right));
  return entries.length === 0 ? "none" : entries.map(([role, count]) => `${role}=${count}`).join(", ");
}

function recordCreepBodies(room: string, objects: RoomObject[], bodies: Map<string, CreepBodySample>): void {
  for (const creep of objects) {
    if (creep.type !== "creep" || !Array.isArray(creep.body)) continue;
    const parts = creep.body.map((part) => part.type).filter((type): type is string => typeof type === "string");
    const key = `${room}:${String(creep._id ?? creep.name ?? "?")}`;
    bodies.set(key, {
      room,
      name: typeof creep.name === "string" ? creep.name : "?",
      parts: parts.length,
      cost: parts.reduce((total, part) => total + (BODY_PART_COST[part] ?? 0), 0),
    });
  }
}

function formatBodies(bodies: CreepBodySample[]): string {
  return bodies
    .slice()
    .sort((left, right) => right.cost - left.cost || right.parts - left.parts)
    .slice(0, 5)
    .map((body) => `${body.name}(${body.parts}p/${body.cost})`)
    .join(", ");
}

function printSummary(report: E2eReport): void {
  const verdict = report.ok ? "PASS" : "FAIL";
  console.log(`E2E ${verdict} dest=${report.destination}${report.branch ? ` branch=${report.branch}` : ""}`);
  for (const check of report.checks) {
    console.log(`  [${check.ok ? "PASS" : "FAIL"}] ${check.name}: ${check.detail}`);
  }
  if (report.game) {
    console.log(`  Game.time ${report.game.startTime} -> ${report.game.endTime} (+${report.game.elapsedTicks} ticks, requested ${report.ticksRequested})`);
  }
  if (report.memory) {
    console.log(`  Memory.creeps: ${report.memory.creepCount} (${formatRoles(report.memory.roles)})`);
    if (report.memory.version !== undefined) console.log(`  Memory.version: ${report.memory.version}`);
    if (report.memory.stats) {
      console.log(`  Memory.stats: time=${String(report.memory.stats.time)} cpu.used=${String(report.memory.stats.cpu?.used)}`);
    }
    for (const bootstrap of report.memory.bootstraps) {
      console.log(`  Bootstrap ${bootstrap.room}: ${JSON.stringify(bootstrap.harvesters)}`);
    }
    if (report.memory.rooms.length > 0) console.log(`  Rooms: ${report.memory.rooms.join(", ")}`);
  }
  if (report.bodies.length > 0) {
    console.log(`  Creep bodies: max=${JSON.stringify(report.bodies.slice().sort((a, b) => b.cost - a.cost)[0])}`);
  }
  if (report.spawn) {
    if (report.spawn.found) {
      console.log(`  Spawns: ${report.spawn.details.map((spawn) => `${spawn.room}/${spawn.name ?? "?"} (${spawn.spawning ?? "idle"})`).join(", ")}`);
    } else {
      console.log("  Spawns: none found in observed rooms");
    }
    if (report.spawn.energySamples.length > 0) {
      const rooms = [...new Set(report.spawn.energySamples.map((sample) => sample.room))];
      for (const room of rooms) {
        const samples = report.spawn.energySamples.filter((sample) => sample.room === room);
        const values = samples.map((sample) => sample.energy).filter((energy): energy is number => typeof energy === "number");
        console.log(
          `  Spawn energy ${room}: min=${values.length > 0 ? Math.min(...values) : "none"} max=${values.length > 0 ? Math.max(...values) : "none"} samples=${samples.length} last=${JSON.stringify(samples[samples.length - 1])}`,
        );
      }
    }
  }
  if (report.roomEnergySamples.length > 0) {
    const rooms = [...new Set(report.roomEnergySamples.map((sample) => sample.room))];
    for (const room of rooms) {
      const samples = report.roomEnergySamples.filter((sample) => sample.room === room);
      const available = samples.map((sample) => sample.energyAvailable).filter((value): value is number => typeof value === "number");
      console.log(
        `  Room energy ${room}: available min=${available.length > 0 ? Math.min(...available) : "none"} max=${available.length > 0 ? Math.max(...available) : "none"} samples=${samples.length} last=${JSON.stringify(samples[samples.length - 1])}`,
      );
    }
  }
  if (report.error) console.log(`  Error: ${report.error}`);
}

async function main(): Promise<number> {
  let options: Options;
  try {
    options = parseOptions(process.argv.slice(2));
  } catch (error) {
    console.error(`Argument error: ${errorMessage(error)}`);
    printUsage();
    return 1;
  }
  if (options.help) {
    printUsage();
    return 0;
  }

  const startedAt = new Date();
  const startedMs = performance.now();
  const report: E2eReport = {
    ok: false,
    destination: options.dest,
    ticksRequested: options.ticks,
    roomsRequested: options.rooms,
    stage: "load-config",
    checks: [],
    roomEnergySamples: [],
    bodies: [],
  };

  try {
    const config = await loadDestination(options.dest);
    report.branch = config.branch;

    report.stage = "build";
    runBuild(report);

    report.stage = "upload";
    const upload = await uploadCode(options.dest);
    report.upload = { bytes: upload.bytes };
    report.checks.push({
      name: "upload",
      ok: true,
      detail: `${(upload.bytes / 1024).toFixed(1)} KiB to ${upload.destination} (${upload.branch})`,
    });

    report.stage = "observe";
    const startTime = await getGameTime(config);
    const initialMemory = await getMemory(config);
    const samples: CreepCountSample[] = [{ time: startTime, count: countCreeps(initialMemory) }];
    const spawnEnergySamples: SpawnEnergySample[] = [];
    const roomEnergySamples: RoomEnergySample[] = [];
    const bodyMap = new Map<string, CreepBodySample>();

    const sampleRequestedRoom = async (room: string, time: number, memory: MemoryLike): Promise<void> => {
      const { objects } = await getRoomObjects(config, room);
      const spawn = objects.find((object) => object.type === "spawn");
      const spawnEnergy = spawn && isRecord(spawn.store) && typeof spawn.store.energy === "number" ? spawn.store.energy : null;
      spawnEnergySamples.push({
        room,
        time,
        energy: spawnEnergy,
        spawning: spawn?.spawning?.name ?? null,
      });
      recordCreepBodies(room, objects, bodyMap);

      const stats = isRecord(memory.stats) ? memory.stats : undefined;
      const statsRooms = stats && isRecord(stats.rooms) ? stats.rooms : undefined;
      const roomStats = statsRooms && isRecord(statsRooms[room]) ? statsRooms[room] : undefined;
      roomEnergySamples.push({
        room,
        time,
        energyAvailable: roomStats && typeof roomStats.energyAvailable === "number" ? roomStats.energyAvailable : null,
        energyCapacityAvailable: roomStats && typeof roomStats.energyCapacityAvailable === "number" ? roomStats.energyCapacityAvailable : null,
      });
    };

    for (const room of options.rooms) {
      await sampleRequestedRoom(room, startTime, initialMemory);
    }

    const deadline = Date.now() + Math.max(60_000, options.ticks * 2000);
    let endTime = startTime;
    let endMemory = initialMemory;
    while (endTime - startTime < options.ticks) {
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for ${options.ticks} ticks (Game.time ${startTime} -> ${endTime}, samples: ${JSON.stringify(samples)})`);
      }
      await sleep(options.pollMs);
      endTime = await getGameTime(config);
      endMemory = await getMemory(config);
      samples.push({ time: endTime, count: countCreeps(endMemory) });
      for (const room of options.rooms) {
        await sampleRequestedRoom(room, endTime, endMemory);
      }
    }

    report.game = { startTime, endTime, elapsedTicks: endTime - startTime, samples };
    report.roomEnergySamples = roomEnergySamples;
    report.spawn = { found: false, rooms: [], details: [], energySamples: spawnEnergySamples };

    report.stage = "assert-time";
    report.checks.push({
      name: "time-advance",
      ok: endTime - startTime >= options.ticks,
      detail: `${startTime} -> ${endTime} (+${endTime - startTime}, requested ${options.ticks})`,
    });

    report.stage = "assert-memory";
    const creepCount = countCreeps(endMemory);
    const { roles, invalidRoles } = countRoles(endMemory);
    const rooms = await collectObservedRooms(config, endMemory);
    const memoryVersion = typeof endMemory.version === "number" ? endMemory.version : undefined;
    const stats = isRecord(endMemory.stats) ? endMemory.stats : undefined;
    const statsCpu = stats && isRecord(stats.cpu) ? stats.cpu : undefined;
    const statsRooms = stats && isRecord(stats.rooms) ? stats.rooms : undefined;
    const statsSummary = stats
      ? {
          time: typeof stats.time === "number" ? stats.time : undefined,
          cpu: statsCpu
            ? {
                used: typeof statsCpu.used === "number" ? statsCpu.used : undefined,
                limit: typeof statsCpu.limit === "number" ? statsCpu.limit : undefined,
                bucket: typeof statsCpu.bucket === "number" ? statsCpu.bucket : undefined,
              }
            : undefined,
          creeps: typeof stats.creeps === "number" ? stats.creeps : undefined,
          rooms: statsRooms,
        }
      : undefined;

    const bootstraps: Array<{ room: string; harvesters: BootstrapHarvester[] }> = [];
    for (const room of options.rooms) {
      const harvesters: BootstrapHarvester[] = [];
      for (const [name, value] of Object.entries(getCreeps(endMemory))) {
        if (!isRecord(value) || value.role !== "Harvester") continue;
        if (!name.includes(room)) continue;
        const miningSpot = isRecord(value.miningSpot) ? value.miningSpot : undefined;
        harvesters.push({
          name,
          room: typeof value.room === "string" ? value.room : undefined,
          sourceId: typeof value.sourceId === "string" ? value.sourceId : undefined,
          logisticsJob: typeof value.logisticsJob === "string" ? value.logisticsJob : undefined,
          miningSpotSourceId: miningSpot && typeof miningSpot.sourceId === "string" ? miningSpot.sourceId : undefined,
        });
      }
      bootstraps.push({ room, harvesters });
    }

    report.memory = {
      creepCount,
      roles,
      rooms,
      invalidRoles,
      version: memoryVersion,
      stats: statsSummary,
      bootstraps,
    };
    report.checks.push({
      name: "creeps-non-empty",
      ok: creepCount > 0,
      detail: `${creepCount} creep(s), roles: ${formatRoles(roles)}`,
    });
    report.checks.push({
      name: "memory-version",
      ok: memoryVersion === CURRENT_MEMORY_VERSION,
      detail: `Memory.version=${String(memoryVersion)} (expected ${CURRENT_MEMORY_VERSION})`,
    });
    report.checks.push({
      name: "memory-stats",
      ok:
        !!statsSummary &&
        typeof statsSummary.time === "number" &&
        !!statsSummary.cpu &&
        typeof statsSummary.cpu.used === "number" &&
        !!statsSummary.rooms &&
        options.rooms.every((room) => room in (statsSummary.rooms ?? {})),
      detail: statsSummary
        ? `time=${String(statsSummary.time)} cpu.used=${String(statsSummary.cpu?.used)} rooms=${Object.keys(statsSummary.rooms ?? {}).join(",") || "none"}`
        : "Memory.stats missing",
    });
    for (const bootstrap of bootstraps) {
      const assigned = bootstrap.harvesters.filter(
        (harvester) => harvester.sourceId || harvester.logisticsJob?.startsWith("mine-") || harvester.miningSpotSourceId,
      );
      report.checks.push({
        name: `harvester-bootstrap:${bootstrap.room}`,
        ok: assigned.length > 0,
        detail:
          bootstrap.harvesters.length === 0
            ? `no Harvester for ${bootstrap.room}`
            : `${assigned.length}/${bootstrap.harvesters.length} assigned: ${JSON.stringify(bootstrap.harvesters)}`,
      });
    }

    report.stage = "assert-roles";
    report.checks.push({
      name: "creep-roles-valid",
      ok: invalidRoles.length === 0,
      detail:
        invalidRoles.length === 0
          ? `all roles in ${ALLOWED_ROLES.join("/")}`
          : `invalid: ${invalidRoles.map((creep) => `${creep.name}=${String(creep.role)}`).join(", ")}`,
    });

    report.stage = "assert-spawn";
    const observed = new Set(rooms);
    if (options.rooms.length > 0 && !options.rooms.every((room) => observed.has(room))) {
      for (const room of options.rooms) observed.add(room);
    }
    const spawnRooms = [...observed].sort();
    const spawnDetails: Array<{ room?: string; name?: string; spawning: string | null }> = [];
    for (const room of spawnRooms) {
      const { objects } = await getRoomObjects(config, room);
      recordCreepBodies(room, objects, bodyMap);
      for (const object of objects) {
        if (object.type !== "spawn") continue;
        const spawning = object.spawning ? `${object.spawning.name ?? "?"} (${object.spawning.remainingTime ?? "?"}/${object.spawning.needTime ?? "?"})` : null;
        spawnDetails.push({ room: object.room ?? room, name: object.name, spawning });
      }
    }
    report.spawn = {
      found: spawnDetails.length > 0,
      rooms: spawnRooms,
      details: spawnDetails,
      energySamples: spawnEnergySamples,
    };
    report.bodies = [...bodyMap.values()];

    for (const room of options.rooms) {
      const samplesForRoom = spawnEnergySamples.filter((sample) => sample.room === room);
      const energyValues = samplesForRoom.map((sample) => sample.energy).filter((energy): energy is number => typeof energy === "number");
      const maximumEnergy = energyValues.length > 0 ? Math.max(...energyValues) : 0;
      const firstZeroIndex = samplesForRoom.findIndex((sample) => sample.energy === 0);
      const recoveredIndex =
        firstZeroIndex === -1
          ? -1
          : samplesForRoom.findIndex((sample, index) => index > firstZeroIndex && typeof sample.energy === "number" && sample.energy > 0);
      const zeroSamples = samplesForRoom.filter((sample) => sample.energy === 0);
      const spawningAtZero = zeroSamples.length > 0 && zeroSamples.every((sample) => sample.spawning !== null);
      const lastSample = samplesForRoom[samplesForRoom.length - 1];
      const stillSpawningAtEnd = !!lastSample && lastSample.spawning !== null;
      const recoversOrSpawning = firstZeroIndex === -1 || recoveredIndex !== -1 || (spawningAtZero && stillSpawningAtEnd);
      report.checks.push({
        name: `spawn-energy-positive:${room}`,
        ok: energyValues.length > 0 && maximumEnergy > 0,
        detail: `min=${energyValues.length > 0 ? Math.min(...energyValues) : "none"} max=${maximumEnergy} samples=${samplesForRoom.length}`,
      });
      report.checks.push({
        name: `spawn-energy-recovers:${room}`,
        ok: recoversOrSpawning,
        detail:
          firstZeroIndex === -1
            ? "no zero sample observed"
            : recoveredIndex !== -1
              ? `zero at Game.time ${samplesForRoom[firstZeroIndex].time}, recovered at Game.time ${samplesForRoom[recoveredIndex].time}`
              : spawningAtZero && stillSpawningAtEnd
                ? `zero during active spawn ${lastSample.spawning}, still spawning at window end`
                : `zero at Game.time ${samplesForRoom[firstZeroIndex].time}, not recovered and no active spawn at window end`,
      });

      const roomSamples = roomEnergySamples.filter((sample) => sample.room === room);
      const availableValues = roomSamples.map((sample) => sample.energyAvailable).filter((value): value is number => typeof value === "number");
      const capacityValues = roomSamples.map((sample) => sample.energyCapacityAvailable).filter((value): value is number => typeof value === "number");
      const firstRoomZeroIndex = roomSamples.findIndex((sample) => sample.energyAvailable === 0);
      const roomRecoveredAfterZero =
        firstRoomZeroIndex === -1 ||
        roomSamples.slice(firstRoomZeroIndex + 1).some((sample) => typeof sample.energyAvailable === "number" && sample.energyAvailable > 0);
      report.checks.push({
        name: `room-energy-positive:${room}`,
        ok: capacityValues.some((value) => value > 0) && availableValues.some((value) => value > 0),
        detail: `available min=${availableValues.length > 0 ? Math.min(...availableValues) : "none"} max=${availableValues.length > 0 ? Math.max(...availableValues) : "none"} capacity=${capacityValues.length > 0 ? Math.max(...capacityValues) : "none"} samples=${roomSamples.length}`,
      });
      report.checks.push({
        name: `room-energy-recovers:${room}`,
        ok: roomRecoveredAfterZero,
        detail:
          firstRoomZeroIndex === -1
            ? "no zero sample observed"
            : `zero at Game.time ${roomSamples[firstRoomZeroIndex].time}, recovered later: ${roomRecoveredAfterZero}`,
      });
    }

    const sortedBodies = report.bodies.slice().sort((left, right) => right.cost - left.cost || right.parts - left.parts);
    const largeBody = sortedBodies.find((body) => body.cost >= options.minBodyCost && body.parts >= options.minBodyParts);
    report.checks.push({
      name: "creep-large-body",
      ok: !!largeBody,
      detail: `observed=${report.bodies.length} threshold=${options.minBodyCost} energy/${options.minBodyParts} parts largest=[${formatBodies(report.bodies)}]`,
    });

    if (report.spawn.found) {
      const baseline = samples[0].count;
      const firstDropIndex = samples.findIndex((sample) => sample.count < baseline);
      let ok = true;
      let detail = `stayed >= ${baseline} across ${samples.length} sample(s)`;
      if (firstDropIndex !== -1) {
        const minCount = Math.min(...samples.map((sample) => sample.count));
        const finalCount = samples[samples.length - 1].count;
        const recovered = samples.slice(firstDropIndex + 1).some((sample) => sample.count >= baseline);
        const settled = finalCount === baseline - 1;
        ok = minCount >= baseline - 1 && (recovered || settled);
        detail = `dipped to ${minCount} at Game.time ${samples[firstDropIndex].time} (baseline ${baseline}), recovered=${recovered}, settled=${settled}, samples=${JSON.stringify(samples)}`;
      }
      report.checks.push({ name: "creeps-non-decreasing", ok, detail });
    }

    report.ok = report.checks.every((check) => check.ok);
    report.stage = "done";
  } catch (error) {
    report.error = errorMessage(error);
    report.checks.push({ name: report.stage, ok: false, detail: report.error });
    report.ok = false;
  }

  report.timing = { startedAt: startedAt.toISOString(), durationMs: Math.round(performance.now() - startedMs) };
  console.log(JSON.stringify(report, null, 2));
  printSummary(report);
  return report.ok ? 0 : 1;
}

process.exitCode = await main();

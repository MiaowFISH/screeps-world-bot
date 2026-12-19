import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CURRENT_MEMORY_VERSION } from "../src/memory.ts";
import { isRecord } from "./guards.ts";
import { loadDestination, type ScreepsConfig } from "./push.ts";
import {
  errorMessage,
  getAuthMe,
  getGameTime,
  getMemory,
  getOwnedRooms,
  getRoomObjects,
  getRoomTerrain,
  requestJson,
  getWorldStartRoom,
  type MemoryLike,
} from "./screeps-api.ts";

interface StageOptions {
  source: string;
  dest: string;
  rooms: string[];
  shard?: string;
  ticks: number;
  pollMs: number;
  ssh: string;
  serverDir: string;
  help: boolean;
}

interface SnapshotRoom {
  room: string;
  terrain: string;
  objects: Array<Record<string, unknown>>;
}

interface StageSnapshot {
  version: 1;
  fetchedAt: string;
  source: {
    host: string;
    shard: string;
    gameTime: number;
    userId: string;
    username?: string;
    cpu?: number;
  };
  targetUsername: string;
  code: string;
  memory: MemoryLike;
  rooms: SnapshotRoom[];
}

interface ApplySummary {
  ok: number;
  db: string;
  targetUser: { id: string; username: string };
  rooms: string[];
  terrainRooms: string[];
  objects: number;
  objectTypes: Record<string, number>;
  gameTime: number;
  memoryBytes: number;
  codeBytes: number;
  warnings: string[];
}

interface StageReport {
  ok: boolean;
  source: string;
  destination: string;
  shard?: string;
  sourceUsername?: string;
  targetUsername?: string;
  ticksRequested: number;
  stage: string;
  error?: string;
  snapshotFile?: string;
  backupFile?: string;
  apply?: ApplySummary;
  game?: { startTime: number; endTime: number; elapsedTicks: number };
  memory?: {
    version?: number;
    expectedVersion: number;
    creepCount: number;
    roles: Record<string, number>;
    rooms: string[];
    stats?: unknown;
  };
  code?: { bytes: number; activeMatches: boolean };
  timing?: { startedAt: string; durationMs: number };
  next?: string;
}

const USAGE = `Usage: bun scripts/stage-sync.ts [options]

Builds the bot, pulls a public MMO world snapshot (terrain, room objects and
Memory), replaces the private server's staging rooms, deploys the local build,
restarts the private server on Node 26, and observes fast ticks.

Options:
  --source <name>      MMO destination in screeps.json (default: default)
  --dest <name>        Private-server destination in screeps.json (default: pserver)
  --room <room>        Room to sync; repeatable (default: all MMO owned rooms)
  --shard <shard>      MMO shard (default: derived from world start room)
  --ticks <n>          Ticks to observe after restart (default: 60)
  --poll-ms <n>        Poll interval in milliseconds (default: 500)
  --ssh <user@host>    SSH target for the private server (default: root@<dest host>)
  --server-dir <dir>   Private-server directory (default: /root/screeps-world-server)
  --help, -h           Show this help

The script never pushes to the public MMO. After staging verification passes,
ask the user to run \`bun run push:default\` manually.`;

function parseOptions(argv: string[]): StageOptions {
  const options: StageOptions = {
    source: "default",
    dest: "pserver",
    rooms: [],
    ticks: 60,
    pollMs: 500,
    ssh: "",
    serverDir: "/root/screeps-world-server",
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
    switch (argument) {
      case "--source":
        options.source = next();
        break;
      case "--dest":
        options.dest = next();
        break;
      case "--room":
        options.rooms.push(next().toUpperCase());
        break;
      case "--shard":
        options.shard = next();
        break;
      case "--ticks": {
        const value = Number(next());
        if (!Number.isInteger(value) || value <= 0) throw new Error(`--ticks must be a positive integer`);
        options.ticks = value;
        break;
      }
      case "--poll-ms": {
        const value = Number(next());
        if (!Number.isInteger(value) || value <= 0) throw new Error(`--poll-ms must be a positive integer`);
        options.pollMs = value;
        break;
      }
      case "--ssh":
        options.ssh = next();
        break;
      case "--server-dir":
        options.serverDir = next();
        break;
      case "--help":
      case "-h":
        options.help = true;
        break;
      default:
        throw new Error(`Unknown argument: ${argument}`);
    }
  }
  return options;
}

function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function run(command: string, args: string[], options: { input?: string; encoding?: "utf8"; timeout?: number; maxBuffer?: number } = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    input: options.input,
    timeout: options.timeout ?? 120_000,
    maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
  });
  if (result.error) throw new Error(`Failed to run ${command}: ${result.error.message}`);
  return result;
}

function sshExec(sshTarget: string, remoteCommand: string, input?: string, timeout = 120_000): string {
  const result = run("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", sshTarget, remoteCommand], { input, timeout });
  if (result.status !== 0) {
    throw new Error(`ssh ${sshTarget} failed (exit ${result.status}): ${(result.stderr || result.stdout || "").trim().slice(0, 2000)}`);
  }
  return result.stdout;
}

function scpFile(sshTarget: string, localPath: string, remotePath: string): void {
  const relative = path.relative(process.cwd(), localPath).split(path.sep).join("/");
  const source = relative && !relative.startsWith("..") ? relative : localPath;
  const result = run("scp", ["-q", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", source, `${sshTarget}:${remotePath}`]);
  if (result.status !== 0) {
    throw new Error(`scp to ${sshTarget}:${remotePath} failed (exit ${result.status}): ${(result.stderr || result.stdout || "").trim().slice(0, 1000)}`);
  }
}

function lastJsonLine(output: string): string {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("{") && line.endsWith("}"));
  if (lines.length === 0) {
    throw new Error(`Remote apply returned no JSON summary: ${output.slice(0, 1000)}`);
  }
  return lines[lines.length - 1];
}

function runBuild(): void {
  const started = performance.now();
  const result = run(process.execPath, ["run", "build"]);
  const durationMs = Math.round(performance.now() - started);
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  if (result.status !== 0) {
    throw new Error(`Build failed with exit code ${result.status}:\n${output}`);
  }
  if (output) process.stderr.write(`${output}\n`);
  process.stderr.write(`Build ok (${durationMs} ms)\n`);
}

function countRoles(memory: MemoryLike): Record<string, number> {
  const roles: Record<string, number> = {};
  const creeps = isRecord(memory.creeps) ? memory.creeps : {};
  for (const value of Object.values(creeps)) {
    if (!isRecord(value)) continue;
    const role = typeof value.role === "string" ? value.role : undefined;
    if (role) roles[role] = (roles[role] ?? 0) + 1;
  }
  return roles;
}

function formatRoles(roles: Record<string, number>): string {
  const entries = Object.entries(roles).sort(([left], [right]) => left.localeCompare(right));
  return entries.length === 0 ? "none" : entries.map(([role, count]) => `${role}=${count}`).join(", ");
}

async function resolveShard(config: ScreepsConfig): Promise<string> {
  const startRoom = await getWorldStartRoom(config);
  const shard = startRoom?.split("/")[0];
  if (shard && shard.startsWith("shard")) return shard;
  const me = await getAuthMe(config);
  const cpuShard = me.cpuShard ? Object.keys(me.cpuShard)[0] : undefined;
  return cpuShard ?? "shard3";
}

async function pullSnapshot(options: StageOptions, sourceConfig: ScreepsConfig, destConfig: ScreepsConfig, code: string): Promise<StageSnapshot> {
  const sourceMe = await getAuthMe(sourceConfig);
  const sourceUsername = sourceMe.username ?? sourceConfig.username;
  const shard = options.shard ?? (await resolveShard(sourceConfig));
  const requestedRooms = options.rooms.length > 0 ? options.rooms : await getOwnedRooms(sourceConfig, shard);
  const rooms = [...new Set(requestedRooms.map((room) => room.toUpperCase()))].sort();
  if (rooms.length === 0) {
    throw new Error(`No rooms found for ${options.source} on ${shard}; pass --room`);
  }
  if (!destConfig.username) {
    throw new Error(`Destination ${options.dest} needs a username in screeps.json to map MMO ownership`);
  }

  const gameTime = await getGameTime(sourceConfig, shard);
  const memory = await getMemory(sourceConfig, shard);
  if (!isRecord(memory.creeps)) {
    throw new Error(`MMO Memory has no creeps object (${JSON.stringify(Object.keys(memory)).slice(0, 300)})`);
  }

  const snapshotRooms: SnapshotRoom[] = [];
  for (const room of rooms) {
    const terrain = await getRoomTerrain(sourceConfig, room, shard);
    const roomObjects = await getRoomObjects(sourceConfig, room, shard);
    const objects: Array<Record<string, unknown>> = [];
    for (const object of roomObjects.objects) {
      if (!isRecord(object) || typeof object._id !== "string" || typeof object.type !== "string") {
        throw new Error(`Room ${room} returned an invalid object: ${JSON.stringify(object).slice(0, 300)}`);
      }
      objects.push({ ...object, room: typeof object.room === "string" ? object.room : room });
    }
    snapshotRooms.push({ room, terrain: terrain.terrain, objects });
    process.stderr.write(`Pulled ${room}: ${objects.length} objects, terrain ${terrain.terrain.length} chars\n`);
  }

  return {
    version: 1,
    fetchedAt: new Date().toISOString(),
    source: {
      host: sourceConfig.hostname,
      shard,
      gameTime,
      userId: sourceMe._id,
      username: sourceUsername,
      cpu: typeof sourceMe.cpu === "number" ? sourceMe.cpu : undefined,
    },
    targetUsername: destConfig.username,
    code,
    memory,
    rooms: snapshotRooms,
  };
}

function stopPserver(sshTarget: string): void {
  const listGroupsCommand = `ps -eo pgid=,comm=,args= | awk '($2=="node" || $2=="node-MainThread") && index($0,"node_modules/@screeps/launcher/bin/screeps.js start") > 0 {print $1}' | sort -u`;
  const groups = sshExec(sshTarget, listGroupsCommand)
    .split(/\s+/)
    .filter((value) => /^\d+$/.test(value));
  const uniqueGroups = [...new Set(groups)];
  if (uniqueGroups.length > 0) {
    const specs = uniqueGroups.map((group) => `-${group}`).join(" ");
    sshExec(
      sshTarget,
      `kill -TERM -- ${specs} 2>/dev/null || true; sleep 2; kill -KILL -- ${specs} 2>/dev/null || true; sleep 1; echo STOPPED`,
      undefined,
      30_000,
    );
  }
  const remaining = sshExec(sshTarget, listGroupsCommand).trim();
  if (remaining) throw new Error(`Private server processes still running after stop: ${remaining}`);
}

async function waitForPserver(config: ScreepsConfig, label: string, timeoutMs = 40_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    try {
      const version = await requestJson<unknown>(config, "api/version");
      if (isRecord(version) && version.ok === 1) return;
      lastError = `unexpected version payload: ${JSON.stringify(version).slice(0, 300)}`;
    } catch (error) {
      lastError = errorMessage(error);
    }
    await sleep(500);
  }
  throw new Error(`${label} API did not become ready within ${timeoutMs} ms: ${lastError}`);
}

async function main(): Promise<number> {
  let options: StageOptions;
  try {
    options = parseOptions(process.argv.slice(2));
  } catch (error) {
    console.error(`Argument error: ${errorMessage(error)}`);
    console.error(USAGE);
    return 1;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }

  const startedAt = new Date();
  const startedMs = performance.now();
  const report: StageReport = {
    ok: false,
    source: options.source,
    destination: options.dest,
    ticksRequested: options.ticks,
    stage: "load-config",
  };

  try {
    const sourceConfig = await loadDestination(options.source);
    const destConfig = await loadDestination(options.dest);
    if (!sourceConfig.token) throw new Error(`Source ${options.source} has no persistent token`);
    if (!destConfig.token) throw new Error(`Destination ${options.dest} has no persistent token`);
    const sshTarget = options.ssh || `root@${destConfig.hostname}`;
    options.ssh = sshTarget;
    report.targetUsername = destConfig.username;

    report.stage = "build";
    runBuild();
    const code = await readFile("dist/main.cjs", "utf8");
    report.code = { bytes: Buffer.byteLength(code), activeMatches: false };

    report.stage = "pull-mmo";
    const snapshot = await pullSnapshot(options, sourceConfig, destConfig, code);
    report.shard = snapshot.source.shard;
    report.sourceUsername = snapshot.source.username;

    const snapshotDir = path.join(".cache", "staging");
    await mkdir(snapshotDir, { recursive: true });
    const stamp = startedAt.toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
    const snapshotFile = path.join(snapshotDir, `${snapshot.source.shard}-${stamp}.json`);
    await writeFile(snapshotFile, JSON.stringify(snapshot), "utf8");
    report.snapshotFile = snapshotFile;

    report.stage = "stop-pserver";
    stopPserver(sshTarget);

    report.stage = "backup-db";
    const backupStamp = startedAt.toISOString().replace(/[-:T]/g, "").slice(0, 14);
    const backupFile = sshExec(
      sshTarget,
      `cd ${shQuote(options.serverDir)} && base=db.json.bak-pre-stage-${backupStamp}; target="$base"; i=0; while [ -e "$target" ]; do i=$((i+1)); target="$base.$i"; done; cp -p db.json "$target" && echo "$target"`,
    ).trim();
    report.backupFile = backupFile;

    report.stage = "apply-snapshot";
    const helperLocal = fileURLToPath(new URL("./pserver-apply.cjs", import.meta.url));
    const helperRemote = `${options.serverDir}/.staging-apply.cjs`;
    const snapshotRemote = `${options.serverDir}/.staging-snapshot.json`;
    scpFile(sshTarget, helperLocal, helperRemote);
    scpFile(sshTarget, snapshotFile, snapshotRemote);
    const applyOutput = sshExec(
      sshTarget,
      `cd ${shQuote(options.serverDir)} && export NVM_DIR=/root/.nvm && . "$NVM_DIR/nvm.sh" && nvm use 26 >/dev/null 2>&1 && node .staging-apply.cjs < .staging-snapshot.json; status=$?; rm -f .staging-apply.cjs .staging-snapshot.json; exit $status`,
      undefined,
      180_000,
    );
    const applySummary = JSON.parse(lastJsonLine(applyOutput)) as ApplySummary;
    report.apply = applySummary;

    report.stage = "start-pserver";
    sshExec(
      sshTarget,
      `cd ${shQuote(options.serverDir)} && export NVM_DIR=/root/.nvm && . "$NVM_DIR/nvm.sh" && nvm use 26 >/dev/null && (setsid nohup node node_modules/@screeps/launcher/bin/screeps.js start > start.log 2>&1 < /dev/null &) ; echo STARTED`,
      undefined,
      20_000,
    );
    await waitForPserver(destConfig, options.dest);

    report.stage = "verify-active-code";
    const codePayload = await requestJson<unknown>(destConfig, `api/user/code?branch=${encodeURIComponent("$activeWorld")}`);
    const activeMain =
      isRecord(codePayload) && isRecord(codePayload.modules) && typeof codePayload.modules.main === "string" ? codePayload.modules.main : undefined;
    const activeMatches = activeMain === code;
    report.code = { bytes: Buffer.byteLength(code), activeMatches };
    if (!activeMatches) throw new Error("Active private-server code does not match local dist/main.cjs");

    report.stage = "observe-ticks";
    const startTime = await getGameTime(destConfig);
    if (startTime < snapshot.source.gameTime) {
      throw new Error(`Private server is at Game.time ${startTime}, older than snapshot ${snapshot.source.gameTime}; a stale server process is still running`);
    }
    let endTime = startTime;
    let endMemory = await getMemory(destConfig);
    const deadline = Date.now() + Math.max(60_000, options.ticks * 2000);
    while (endTime - startTime < options.ticks) {
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for ${options.ticks} ticks (Game.time ${startTime} -> ${endTime})`);
      }
      await sleep(options.pollMs);
      endTime = await getGameTime(destConfig);
      endMemory = await getMemory(destConfig);
    }
    report.game = { startTime, endTime, elapsedTicks: endTime - startTime };

    const roles = countRoles(endMemory);
    const stats = isRecord(endMemory.stats) ? endMemory.stats : undefined;
    const memoryVersion = typeof endMemory.version === "number" ? endMemory.version : undefined;
    report.memory = {
      version: memoryVersion,
      expectedVersion: CURRENT_MEMORY_VERSION,
      creepCount: isRecord(endMemory.creeps) ? Object.keys(endMemory.creeps).length : 0,
      roles,
      rooms: isRecord(endMemory.rooms) ? Object.keys(endMemory.rooms).sort() : [],
      stats,
    };
    if (memoryVersion !== CURRENT_MEMORY_VERSION) {
      throw new Error(`Memory.version=${String(memoryVersion)} after staging, expected ${CURRENT_MEMORY_VERSION}`);
    }

    report.next = `bun run e2e --dest ${options.dest} --ticks ${Math.max(60, options.ticks)} ${snapshot.rooms.map((room) => `--room ${room.room}`).join(" ")}`;
    report.ok = true;
    report.stage = "done";
  } catch (error) {
    report.error = errorMessage(error);
    report.ok = false;
  }

  report.timing = { startedAt: startedAt.toISOString(), durationMs: Math.round(performance.now() - startedMs) };
  console.log(JSON.stringify(report, null, 2));
  console.log(`Staging sync ${report.ok ? "PASS" : "FAIL"} ${options.source} -> ${options.dest}${report.backupFile ? ` backup=${report.backupFile}` : ""}`);
  if (report.apply) {
    console.log(
      `  Applied rooms=${report.apply.rooms.join(",")} objects=${report.apply.objects} memory=${report.apply.memoryBytes}B code=${report.apply.codeBytes}B target=${report.apply.targetUser.username}`,
    );
  }
  if (report.game) {
    console.log(`  Game.time ${report.game.startTime} -> ${report.game.endTime} (+${report.game.elapsedTicks} ticks)`);
  }
  if (report.memory) {
    console.log(
      `  Memory.version=${String(report.memory.version)} creeps=${report.memory.creepCount} roles=${formatRoles(report.memory.roles)} rooms=${report.memory.rooms.join(",")}`,
    );
  }
  if (report.error) console.log(`  Error: ${report.error}`);
  if (report.next) console.log(`  Next: ${report.next}`);
  if (!report.ok && report.backupFile) {
    console.log(`  Restore: cp ${report.backupFile} db.json && restart the private server`);
  }
  return report.ok ? 0 : 1;
}

process.exitCode = await main();

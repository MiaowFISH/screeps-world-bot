import { spawn, spawnSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, openSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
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
  local: boolean;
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
  externalUsers: Array<{ id: string; username: string; badge: Record<string, unknown>; gcl: number }>;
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
  mode?: "local" | "remote";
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
restarts the private server, and observes fast ticks. When the destination
hostname is loopback or --local is passed, operates on the local server
directory directly instead of SSH.

Options:
  --source <name>      MMO destination in screeps.json (default: default)
  --dest <name>        Private-server destination in screeps.json (default: pserver)
  --room <room>        Room to sync; repeatable (default: all MMO owned rooms)
  --shard <shard>      MMO shard (default: derived from world start room)
  --ticks <n>          Ticks to observe after restart (default: 60)
  --poll-ms <n>        Poll interval in milliseconds (default: 500)
  --local              Force the local private server directory
  --ssh <user@host>    SSH target for a remote private server (default: root@<dest host>)
  --server-dir <dir>   Private-server directory (default: server locally, /root/screeps-world-server remotely)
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
    serverDir: "",
    local: false,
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
      case "--local":
        options.local = true;
        break;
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
  if (options.local && options.ssh) throw new Error("--local and --ssh cannot be combined");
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

function run(command: string, args: string[], options: { input?: string; encoding?: "utf8"; timeout?: number; maxBuffer?: number; cwd?: string } = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    input: options.input,
    timeout: options.timeout ?? 120_000,
    maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
    cwd: options.cwd,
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

function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

function displayPath(filePath: string): string {
  const relative = path.relative(process.cwd(), filePath);
  const display = relative && !relative.startsWith("..") && !path.isAbsolute(relative) ? relative : filePath;
  return display.split(path.sep).join("/");
}

function resolveLocalNode(): string {
  const binary = process.platform === "win32" ? "node.exe" : "node";
  const result = run(binary, ["-v"], { timeout: 10_000 });
  if (result.status !== 0) {
    throw new Error(`Could not run local Node.js: ${(result.stderr || result.stdout || "").trim().slice(0, 500)}`);
  }
  const version = (result.stdout || "").trim();
  if (!version.startsWith("v26.")) {
    throw new Error(`Local private server requires Node.js 26, found ${version || "unknown"}`);
  }
  return binary;
}

function backupLocalDb(serverDir: string, stamp: string): string {
  const source = path.join(serverDir, "db.json");
  if (!existsSync(source)) throw new Error(`Local private-server database not found: ${source}`);
  const base = path.join(serverDir, `db.json.bak-pre-stage-${stamp}`);
  let target = base;
  let suffix = 0;
  while (existsSync(target)) {
    suffix += 1;
    target = `${base}.${suffix}`;
  }
  copyFileSync(source, target);
  return target;
}

function listLocalProcesses(): Array<{ pid: number; ppid: number; args: string }> {
  const result = run("ps", ["-eo", "pid=,ppid=,args="], { timeout: 15_000 });
  if (result.status !== 0) {
    throw new Error(`Could not list local processes: ${(result.stderr || result.stdout || "").trim().slice(0, 1000)}`);
  }
  return (result.stdout || "")
    .split(/\r?\n/)
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter((match): match is RegExpMatchArray => match !== null)
    .map((match) => ({ pid: Number(match[1]), ppid: Number(match[2]), args: match[3] }));
}

function stopLocalPserver(serverDir: string): void {
  if (process.platform === "win32") {
    const rootLiteral = serverDir.replace(/'/g, "''");
    const script = `
$root = [System.IO.Path]::GetFullPath('${rootLiteral}')
$all = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'")
$children = @($all | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($root, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 })
$targets = New-Object 'System.Collections.Generic.HashSet[int]'
foreach ($child in $children) {
  [void]$targets.Add([int]$child.ProcessId)
  foreach ($parent in $all) {
    if ([int]$parent.ProcessId -eq [int]$child.ParentProcessId -and $parent.CommandLine -like '*screeps.js start*') {
      [void]$targets.Add([int]$parent.ProcessId)
    }
  }
}
if ($targets.Count -gt 0) {
  Stop-Process -Id @($targets) -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 1200
}
$remaining = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($root, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 })
if ($remaining.Count -gt 0) {
  Write-Output ("REMAINING " + (($remaining | ForEach-Object { $_.ProcessId }) -join ","))
  exit 1
}
Write-Output "STOPPED"
`;
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    const result = run("pwsh", ["-NoProfile", "-EncodedCommand", encoded], { timeout: 30_000 });
    if (result.status !== 0) {
      throw new Error(`Failed to stop local private server: ${(result.stderr || result.stdout || "").trim().slice(0, 1000)}`);
    }
    return;
  }

  const collect = (): number[] => {
    const rows = listLocalProcesses();
    const pids = new Set<number>();
    for (const row of rows) {
      if (!row.args.includes(serverDir)) continue;
      pids.add(row.pid);
      for (const parent of rows) {
        if (parent.pid === row.ppid && parent.args.includes("node_modules/@screeps/launcher/bin/screeps.js start")) {
          pids.add(parent.pid);
        }
      }
    }
    return [...pids];
  };
  const initial = collect();
  if (initial.length > 0) {
    run("kill", ["-TERM", ...initial.map(String)], { timeout: 15_000 });
    run("sleep", ["2"]);
    const remaining = collect();
    if (remaining.length > 0) {
      run("kill", ["-KILL", ...remaining.map(String)], { timeout: 15_000 });
      run("sleep", ["1"]);
    }
  }
  const remaining = collect();
  if (remaining.length > 0) {
    throw new Error(`Local private server processes still running after stop: ${remaining.join(",")}`);
  }
}

function startLocalPserver(nodeBinary: string, serverDir: string): void {
  const logFd = openSync(path.join(serverDir, "start.log"), "w");
  try {
    const child = spawn(nodeBinary, ["node_modules/@screeps/launcher/bin/screeps.js", "start"], {
      cwd: serverDir,
      detached: true,
      stdio: ["ignore", logFd, logFd],
      windowsHide: true,
    });
    child.unref();
  } finally {
    closeSync(logFd);
  }
}

function lastJsonLine(output: string): string {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("{") && line.endsWith("}"));
  if (lines.length === 0) {
    throw new Error(`Apply returned no JSON summary: ${output.slice(0, 1000)}`);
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

  const externalOwnerIds = new Set<string>();
  for (const room of snapshotRooms) {
    for (const object of room.objects) {
      const owner = object.user;
      if (typeof owner !== "string" || owner === sourceMe._id || owner === "2" || owner === "3") continue;
      externalOwnerIds.add(owner);
    }
  }
  const externalUsers: StageSnapshot["externalUsers"] = [];
  for (const id of externalOwnerIds) {
    const payload = await requestJson<unknown>(sourceConfig, `api/user/find?id=${encodeURIComponent(id)}`);
    if (!isRecord(payload) || !isRecord(payload.user) || payload.user._id !== id || typeof payload.user.username !== "string") {
      throw new Error(`Could not resolve public owner ${id} to a user profile; private server remains untouched`);
    }
    const badge = isRecord(payload.user.badge) ? payload.user.badge : {};
    const gcl = typeof payload.user.gcl === "number" && Number.isFinite(payload.user.gcl) ? payload.user.gcl : 1;
    const localName = await requestJson<unknown>(destConfig, `api/user/find?username=${encodeURIComponent(payload.user.username)}`);
    if (isRecord(localName) && isRecord(localName.user) && localName.user._id !== id) {
      throw new Error(`Public owner ${payload.user.username} (${id}) conflicts with a different private-server user; private server remains untouched`);
    }
    const localId = await requestJson<unknown>(destConfig, `api/user/find?id=${encodeURIComponent(id)}`);
    if (isRecord(localId) && isRecord(localId.user) && localId.user.username !== payload.user.username) {
      throw new Error(`Private owner id ${id} has a different username; private server remains untouched`);
    }
    if (!isRecord(localName) || (!isRecord(localName.user) && localName.error !== "user not found")) {
      throw new Error(`Could not verify private owner name ${payload.user.username}; private server remains untouched`);
    }
    if (!isRecord(localId) || (!isRecord(localId.user) && localId.error !== "user not found")) {
      throw new Error(`Could not verify private owner id ${id}; private server remains untouched`);
    }
    externalUsers.push({ id, username: payload.user.username, badge, gcl });
    process.stderr.write(`Pulled external owner ${payload.user.username} (${id})\n`);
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
    externalUsers,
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
    const local = options.local || (!options.ssh && isLoopbackHostname(destConfig.hostname));
    const nodeBinary = local ? resolveLocalNode() : "";
    options.serverDir = local ? path.resolve(options.serverDir || "server") : options.serverDir || "/root/screeps-world-server";
    options.ssh = local ? "" : options.ssh || `root@${destConfig.hostname}`;
    report.mode = local ? "local" : "remote";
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
    if (local) stopLocalPserver(options.serverDir);
    else stopPserver(options.ssh);

    report.stage = "backup-db";
    const backupStamp = startedAt.toISOString().replace(/[-:T]/g, "").slice(0, 14);
    if (local) {
      report.backupFile = displayPath(backupLocalDb(options.serverDir, backupStamp));
    } else {
      report.backupFile = sshExec(
        options.ssh,
        `cd ${shQuote(options.serverDir)} && base=db.json.bak-pre-stage-${backupStamp}; target="$base"; i=0; while [ -e "$target" ]; do i=$((i+1)); target="$base.$i"; done; cp -p db.json "$target" && echo "$target"`,
      ).trim();
    }

    report.stage = "apply-snapshot";
    const helperLocal = fileURLToPath(new URL("./pserver-apply.cjs", import.meta.url));
    if (local) {
      const helperDest = path.join(options.serverDir, ".staging-apply.cjs");
      copyFileSync(helperLocal, helperDest);
      let applyOutput = "";
      try {
        const applyResult = run(nodeBinary, [".staging-apply.cjs"], {
          cwd: options.serverDir,
          input: await readFile(snapshotFile, "utf8"),
          timeout: 180_000,
        });
        if (applyResult.status !== 0) {
          throw new Error(`Local apply failed (exit ${applyResult.status}): ${(applyResult.stderr || applyResult.stdout || "").trim().slice(0, 2000)}`);
        }
        applyOutput = applyResult.stdout || "";
      } finally {
        await rm(helperDest, { force: true });
      }
      report.apply = JSON.parse(lastJsonLine(applyOutput)) as ApplySummary;
    } else {
      const helperRemote = `${options.serverDir}/.staging-apply.cjs`;
      const snapshotRemote = `${options.serverDir}/.staging-snapshot.json`;
      scpFile(options.ssh, helperLocal, helperRemote);
      scpFile(options.ssh, snapshotFile, snapshotRemote);
      const applyOutput = sshExec(
        options.ssh,
        `cd ${shQuote(options.serverDir)} && export NVM_DIR=/root/.nvm && . "$NVM_DIR/nvm.sh" && nvm use 26 >/dev/null 2>&1 && node .staging-apply.cjs < .staging-snapshot.json; status=$?; rm -f .staging-apply.cjs .staging-snapshot.json; exit $status`,
        undefined,
        180_000,
      );
      report.apply = JSON.parse(lastJsonLine(applyOutput)) as ApplySummary;
    }

    report.stage = "start-pserver";
    if (local) {
      startLocalPserver(nodeBinary, options.serverDir);
    } else {
      sshExec(
        options.ssh,
        `cd ${shQuote(options.serverDir)} && export NVM_DIR=/root/.nvm && . "$NVM_DIR/nvm.sh" && nvm use 26 >/dev/null && (setsid nohup node node_modules/@screeps/launcher/bin/screeps.js start > start.log 2>&1 < /dev/null &) ; echo STARTED`,
        undefined,
        20_000,
      );
    }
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
    const restoreTarget = report.mode === "local" ? displayPath(path.join(options.serverDir, "db.json")) : "db.json";
    console.log(`  Restore: cp ${report.backupFile} ${restoreTarget} && restart the private server`);
  }
  return report.ok ? 0 : 1;
}

process.exitCode = await main();

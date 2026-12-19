"use strict";

/**
 * Apply an MMO staging snapshot to the private server's LokiJS db.json.
 * Run on the private server while the game server is stopped:
 *   node .staging-apply.cjs [dbPath] < snapshot.json
 *
 * Snapshot shape is produced by scripts/stage-sync.ts. Room objects keep their
 * MMO ids (Memory references sourceId/construction ids), public owner id is
 * remapped to the private server target user, absolute tick fields remain valid
 * because gameTime is moved to the MMO snapshot tick, and Memory is stored in
 * the env collection under memory:<targetUserId>.
 */

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const zlib = require("node:zlib");
const loki = require("lokijs");

const NPC_USER_IDS = new Set(["2", "3"]);

function fail(message) {
  throw new Error(message);
}

function createId(used) {
  for (;;) {
    const id = crypto.randomBytes(8).toString("hex").slice(0, 15);
    if (!used.has(id)) {
      used.add(id);
      return id;
    }
  }
}

function loadDb(file) {
  const db = new loki(file, { autosave: false });
  return new Promise((resolve, reject) => {
    db.loadDatabase({}, (error) => (error ? reject(error) : resolve(db)));
  });
}

function saveDb(db) {
  return new Promise((resolve, reject) => {
    db.saveDatabase((error) => (error ? reject(error) : resolve()));
  });
}

function collection(db, name) {
  const coll = db.getCollection(name);
  if (!coll) fail(`collection ${name} missing`);
  return coll;
}

function validateSnapshot(snapshot) {
  if (!snapshot || snapshot.version !== 1) fail("unsupported snapshot version");
  if (!snapshot.source || typeof snapshot.source.gameTime !== "number") fail("snapshot.source.gameTime missing");
  if (typeof snapshot.source.userId !== "string") fail("snapshot.source.userId missing");
  if (typeof snapshot.targetUsername !== "string" || !snapshot.targetUsername) fail("snapshot.targetUsername missing");
  if (typeof snapshot.code !== "string" || !snapshot.code) fail("snapshot.code missing");
  if (!snapshot.memory || typeof snapshot.memory !== "object") fail("snapshot.memory missing");
  if (!Array.isArray(snapshot.rooms) || snapshot.rooms.length === 0) fail("snapshot.rooms empty");
  if (snapshot.externalUsers !== undefined && !Array.isArray(snapshot.externalUsers)) fail("snapshot.externalUsers must be an array");
  for (const user of snapshot.externalUsers || []) {
    if (!user || typeof user.id !== "string" || typeof user.username !== "string") fail("invalid external user entry");
    if (!user.badge || typeof user.badge !== "object" || typeof user.gcl !== "number" || !Number.isFinite(user.gcl)) {
      fail(`invalid external user profile: ${user.id}`);
    }
  }
  for (const room of snapshot.rooms) {
    if (!room || typeof room.room !== "string" || !room.room) fail("invalid room entry");
    if (typeof room.terrain !== "string" || !/^[0-3]{2500}$/.test(room.terrain)) fail(`invalid terrain for ${room.room}`);
    if (!Array.isArray(room.objects)) fail(`objects missing for ${room.room}`);
  }
}

async function main() {
  const dbPath = path.resolve(process.argv[2] || "db.json");
  if (!fs.existsSync(dbPath)) fail(`db not found: ${dbPath}`);
  const snapshot = JSON.parse(fs.readFileSync(0, "utf8"));
  validateSnapshot(snapshot);

  const db = await loadDb(dbPath);

  const users = collection(db, "users");
  let targetUser = users.findOne({ username: snapshot.targetUsername });
  if (!targetUser) {
    const lower = snapshot.targetUsername.toLowerCase();
    targetUser = users.find({}).find((user) => String(user.username || "").toLowerCase() === lower);
  }
  if (!targetUser) fail(`target user not found: ${snapshot.targetUsername}`);
  const targetUserId = String(targetUser._id);
  const sourceUserId = snapshot.source.userId;
  const mappedOwners = new Map();
  if (sourceUserId !== targetUserId) mappedOwners.set(sourceUserId, targetUserId);

  const now = Date.now();
  for (const external of snapshot.externalUsers || []) {
    if (external.id === sourceUserId || external.id === targetUserId) continue;
    const existingById = users.findOne({ _id: external.id });
    if (existingById) {
      if (existingById.usernameLower !== external.username.toLowerCase()) {
        fail(`external owner id ${external.id} already belongs to ${existingById.username}`);
      }
      continue;
    }
    const existingByName = users.findOne({ usernameLower: external.username.toLowerCase() });
    if (existingByName) {
      fail(`external owner name ${external.username} already belongs to id ${existingByName._id}`);
    }
    users.insert({
      _id: external.id,
      username: external.username,
      usernameLower: external.username.toLowerCase(),
      badge: external.badge,
      gcl: external.gcl,
      active: 0,
      bot: "",
      cpu: 0,
      cpuAvailable: 0,
      lastNotifyDate: 0,
      lastUsedCpu: 0,
      lastUsedDirtyTime: 0,
      registeredDate: new Date(now).toISOString(),
      rooms: [],
    });
  }

  const roomNames = snapshot.rooms.map((room) => room.room).sort();
  const objectCounts = {};
  const unknownUsers = new Set();
  const externalUserIds = new Set((snapshot.externalUsers || []).map((user) => user.id));

  const objects = collection(db, "rooms.objects");
  objects.clear();
  const usedObjectIds = new Set();
  let insertedObjects = 0;
  for (const room of snapshot.rooms) {
    for (const source of room.objects) {
      if (!source || typeof source !== "object") fail(`invalid object in ${room.room}`);
      if (typeof source._id !== "string" || !source._id) fail(`object missing _id in ${room.room}`);
      if (typeof source.type !== "string" || !source.type) fail(`object missing type in ${room.room}: ${source._id}`);
      if (usedObjectIds.has(source._id)) fail(`duplicate object _id: ${source._id}`);
      usedObjectIds.add(source._id);

      const doc = { ...source, room: room.room };
      if (Object.prototype.hasOwnProperty.call(doc, "user") && mappedOwners.has(doc.user)) {
        doc.user = mappedOwners.get(doc.user);
      }
      if (doc.reservation && typeof doc.reservation === "object" && mappedOwners.has(doc.reservation.user)) {
        doc.reservation = { ...doc.reservation, user: mappedOwners.get(doc.reservation.user) };
      }
      if (typeof doc.user === "string" && !NPC_USER_IDS.has(doc.user) && doc.user !== targetUserId && !externalUserIds.has(doc.user)) {
        unknownUsers.add(doc.user);
      }
      delete doc.$loki;
      delete doc.meta;
      objects.insert(doc);
      insertedObjects += 1;
      objectCounts[doc.type] = (objectCounts[doc.type] || 0) + 1;
    }
  }
  if (unknownUsers.size > 0) {
    fail(`objects reference unmapped user id(s): ${[...unknownUsers].join(", ")}`);
  }

  const rooms = collection(db, "rooms");
  for (const roomName of roomNames) {
    const existing = rooms.findOne({ _id: roomName });
    if (!existing) {
      rooms.insert({ _id: roomName, status: "normal", sourceKeepers: false, bus: false });
    } else if (existing.status !== "normal") {
      existing.status = "normal";
      rooms.update(existing);
    }
  }

  const terrainCol = collection(db, "rooms.terrain");
  const terrainRooms = new Set(roomNames);
  const terrainEntries = snapshot.rooms.map((room) => ({ room: room.room, terrain: room.terrain }));
  for (const extra of snapshot.neighborTerrain || []) {
    if (!extra || typeof extra.room !== "string" || typeof extra.terrain !== "string" || !/^[0-3]{2500}$/.test(extra.terrain)) {
      fail("invalid neighbor terrain entry");
    }
    terrainRooms.add(extra.room);
    terrainEntries.push({ room: extra.room, terrain: extra.terrain });
  }
  const usedTerrainIds = new Set(
    terrainCol
      .find({})
      .map((doc) => doc._id)
      .filter(Boolean),
  );
  for (const entry of terrainEntries) {
    for (const doc of terrainCol.find({ room: entry.room })) terrainCol.remove(doc);
    terrainCol.insert({
      _id: createId(usedTerrainIds),
      room: entry.room,
      terrain: entry.terrain,
      type: "terrain",
    });
  }

  for (const name of ["rooms.flags", "rooms.intents"]) {
    const coll = db.getCollection(name);
    if (coll) coll.clear();
  }

  const envCol = collection(db, "env");
  const envDoc = envCol.get(1);
  if (!envDoc || !envDoc.data || typeof envDoc.data !== "object") fail("env data document (loki 1) missing");
  const envData = envDoc.data;
  envData.gameTime = snapshot.source.gameTime;
  envData.tickRate = 100;
  envData.mainLoopPaused = "0";
  envData.activeRooms = roomNames;
  envData["memory:" + targetUserId] = JSON.stringify(snapshot.memory);
  let oldAccessible = [];
  try {
    const parsed = JSON.parse(envData.accessibleRooms || "[]");
    if (Array.isArray(parsed)) oldAccessible = parsed.filter((room) => typeof room === "string");
  } catch {
    oldAccessible = [];
  }
  envData.accessibleRooms = JSON.stringify([...new Set([...oldAccessible, ...roomNames, ...terrainRooms])].sort());
  envData.terrainData = zlib.deflateSync(Buffer.from(JSON.stringify(terrainCol.find({})))).toString("base64");
  envData.roomStatusData = JSON.stringify({ novice: {}, respawn: {}, closed: {} });
  delete envData.terminalGrid;
  for (const key of Object.keys(envData)) {
    if (/^(?:roomVisual|roomHistory|mapView|roomEventLog|scrScriptCachedData):/.test(key)) {
      delete envData[key];
    }
  }
  envCol.update(envDoc);

  const expirationDoc = envCol.get(2);
  if (expirationDoc && expirationDoc.data && typeof expirationDoc.data === "object") {
    for (const key of Object.keys(expirationDoc.data)) {
      if (/^(?:roomVisual|roomHistory|mapView|roomEventLog|scrScriptCachedData):/.test(key)) {
        delete expirationDoc.data[key];
      }
    }
    envCol.update(expirationDoc);
  }

  targetUser.rooms = roomNames;
  if (typeof snapshot.source.cpu === "number" && Number.isFinite(snapshot.source.cpu)) {
    targetUser.cpu = snapshot.source.cpu;
  }
  targetUser.active = 10000;
  users.update(targetUser);

  const codeCol = collection(db, "users.code");
  const activeRecords = codeCol.find({ user: targetUserId, activeWorld: true });
  if (activeRecords.length === 0) {
    codeCol.insert({
      user: targetUserId,
      branch: "default",
      modules: { main: snapshot.code },
      activeWorld: true,
      activeSim: true,
      timestamp: now,
    });
  } else {
    for (const record of activeRecords) {
      record.modules = { main: snapshot.code };
      record.timestamp = now;
      codeCol.update(record);
    }
  }

  await saveDb(db);

  const summary = {
    ok: 1,
    db: dbPath,
    targetUser: { id: targetUserId, username: targetUser.username },
    rooms: roomNames,
    terrainRooms: [...terrainRooms].sort(),
    objects: insertedObjects,
    objectTypes: objectCounts,
    gameTime: snapshot.source.gameTime,
    memoryBytes: Buffer.byteLength(JSON.stringify(snapshot.memory)),
    codeBytes: Buffer.byteLength(snapshot.code),
    warnings: snapshot.warnings || [],
  };
  process.stdout.write(`${JSON.stringify(summary)}\n`);
}

main().then(
  () => process.exit(0),
  (error) => {
    process.stderr.write(`pserver-apply failed: ${error && error.stack ? error.stack : error}\n`);
    process.exit(1);
  },
);

"use strict";

/**
 * Private-server mod: driver API required by @screeps/engine 4.4.3.
 *
 * Engine 4.4.3 added terminal nodes and terminal connectivity, but the published
 * @screeps/driver 5.3.0 does not provide:
 *   - driver.terminalNodes: node placement helpers from @screeps/common
 *   - driver.getTerminalGrid(): tick-start active-node component grid
 *   - the 6th getInterRoom() element and runtimeData.terminalConnectivity used
 *     by processor/global-intents/market.js and the player sandbox
 *
 * The grid is computed once per tick in the main process and stored in the
 * shared env store so processors and runners read the same tick-start snapshot.
 *
 * Install: copy to <server>/mods/engine-443-driver-compat.cjs and add
 * "mods/engine-443-driver-compat.cjs" to <server>/mods.json.
 */
function normalizeGrid(grid) {
  return {
    x: grid.x,
    y: grid.y,
    width: grid.width,
    height: grid.height,
    components: grid.components,
    ids: Array.from(grid.ids),
  };
}

module.exports = function (config) {
  if (!process.env.DRIVER_MODULE) return;

  const common = require("@screeps/common");
  const terminalNetwork = require("@screeps/engine/dist/terminal-network");
  const driver = require(process.env.DRIVER_MODULE);

  if (driver.__terminalNodeCompat) return;

  const db = common.storage.db;
  const env = common.storage.env;
  const GRID_KEY = "terminalGrid";
  const C = config.common.constants;

  driver.terminalNodes = config.common.terminalNodes || require("@screeps/common/lib/terminal-nodes");

  let lastGridJson = null;

  driver.getTerminalGrid = async function () {
    const [rooms, terminalNodes] = await Promise.all([
      db.rooms.find({}, { _id: true }),
      db["rooms.objects"].find({ type: C.STRUCTURE_TERMINAL_NODE }, { room: true, active: true }),
    ]);
    const activeRooms = Array.from(new Set(terminalNodes.filter((node) => node.active).map((node) => node.room)));
    const bounds = common.calcWorldBounds(rooms);
    const grid = normalizeGrid(terminalNetwork.buildGrid(activeRooms, bounds));
    const gridJson = JSON.stringify(grid);
    if (gridJson !== lastGridJson) {
      await env.set(GRID_KEY, gridJson);
      lastGridJson = gridJson;
    }
    return grid;
  };

  async function readTerminalGrid() {
    const raw = await env.get(GRID_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (error) {
      console.error(`[engine-443-driver-compat] failed to parse ${GRID_KEY}:`, error);
      return null;
    }
  }

  const originalGetInterRoom = driver.getInterRoom;
  driver.getInterRoom = function () {
    return originalGetInterRoom.apply(this, arguments).then(async (data) => {
      if (!data) return data;
      return [...data, await readTerminalGrid()];
    });
  };

  const runtimeData = require("@screeps/driver/lib/runtime/data");
  const originalRuntimeGet = runtimeData.get;
  runtimeData.get = function () {
    return originalRuntimeGet.apply(this, arguments).then(async (data) => {
      if (data) data.terminalConnectivity = await readTerminalGrid();
      return data;
    });
  };

  Object.defineProperty(driver, "__terminalNodeCompat", { value: true });
};

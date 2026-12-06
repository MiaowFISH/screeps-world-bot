import type { Coord } from "../room/build.js";
import { buildMovementMatrix, countBodyParts, moveCreepTo } from "../utils/path.js";

function range(a: Coord, b: Coord): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

export function pickSharedSupplyTile(carrier: Coord, first: Coord, second: Coord, tileCost: (tile: Coord) => number): Coord | undefined {
  let best: Coord | undefined;
  let bestCost = Infinity;
  for (let y = Math.max(1, first.y - 1, second.y - 1); y <= Math.min(48, first.y + 1, second.y + 1); y += 1) {
    for (let x = Math.max(1, first.x - 1, second.x - 1); x <= Math.min(48, first.x + 1, second.x + 1); x += 1) {
      const tile = { x, y };
      if (range(tile, first) === 0 || range(tile, second) === 0) continue;
      const cost = range(tile, carrier) + tileCost(tile);
      if (cost >= bestCost) continue;
      best = tile;
      bestCost = cost;
    }
  }
  return best;
}

const incoming = new Map<string, number>();
let deliveryTick = -1;

function free(builder: Creep): number {
  return builder.store.getFreeCapacity(RESOURCE_ENERGY) - (incoming.get(builder.id) ?? 0);
}

/** 有共同相邻格时原地轮流供料，每 tick 每只 carrier 提交一次 transfer。 */
export function runExpansionSupply(creep: Creep, builders: readonly Creep[], roads: ReadonlySet<string>): boolean {
  if (Game.time !== deliveryTick) {
    incoming.clear();
    deliveryTick = Game.time;
  }
  const targets = builders.filter((builder) => free(builder) > 0);
  if (targets.length === 0) return false;

  if (builders.length === 2 && range(builders[0].pos, builders[1].pos) <= 2) {
    const { moveParts, nonMoveParts } = countBodyParts(creep.body);
    const matrix = buildMovementMatrix(creep.room, moveParts, nonMoveParts);
    const tile = pickSharedSupplyTile(creep.pos, builders[0].pos, builders[1].pos, ({ x, y }) => {
      if (matrix.get(x, y) === 255) return Infinity;
      if ((x !== creep.pos.x || y !== creep.pos.y) && creep.room.lookForAt(LOOK_CREEPS, x, y).length > 0) return Infinity;
      return roads.has(`${x},${y}`) ? 10 : 0;
    });
    if (tile && range(creep.pos, tile) > 0) {
      moveCreepTo(creep, new RoomPosition(tile.x, tile.y, creep.room.name));
      return true;
    }
  }

  const target = targets.sort((a, b) => free(b) - free(a) || creep.pos.getRangeTo(a) - creep.pos.getRangeTo(b))[0];
  const amount = Math.min(free(target), creep.store[RESOURCE_ENERGY]);
  if (!creep.pos.isNearTo(target)) moveCreepTo(creep, target, { range: 1 });
  else if (creep.transfer(target, RESOURCE_ENERGY, amount) === OK) {
    incoming.set(target.id, (incoming.get(target.id) ?? 0) + amount);
    if (creep.memory.westSupport === "carrier") creep.memory.westDelivered = true;
  }
  return true;
}

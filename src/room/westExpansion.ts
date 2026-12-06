import { CreepRole, type WestSupport } from "../types.js";
import { isRoomEnabled } from "./config.js";
import { expansionRoadActive, nextExpansionCrew } from "./expansionRoad.js";
import { collectCountedMemories, type RoomState } from "./roomState.js";
import { WEST_HOME, WEST_ROOM } from "./westLayout.js";

export interface WestExpansion {
  state?: RoomState;
  workers: Creep[];
  open: boolean;
  handedOff: boolean;
  next?: WestSupport;
}

export const WEST_SUPPORT_ROLES: Readonly<Record<WestSupport, CreepRole>> = {
  scout: CreepRole.SCOUT,
  claimer: CreepRole.CLAIMER,
  carrier: CreepRole.CARRIER,
  builder: CreepRole.BUILDER,
};

export function westSupportBody(role: WestSupport): BodyPartConstant[] {
  if (role === "scout") return [MOVE];
  if (role === "claimer") return [CLAIM, MOVE, MOVE, MOVE];
  if (role === "carrier") return [...Array.from({ length: 4 }, () => CARRY), ...Array.from({ length: 12 }, () => MOVE)];
  return [WORK, WORK, WORK, CARRY, CARRY, ...Array.from({ length: 8 }, () => MOVE)];
}

export function collectWestExpansion(states: readonly RoomState[]): WestExpansion | undefined {
  const home = states.find(({ room }) => room.name === WEST_HOME);
  if (!home?.room.memory.westExpansion || !isRoomEnabled(Memory, WEST_ROOM)) return;
  const room = Game.rooms[WEST_ROOM];
  const state = states.find(({ room }) => room.name === WEST_ROOM);
  const workers = home.creeps.filter((creep) => !creep.spawning && creep.memory.westSupport);
  if (state && !state.spawns.some((spawn) => spawn.isActive())) delete state.room.memory.westLocalSupply;
  const handedOff = state?.room.memory.westLocalSupply === true;
  const controller = room?.controller;
  const owner = home.room.controller?.owner?.username;
  const canClaim = !controller || controller.my || (!controller.owner && (!controller.reservation || controller.reservation.username === owner));
  const hostiles = state?.hostiles ?? room?.find(FIND_HOSTILE_CREEPS);
  const open = canClaim && !handedOff && !expansionRoadActive(home) && !hostiles?.length;
  const plan: WestExpansion = { state, workers, open, handedOff };
  if (!open) return plan;

  const counts = collectCountedMemories(workers, home.spawningMemories);
  const count = (job: WestSupport) => counts.filter(({ westSupport }) => westSupport === job).length;
  if (!controller) {
    if (count("scout") === 0 && count("claimer") === 0 && count("builder") === 0) plan.next = "scout";
  } else if (!controller.my) {
    const owned = Object.values(Game.rooms).filter((visibleRoom) => visibleRoom.controller?.my).length;
    if (owned < Game.gcl.level && count("claimer") === 0) plan.next = "claimer";
  } else {
    const builders = count("builder");
    const carriers = count("carrier");
    if (builders === 0 || carriers === 0 || workers.some((creep) => creep.memory.westDelivered)) plan.next = nextExpansionCrew(builders, carriers);
  }
  return plan;
}

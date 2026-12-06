import { CreepRole, type WestDispatch } from "../types.js";
import { isRoomEnabled } from "./config.js";
import { expansionRoadActive } from "./expansionRoad.js";
import { collectCountedMemories, type RoomState } from "./roomState.js";
import { WEST_HOME, WEST_MINE_JOBS, WEST_ROOM } from "./westLayout.js";

export interface WestExpansion {
  state?: RoomState;
  open: boolean;
  handedOff: boolean;
  next?: WestDispatch;
}

export const WEST_SUPPORT_ROLES: Readonly<Record<WestDispatch["job"], CreepRole>> = {
  scout: CreepRole.SCOUT,
  claimer: CreepRole.CLAIMER,
  worker: CreepRole.WORKER,
};

export function westSupportBody(role: WestDispatch["job"], capacity: number): BodyPartConstant[] {
  if (role === "scout") return [MOVE];
  if (role === "claimer") return [CLAIM, MOVE, MOVE, MOVE];
  // 空载时每个 WORK 在沼泽产生 10 疲劳，配五个 MOVE；至少留一个 CARRY。
  const work = Math.min(5, Math.floor((capacity - 50) / 350));
  if (work < 1) return [];
  const carry = Math.min(2, Math.floor((capacity - work * 350) / 50));
  return [...Array.from({ length: work }, () => WORK), ...Array.from({ length: carry }, () => CARRY), ...Array.from({ length: work * 5 }, () => MOVE)];
}

function assignWestMines(memories: readonly CreepMemory[]) {
  const workers = memories.filter(({ westSupport }) => westSupport === "worker" || westSupport === "builder");
  const assigned = new Set(workers.flatMap(({ logisticsMine }) => (logisticsMine ? [logisticsMine] : [])));
  for (const memory of workers) {
    if (memory.westSupport === "builder") {
      memory.westSupport = "worker";
      memory.role = CreepRole.WORKER;
      delete memory.building;
      delete memory.miningSpot;
    }
    if (memory.logisticsMine) continue;
    const mine = WEST_MINE_JOBS.find((job) => !assigned.has(job)) ?? WEST_MINE_JOBS[0];
    memory.logisticsMine = mine;
    assigned.add(mine);
  }
  return assigned;
}

export function collectWestExpansion(states: readonly RoomState[]): WestExpansion | undefined {
  const home = states.find(({ room }) => room.name === WEST_HOME);
  if (!home?.room.memory.westExpansion || !isRoomEnabled(Memory, WEST_ROOM)) return;
  const room = Game.rooms[WEST_ROOM];
  const state = states.find(({ room }) => room.name === WEST_ROOM);
  if (state && !state.spawns.some((spawn) => spawn.isActive())) delete state.room.memory.westLocalSupply;
  const handedOff = state?.room.memory.westLocalSupply === true;
  const controller = room?.controller;
  const owner = home.room.controller?.owner?.username;
  const canClaim = !controller || controller.my || (!controller.owner && (!controller.reservation || controller.reservation.username === owner));
  const hostiles = state?.hostiles ?? room?.find(FIND_HOSTILE_CREEPS);
  const open = canClaim && !handedOff && !expansionRoadActive(home) && !hostiles?.length;
  const plan: WestExpansion = { state, open, handedOff };
  const memories = collectCountedMemories(home.creeps, home.spawningMemories);
  const mines = assignWestMines(memories);
  if (!open) return plan;

  if (!controller) {
    if (!memories.some(({ westSupport }) => westSupport === "scout" || westSupport === "claimer" || westSupport === "worker")) plan.next = { job: "scout" };
  } else if (!controller.my) {
    const owned = Object.values(Game.rooms).filter((visibleRoom) => visibleRoom.controller?.my).length;
    if (owned < Game.gcl.level && !memories.some(({ westSupport }) => westSupport === "claimer")) plan.next = { job: "claimer" };
  } else {
    const mine = WEST_MINE_JOBS.find((job) => !mines.has(job));
    if (mine) plan.next = { job: "worker", mine };
  }
  return plan;
}

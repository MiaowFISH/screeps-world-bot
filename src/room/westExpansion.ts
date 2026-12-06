import { CreepRole, type WestDispatch } from "../types.js";
import { getCarrierBody, getControllerKeeperBody, getWestMinerBody, getWorkerBody } from "../utils/body.js";
import { isRoomEnabled } from "./config.js";
import { needsControllerMaintenance } from "./controllerMaintenance.js";
import { expansionRoadActive } from "./expansionRoad.js";
import { collectCountedMemories, type RoomState } from "./roomState.js";
import { getWestEntranceBuilderBody, getWestEntranceCarrierBody, nextWestEntranceDispatch, westEntranceProgress } from "./westEntrance.js";
import { westEntranceLaneIndex } from "./westEntranceQueue.js";
import { selectWestEntranceCarrier } from "./westEntranceSupply.js";
import { WEST_HOME, WEST_MINE_JOBS, WEST_ROOM } from "./westLayout.js";
import { westMiningReady } from "./westMining.js";
import { collectWestSupportWork, WEST_SUPPORT_ROADS, type WestRoadWork } from "./westRoads.js";

export interface WestExpansion {
  state?: RoomState;
  open: boolean;
  handedOff: boolean;
  miningReady: boolean;
  entranceActive: boolean;
  roadWork?: WestRoadWork;
  entranceBuilder?: Creep;
  entranceCarrier?: Creep;
  entranceQueue?: readonly Creep[];
  next?: WestDispatch;
}

export const WEST_SUPPORT_ROLES: Readonly<Record<WestDispatch["job"], CreepRole>> = {
  scout: CreepRole.SCOUT,
  claimer: CreepRole.CLAIMER,
  worker: CreepRole.WORKER,
  miner: CreepRole.HARVESTER,
  "entrance-builder": CreepRole.BUILDER,
  "entrance-carrier": CreepRole.CARRIER,
  "mine-carrier": CreepRole.CARRIER,
  "controller-keeper": CreepRole.KEEPER,
};

export function westSupportBody(role: WestDispatch["job"], capacity: number): BodyPartConstant[] {
  if (role === "scout") return [MOVE];
  if (role === "claimer") return [CLAIM, MOVE, MOVE, MOVE];
  if (role === "entrance-builder") return getWestEntranceBuilderBody(capacity);
  if (role === "entrance-carrier") return getWestEntranceCarrierBody(capacity);
  if (role === "controller-keeper") return getControllerKeeperBody(capacity);
  if (role === "miner") return getWestMinerBody(capacity);
  if (role === "mine-carrier") return getCarrierBody(6, 3, capacity);
  return getWorkerBody(capacity);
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
  if (!home) return;
  if (!home.room.memory.westExpansion) {
    delete home.room.memory.westEntranceSupply;
    const westMemory = Memory.rooms[WEST_ROOM];
    if (westMemory?.westEntrance) delete westMemory.westEntrance;
    return;
  }
  if (!isRoomEnabled(Memory, WEST_ROOM)) return;
  const room = Game.rooms[WEST_ROOM];
  const state = states.find(({ room }) => room.name === WEST_ROOM);
  if (state && !state.spawns.some((spawn) => spawn.isActive())) delete state.room.memory.westLocalSupply;
  const miningReady = state !== undefined && westMiningReady(state);
  const handedOff = miningReady;
  const controller = room?.controller;
  const owner = home.room.controller?.owner?.username;
  const canClaim = !controller || controller.my || (!controller.owner && (!controller.reservation || controller.reservation.username === owner));
  const hostiles = state?.hostiles ?? room?.find(FIND_HOSTILE_CREEPS);
  const safe = canClaim && !hostiles?.length;
  const routeReady = !expansionRoadActive(home);
  const open = safe && routeReady && !handedOff;
  const plan: WestExpansion = { state, open, handedOff, miningReady, entranceActive: false };
  const memories = collectCountedMemories(home.creeps, home.spawningMemories);
  const mines = assignWestMines(memories);
  const localSpawnActive = state?.spawns.some((spawn) => spawn.isActive()) ?? false;
  const keeperActive =
    memories.some(({ westSupport }) => westSupport === "controller-keeper") ||
    (state?.creeps.some(({ spawning, memory }) => !spawning && memory.westJob === "controller-keeper") ?? false) ||
    (state?.spawningMemories.some(({ westJob }) => westJob === "controller-keeper") ?? false);
  const upgraderActive = (state?.west?.upgraders.length ?? 0) > 0 || (state?.spawningMemories.some(({ role }) => role === CreepRole.UPGRADER) ?? false);
  const downgradeCap = controller ? (CONTROLLER_DOWNGRADE[controller.level] ?? 0) : 0;
  if (
    safe &&
    state &&
    controller?.my &&
    !localSpawnActive &&
    !keeperActive &&
    !upgraderActive &&
    needsControllerMaintenance(controller.ticksToDowngrade, downgradeCap)
  ) {
    plan.next = { job: "controller-keeper" };
  }

  if (open && !plan.next) {
    if (!controller) {
      if (!memories.some(({ westSupport }) => westSupport === "scout" || westSupport === "claimer" || westSupport === "worker")) plan.next = { job: "scout" };
    } else if (!controller.my) {
      const owned = Object.values(Game.rooms).filter((visibleRoom) => visibleRoom.controller?.my).length;
      if (owned < Game.gcl.level && !memories.some(({ westSupport }) => westSupport === "claimer")) plan.next = { job: "claimer" };
    } else {
      const mine = WEST_MINE_JOBS.find((job) => !mines.has(job));
      if (mine) plan.next = { job: "worker", mine };
    }
  }

  if (miningReady && state && !plan.next) {
    const fixedMemory = [...memories, ...state.creeps.filter(({ spawning }) => !spawning).map(({ memory }) => memory), ...state.spawningMemories];
    const hasFixedJob = (job: "miner" | "mine-carrier", mine: (typeof WEST_MINE_JOBS)[number]) =>
      fixedMemory.some((memory) => (memory.westSupport === job || memory.westJob === job) && memory.logisticsMine === mine);
    const hasLegacyWorker = (mine: (typeof WEST_MINE_JOBS)[number]) =>
      fixedMemory.some((memory) => memory.westSupport === "worker" && memory.logisticsMine === mine);
    for (const mine of WEST_MINE_JOBS) {
      if (!hasLegacyWorker(mine) && !hasFixedJob("miner", mine)) {
        plan.next = { job: "miner", mine };
        break;
      }
    }
    if (!plan.next) {
      for (const mine of WEST_MINE_JOBS) {
        if (!hasFixedJob("mine-carrier", mine)) {
          plan.next = { job: "mine-carrier", mine };
          break;
        }
      }
    }
  }

  const westController = state?.room.controller;
  plan.roadWork = state && collectWestSupportWork(state);
  plan.entranceActive = safe && routeReady && !!plan.roadWork && westController?.my === true;
  if (plan.entranceActive) {
    if (!state!.room.memory.westEntrance) state!.room.memory.westEntrance = true;
    plan.entranceBuilder = home.creeps.find((creep) => !creep.spawning && creep.memory.westSupport === "entrance-builder");
    const supply = (home.room.memory.westEntranceSupply ??= {});
    const available = home.creeps.filter((creep) => !creep.spawning && creep.memory.westSupport === "entrance-carrier" && creep.room.name === WEST_ROOM);
    const builder = plan.entranceBuilder;
    supply.activeCarrier = selectWestEntranceCarrier(
      builder?.room.name === WEST_ROOM
        ? available.map((creep) => ({ name: creep.name, energy: creep.store[RESOURCE_ENERGY], range: creep.pos.getRangeTo(builder) }))
        : [],
      supply.activeCarrier,
    );
    plan.entranceCarrier = available.find(({ name }) => name === supply.activeCarrier);
    const waiting = available
      .filter((creep) => creep.store[RESOURCE_ENERGY] > 0 && creep.name !== supply.activeCarrier)
      .sort(
        (left, right) =>
          westEntranceLaneIndex(right.pos, plan.roadWork!.lane) - westEntranceLaneIndex(left.pos, plan.roadWork!.lane) || left.name.localeCompare(right.name),
      );
    plan.entranceQueue = plan.entranceCarrier ? [plan.entranceCarrier, ...waiting] : waiting;
    const builders = memories.filter(({ westSupport }) => westSupport === "entrance-builder").length;
    const carriers = memories.filter(({ westSupport }) => westSupport === "entrance-carrier").length;
    const progress = westEntranceProgress(state!, plan.roadWork!.phase === "entrance" ? undefined : WEST_SUPPORT_ROADS);
    const next = nextWestEntranceDispatch(builders, carriers, progress);
    if (next && !plan.next) plan.next = { job: next };
  } else if (state?.room.memory.westEntrance && westController?.my && !plan.roadWork) {
    delete state.room.memory.westEntrance;
  }
  if (!plan.entranceActive) delete home.room.memory.westEntranceSupply;
  return plan;
}

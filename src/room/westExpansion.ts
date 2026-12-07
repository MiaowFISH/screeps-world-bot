import { CreepRole, type WestDispatch } from "../types.js";
import {
  getWestBuilderBody,
  getWestMineCarrierBody,
  getWestMinerBody,
  getWestUpgraderBody,
  getWorkerBody,
  WEST_BUILDER_BODY_ENERGY,
  WEST_BUILDER_WORK,
  WEST_MINE_CARRIER_ENERGY,
  WEST_MINER_WORK,
  WEST_UPGRADER_BODY_ENERGY,
} from "../utils/body.js";
import { isRoomEnabled } from "./config.js";
import { expansionRoadActive } from "./expansionRoad.js";
import { collectCountedMemories, type RoomState } from "./roomState.js";
import { WEST_MINE_CARRIER_MIN_CARRY } from "./westEconomy.js";
import { getWestEntranceBuilderBody, getWestEntranceCarrierBody, nextWestEntranceDispatch, westEntranceProgress } from "./westEntrance.js";
import { westEntranceLaneIndex } from "./westEntranceQueue.js";
import { selectWestEntranceCarrier } from "./westEntranceSupply.js";
import { WEST_HOME, WEST_MINE_JOBS, WEST_ROOM, WEST_UPGRADE_STANDS } from "./westLayout.js";
import { westMiningReady } from "./westMining.js";
import { collectWestSupportWork, WEST_SUPPORT_ROADS, type WestRoadWork } from "./westRoads.js";

/** 跨房派遣预产提前量：覆盖母房孵化 + 沿通道走进西房的路程。 */
const WEST_MINER_LEAD = 110;
const WEST_CARRIER_LEAD = 110;
const WEST_UPGRADER_LEAD = 100;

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
  "mine-carrier": CreepRole.CARRIER,
  "west-builder": CreepRole.BUILDER,
  "west-upgrader": CreepRole.UPGRADER,
  "entrance-builder": CreepRole.BUILDER,
  "entrance-carrier": CreepRole.CARRIER,
};

export function westSupportBody(role: WestDispatch["job"], capacity: number): BodyPartConstant[] {
  if (role === "scout") return [MOVE];
  if (role === "claimer") return [CLAIM, MOVE, MOVE, MOVE];
  if (role === "entrance-builder") return getWestEntranceBuilderBody(capacity);
  if (role === "entrance-carrier") return getWestEntranceCarrierBody(capacity);
  if (role === "miner") return getWestMinerBody(capacity);
  if (role === "mine-carrier") return getWestMineCarrierBody(capacity);
  if (role === "west-builder") return getWestBuilderBody(capacity);
  if (role === "west-upgrader") return getWestUpgraderBody(capacity);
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

  if (state?.west) {
    state.west.inboundMineCarriers = memories.filter(({ westSupport }) => westSupport === "mine-carrier").length;
    state.west.inboundBuilders = memories.filter(({ westSupport }) => westSupport === "west-builder").length;
    state.west.inboundUpgraders = memories.filter(({ westSupport }) => westSupport === "west-upgrader").length;
  }

  const westController = state?.room.controller;
  plan.roadWork = state && collectWestSupportWork(state);
  plan.entranceActive = safe && routeReady && !!plan.roadWork && westController?.my === true;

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

  if (safe && routeReady && miningReady && state && !plan.next) {
    const liveWest = state.creeps.filter(({ spawning }) => !spawning);
    const westCap = state.room.energyCapacityAvailable;
    const hasLegacyWorker = (mine: (typeof WEST_MINE_JOBS)[number]) =>
      memories.some((memory) => memory.westSupport === "worker" && memory.logisticsMine === mine);
    const hasActiveMiner = (mine: (typeof WEST_MINE_JOBS)[number]) =>
      memories.some((memory) => memory.westSupport === "miner" && memory.logisticsMine === mine) ||
      liveWest.some(({ memory, ticksToLive }) => memory.westJob === "miner" && memory.logisticsMine === mine && (ticksToLive ?? Infinity) > WEST_MINER_LEAD) ||
      state.spawningMemories.some((memory) => memory.westJob === "miner" && memory.logisticsMine === mine);

    for (const mine of WEST_MINE_JOBS) {
      if (!hasLegacyWorker(mine) && !hasActiveMiner(mine)) {
        plan.next = { job: "miner", mine };
        break;
      }
    }

    if (!plan.next && westCap < WEST_MINE_CARRIER_ENERGY) {
      const hasInboundCarrier = memories.some((memory) => memory.westSupport === "mine-carrier");
      const hasLocalCarrier =
        liveWest.some(
          (creep) =>
            creep.memory.westJob === "mine-carrier" &&
            creep.getActiveBodyparts(CARRY) >= WEST_MINE_CARRIER_MIN_CARRY &&
            (creep.ticksToLive ?? Infinity) > WEST_CARRIER_LEAD,
        ) || state.spawningMemories.some((memory) => memory.westJob === "mine-carrier");
      if (!hasInboundCarrier && !hasLocalCarrier) plan.next = { job: "mine-carrier" };
    }

    const economy = state.west;
    if (!plan.next && !plan.entranceActive && economy) {
      if (westCap < WEST_BUILDER_BODY_ENERGY && economy.builderTargetCount > 0) {
        const builders =
          (economy.inboundBuilders ?? 0) +
          economy.builders.filter((creep) => creep.getActiveBodyparts(WORK) >= WEST_BUILDER_WORK).length +
          state.spawningMemories.filter(({ role }) => role === CreepRole.BUILDER).length;
        if (builders < economy.builderTargetCount) plan.next = { job: "west-builder" };
      }

      if (!plan.next && westCap < WEST_UPGRADER_BODY_ENERGY && economy.controllerBox) {
        const upgraders =
          (economy.inboundUpgraders ?? 0) +
          economy.upgraders.filter((creep) => creep.getActiveBodyparts(WORK) >= WEST_MINER_WORK && (creep.ticksToLive ?? Infinity) > WEST_UPGRADER_LEAD)
            .length +
          state.spawningMemories.filter(({ role }) => role === CreepRole.UPGRADER).length;
        if (upgraders < WEST_UPGRADE_STANDS.length) plan.next = { job: "west-upgrader" };
      }
    }
  }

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

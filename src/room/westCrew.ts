import { CreepRole } from "../types.js";
import type { RoomState } from "./roomState.js";
import type { WestEconomy } from "./westEconomy.js";
import { WEST_MINE_JOBS } from "./westLayout.js";

export const WEST_MINER_LEAD = 110;
export const WEST_CARRIER_LEAD = {
  "hub-carrier": 30,
  "mine-carrier": 70,
  "builder-carrier": 40,
  "controller-carrier": 45,
} as const;

export function compareByPartThenTtl(part: BodyPartConstant): (left: Creep, right: Creep) => number {
  return (left, right) =>
    right.getActiveBodyparts(part) - left.getActiveBodyparts(part) ||
    (right.ticksToLive ?? Infinity) - (left.ticksToLive ?? Infinity) ||
    left.name.localeCompare(right.name);
}

export function isUsableWestCarrier(creep: Creep): boolean {
  return creep.memory.role === CreepRole.CARRIER && creep.getActiveBodyparts(CARRY) > 0 && creep.getActiveBodyparts(MOVE) > 0;
}

export function reuseWestCrew(state: RoomState, economy: WestEconomy, live: readonly Creep[], hasBuffer: boolean): void {
  if (!economy.hub) return;
  const local = live.filter((creep) => creep.room.name === state.room.name);
  for (const job of WEST_MINE_JOBS) {
    const mine = economy.mines[job];
    if (!mine?.box) continue;
    const assigned = (memory: CreepMemory) => memory.westJob === "miner" && memory.logisticsMine === job;
    if (state.spawningMemories.some(assigned) || live.some((creep) => assigned(creep.memory) && (creep.ticksToLive ?? 0) > WEST_MINER_LEAD)) continue;
    const miner = local
      .filter(
        ({ memory, ticksToLive }) =>
          memory.role === CreepRole.HARVESTER && (!memory.westJob || memory.westJob === "bootstrap-harvester") && (ticksToLive ?? 0) > WEST_MINER_LEAD,
      )
      .filter((creep) => creep.getActiveBodyparts(WORK) >= 4 && creep.getActiveBodyparts(CARRY) > 0 && creep.getActiveBodyparts(MOVE) > 0)
      .sort(compareByPartThenTtl(WORK))[0];
    if (!miner) continue;
    miner.memory.westJob = "miner";
    miner.memory.logisticsMine = job;
    delete miner.memory.miningSpot;
    delete miner.memory.sourceId;
    delete miner.memory.working;
    delete miner.memory.stuck;
    mine.miner ??= miner;
  }

  const routes = [
    { job: "hub-carrier", crew: economy.hubCarriers, needed: true },
    { job: "mine-carrier", crew: economy.mineCarriers, needed: WEST_MINE_JOBS.some((job) => !!economy.mines[job]?.box) },
    { job: "builder-carrier", crew: economy.builderCarriers, needed: economy.builderTargetCount > 0 },
    { job: "controller-carrier", crew: economy.controllerCarriers, needed: !!economy.controllerBox },
  ] as const;
  let candidates: Creep[] | undefined;
  for (const route of routes) {
    const lead = WEST_CARRIER_LEAD[route.job];
    if (!route.needed || route.crew.some(({ ticksToLive }) => (ticksToLive ?? 0) > lead) || state.spawningMemories.some(({ westJob }) => westJob === route.job))
      continue;
    candidates ??= local.filter(isUsableWestCarrier).sort(compareByPartThenTtl(CARRY));
    const usable = candidates.filter(({ memory, ticksToLive }) => memory.westJob !== route.job && (ticksToLive ?? 0) > lead);
    const free = usable.find((creep) => {
      const previous = routes.find(({ job }) => job === creep.memory.westJob);
      if (!previous?.needed) return true;
      const backup = previous.crew.find(({ ticksToLive }) => (ticksToLive ?? 0) > WEST_CARRIER_LEAD[previous.job]);
      return previous.crew[0] !== creep && backup !== creep;
    });
    const starved = !hasBuffer && route.crew.length === 0 && (route.job === "hub-carrier" || route.job === "mine-carrier");
    const carrier =
      free ?? (starved ? usable.find(({ memory }) => memory.westJob === "builder-carrier" || memory.westJob === "controller-carrier") : undefined);
    if (!carrier) continue;
    const previous = routes.find(({ job }) => job === carrier.memory.westJob);
    const index = previous?.crew.indexOf(carrier) ?? -1;
    if (index >= 0) previous?.crew.splice(index, 1);
    carrier.memory.westJob = route.job;
    delete carrier.memory.logisticsMine;
    delete carrier.memory.stuck;
    route.crew.push(carrier);
    route.crew.sort(compareByPartThenTtl(CARRY));
  }
}

import { CreepRole, type WestJob } from "../types.js";
import {
  getBodyCost,
  getCarrierBody,
  getCreepBody,
  getWestBuilderBody,
  getWestMineCarrierBody,
  getWestMinerBody,
  getWestUpgraderBody,
  WEST_BUILDER_BODY_ENERGY,
  WEST_MINER_BODY_ENERGY,
  WEST_UPGRADER_BODY_ENERGY,
} from "../utils/body.js";
import { SPAWN_ENERGY_RESERVE } from "./energy.js";
import { sameTile, type MineJob } from "./logisticsLayout.js";
import type { RoomState } from "./roomState.js";
import { collectWestBuildSites, planWestBuilderStations, westBuilderTargetCount, type WestBuilderStation } from "./westBuilderStations.js";
import { compareByPartThenTtl, isUsableWestCarrier, reuseWestCrew, WEST_CARRIER_LEAD, WEST_MINER_LEAD } from "./westCrew.js";
import { WEST_CONTROLLER_BOX, WEST_HUB, WEST_MINE_JOBS, WEST_MINES, WEST_ROOM, WEST_UPGRADE_STANDS } from "./westLayout.js";

interface WestMine {
  source: Source;
  box?: StructureContainer;
  miner?: Creep;
}

export interface WestEconomy {
  mines: Partial<Record<MineJob, WestMine>>;
  hub?: StructureContainer;
  controllerBox?: StructureContainer;
  buildSites: ConstructionSite[];
  builderTargetCount: number;
  builderStations: WestBuilderStation[];
  builders: Creep[];
  upgraders: Creep[];
  mineCarriers: Creep[];
  hubCarriers: Creep[];
  builderCarriers: Creep[];
  controllerCarriers: Creep[];
}

function compareUpgraders(left: Creep, right: Creep): number {
  return right.getActiveBodyparts(WORK) - left.getActiveBodyparts(WORK) || left.name.localeCompare(right.name);
}

export function collectWestEconomy(state: RoomState): WestEconomy {
  const boxAt = (tile: { x: number; y: number }) => state.containers.find(({ pos }) => sameTile(pos, tile));
  const live = state.creeps.filter(({ spawning, memory }) => !spawning && !memory.westSupport);
  const mines: WestEconomy["mines"] = {};
  for (const job of WEST_MINE_JOBS) {
    const plan = WEST_MINES[job];
    const source = state.sources.find(({ pos }) => sameTile(pos, plan.source));
    if (!source) continue;
    const miners = live
      .filter(({ memory }) => memory.westJob === "miner" && memory.logisticsMine === job)
      .sort((left, right) => (left.ticksToLive ?? Infinity) - (right.ticksToLive ?? Infinity) || left.name.localeCompare(right.name));
    const miner = miners.find(({ pos }) => sameTile(pos, plan.box)) ?? miners[0];
    mines[job] = { source, box: boxAt(plan.box), miner };
  }
  const buildSites = collectWestBuildSites(state);
  const builderTargetCount = westBuilderTargetCount(buildSites);
  const builders = live.filter(({ memory }) => memory.role === CreepRole.BUILDER).sort(compareByPartThenTtl(WORK));
  const upgraders = live.filter(({ memory }) => memory.role === CreepRole.UPGRADER).sort(compareUpgraders);
  const carriers = live.filter(isUsableWestCarrier).sort(compareByPartThenTtl(CARRY));
  const mineCarriers = carriers.filter(({ memory }) => memory.westJob === "mine-carrier");
  const hubCarriers = carriers.filter(({ memory }) => memory.westJob === "hub-carrier");
  const builderCarriers = carriers.filter(({ memory }) => memory.westJob === "builder-carrier");
  const controllerCarriers = carriers.filter(({ memory }) => memory.westJob === "controller-carrier");
  const builderStations = planWestBuilderStations(state, builders, buildSites, builderTargetCount);
  return {
    mines,
    hub: boxAt(WEST_HUB),
    controllerBox: boxAt(WEST_CONTROLLER_BOX),
    buildSites,
    builderTargetCount,
    builderStations,
    builders,
    upgraders,
    mineCarriers,
    hubCarriers,
    builderCarriers,
    controllerCarriers,
  };
}

function hasWestEnergyBuffer(state: RoomState, economy: WestEconomy): boolean {
  return !!economy.hub && (economy.hub.store[RESOURCE_ENERGY] > 0 || (state.room.storage?.store[RESOURCE_ENERGY] ?? 0) > 0);
}

function hasWestMineSupply(state: RoomState, economy: WestEconomy): boolean {
  if (!economy.hub) return false;
  return WEST_MINE_JOBS.some((job) => {
    const mine = economy.mines[job];
    if (!mine?.box) return false;
    if (mine.miner || mine.box.store[RESOURCE_ENERGY] > 0) return true;
    return state.spawningMemories.some((memory) => memory.westJob === "miner" && memory.logisticsMine === job);
  });
}

export function westProductionSupplied(state: RoomState, economy: WestEconomy): boolean {
  return economy.hubCarriers.length > 0 && (hasWestEnergyBuffer(state, economy) || (economy.mineCarriers.length > 0 && hasWestMineSupply(state, economy)));
}

interface WestAssignment {
  role: CreepRole;
  job?: WestJob;
  mine?: MineJob;
  emergency?: boolean;
}

function nextAssignment(state: RoomState, economy: WestEconomy, live: readonly Creep[], hasBuffer: boolean): WestAssignment | undefined {
  const hasJob = (job: WestJob, lead = 0) =>
    live.some(({ memory, ticksToLive }) => memory.westJob === job && (ticksToLive ?? Infinity) > lead) ||
    state.spawningMemories.some((memory) => memory.westJob === job);
  const needsCarrier = (job: keyof typeof WEST_CARRIER_LEAD, staff: Creep[], lead = 0) =>
    !staff.some(({ ticksToLive }) => (ticksToLive ?? Infinity) > lead) && !state.spawningMemories.some(({ westJob }) => westJob === job);
  const mineSupply = hasWestMineSupply(state, economy);
  if ((hasBuffer || mineSupply) && needsCarrier("hub-carrier", economy.hubCarriers)) {
    return { role: CreepRole.CARRIER, job: "hub-carrier", emergency: true };
  }
  if (mineSupply && needsCarrier("mine-carrier", economy.mineCarriers)) {
    return { role: CreepRole.CARRIER, job: "mine-carrier", emergency: !hasBuffer };
  }

  const capacity = state.room.energyCapacityAvailable;
  if (economy.hub && capacity >= WEST_MINER_BODY_ENERGY && (mineSupply || hasBuffer || state.room.energyAvailable >= WEST_MINER_BODY_ENERGY)) {
    for (const mine of WEST_MINE_JOBS) {
      if (!economy.mines[mine]?.box) continue;
      const assigned = ({ westJob, logisticsMine }: CreepMemory) => westJob === "miner" && logisticsMine === mine;
      if (state.spawningMemories.some(assigned)) continue;
      if (live.some(({ memory, ticksToLive }) => assigned(memory) && (ticksToLive ?? Infinity) > WEST_MINER_LEAD)) continue;
      return { role: CreepRole.HARVESTER, job: "miner", mine };
    }
  }
  if (!hasBuffer && !mineSupply && !hasJob("bootstrap-harvester")) {
    return { role: CreepRole.HARVESTER, job: "bootstrap-harvester", emergency: true };
  }
  if (economy.hub && needsCarrier("hub-carrier", economy.hubCarriers, WEST_CARRIER_LEAD["hub-carrier"])) {
    return { role: CreepRole.CARRIER, job: "hub-carrier" };
  }
  if (
    economy.hub &&
    WEST_MINE_JOBS.some((job) => economy.mines[job]?.box) &&
    needsCarrier("mine-carrier", economy.mineCarriers, WEST_CARRIER_LEAD["mine-carrier"])
  ) {
    return { role: CreepRole.CARRIER, job: "mine-carrier" };
  }
  if (economy.hub && !hasBuffer) return;

  if (economy.hub && economy.builderTargetCount > 0 && needsCarrier("builder-carrier", economy.builderCarriers, WEST_CARRIER_LEAD["builder-carrier"])) {
    return { role: CreepRole.CARRIER, job: "builder-carrier" };
  }

  if (economy.hub && economy.controllerBox && needsCarrier("controller-carrier", economy.controllerCarriers, WEST_CARRIER_LEAD["controller-carrier"])) {
    return { role: CreepRole.CARRIER, job: "controller-carrier" };
  }

  if (economy.builderTargetCount > 0) {
    const activeBuilders =
      economy.builders.filter((creep) => creep.getActiveBodyparts(WORK) > 0).length +
      state.spawningMemories.filter(({ role }) => role === CreepRole.BUILDER).length;
    if (activeBuilders < economy.builderTargetCount) return { role: CreepRole.BUILDER };
  }

  if (economy.controllerBox) {
    const activeUpgraders =
      economy.upgraders.filter((creep) => creep.getActiveBodyparts(WORK) > 0 && (creep.ticksToLive ?? Infinity) > 50).length +
      state.spawningMemories.filter(({ role }) => role === CreepRole.UPGRADER).length;
    if (activeUpgraders < WEST_UPGRADE_STANDS.length) return { role: CreepRole.UPGRADER };
  }
}

function assignmentBody({ role, job }: WestAssignment, capacity: number): BodyPartConstant[] {
  if (job === "bootstrap-harvester") return [WORK, CARRY, MOVE];
  if (job === "miner") return getWestMinerBody(capacity);
  if (job === "mine-carrier") return getWestMineCarrierBody(capacity);
  if (job === "hub-carrier") return getCarrierBody(4, 4, capacity);
  if (job === "builder-carrier" || job === "controller-carrier") return getCarrierBody(8, 4, capacity);
  if (role === CreepRole.BUILDER && capacity >= WEST_BUILDER_BODY_ENERGY) return getWestBuilderBody(capacity);
  if (role === CreepRole.UPGRADER && capacity >= WEST_UPGRADER_BODY_ENERGY) return getWestUpgraderBody(capacity);
  return capacity >= 200 ? getCreepBody(role, capacity) : [];
}

export function runWestSpawn(state: RoomState): void {
  const economy = state.west;
  if (!economy) return;
  const live = state.creeps.filter(({ spawning, memory }) => !spawning && !memory.westSupport);
  const hasBuffer = hasWestEnergyBuffer(state, economy);
  reuseWestCrew(state, economy, live, hasBuffer);
  state.spawnReserve = SPAWN_ENERGY_RESERVE;
  const spawn = state.spawns.find((unit) => !unit.spawning && unit.isActive());
  if (!spawn) return;
  const assignment = nextAssignment(state, economy, live, hasBuffer);
  if (!assignment) return;

  const { role, job, mine, emergency } = assignment;
  const room = state.room;
  const body = assignmentBody(assignment, emergency ? room.energyAvailable : room.energyCapacityAvailable);
  const cost = getBodyCost(body);
  state.spawnReserve = Math.max(state.spawnReserve, cost);
  if (body.length === 0 || room.energyAvailable < cost) return;

  const memory: CreepMemory = { room: WEST_ROOM, role, westJob: job };
  if (mine) memory.logisticsMine = mine;
  const name = `${role}_${WEST_ROOM}_${Game.time}`;
  const result = spawn.spawnCreep(body, name, { memory });
  if (result !== OK) console.log(`[spawn] ${WEST_ROOM}/${spawn.name} -> ${name} failed: ${result}`);
}

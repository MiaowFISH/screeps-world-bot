import { CreepRole, type WestJob } from "../types.js";
import {
  getBodyCost,
  getCarrierBody,
  getCreepBody,
  getWestBuilderBody,
  getWestMineCarrierBody,
  getWestUpgraderBody,
  WEST_BUILDER_BODY_ENERGY,
  WEST_BUILDER_WORK,
  WEST_MINE_CARRIER_ENERGY,
  WEST_MINER_WORK,
  WEST_UPGRADER_BODY_ENERGY,
} from "../utils/body.js";
import { SPAWN_ENERGY_RESERVE } from "./energy.js";
import { sameTile, type MineJob } from "./logisticsLayout.js";
import type { RoomState } from "./roomState.js";
import { collectWestBuildSites, planWestBuilderStations, westBuilderTargetCount, type WestBuilderStation } from "./westBuilderStations.js";
import { WEST_CONTROLLER_BOX, WEST_HUB, WEST_MINE_JOBS, WEST_MINES, WEST_ROOM, WEST_UPGRADE_STANDS } from "./westLayout.js";

export const WEST_MINE_CARRIER_MIN_CARRY = 10;

interface WestMine {
  source: Source;
  box?: StructureContainer;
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
  keepers: Creep[];
  mineCarriers: Creep[];
  hubCarriers: Creep[];
  builderCarriers: Creep[];
  controllerCarriers: Creep[];
  inboundMineCarriers?: number;
  inboundBuilders?: number;
  inboundUpgraders?: number;
}

function compareByPartThenTtl(part: BodyPartConstant): (left: Creep, right: Creep) => number {
  return (left, right) =>
    right.getActiveBodyparts(part) - left.getActiveBodyparts(part) ||
    (right.ticksToLive ?? Infinity) - (left.ticksToLive ?? Infinity) ||
    left.name.localeCompare(right.name);
}

function compareUpgraders(left: Creep, right: Creep): number {
  return right.getActiveBodyparts(WORK) - left.getActiveBodyparts(WORK) || left.name.localeCompare(right.name);
}

export function collectWestEconomy(state: RoomState): WestEconomy {
  const boxAt = (tile: { x: number; y: number }) => state.containers.find(({ pos }) => sameTile(pos, tile));
  const mines: WestEconomy["mines"] = {};
  for (const job of WEST_MINE_JOBS) {
    const plan = WEST_MINES[job];
    const source = state.sources.find(({ pos }) => sameTile(pos, plan.source));
    if (source) mines[job] = { source, box: boxAt(plan.box) };
  }
  const live = state.creeps.filter(({ spawning }) => !spawning);
  const buildSites = collectWestBuildSites(state);
  const builderTargetCount = westBuilderTargetCount(buildSites);
  const builders = live.filter(({ memory }) => memory.role === CreepRole.BUILDER).sort(compareByPartThenTtl(WORK));
  const upgraders = live.filter(({ memory }) => memory.role === CreepRole.UPGRADER).sort(compareUpgraders);
  const keepers = live.filter(({ memory }) => memory.role === CreepRole.KEEPER || memory.westJob === "controller-keeper");
  const mineCarriers = live.filter(({ memory }) => memory.westJob === "mine-carrier").sort(compareByPartThenTtl(CARRY));
  const hubCarriers = live.filter(({ memory }) => memory.westJob === "hub-carrier").sort(compareByPartThenTtl(CARRY));
  const builderCarriers = live.filter(({ memory }) => memory.westJob === "builder-carrier").sort(compareByPartThenTtl(CARRY));
  const controllerCarriers = live.filter(({ memory }) => memory.westJob === "controller-carrier").sort(compareByPartThenTtl(CARRY));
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
    keepers,
    mineCarriers,
    hubCarriers,
    builderCarriers,
    controllerCarriers,
  };
}

interface WestAssignment {
  role: CreepRole;
  job?: WestJob;
  emergency?: boolean;
}

function nextAssignment(state: RoomState, economy: WestEconomy): WestAssignment | undefined {
  const live = state.creeps.filter(({ spawning }) => !spawning);
  const hasJob = (job: WestJob, lead = 0) =>
    live.some(({ memory, ticksToLive }) => memory.westJob === job && (ticksToLive ?? Infinity) > lead) ||
    state.spawningMemories.some((memory) => memory.westJob === job);
  const hasMiner = WEST_MINE_JOBS.some(
    (mine) => economy.mines[mine]?.box && live.some(({ memory }) => memory.westJob === "miner" && memory.logisticsMine === mine),
  );
  const localSupply =
    economy.hubCarriers.length > 0 && !!economy.hub && (economy.hub.store[RESOURCE_ENERGY] > 0 || (economy.mineCarriers.length > 0 && hasMiner));
  if (!localSupply && !hasJob("bootstrap-harvester")) return { role: CreepRole.HARVESTER, job: "bootstrap-harvester", emergency: true };

  if (economy.hub && !hasJob("hub-carrier", 30)) return { role: CreepRole.CARRIER, job: "hub-carrier" };

  const capacity = state.room.energyCapacityAvailable;
  const hasAnyMineBox = WEST_MINE_JOBS.some((mine) => economy.mines[mine]?.box);
  if (capacity >= WEST_MINE_CARRIER_ENERGY && economy.hub && hasAnyMineBox) {
    const activeMineCarriers =
      economy.mineCarriers.filter((creep) => creep.getActiveBodyparts(CARRY) >= WEST_MINE_CARRIER_MIN_CARRY && (creep.ticksToLive ?? Infinity) > 70).length +
      state.spawningMemories.filter(({ westJob }) => westJob === "mine-carrier").length +
      (economy.inboundMineCarriers ?? 0);
    if (activeMineCarriers === 0) return { role: CreepRole.CARRIER, job: "mine-carrier" };
  }

  if (economy.hub && economy.builderTargetCount > 0 && !hasJob("builder-carrier", 40)) {
    return { role: CreepRole.CARRIER, job: "builder-carrier" };
  }

  if (economy.hub && economy.controllerBox && !hasJob("controller-carrier", 45)) {
    return { role: CreepRole.CARRIER, job: "controller-carrier" };
  }

  if (capacity >= WEST_BUILDER_BODY_ENERGY && economy.builderTargetCount > 0) {
    const activeBuilders =
      economy.builders.filter((creep) => creep.getActiveBodyparts(WORK) >= WEST_BUILDER_WORK).length +
      state.spawningMemories.filter(({ role }) => role === CreepRole.BUILDER).length +
      (economy.inboundBuilders ?? 0);
    if (activeBuilders < economy.builderTargetCount) return { role: CreepRole.BUILDER };
  }

  if (capacity >= WEST_UPGRADER_BODY_ENERGY && economy.controllerBox) {
    const activeUpgraders =
      economy.upgraders.filter((creep) => creep.getActiveBodyparts(WORK) >= WEST_MINER_WORK && (creep.ticksToLive ?? Infinity) > 50).length +
      state.spawningMemories.filter(({ role }) => role === CreepRole.UPGRADER).length +
      (economy.inboundUpgraders ?? 0);
    if (activeUpgraders < WEST_UPGRADE_STANDS.length) return { role: CreepRole.UPGRADER };
  }
}

function assignmentBody({ role, job }: WestAssignment, capacity: number): BodyPartConstant[] {
  if (job === "mine-carrier") return getWestMineCarrierBody(capacity);
  if (job === "hub-carrier") return getCarrierBody(4, 4, capacity);
  if (job === "builder-carrier" || job === "controller-carrier") return getCarrierBody(8, 4, capacity);
  if (role === CreepRole.BUILDER) return getWestBuilderBody(capacity);
  if (role === CreepRole.UPGRADER) return getWestUpgraderBody(capacity);
  return capacity >= 200 ? getCreepBody(role, capacity) : [];
}

export function runWestSpawn(state: RoomState): void {
  const economy = state.west;
  if (!economy) return;
  state.spawnReserve = SPAWN_ENERGY_RESERVE;
  const spawn = state.spawns.find((unit) => !unit.spawning && unit.isActive());
  if (!spawn) return;
  const assignment = nextAssignment(state, economy);
  if (!assignment) return;

  const { role, job, emergency } = assignment;
  const room = state.room;
  const body = assignmentBody(assignment, emergency ? room.energyAvailable : room.energyCapacityAvailable);
  const cost = getBodyCost(body);
  state.spawnReserve = Math.max(state.spawnReserve, cost);
  if (body.length === 0 || room.energyAvailable < cost) return;

  const memory: CreepMemory = { room: WEST_ROOM, role, westJob: job };
  const name = `${role}_${WEST_ROOM}_${Game.time}`;
  const result = spawn.spawnCreep(body, name, { memory });
  if (result !== OK) console.log(`[spawn] ${WEST_ROOM}/${spawn.name} -> ${name} failed: ${result}`);
}

import { CreepRole, type WestJob } from "../types.js";
import { getBodyCost, getCarrierBody, getControllerKeeperBody, getCreepBody } from "../utils/body.js";
import { needsControllerMaintenance } from "./controllerMaintenance.js";
import { SPAWN_ENERGY_RESERVE } from "./energy.js";
import { sameTile, type MineJob } from "./logisticsLayout.js";
import type { RoomState } from "./roomState.js";
import { WEST_CONTROLLER_BOX, WEST_HUB, WEST_MINE_JOBS, WEST_MINES, WEST_ROOM, WEST_UPGRADE_STANDS } from "./westLayout.js";

interface WestMine {
  source: Source;
  box?: StructureContainer;
}

export interface WestEconomy {
  mines: Partial<Record<MineJob, WestMine>>;
  hub?: StructureContainer;
  controllerBox?: StructureContainer;
  upgraders: Creep[];
  keepers: Creep[];
  builders: Creep[];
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
  return {
    mines,
    hub: boxAt(WEST_HUB),
    controllerBox: boxAt(WEST_CONTROLLER_BOX),
    upgraders: live.filter(({ memory }) => memory.role === CreepRole.UPGRADER).sort((left, right) => left.name.localeCompare(right.name)),
    keepers: live.filter(({ memory }) => memory.role === CreepRole.KEEPER),
    builders: live.filter(({ memory }) => memory.role === CreepRole.BUILDER),
  };
}

interface WestAssignment {
  role: CreepRole;
  job?: WestJob;
  mine?: MineJob;
  emergency?: boolean;
}

function nextAssignment(state: RoomState, economy: WestEconomy): WestAssignment | undefined {
  const live = state.creeps.filter(({ spawning }) => !spawning);
  const liveInJob = (job: WestJob, mine?: MineJob) => live.some(({ memory }) => memory.westJob === job && memory.logisticsMine === mine);
  const hasJob = (job: WestJob, mine?: MineJob) =>
    liveInJob(job, mine) || state.spawningMemories.some((memory) => memory.westJob === job && memory.logisticsMine === mine);
  const localSupply =
    liveInJob("hub-carrier") &&
    !!economy.hub &&
    (economy.hub.store[RESOURCE_ENERGY] > 0 ||
      WEST_MINE_JOBS.some((mine) => economy.mines[mine]?.box && liveInJob("miner", mine) && liveInJob("mine-carrier", mine)));
  if (!localSupply && !hasJob("bootstrap-harvester")) return { role: CreepRole.HARVESTER, job: "bootstrap-harvester", emergency: true };

  const controller = state.room.controller;
  const rcl = controller?.level ?? 1;
  const upgraders = economy.upgraders.length + state.spawningMemories.filter(({ role }) => role === CreepRole.UPGRADER).length;
  const keepers = economy.keepers.length + state.spawningMemories.filter(({ westJob }) => westJob === "controller-keeper").length;
  const downgradeCap = controller ? (CONTROLLER_DOWNGRADE[controller.level] ?? 0) : 0;
  const maintenanceNeeded = controller?.my === true && needsControllerMaintenance(controller.ticksToDowngrade, downgradeCap);
  const keeperOnDuty = keepers > 0 && maintenanceNeeded;
  if (maintenanceNeeded && keepers === 0 && upgraders === 0) {
    return { role: CreepRole.KEEPER, job: "controller-keeper", emergency: true };
  }

  if (economy.hub && !hasJob("hub-carrier")) return { role: CreepRole.CARRIER, job: "hub-carrier" };

  for (const mine of WEST_MINE_JOBS) {
    if (!economy.hub || !economy.mines[mine]?.box) continue;
    if (mine === "mine-east" && upgraders === 0 && !keeperOnDuty) return { role: CreepRole.UPGRADER };
    if (!hasJob("miner", mine)) return { role: CreepRole.HARVESTER, job: "miner", mine };
    if (!hasJob("mine-carrier", mine)) return { role: CreepRole.CARRIER, job: "mine-carrier", mine };
  }

  if (economy.controllerBox && !hasJob("controller-carrier")) return { role: CreepRole.CARRIER, job: "controller-carrier" };
  const needsBuilder = state.constructionSites.some(({ my }) => my) || state.damagedStructures.some(({ structureType }) => structureType === STRUCTURE_ROAD);
  if (needsBuilder && economy.builders.length === 0 && !state.spawningMemories.some(({ role }) => role === CreepRole.BUILDER))
    return { role: CreepRole.BUILDER };
  const upgraderTarget = economy.controllerBox && rcl >= 3 ? WEST_UPGRADE_STANDS.length : 1;
  if (upgraders < upgraderTarget && !keeperOnDuty) return { role: CreepRole.UPGRADER };
}

function assignmentBody({ role, job }: WestAssignment, capacity: number): BodyPartConstant[] {
  if (job === "controller-keeper") return getControllerKeeperBody(capacity);
  if (job === "miner") {
    const work = Math.min(5, Math.floor((capacity - 100) / 100));
    return work > 0 ? [...Array.from({ length: work }, () => WORK), CARRY, MOVE] : [];
  }
  if (job === "mine-carrier") return getCarrierBody(8, 4, capacity);
  if (job === "controller-carrier") return getCarrierBody(9, 5, capacity);
  if (job === "hub-carrier") return getCarrierBody(4, 4, capacity);
  if (role === CreepRole.UPGRADER && capacity >= 550) return [WORK, WORK, WORK, WORK, CARRY, MOVE, MOVE];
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

  const { role, job, mine, emergency } = assignment;
  const room = state.room;
  const body = assignmentBody(assignment, emergency ? room.energyAvailable : room.energyCapacityAvailable);
  const cost = getBodyCost(body);
  state.spawnReserve = Math.max(state.spawnReserve, cost);
  if (body.length === 0 || room.energyAvailable < cost) return;

  const memory: CreepMemory = { room: WEST_ROOM, role, westJob: job, logisticsMine: mine };
  const name = `${role}_${WEST_ROOM}_${Game.time}`;
  const result = spawn.spawnCreep(body, name, { memory });
  if (result !== OK) console.log(`[spawn] ${WEST_ROOM}/${spawn.name} -> ${name} failed: ${result}`);
}

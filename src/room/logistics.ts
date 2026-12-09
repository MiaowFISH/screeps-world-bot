import { CreepRole } from "../types.js";
import { getBodyCost, getCarrierBody, getCreepBody } from "../utils/body.js";
import type { Coord } from "./build.js";
import { BUILDER_WORK_RANGE, planBuilderStations, type BuilderStation } from "./builderStations.js";
import { SPAWN_ENERGY_RESERVE, TOWER_ENERGY_PRIORITY_THRESHOLD } from "./energy.js";
import {
  LOGISTICS_LAYOUTS,
  MINE_JOBS,
  sameTile,
  selectLongLoad,
  UPGRADE_JOBS,
  type LogisticsJob,
  type LogisticsLayout,
  type MineJob,
  type UpgradeJob,
} from "./logisticsLayout.js";
import { pickRepairTarget } from "./maintenance.js";
import { nextRcl4Action, type Rcl4Action } from "./rcl4Construction.js";
import { RCL4_CARRIER_WAIT, RCL4_NORTH_BOX, RCL4_OLD_STORAGE, RCL4_STORAGE } from "./rcl4Layout.js";
import type { RoomState } from "./roomState.js";
import { decayRepairEnergy } from "./tower.js";

export { BUILDER_WORK_RANGE } from "./builderStations.js";
export const MIGRATION_CONTROLLER_ENERGY = 50;
const MIGRATION_DOWNGRADE_BUFFER = 2000;
const RECOVERY_CARRIER_MIN_DROP = 2400;
const CARRIER_REASSIGN_MIN_TTL = 45;
const MINE_RELIEF_START = 3600;
const MINE_RELIEF_STOP = 2800;
export const TOWER_CARRIER_STOP_REPAIR_ENERGY = 1000;
export const TOWER_CARRIER_HUB_RESERVE = 600;
const TOWER_CARRIER_START_REPAIR_ENERGY = 2000;
const TOWER_CARRIER_START_HUB_ENERGY = 1000;

interface MineConstruction {
  source: Source;
  site: ConstructionSite;
  harvester: Creep;
}

export interface LogisticsState {
  layout: LogisticsLayout;
  longLoad: Coord;
  rcl4Action?: Rcl4Action;
  migrating?: boolean;
  controllerNeedsDelivery?: boolean;
  looseClaims?: Set<string>;
  keepController?: boolean;
  maintenanceUpgrader?: UpgradeJob;
  northBox?: StructureContainer;
  storage?: StructureStorage;
  oldStorage?: StructureStorage;
  recoveryDrop?: Resource;
  hub?: StructureContainer;
  controllerBox?: StructureContainer;
  controllerSite?: ConstructionSite;
  mines: Partial<Record<MineJob, { source: Source; box: StructureContainer }>>;
  mineConstruction?: MineConstruction;
  builderSites: ConstructionSite[];
  builderLimit?: number;
  builderStations?: BuilderStation[];
  dedicatedBuilderSupply?: boolean;
  mineHaulRelief?: boolean;
  builderSupplyClaims?: Set<string>;
  builderDepotWithdrawals?: Map<string, number>;
  builderRepair?: AnyStructure;
  towerSupply?: { tower: StructureTower; repairEnergy: number };
  workers: Map<LogisticsJob, Creep[]>;
  pending: ReadonlySet<LogisticsJob>;
  builders: Creep[];
  controllerWithdrawn: number;
  hubWithdrawn: number;
}

export { sameTile } from "./logisticsLayout.js";

/** 空载长驳到达装货位后，本 tick 留在原地等货或取能。 */
export function parkedControllerCarrierTile(logistics: LogisticsState | undefined): Coord | undefined {
  const carrier = logistics?.workers.get("controller-carrier")?.[0];
  if (logistics?.controllerNeedsDelivery && !logistics.migrating && carrier?.store.getUsedCapacity() === 0 && sameTile(carrier.pos, logistics.longLoad)) {
    return logistics.longLoad;
  }
}

export function collectLogistics(state: RoomState): LogisticsState | undefined {
  const baseLayout = LOGISTICS_LAYOUTS[state.room.name];
  const controller = state.room.controller;
  if (!baseLayout || !controller || controller.level < 2) return;
  const rcl4Action = nextRcl4Action(state);
  if (rcl4Action?.kind === "complete") state.room.memory.rcl4LayoutComplete = true;
  const migrating = !!rcl4Action && rcl4Action.kind !== "complete" && !state.room.memory.rcl4LayoutComplete;
  const keepController = migrating && controller.ticksToDowngrade <= MIGRATION_DOWNGRADE_BUFFER;
  const recoveryDrop = migrating ? state.droppedEnergy.find(({ pos }) => sameTile(pos, RCL4_OLD_STORAGE)) : undefined;
  const layout = rcl4Action ? { ...baseLayout, carrierWait: RCL4_CARRIER_WAIT } : baseLayout;
  const roomStorage = rcl4Action ? state.room.storage : undefined;
  const storage = roomStorage && sameTile(roomStorage.pos, RCL4_STORAGE) ? roomStorage : undefined;
  const northBox = rcl4Action ? state.containers.find(({ pos }) => sameTile(pos, RCL4_NORTH_BOX)) : undefined;
  const hub = state.containers.find(({ pos }) => sameTile(pos, layout.hub));
  const controllerBox = state.containers.find(({ pos }) => sameTile(pos, layout.controllerBox));
  const controllerSite = state.constructionSites.find(
    ({ my, pos, structureType }) => my && structureType === STRUCTURE_CONTAINER && sameTile(pos, layout.controllerBox),
  );
  const deliveryThreshold = migrating ? (keepController ? 4 : -1) : controller.level >= 3 ? 800 : 700;
  const controllerNeedsDelivery = controllerBox ? controllerBox.store[RESOURCE_ENERGY] <= deliveryThreshold : !!controllerSite;
  const sites = state.constructionSites.filter(({ id, my }) => my && !(rcl4Action?.kind === "remove" && id === rcl4Action.site.id));
  const mobileHarvesters = state.creeps.filter(
    ({ spawning, memory }) => !spawning && memory.role === CreepRole.HARVESTER && !memory.logisticsJob && !memory.westSupport,
  );
  const mines: LogisticsState["mines"] = {};
  const mineProjects: MineConstruction[] = [];
  for (const job of MINE_JOBS) {
    const plan = layout.mines[job];
    const source = state.sources.find(({ pos }) => sameTile(pos, plan.source));
    if (!source) continue;
    const box = state.containers.find(({ pos }) => sameTile(pos, plan.box));
    if (box) {
      mines[job] = { source, box };
    } else if (hub) {
      const site = sites.find(({ pos, structureType }) => structureType === STRUCTURE_CONTAINER && sameTile(pos, plan.box));
      if (!site) continue;
      const harvester = mobileHarvesters.find(
        (creep) => creep.memory.sourceId === source.id && creep.getActiveBodyparts(WORK) > 0 && creep.getActiveBodyparts(CARRY) > 0,
      );
      if (harvester) mineProjects.push({ source, site, harvester });
    }
  }

  const pending = new Set(state.spawningMemories.flatMap(({ logisticsJob }) => (logisticsJob ? [logisticsJob] : [])));
  const workers = new Map<LogisticsJob, Creep[]>();
  const builders = [];
  const unassignedUpgraders = [];
  for (const creep of state.creeps) {
    if (creep.spawning || creep.memory.westSupport) continue;
    const job = creep.memory.logisticsJob;
    if (job) workers.set(job, [...(workers.get(job) ?? []), creep]);
    else if (creep.memory.role === CreepRole.UPGRADER) unassignedUpgraders.push(creep);
    else if (creep.memory.role === CreepRole.BUILDER) builders.push(creep);
  }
  if (controllerBox) {
    for (const job of UPGRADE_JOBS) {
      if (pending.has(job) || workers.has(job)) continue;
      const creep = unassignedUpgraders.shift();
      if (!creep) break;
      creep.memory.logisticsJob = job;
      workers.set(job, [creep]);
    }
  }
  for (const creeps of workers.values()) creeps.sort((left, right) => (left.ticksToLive ?? Infinity) - (right.ticksToLive ?? Infinity));
  const maintenanceUpgrader = migrating ? (UPGRADE_JOBS.find((job) => workers.has(job) || pending.has(job)) ?? UPGRADE_JOBS[0]) : undefined;
  // 每次只施工一座，至少留一名移动矿工或一条已接通的短驳线路供能。
  const hasOtherSupply = mobileHarvesters.length > 1 || (workers.has("mine-carrier") && MINE_JOBS.some((job) => mines[job] && workers.has(job)));
  const localProjects = hasOtherSupply ? mineProjects.sort((left, right) => right.site.progress - left.site.progress) : [];
  const builderSites = sites.filter((site) => !localProjects.some((project) => project.site === site));
  const rcl5Logistics = controller.level >= 5 && !migrating;
  const mineEnergy = MINE_JOBS.reduce((total, job) => total + (mines[job]?.box.store[RESOURCE_ENERGY] ?? 0), 0);
  const mineHaulRelief =
    rcl5Logistics &&
    MINE_JOBS.every((job) => mines[job]) &&
    (mineEnergy >= MINE_RELIEF_START || (state.room.memory.mineHaulRelief === true && mineEnergy > MINE_RELIEF_STOP));
  if (mineHaulRelief) state.room.memory.mineHaulRelief = true;
  else delete state.room.memory.mineHaulRelief;
  let builderRepair: AnyStructure | undefined;
  if (!rcl5Logistics && hub && builderSites.length === 0) {
    const stand = new RoomPosition(layout.builderStand.x, layout.builderStand.y, state.room.name);
    const nearby = [...state.containers, ...(state.roads ?? []), ...state.structures].filter((target) => stand.inRangeTo(target, BUILDER_WORK_RANGE));
    builderRepair = pickRepairTarget(nearby, (target) => stand.getRangeTo(target));
  }
  const longLoad = selectLongLoad(layout, state.roads ?? []);
  const tower = state.towers.find(({ pos }) => pos.getRangeTo(layout.towerUnload.x, layout.towerUnload.y) === 1);
  const towerSupply = tower && { tower, repairEnergy: decayRepairEnergy(tower, state.damagedStructures) };
  const builderLimit = migrating ? 2 : rcl5Logistics && builderSites.length === 0 ? 0 : 1;
  const builderStations =
    rcl4Action && (migrating || !controllerSite)
      ? planBuilderStations(state, { builders, builderLimit, builderSites, builderRepair, layout, longLoad, migrating, recoveryDrop, hub, northBox, storage })
      : undefined;
  const dedicatedBuilderSupply = rcl5Logistics && !!(hub || storage) && !!builderStations?.some(({ site }) => site);
  if (dedicatedBuilderSupply && needsWorker({ workers, pending }, "builder-carrier", CARRIER_REASSIGN_MIN_TTL)) {
    assignSpareCarrier(state, workers, "builder-carrier", mineHaulRelief ? undefined : "mine-relief-carrier");
  }
  if (mineHaulRelief && workers.has("mine-carrier") && needsWorker({ workers, pending }, "mine-relief-carrier", 0)) {
    assignSpareCarrier(state, workers, "mine-relief-carrier", builderSites.length === 0 ? "builder-carrier" : undefined);
  }
  return {
    layout,
    longLoad,
    rcl4Action,
    migrating,
    controllerNeedsDelivery,
    looseClaims: new Set(),
    keepController,
    maintenanceUpgrader,
    northBox,
    storage,
    oldStorage: storage ? undefined : roomStorage,
    recoveryDrop,
    hub,
    controllerBox,
    controllerSite,
    mines,
    mineConstruction: localProjects[0],
    builderSites,
    builderLimit,
    builderStations,
    dedicatedBuilderSupply,
    mineHaulRelief,
    builderSupplyClaims: builderStations?.length ? new Set() : undefined,
    builderDepotWithdrawals: builderStations?.length ? new Map() : undefined,
    builderRepair,
    towerSupply,
    workers,
    pending,
    builders,
    controllerWithdrawn: 0,
    hubWithdrawn: 0,
  };
}

export function getLogisticsBody(job: LogisticsJob | CreepRole.BUILDER, capacity: number, maxTier: boolean): BodyPartConstant[] {
  if (job === "controller-carrier") return getCarrierBody(maxTier ? 8 : 7, 4, capacity);
  if (job === "mine-carrier" || job === "mine-relief-carrier") return getCarrierBody(6, 3, capacity);
  if (job === "builder-carrier" || job === "recovery-carrier") return getCarrierBody(6, 6, capacity);
  if (job === "tower-carrier") return getCarrierBody(2, 1, capacity);
  if (job === "mine-east" || job === "mine-west") return [WORK, WORK, WORK, WORK, WORK, ...(maxTier ? [CARRY] : []), MOVE];
  if (job === CreepRole.BUILDER) return [WORK, WORK, WORK, CARRY, CARRY, MOVE];
  return [WORK, WORK, WORK, WORK, ...(maxTier ? [WORK] : []), CARRY, MOVE];
}

export function getStationaryBuilderBody(capacity: number): BodyPartConstant[] {
  const work = Math.min(5, Math.floor((capacity - 100) / 100));
  return work > 0 ? [...Array.from({ length: work }, (): BodyPartConstant => WORK), CARRY, MOVE] : [];
}

export function refillAmount(stock: number, reserved: number, free: number): number {
  return Math.max(0, Math.min(stock - reserved, free));
}

export function withdrawFromHub(creep: Creep, hub: StructureContainer, logistics: LogisticsState, minimum: number, reserve = 200): void {
  const amount = refillAmount(hub.store[RESOURCE_ENERGY], reserve + logistics.hubWithdrawn, creep.store.getFreeCapacity(RESOURCE_ENERGY));
  if (amount > 0 && amount >= minimum && creep.withdraw(hub, RESOURCE_ENERGY, amount) === OK) logistics.hubWithdrawn += amount;
}

interface Assignment {
  role: CreepRole;
  job?: LogisticsJob;
  source?: Source;
  emergency?: boolean;
}

function needsWorker(logistics: Pick<LogisticsState, "workers" | "pending">, job: LogisticsJob, lead: number): boolean {
  if (logistics.pending.has(job)) return false;
  const workers = logistics.workers.get(job) ?? [];
  return workers.length === 0 || (workers.length === 1 && (workers[0].ticksToLive ?? Infinity) <= lead);
}

function assignSpareCarrier(state: RoomState, workers: Map<LogisticsJob, Creep[]>, job: LogisticsJob, releasedJob?: LogisticsJob): void {
  const spare = state.creeps.find(
    (creep) =>
      !creep.spawning &&
      creep.room.name === state.room.name &&
      creep.memory.role === CreepRole.CARRIER &&
      !creep.memory.westSupport &&
      !creep.memory.westJob &&
      (!creep.memory.logisticsJob || (creep.memory.logisticsJob === releasedJob && creep.store.getUsedCapacity() === 0)) &&
      (creep.ticksToLive ?? 0) > CARRIER_REASSIGN_MIN_TTL &&
      creep.getActiveBodyparts(CARRY) > 0 &&
      creep.getActiveBodyparts(MOVE) > 0,
  );
  if (!spare) return;

  const previousJob = spare.memory.logisticsJob;
  if (previousJob) {
    const previousCrew = workers.get(previousJob)?.filter((creep) => creep !== spare);
    if (previousCrew?.length) workers.set(previousJob, previousCrew);
    else workers.delete(previousJob);
  }
  spare.memory.logisticsJob = job;
  delete spare.memory.stuck;
  delete spare.memory.logisticsMine;
  delete spare.memory.logisticsCargoMine;
  workers.set(job, [...(workers.get(job) ?? []), spare]);
}

function nextAssignment(state: RoomState, logistics: LogisticsState): Assignment | undefined {
  const shortActive = logistics.workers.has("mine-carrier");
  const legacy = [...state.creeps.filter(({ spawning }) => !spawning).map(({ memory }) => memory), ...state.spawningMemories].filter(
    ({ westSupport }) => !westSupport,
  );
  const mobile = legacy.filter(({ role, logisticsJob }) => role === CreepRole.HARVESTER && !logisticsJob);
  const availableMines = MINE_JOBS.filter((job) => logistics.mines[job]);
  const activeMines = new Set(availableMines.filter((job) => shortActive && logistics.workers.has(job)).map((job) => logistics.mines[job]!.source.id));
  const mobileSources = state.sources.filter(({ id }) => !activeMines.has(id));
  const stockedMine = availableMines.some((job) => logistics.mines[job]!.box.store[RESOURCE_ENERGY] > 0);
  const canRefill = mobile.length > 0 || activeMines.size > 0 || (shortActive && stockedMine);
  if (!canRefill && logistics.pending.has("mine-carrier")) return;
  if (!canRefill && stockedMine && needsWorker(logistics, "mine-carrier", 35)) {
    return { role: CreepRole.CARRIER, job: "mine-carrier", emergency: true };
  }
  if (!canRefill) return { role: CreepRole.HARVESTER, source: state.sources[0], emergency: true };

  if (shortActive) {
    for (const job of availableMines) {
      if (needsWorker(logistics, job, 65)) return { role: CreepRole.HARVESTER, job, source: logistics.mines[job]!.source };
    }
  }
  // 先让每座还靠移动采集的矿源有人，再补到每座两名；已在孵化的采集员也计入。
  let nextSource: Source | undefined;
  let fewestHarvesters = 2;
  for (const source of mobileSources) {
    const assigned = mobile.filter(({ sourceId }) => sourceId === source.id).length;
    if (assigned < fewestHarvesters) {
      nextSource = source;
      fewestHarvesters = assigned;
    }
  }
  if (nextSource) return { role: CreepRole.HARVESTER, source: nextSource, emergency: fewestHarvesters === 0 };
  if (availableMines.length && needsWorker(logistics, "mine-carrier", 45)) return { role: CreepRole.CARRIER, job: "mine-carrier" };

  const pendingBuilder = state.spawningMemories.some(({ role, westSupport }) => role === CreepRole.BUILDER && !westSupport);
  if (logistics.controllerSite && logistics.builders.length === 0 && !pendingBuilder) return { role: CreepRole.BUILDER };
  if (logistics.migrating) {
    const job = logistics.maintenanceUpgrader;
    const needsUpgrader = job && needsWorker(logistics, job, 75);
    if (logistics.keepController && needsUpgrader) return { role: CreepRole.UPGRADER, job };
    const builders = logistics.builders.length + state.spawningMemories.filter(({ role, westSupport }) => role === CreepRole.BUILDER && !westSupport).length;
    const dropped = logistics.recoveryDrop?.amount ?? 0;
    const workPlanned = logistics.builderSites.length > 0 || logistics.rcl4Action?.kind === "build";
    if (builders === 0 || (workPlanned && builders < (logistics.builderLimit ?? 1))) return { role: CreepRole.BUILDER };
    if (dropped >= RECOVERY_CARRIER_MIN_DROP && !logistics.workers.has("recovery-carrier") && !logistics.pending.has("recovery-carrier")) {
      return { role: CreepRole.CARRIER, job: "recovery-carrier" };
    }
    if (
      workPlanned &&
      !logistics.workers.has("recovery-carrier") &&
      !logistics.pending.has("recovery-carrier") &&
      needsWorker(logistics, "builder-carrier", CARRIER_REASSIGN_MIN_TTL) &&
      needsWorker(logistics, "controller-carrier", 45)
    ) {
      return { role: CreepRole.CARRIER, job: "builder-carrier" };
    }
    if (needsUpgrader) return { role: CreepRole.UPGRADER, job };
    return;
  }
  if ((logistics.controllerSite || logistics.controllerBox) && needsWorker(logistics, "controller-carrier", 60)) {
    return { role: CreepRole.CARRIER, job: "controller-carrier" };
  }
  if (logistics.controllerBox) {
    for (const job of UPGRADE_JOBS) {
      if (needsWorker(logistics, job, 75)) return { role: CreepRole.UPGRADER, job };
    }
  } else if (!legacy.some(({ role }) => role === CreepRole.UPGRADER)) {
    return { role: CreepRole.UPGRADER };
  }
  const needsBuild = logistics.builderSites.length > 0 || logistics.builderRepair !== undefined;
  if (needsBuild && logistics.builders.length === 0 && !pendingBuilder) return { role: CreepRole.BUILDER };
  if (logistics.dedicatedBuilderSupply && needsWorker(logistics, "builder-carrier", CARRIER_REASSIGN_MIN_TTL)) {
    return { role: CreepRole.CARRIER, job: "builder-carrier" };
  }
  if (logistics.mineHaulRelief && shortActive && needsWorker(logistics, "mine-relief-carrier", 0)) {
    return { role: CreepRole.CARRIER, job: "mine-relief-carrier" };
  }
  const { towerSupply, hub } = logistics;
  if (
    towerSupply &&
    towerSupply.repairEnergy >= TOWER_CARRIER_START_REPAIR_ENERGY &&
    towerSupply.tower.store[RESOURCE_ENERGY] < TOWER_ENERGY_PRIORITY_THRESHOLD &&
    hub &&
    hub.store[RESOURCE_ENERGY] >= TOWER_CARRIER_START_HUB_ENERGY &&
    !logistics.workers.has("tower-carrier") &&
    !logistics.pending.has("tower-carrier")
  ) {
    return { role: CreepRole.CARRIER, job: "tower-carrier" };
  }
}

export function runLogisticsSpawn(state: RoomState): boolean {
  const logistics = state.logistics;
  const capacity = state.room.energyCapacityAvailable;
  if (!logistics || capacity < 550 || (!logistics.hub && logistics.workers.size === 0)) return false;
  const assignment = nextAssignment(state, logistics);
  state.spawnReserve = SPAWN_ENERGY_RESERVE;
  if (!assignment) return true;

  const { role, job, source, emergency } = assignment;
  const available = state.room.energyAvailable;
  const maxTier = capacity >= 600 && (state.room.controller?.level ?? 0) >= 3;
  const budget = emergency ? available : capacity;
  const body = job
    ? getLogisticsBody(job, budget, maxTier)
    : role === CreepRole.BUILDER
      ? logistics.rcl4Action
        ? getStationaryBuilderBody(budget)
        : getLogisticsBody(role, budget, maxTier)
      : getCreepBody(role, budget);
  const cost = getBodyCost(body);
  state.spawnReserve = Math.max(state.spawnReserve, cost);
  const spawn = state.spawns.find(({ spawning }) => !spawning);
  if (!spawn || body.length === 0 || available < cost) return true;

  const memory: CreepMemory = { role, room: state.room.name };
  if (job) memory.logisticsJob = job;
  if (source) {
    memory.sourceId = source.id;
    memory.workParts = body.filter((part) => part === WORK).length;
  }
  const name = `${role}_${state.room.name}_${Game.time}`;
  const result = spawn.spawnCreep(body, name, { memory });
  if (result === OK) console.log(`[spawn] ${state.room.name}/${spawn.name} -> ${name}`);
  else if (result !== ERR_NOT_ENOUGH_ENERGY) console.log(`[spawn] ${state.room.name}/${spawn.name} -> ${name} failed: ${result}`);
  return true;
}

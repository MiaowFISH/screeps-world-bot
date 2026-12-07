import type { LogisticsJob, MineJob } from "./room/logisticsLayout.js";

export type WestDispatch =
  | { job: "scout" | "claimer" }
  | { job: "worker" | "miner"; mine: MineJob }
  | { job: "mine-carrier" }
  | { job: "west-builder" | "west-upgrader" }
  | { job: "entrance-builder" }
  | { job: "entrance-carrier" };
export type WestSupport = WestDispatch["job"] | "carrier" | "builder" | "controller-keeper";
export type WestJob = "bootstrap-harvester" | "miner" | "mine-carrier" | "hub-carrier" | "builder-carrier" | "controller-carrier" | "controller-keeper";

declare global {
  /** 单房间配置；缺省视为启用。 */
  interface RoomConfig {
    enabled?: boolean;
  }

  /** Memory.config：只放运行期真正读取的配置。 */
  interface MemoryConfig {
    /** 按房间开关，例如 config.rooms["W9N9"] = { enabled: false }。 */
    rooms?: Record<string, RoomConfig>;
  }

  /** 本 tick 的路径质量；由 path.ts 统计、main 写入 Memory.stats。 */
  interface MovementStats {
    /** 本 tick 新计算的路径数（缓存命中不计）。 */
    pathCalls: number;
    /** 所有新路径的转向总数。 */
    turns: number;
    /** 单条路径的最大转向数。 */
    maxTurns: number;
  }

  /** Memory.stats 里的单房间快照。 */
  interface RoomStats {
    rcl: number;
    energyAvailable: number;
    energyCapacityAvailable: number;
  }

  /** Memory.stats：每 tick 覆盖写的 CPU / 经济快照。 */
  interface MemoryStats {
    time: number;
    cpu: {
      used: number;
      limit: number;
      bucket: number;
    };
    /** 清理后 Memory.creeps 的条目数：含正在孵化的 creep，与 Game.creeps 的数量可能不同。 */
    creeps: number;
    rooms: Record<string, RoomStats>;
    /** 本 tick 的路径转向统计，便于线上观测拉直效果。 */
    movement?: MovementStats;
  }

  /** 连续原地不动时记录的脱困状态。 */
  interface StuckMemory {
    x: number;
    y: number;
    /** 同格且零疲劳的连续 tick 数。 */
    ticks: number;
    /** 已尝试的随机脱困次数。 */
    attempts: number;
  }

  /** 单房间运行期状态；缺省视为空。 */
  interface RoomMemory {
    /** spawn 开始等待目标身体成本的 tick；undefined 表示未在等待。 */
    spawnWaitSince?: number;
    /** true 时 planConstruction 完全跳过：布局由玩家手动规划。 */
    manualLayout?: boolean;
    /** RAW 首次迁移完成后，日常修复道路不再暂停升级。 */
    rcl4LayoutComplete?: true;
    /** true 时先修跨房增援路；全部建成后由 planner 自动删除。 */
    expansionRoad?: true;
    /** 母房开启西侧扩建，接管后停止从母房补员。 */
    westExpansion?: true;
    /** 西房母房施工队工作中：通道优先，完成后建设中央箱。 */
    westEntrance?: true;
    westEntranceSupply?: { activeCarrier?: string; nextDeparture?: number };
    /** 西房的本地物流已为产兵建筑送过能量。 */
    westLocalSupply?: true;
  }

  interface Memory {
    /** Memory 结构版本；旧 Memory 视为 0，由 migrateMemory 升级。 */
    version?: number;
    config?: MemoryConfig;
    stats?: MemoryStats;
  }

  interface CreepMemory {
    role?: string;
    logisticsJob?: LogisticsJob;
    logisticsMine?: MineJob;
    /** 短驳装货时的矿点，决定本车用哪个 Storage 卸货位。 */
    logisticsCargoMine?: MineJob;
    /** 长驳已从第一只箱取货，下一 tick 继续在北侧补满。 */
    controllerLoading?: boolean;
    /** 长驳上次卸货时间和最近一次连续运输的耗时。 */
    controllerDeliveryAt?: number;
    controllerRoundTrip?: number;
    towerCarrierRetiring?: boolean;
    room?: string;
    building?: boolean;
    working?: boolean;
    sourceId?: string; // ID of the assigned energy source for harvesters
    /** harvester 的 WORK 部件数；用于按 WORK 负载平衡 source，旧 creep 缺省按 1 计。 */
    workParts?: number;
    /** 当前认领的采矿位；source 变更或进入投递/建造模式后失效。 */
    miningSpot?: { x: number; y: number; sourceId: string };
    /** builder 空手等待 harvester 投递的连续 tick 数；取到能量或回退采矿时清零。 */
    energyWaitTicks?: number;
    /** 专用于跨房增援路的高 WORK builder；路线完成后删除。 */
    expansionBuilder?: boolean;
    /** 从母房派往西房的增援职责。 */
    westSupport?: WestSupport;
    westEntranceDeparted?: true;
    westJob?: WestJob;
    /** upgrader 装填标记：true 表示还没装满、不出发；装满后为 false。 */
    filling?: boolean;
    /** 固定施工格，在同一格仍能施工时沿用。 */
    builderStation?: { x: number; y: number };
    /** 移动卡住检测；到达目标或换目标后由移动代码清理。 */
    stuck?: StuckMemory;
  }
}

export enum CreepRole {
  BUILDER = "Builder",
  WORKER = "Worker",
  UPGRADER = "Upgrader",
  HARVESTER = "Harvester",
  CARRIER = "Carrier",
  SCOUT = "Scout",
  CLAIMER = "Claimer",
  KEEPER = "Keeper",
}

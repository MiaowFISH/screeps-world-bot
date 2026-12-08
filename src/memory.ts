/** 当前 Memory 结构版本；没有 version 字段的旧 Memory 视为 0。 */
export const CURRENT_MEMORY_VERSION = 3;

/**
 * 版本号 -> 从上一版升级到该版本的迁移。
 * 2：删除自动拆墙遗留的 rooms[room].dismantle（该功能已整体移除）。
 * 3：西房自治，清除跨房增援状态。
 */
const migrations: Record<number, (memory: Memory) => void> = {
  1: (memory) => {
    memory.config = memory.config ?? {};
  },
  2: (memory) => {
    for (const roomMemory of Object.values(memory.rooms ?? {})) {
      // 旧版本写入的字段已从 RoomMemory 类型删除；迁移时按遗留形状清理。
      const legacyRoom: RoomMemory & { dismantle?: unknown } = roomMemory;
      delete legacyRoom.dismantle;
    }
  },
  3: (memory) => {
    for (const room of Object.values(memory.rooms ?? {})) {
      const legacy: RoomMemory & {
        expansionRoad?: unknown;
        westExpansion?: unknown;
        westEntrance?: unknown;
        westEntranceSupply?: unknown;
        westLocalSupply?: unknown;
      } = room;
      delete legacy.expansionRoad;
      delete legacy.westExpansion;
      delete legacy.westEntrance;
      delete legacy.westEntranceSupply;
      delete legacy.westLocalSupply;
    }
    for (const creep of Object.values(memory.creeps ?? {})) {
      const legacy: { logisticsJob?: string; expansionBuilder?: unknown; westEntranceDeparted?: unknown } = creep;
      delete legacy.expansionBuilder;
      delete legacy.westEntranceDeparted;
      if (legacy.logisticsJob === "expansion-carrier") {
        delete legacy.logisticsJob;
        creep.westSupport ??= "carrier";
      }
    }
  },
};

/**
 * 返回 Memory.creeps 中应删除的 creep 名。
 * 正在孵化的名字一律保留：官方 MMO 引擎的 Game.creeps 不包含孵化中的 creep，
 * 若只看 liveCreepNames 会在 spawnCreep 后第一 tick 删掉待孵化 creep 的 role。
 */
export function findDeadCreepMemoryNames(
  creepMemoryNames: readonly string[],
  liveCreepNames: ReadonlySet<string>,
  spawningNames: ReadonlySet<string>,
): string[] {
  const deadNames: string[] = [];
  for (const name of creepMemoryNames) {
    if (liveCreepNames.has(name) || spawningNames.has(name)) continue;
    deadNames.push(name);
  }
  return deadNames;
}

/**
 * 清理本 tick 不再处理的房间上的临时字段；房间条目为空时一并删除。
 * 房间被关闭、controller 丢失或暂时不可见时，spawn 等待标记不应悬空。
 */
export function cleanInactiveRoomMemory(memory: Memory, activeRoomNames: readonly string[]): void {
  if (!memory.rooms) return;
  for (const roomName of Object.keys(memory.rooms)) {
    if (activeRoomNames.includes(roomName)) continue;
    const roomMemory = memory.rooms[roomName];
    if (!roomMemory) {
      delete memory.rooms[roomName];
      continue;
    }
    delete roomMemory.spawnWaitSince;
    if (Object.keys(roomMemory).length === 0) delete memory.rooms[roomName];
  }
}

/**
 * 幂等迁移：重复调用不会重复应用。
 * @returns 迁移后的版本号
 */
export function migrateMemory(memory: Memory): number {
  let version = memory.version ?? 0;
  while (version < CURRENT_MEMORY_VERSION) {
    const next = version + 1;
    migrations[next]?.(memory);
    version = next;
    memory.version = version;
  }
  memory.version = version;
  return version;
}

/** 每次成功 upgradeController 固定恢复的降级计时；与 WORK 数和实际消耗能量无关。 */
export const CONTROLLER_DOWNGRADE_RESTORE = 100;

/** 计时器低于满窗口的一半时，才需要临时 keeper 值班。 */
export function needsControllerMaintenance(ticksToDowngrade: number, downgradeCap: number): boolean {
  return downgradeCap > 0 && ticksToDowngrade <= downgradeCap / 2;
}

/** 计时器未满时继续升级；到顶后停止，避免把能量倒进已经封顶的计时器。 */
export function shouldKeepUpgrading(ticksToDowngrade: number, downgradeCap: number): boolean {
  return downgradeCap > 0 && ticksToDowngrade < downgradeCap;
}

/** 从当前计时补到满窗口所需的能量；1 能量换 100 tick。 */
export function keeperEnergyNeeded(ticksToDowngrade: number, downgradeCap: number): number {
  const missing = downgradeCap - ticksToDowngrade;
  return missing > 0 ? Math.ceil(missing / CONTROLLER_DOWNGRADE_RESTORE) : 0;
}

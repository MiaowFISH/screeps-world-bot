import type { RoomState } from "./roomState.js";

/** 中央 Link 触发向控制器 Link 传电的最低发送量与接收端最低空位。 */
export const LINK_TRANSFER_MIN_ENERGY = 400;
export const LINK_RECEIVE_MIN_FREE = 400;

/** 房间 Link 调度：当中央 Link 冷却结束且控制器 Link 缺电时自动传能。 */
export function runRoomLinks(state: RoomState): boolean {
  const logistics = state.logistics;
  const center = logistics?.centerLink;
  const controller = logistics?.controllerLink;
  if (!center || !controller) return false;
  if (center.cooldown > 0) return false;
  if (center.store[RESOURCE_ENERGY] < LINK_TRANSFER_MIN_ENERGY) return false;
  if (controller.store.getFreeCapacity(RESOURCE_ENERGY) < LINK_RECEIVE_MIN_FREE) return false;
  return center.transferEnergy(controller) === OK;
}

import { describe, expect, it, vi } from "vitest";

import { runControllerKeeper } from "../src/role/westWorkers";
import type { RoomState } from "../src/room/roomState";
import { WEST_CONTROLLER, WEST_KEEPER_HARVEST, WEST_KEEPER_UPGRADE, WEST_MINES } from "../src/room/westLayout";
import { CreepRole } from "../src/types";

function makeSource(energy = 3000) {
  return { id: "east-source", pos: { ...WEST_MINES["mine-east"].source }, energy };
}

function makeController(ticksToDowngrade: number, level = 1) {
  return { id: "controller", my: true, level, ticksToDowngrade, pos: { ...WEST_CONTROLLER } };
}

function makeCreep(x: number, y: number, energy: number) {
  return {
    memory: { role: CreepRole.KEEPER, westJob: "controller-keeper", room: "E27S57" } as CreepMemory,
    pos: { x, y, inRangeTo: vi.fn<() => boolean>(() => true) },
    store: {
      [RESOURCE_ENERGY]: energy,
      getFreeCapacity: () => 100 - energy,
    },
    harvest: vi.fn<() => number>(() => OK),
    upgradeController: vi.fn<() => number>(() => OK),
  };
}

function makeState(controller: ReturnType<typeof makeController>, source = makeSource(), upgrader = false): RoomState {
  const upgradeCreep = { spawning: false, pos: { x: 0, y: 0 }, memory: { role: CreepRole.UPGRADER } };
  return {
    room: { name: "E27S57", controller },
    sources: [source],
    creeps: upgrader ? [upgradeCreep] : [],
    spawningMemories: [],
    west: {
      mines: { "mine-east": { source } },
      upgraders: upgrader ? [upgradeCreep] : [],
      keepers: [],
      builders: [],
    },
  } as unknown as RoomState;
}

describe("runControllerKeeper", () => {
  it("waits empty at the mine before the timer reaches half", () => {
    const controller = makeController(15_000);
    const creep = makeCreep(WEST_KEEPER_HARVEST.x, WEST_KEEPER_HARVEST.y, 0);

    runControllerKeeper(creep as unknown as Creep, makeState(controller));

    expect(creep.harvest).not.toHaveBeenCalled();
    expect(creep.upgradeController).not.toHaveBeenCalled();
  });

  it("harvests at the east mine once the timer reaches half", () => {
    const controller = makeController(10_000);
    const source = makeSource();
    const creep = makeCreep(WEST_KEEPER_HARVEST.x, WEST_KEEPER_HARVEST.y, 0);

    runControllerKeeper(creep as unknown as Creep, makeState(controller, source));

    expect(creep.harvest).toHaveBeenCalledWith(source);
    expect(creep.upgradeController).not.toHaveBeenCalled();
  });

  it("upgrades from the dedicated range-3 stand while the timer is below cap", () => {
    const controller = makeController(10_000);
    const creep = makeCreep(WEST_KEEPER_UPGRADE.x, WEST_KEEPER_UPGRADE.y, 100);

    runControllerKeeper(creep as unknown as Creep, makeState(controller));

    expect(creep.upgradeController).toHaveBeenCalledWith(controller);
  });

  it("stops upgrading exactly at the downgrade cap", () => {
    const controller = makeController(20_000);
    const creep = makeCreep(WEST_KEEPER_UPGRADE.x, WEST_KEEPER_UPGRADE.y, 100);

    runControllerKeeper(creep as unknown as Creep, makeState(controller));

    expect(creep.upgradeController).not.toHaveBeenCalled();
  });

  it("yields to an online upgrader", () => {
    const controller = makeController(10_000);
    const creep = makeCreep(WEST_KEEPER_HARVEST.x, WEST_KEEPER_HARVEST.y, 100);

    runControllerKeeper(creep as unknown as Creep, makeState(controller, makeSource(), true));

    expect(creep.upgradeController).not.toHaveBeenCalled();
  });
});

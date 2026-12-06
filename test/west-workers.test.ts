import { describe, expect, it, vi } from "vitest";

import { runWestBootstrapWorker } from "../src/role/westWorkers";
import type { RoomState } from "../src/room/roomState";
import { WEST_ENTRANCE_ROADS, WEST_HUB, WEST_MINE_CORRIDORS, WEST_MINES, WEST_SPAWN } from "../src/room/westLayout";

function makeBox(energy = 0) {
  return {
    id: "box",
    structureType: STRUCTURE_CONTAINER,
    pos: WEST_MINES["mine-west"].box,
    store: {
      [RESOURCE_ENERGY]: energy,
      getFreeCapacity: () => 2000 - energy,
    },
  };
}

function makeWorker(energy: number, free: number) {
  return {
    memory: { logisticsMine: "mine-west", sourceId: "source-west", building: true } as CreepMemory,
    pos: {
      x: WEST_MINES["mine-west"].box.x,
      y: WEST_MINES["mine-west"].box.y,
      isNearTo: () => true,
    },
    store: {
      [RESOURCE_ENERGY]: energy,
      getFreeCapacity: () => free,
    },
    build: vi.fn<() => number>(() => OK),
    transfer: vi.fn<() => number>(() => OK),
    withdraw: vi.fn<() => number>(() => OK),
    drop: vi.fn<() => number>(() => OK),
    harvest: vi.fn<() => number>(() => OK),
    say: vi.fn<() => void>(),
  };
}

function makeState(box: ReturnType<typeof makeBox>, sites: ConstructionSite[]): RoomState {
  const source = { id: "source-west", pos: { ...WEST_MINES["mine-west"].source }, energy: 3000 };
  return {
    room: { name: "E27S57", memory: { westEntrance: true } },
    sources: [source],
    spawns: [],
    creeps: [],
    hostiles: [],
    constructionSites: sites,
    west: {
      mines: { "mine-west": { source, box } },
      upgraders: [],
      builders: [],
    },
  } as unknown as RoomState;
}

describe("runWestBootstrapWorker", () => {
  it("unloads into its mine box when the only remaining sites belong to the entrance crew", () => {
    const box = makeBox();
    const worker = makeWorker(100, 0);
    const entranceSite = {
      id: "entrance",
      my: true,
      structureType: STRUCTURE_ROAD,
      pos: WEST_ENTRANCE_ROADS[0],
      progress: 0,
      progressTotal: 300,
    } as ConstructionSite;

    runWestBootstrapWorker(worker as unknown as Creep, makeState(box, [entranceSite]));

    expect(worker.build).not.toHaveBeenCalled();
    expect(worker.transfer).toHaveBeenCalledWith(box, RESOURCE_ENERGY);
  });

  it("never leaves the mine to build the hub, spawn, or another branch", () => {
    const box = makeBox();
    const worker = makeWorker(100, 0);
    const sites = [
      { id: "hub", my: true, structureType: STRUCTURE_CONTAINER, pos: WEST_HUB },
      { id: "spawn", my: true, structureType: STRUCTURE_SPAWN, pos: WEST_SPAWN },
      { id: "east-road", my: true, structureType: STRUCTURE_ROAD, pos: WEST_MINE_CORRIDORS["mine-east"][0] },
    ] as ConstructionSite[];

    runWestBootstrapWorker(worker as unknown as Creep, makeState(box, sites));

    expect(worker.build).not.toHaveBeenCalled();
    expect(worker.transfer).toHaveBeenCalledWith(box, RESOURCE_ENERGY);
  });

  it("harvests after unloading instead of withdrawing its own box energy back", () => {
    const box = makeBox(100);
    const worker = makeWorker(0, 100);
    const state = makeState(box, []);

    runWestBootstrapWorker(worker as unknown as Creep, state);

    expect(worker.withdraw).not.toHaveBeenCalled();
    expect(worker.harvest).toHaveBeenCalledWith(state.sources[0]);
  });

  it("withdraws from the box when a construction site still needs the energy", () => {
    const box = makeBox(100);
    const worker = makeWorker(0, 100);
    worker.memory.building = false;
    const localSite = {
      id: "west-road",
      my: true,
      structureType: STRUCTURE_ROAD,
      pos: WEST_MINE_CORRIDORS["mine-west"][0],
      progress: 0,
      progressTotal: 300,
    } as ConstructionSite;

    runWestBootstrapWorker(worker as unknown as Creep, makeState(box, [localSite]));

    expect(worker.withdraw).toHaveBeenCalledWith(box, RESOURCE_ENERGY, 100);
    expect(worker.harvest).not.toHaveBeenCalled();
  });

  it("builds only its next mine-owned road tile", () => {
    const box = makeBox();
    const worker = makeWorker(100, 0);
    const ownSite = {
      id: "west-road",
      my: true,
      structureType: STRUCTURE_ROAD,
      pos: WEST_MINE_CORRIDORS["mine-west"][0],
      progress: 0,
      progressTotal: 300,
    } as ConstructionSite;

    runWestBootstrapWorker(worker as unknown as Creep, makeState(box, [ownSite]));

    expect(worker.build).toHaveBeenCalledWith(ownSite);
    expect(worker.transfer).not.toHaveBeenCalled();
  });
});

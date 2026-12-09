import { describe, expect, it } from "vitest";

import { alignBaseTime, applyTickDiff, computeBaseTimes, iterateChunkTicks, type HistoryChunk, type RoomState } from "../scripts/room-history";

describe("room-history", () => {
  it("aligns ticks down to 100-tick boundaries and builds chunk sequences", () => {
    expect(alignBaseTime(84750199)).toBe(84750100);
    expect(alignBaseTime(84750100)).toBe(84750100);
    expect(computeBaseTimes(84750120, 84750350)).toEqual([84750100, 84750200, 84750300]);
  });

  it("applies object deletion, insertion, nested object merge, and array index patches", () => {
    const prev: RoomState = {
      creep1: {
        _id: "creep1",
        type: "creep",
        x: 10,
        y: 20,
        store: { energy: 50, U: 10 },
        body: [
          { type: "tough", hits: 100 },
          { type: "move", hits: 100 },
        ],
        actionLog: { harvest: { x: 11, y: 20 }, repair: null },
      },
      oldTomb: {
        _id: "oldTomb",
        type: "tombstone",
      },
    };

    const next = applyTickDiff(prev, {
      creep1: {
        x: 11,
        store: { energy: 100 },
        body: { "0": { type: "tough", hits: 40 } },
        actionLog: { harvest: null },
      },
      oldTomb: null,
      newTomb: {
        _id: "newTomb",
        type: "tombstone",
        x: 5,
        y: 6,
      },
    });

    // Does not mutate previous snapshot
    expect(prev.creep1.x).toBe(10);
    expect((prev.creep1.body as Array<{ hits: number }>)[0].hits).toBe(100);

    // Deleted and inserted objects
    expect(next.oldTomb).toBeUndefined();
    expect(next.newTomb).toEqual({ _id: "newTomb", type: "tombstone", x: 5, y: 6 });

    // Nested object one-level merge
    expect(next.creep1.x).toBe(11);
    expect(next.creep1.store).toEqual({ energy: 100, U: 10 });
    expect(next.creep1.actionLog).toEqual({ harvest: null, repair: null });

    // Array remains an Array after indexed object patch
    expect(Array.isArray(next.creep1.body)).toBe(true);
    expect(next.creep1.body).toEqual([
      { type: "tough", hits: 40 },
      { type: "move", hits: 100 },
    ]);
  });

  it("iterates ticks in ascending order and reconstructs cumulative state", () => {
    const chunk: HistoryChunk = {
      timestamp: 1796757102383,
      room: "E1N1",
      base: 1000,
      ticks: {
        "1002": { c1: { x: 3 } },
        "1000": { c1: { _id: "c1", x: 1, y: 5 } },
        "1001": { c1: { x: 2 } },
      },
    };

    const frames = Array.from(iterateChunkTicks(chunk));
    expect(frames.map((f) => [f.tick, f.state.c1.x, f.state.c1.y])).toEqual([
      [1000, 1, 5],
      [1001, 2, 5],
      [1002, 3, 5],
    ]);
  });
});

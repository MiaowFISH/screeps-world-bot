export interface EntranceSupplyCandidate {
  name: string;
  energy: number;
  range: number;
}

export function westEntranceServiceTicks(capacity: number, energyPerTick: number): number {
  if (capacity <= 0 || energyPerTick <= 0) throw new Error("Entrance supply requires positive capacity and build energy consumption");
  return Math.ceil(capacity / energyPerTick);
}

export function selectWestEntranceCarrier(candidates: readonly EntranceSupplyCandidate[], active?: string): string | undefined {
  const loaded = candidates.filter(({ energy }) => energy > 0);
  if (loaded.some(({ name }) => name === active)) return active;
  loaded.sort(
    (left, right) =>
      Number(left.range > 1) - Number(right.range > 1) || left.energy - right.energy || left.range - right.range || left.name.localeCompare(right.name),
  );
  return loaded[0]?.name;
}

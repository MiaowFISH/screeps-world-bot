export interface BuilderCapacity {
  workParts: number;
  ticksToLive?: number;
}

export interface BuilderDemand {
  remainingProgress: number;
  workPartsToSpawn: number;
  buildersToSpawn: number;
  activeBuilderLimit: number;
  targetBuilderCount: number;
}

const SUPPLIER_BUILDERS = 4;

export function targetSupplierCount(builderCount: number): number {
  return Math.ceil(builderCount / SUPPLIER_BUILDERS);
}

export function calculateBuilderDemand(
  sites: ReadonlyArray<Pick<ConstructionSite, "progress" | "progressTotal">>,
  builders: readonly BuilderCapacity[],
  spawningWorkParts: readonly number[],
  maxWorkParts: number,
  replacementLead = 0,
): BuilderDemand {
  let remainingProgress = 0;
  for (const site of sites) remainingProgress += Math.max(0, site.progressTotal - site.progress);
  if (remainingProgress === 0) return { remainingProgress, workPartsToSpawn: 0, buildersToSpawn: 0, activeBuilderLimit: 0, targetBuilderCount: 0 };

  const lifetimeWork = CREEP_LIFE_TIME * BUILD_POWER;
  const builderCapacity = (builder: BuilderCapacity) => builder.workParts * Math.max(0, builder.ticksToLive ?? CREEP_LIFE_TIME) * BUILD_POWER;
  const orderedBuilders = builders.filter((builder) => builder.workParts > 0).sort((a, b) => builderCapacity(b) - builderCapacity(a));
  const primaryBuilder = orderedBuilders[0];
  const activeBuilderLimit = primaryBuilder ? 1 : 0;

  const hasHealthyBuilder = Boolean(primaryBuilder && (primaryBuilder.ticksToLive ?? CREEP_LIFE_TIME) > replacementLead);
  const pendingCount = spawningWorkParts.length;
  const minimumWorkParts = Math.min(5, Math.max(1, maxWorkParts));
  const neededWorkParts = Math.ceil(remainingProgress / lifetimeWork);
  const workPartsToSpawn =
    !hasHealthyBuilder && pendingCount === 0 && maxWorkParts >= minimumWorkParts ? Math.min(maxWorkParts, Math.max(minimumWorkParts, neededWorkParts)) : 0;
  const buildersToSpawn = workPartsToSpawn > 0 ? 1 : 0;
  const targetBuilderCount = activeBuilderLimit + pendingCount + buildersToSpawn;

  return { remainingProgress, workPartsToSpawn, buildersToSpawn, activeBuilderLimit, targetBuilderCount };
}

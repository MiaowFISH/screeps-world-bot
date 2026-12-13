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
  const activeWorkParts = builders.reduce(
    (total, builder) => total + ((builder.ticksToLive ?? CREEP_LIFE_TIME) > replacementLead ? Math.max(0, builder.workParts) : 0),
    0,
  );
  const pendingWorkPartCount = spawningWorkParts.reduce((total, workParts) => total + Math.max(0, workParts), 0);
  let coveredProgress = spawningWorkParts.reduce((total, workParts) => total + workParts * lifetimeWork, 0);
  let activeBuilderLimit = 0;

  const orderedBuilders = builders.filter((builder) => builder.workParts > 0).sort((a, b) => builderCapacity(b) - builderCapacity(a));
  for (const builder of orderedBuilders) {
    if (coveredProgress >= remainingProgress) break;
    coveredProgress += builderCapacity(builder);
    activeBuilderLimit += 1;
  }

  const totalCapacity = coveredProgress + orderedBuilders.slice(activeBuilderLimit).reduce((total, builder) => total + builderCapacity(builder), 0);
  const capacityDeficit = Math.ceil(Math.max(0, remainingProgress - totalCapacity) / lifetimeWork);
  const availableWorkParts = Math.max(0, maxWorkParts - activeWorkParts - pendingWorkPartCount);
  const minimumWorkParts = Math.min(5, Math.max(1, maxWorkParts));
  const workPartsToSpawn =
    capacityDeficit > 0 && availableWorkParts >= minimumWorkParts ? Math.min(availableWorkParts, Math.max(minimumWorkParts, capacityDeficit)) : 0;
  const buildersToSpawn = workPartsToSpawn > 0 ? 1 : 0;
  const targetBuilderCount = activeBuilderLimit + spawningWorkParts.length + buildersToSpawn;

  return { remainingProgress, workPartsToSpawn, buildersToSpawn, activeBuilderLimit, targetBuilderCount };
}

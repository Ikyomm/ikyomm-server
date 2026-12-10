import { db, podMoodPresets, pods } from "@ikyomm/database";
import { and, eq, ne, sql } from "drizzle-orm";

type IncludeDeletedOptions = {
  includeDeleted?: boolean;
};

export async function findPodMoodPresetById(id: string, options?: IncludeDeletedOptions) {
  return db.query.podMoodPresets.findFirst({
    where: options?.includeDeleted
      ? eq(podMoodPresets.id, id)
      : and(eq(podMoodPresets.id, id), eq(podMoodPresets.isDeleted, false)),
  });
}

export async function findPodMoodPresetByTitle(title: string, excludeId?: string) {
  return db.query.podMoodPresets.findFirst({
    columns: {
      id: true,
      title: true,
    },
    where: and(
      eq(podMoodPresets.title, title),
      eq(podMoodPresets.isDeleted, false),
      excludeId ? ne(podMoodPresets.id, excludeId) : undefined
    ),
  });
}

export async function listPodSessionDurations() {
  // Tolerates null / non-array rate_config and non-numeric minutes.
  const result = await db.execute<{ minute: number }>(sql`
    SELECT DISTINCT (slab->>'minute')::int AS minute
    FROM ${pods},
      jsonb_array_elements(
        CASE WHEN jsonb_typeof(${pods.rateConfig}) = 'array' THEN ${pods.rateConfig} ELSE '[]'::jsonb END
      ) AS slab
    WHERE ${pods.isDeleted} = false AND slab->>'minute' ~ '^[1-9][0-9]*$'
    ORDER BY minute
  `);
  return result.rows.map((row) => row.minute);
}

import { sql } from "drizzle-orm";
import { index, jsonb, pgTable, text } from "drizzle-orm/pg-core";
import { user } from "../../auth";
import { referenceColumns } from "../../reference-columns";
import { AromaDefuserContainerType, OmmPodType } from "../enums";
import type {
  PodMoodPresetAromaDefuserContainerType,
  PodMoodPresetColor,
  PodMoodPresetEnabledPodTypes,
  PodMoodPresetRgb,
} from "./types";

export const podMoodPresets = pgTable(
  "pod_mood_presets",
  {
    id: text("id").primaryKey(),
    rgb: jsonb("rgb").$type<PodMoodPresetRgb>().notNull().default({ r: 255, g: 255, b: 255 }),
    title: text("title").notNull(),
    description: text("description"),
    thumbnail: text("thumbnail").notNull(),
    icon: text("icon").notNull(),
    color: jsonb("color")
      .$type<PodMoodPresetColor>()
      .notNull()
      .default({ fixed: "#FFFFFF", gradient: "linear-gradient(135deg, #FFFFFF, #E5E7EB)" }),
    enabledPodTypes: OmmPodType("enabled_pod_types")
      .array()
      .$type<PodMoodPresetEnabledPodTypes>()
      .notNull()
      .default(sql`ARRAY['NEO', 'PRIMO', 'RESTORE', 'SIGNATURE']::ommpod_type[]`),
    aromaDefuserContainerType: AromaDefuserContainerType("aroma_defuser_container_type")
      .$type<PodMoodPresetAromaDefuserContainerType>()
      .notNull()
      .default("SETTLE"),
    playlistIds: jsonb("playlist_ids").$type<string[]>().notNull().default([]),
    defaultMusic: text("default_music").notNull(),
    defaultMusicByMinute: jsonb("default_music_by_minute")
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    metadata: text("metadata"),
    ...referenceColumns(() => user.id),
  },
  (table) => [
    index("pod_mood_presets_title_idx").on(table.title),
    index("pod_mood_presets_enabledPodTypes_idx").using("gin", table.enabledPodTypes),
    index("pod_mood_presets_aromaDefuserContainerType_idx").on(table.aromaDefuserContainerType),
    index("pod_mood_presets_isDeleted_createdAt_idx").on(table.isDeleted, table.createdAt),
    index("pod_mood_presets_isDeleted_updatedAt_idx").on(table.isDeleted, table.updatedAt),
  ]
);

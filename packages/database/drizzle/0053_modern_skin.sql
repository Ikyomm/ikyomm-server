-- account.issuer and nullable user.panel were already applied in production outside migrations (verified 2026-12-10); recorded in the snapshot only.
SET LOCAL lock_timeout = '3s';--> statement-breakpoint
ALTER TABLE "pod_mood_presets" ADD COLUMN IF NOT EXISTS "default_music_by_minute" jsonb DEFAULT '{}'::jsonb NOT NULL;

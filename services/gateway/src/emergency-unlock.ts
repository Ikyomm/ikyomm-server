import { createRateLimit } from "@ikyomm/utils";
import type { Context } from "hono";

export const EMERGENCY_UNLOCK_PATHS = [
  "/api/ommpods/tablet/pods/:podId/emergency-unlock",
  "/api/ommpods/control/emergency-unlock/sessions/:sessionId",
  "/api/ommpods/sessions/emergency-unlock",
];

async function getEmergencyUnlockTarget(c: Context) {
  // The control path has no pod id; a session belongs to exactly one pod.
  const pathId = c.req.param("podId") ?? c.req.param("sessionId");
  const body = pathId ? null : await c.req.json().catch(() => null);
  const id = pathId ?? body?.podId;

  // Capped because it is caller input that ends up in a Redis key.
  return typeof id === "string" ? id.trim().slice(0, 64) : "unknown";
}

// Caps one IP cycling through many pod ids, which the per-pod limit cannot see.
export const emergencyUnlockIpRateLimit = createRateLimit({
  profile: "transactional",
  keyPrefix: "emergency-unlock-ip",
  maxRequests: 30,
  windowMs: 60_000,
  message: "Too many emergency unlock requests. Please retry shortly.",
  keyScope: "client",
});

export const emergencyUnlockRateLimit = createRateLimit({
  profile: "transactional",
  keyPrefix: "emergency-unlock",
  maxRequests: 10,
  windowMs: 60_000,
  message: "Too many emergency unlock requests. Please retry shortly.",
  keyScope: "client",
  keySuffix: getEmergencyUnlockTarget,
});

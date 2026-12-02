import type { NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth/current-user";
import { revokePushSubscription } from "@/lib/services/push";

export const dynamic = "force-dynamic";

// POST /api/push/unsubscribe { endpoint } — turn phone alerts OFF for
// this device (Phase 3 P3-E, #64). Revokes only the signed-in user's
// own row (this app revokes, never hard-deletes — src/lib/no-delete.ts).

export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ ok: false, message: "Sign in required." }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { endpoint?: unknown } | null;
  const endpoint = body?.endpoint;
  if (typeof endpoint !== "string" || endpoint.length === 0 || endpoint.length > 512) {
    return Response.json({ ok: false, message: "That subscription was not valid." }, { status: 400 });
  }
  await revokePushSubscription(user.id, endpoint);
  return Response.json({ ok: true });
}

import type { NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth/current-user";
import { markNotificationRead } from "@/lib/notification-reads";

export const dynamic = "force-dynamic";

// itemKey is stored in a VarChar(191) column; longer keys are rejected.
const MAX_ITEM_KEY_LENGTH = 191;

/** POST /api/notifications/mark-read { itemKey } — marks one bell item read for the signed-in user. */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ ok: false, message: "Sign in required." }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { itemKey?: unknown } | null;
  const itemKey = body?.itemKey;
  if (typeof itemKey !== "string" || itemKey.length === 0 || itemKey.length > MAX_ITEM_KEY_LENGTH) {
    return Response.json({ ok: false, message: "A valid itemKey is required." }, { status: 400 });
  }
  await markNotificationRead(user.id, itemKey);
  return Response.json({ ok: true });
}

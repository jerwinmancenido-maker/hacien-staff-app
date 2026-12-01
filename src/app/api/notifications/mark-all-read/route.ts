import type { NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth/current-user";
import { markAllNotificationsRead } from "@/lib/notification-reads";

export const dynamic = "force-dynamic";

// itemKey is stored in a VarChar(191) column; longer keys are dropped.
const MAX_ITEM_KEY_LENGTH = 191;
const MAX_ITEM_KEYS = 500;

/** POST /api/notifications/mark-all-read { itemKeys } — "Mark all read" for the signed-in user. */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ ok: false, message: "Sign in required." }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { itemKeys?: unknown } | null;
  if (!Array.isArray(body?.itemKeys)) {
    return Response.json({ ok: false, message: "An itemKeys array is required." }, { status: 400 });
  }
  const itemKeys = body.itemKeys
    .filter((k): k is string => typeof k === "string" && k.length > 0 && k.length <= MAX_ITEM_KEY_LENGTH)
    .slice(0, MAX_ITEM_KEYS);
  await markAllNotificationsRead(user.id, itemKeys);
  return Response.json({ ok: true });
}

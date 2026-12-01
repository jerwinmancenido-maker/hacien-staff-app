import type { NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth/current-user";
import { getNotifications } from "@/lib/notifications";
import { markAllNotificationsRead } from "@/lib/notification-reads";
import { markAllKeyIntersection, notificationItemKey } from "@/lib/notification-types";

export const dynamic = "force-dynamic";

/**
 * POST /api/notifications/mark-all-read { itemKeys } — "Mark all read"
 * for the signed-in user. Micro-round: the client sends the item keys
 * of the sections exactly as they stand on its screen, and the server
 * marks only their intersection with its OWN current feed for this
 * user. Snapshot semantics with server validation — this supersedes
 * fix round F1's server-feed-only marking, which also marked items
 * that had arrived after the user's last view, unseen: an item newer
 * than the client's snapshot is not in it and stays unread, while a
 * key outside the caller's own feed (foreign or forged) is ignored.
 * A missing or malformed body intersects to nothing and marks nothing.
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ ok: false, message: "Sign in required." }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { itemKeys?: unknown } | null;
  const sections = await getNotifications(user);
  const serverKeys = sections.flatMap((s) => s.items.map((i) => notificationItemKey(s.key, i)));
  const itemKeys = markAllKeyIntersection(body?.itemKeys, serverKeys);
  await markAllNotificationsRead(user.id, itemKeys);
  return Response.json({ ok: true });
}

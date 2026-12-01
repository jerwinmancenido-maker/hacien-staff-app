import { getCurrentUser } from "@/lib/auth/current-user";
import { getNotifications } from "@/lib/notifications";
import { markAllNotificationsRead } from "@/lib/notification-reads";
import { notificationItemKey } from "@/lib/notification-types";

export const dynamic = "force-dynamic";

/**
 * POST /api/notifications/mark-all-read — "Mark all read" for the
 * signed-in user. Fix round F1: the key set is computed from the
 * server's OWN current feed (every item of every section), never from
 * a client-supplied list — the client cannot mark anything read that
 * its own feed does not currently show this user.
 */
export async function POST() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ ok: false, message: "Sign in required." }, { status: 401 });
  const sections = await getNotifications(user);
  const itemKeys = sections.flatMap((s) => s.items.map((i) => notificationItemKey(s.key, i)));
  await markAllNotificationsRead(user.id, itemKeys);
  return Response.json({ ok: true });
}

import { getCurrentUser } from "@/lib/auth/current-user";
import { getNotifications } from "@/lib/notifications";
import { notificationUnreadTotal } from "@/lib/notification-types";

export const dynamic = "force-dynamic";

/**
 * GET /api/notifications/count — the bell's light poll target.
 * Returns ONLY the signed-in user's unread count, never the feed.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ ok: false, message: "Sign in required." }, { status: 401 });
  const sections = await getNotifications(user);
  return Response.json({ ok: true, unread: notificationUnreadTotal(sections) });
}

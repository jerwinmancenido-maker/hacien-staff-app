import { getCurrentUser } from "@/lib/auth/current-user";
import { getNotifications } from "@/lib/notifications";

export const dynamic = "force-dynamic";

/**
 * GET /api/notifications/feed — the full bell feed for the signed-in
 * user, sections with per-item read flags. Fetched when the panel opens.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ ok: false, message: "Sign in required." }, { status: 401 });
  const sections = await getNotifications(user);
  return Response.json({ ok: true, sections });
}

import { getCurrentUser } from "@/lib/auth/current-user";
import { vapidPublicKey } from "@/lib/services/push";

export const dynamic = "force-dynamic";

/**
 * GET /api/push/public-key — the VAPID public key the browser needs to
 * subscribe this device. Null when push is not (validly) configured on
 * the server: the toggle then stays off. The public key is not a
 * secret, but the route is session-gated like every notifications API.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ ok: false, message: "Sign in required." }, { status: 401 });
  return Response.json({ ok: true, publicKey: vapidPublicKey() });
}

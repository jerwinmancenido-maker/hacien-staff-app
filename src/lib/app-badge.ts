import { appBadgeAction } from "./push-payload";

/**
 * Phase 3 P3-E (#65): apply the bell's unread count to the installed
 * app's icon badge via the Badging API. Called by the bell whenever
 * its unread value changes (first paint, the 60s poll, local
 * mark-read actions) so the icon and the bell never disagree.
 * Unsupported browsers have no setAppBadge — a silent no-op there,
 * and any failure is swallowed: a badge must never break the bell.
 */
export function syncAppBadge(unread: number): void {
  try {
    const nav = navigator as Navigator & {
      setAppBadge?: (count: number) => Promise<void>;
      clearAppBadge?: () => Promise<void>;
    };
    const action = appBadgeAction(unread);
    if (action.kind === "set") {
      void nav.setAppBadge?.(action.count)?.catch(() => {});
    } else {
      void nav.clearAppBadge?.()?.catch(() => {});
    }
  } catch {
    // No navigator / no Badging API — nothing to sync.
  }
}

/**
 * Data models for the Company section's spec-rendered cards (Settings
 * PR 4) — the pure builders the settings page hands SettingsForm
 * alongside each card's spec. The PR 3 precedent (users-model.ts):
 * the mapping out of the settings snapshot lives here, in one pure
 * place, so the parity test exercises the page's real mapping.
 *
 * Shapes are the renderer's, not the store's: the alerts model carries
 * each rule's roles as three booleans (the spec binds them one by one);
 * the stored rule carries a roles array. Posted names never come from
 * the model — they compose from the specs' field names and group roots.
 */

import { ALERT_EVENT_KEYS, type Settings } from "@/lib/settings/schema";

export function featuresModel(features: Settings["features"]): Record<string, unknown> {
  return { features: { ...features } };
}

export function alertsModel(alerts: Settings["alerts"]): Record<string, unknown> {
  const rules: Record<string, unknown> = {};
  for (const key of ALERT_EVENT_KEYS) {
    const rule = alerts[key];
    rules[key] = {
      enabled: rule.enabled,
      roles: {
        admin: rule.roles.includes("admin"),
        approver: rule.roles.includes("approver"),
        staff: rule.roles.includes("staff"),
      },
      emails: [...rule.emails],
    };
  }
  return { alerts: rules };
}

export function identityModel(identity: Settings["identity"]): Record<string, unknown> {
  return { identity: { ...identity } };
}

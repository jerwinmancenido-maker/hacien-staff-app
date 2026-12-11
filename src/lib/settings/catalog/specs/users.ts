/**
 * Spec — settings.users (plan §6.1, verbatim shape).
 *
 * The Users list surface: intro, the Access review card, and the user
 * list as a RecordList whose row template is a PrimaryCell with a
 * ChipSet and a RowMenu. Actions are named events only; the app supplies
 * the handlers (users.edit → the existing edit route, users.reviewed →
 * the existing markAccessReviewedAction behind the Access review card).
 */

import type { SurfaceSpec } from "../catalog";

export const USERS_SPEC: SurfaceSpec = {
  protocolVersion: "1.0",
  surface: "settings.users",
  components: [
    {
      id: "intro",
      component: "SectionIntro",
      props: {
        title: "Users and roles",
        help: "Who can sign in, and what each person may do.",
      },
    },
    {
      id: "accessReview",
      component: "SettingsCard",
      props: { title: "Access review" },
    },
    {
      id: "list",
      component: "RecordList",
      props: {
        view: { path: "/users/view" },
        sortColumns: ["name", "roles", "costs", "status"],
      },
      children: ["row"],
    },
    {
      id: "row",
      component: "PrimaryCell",
      props: {
        name: { path: "/users/items/*/name" },
        email: { path: "/users/items/*/email" },
      },
      children: ["chips", "menu"],
    },
    {
      id: "chips",
      component: "ChipSet",
      props: { chips: { path: "/users/items/*/chips" } },
    },
    {
      id: "menu",
      component: "RowMenu",
      props: { items: [{ label: "Edit user", action: "users.edit" }] },
    },
  ],
  dataModel: {
    users: { path: "/users" },
    view: { path: "/users/view" },
  },
  actions: {
    "users.edit": {
      handler: "existing edit route /settings/users/{id} (the [id] page exists; the /settings/users index does not)",
    },
    "users.reviewed": { handler: "markAccessReviewedAction (existing, Access review card)" },
  },
};

/**
 * The spec as the settings page renders it (PR 3): the shell (PR 2)
 * already renders the section's one SectionIntro, so the tab spec omits
 * the intro node — R-O3's single-instance rule. The Access review node
 * stays: the page supplies the real card as host content under its id.
 */
export const USERS_TAB_SPEC: SurfaceSpec = {
  ...USERS_SPEC,
  components: USERS_SPEC.components.filter((c) => c.id !== "intro"),
};

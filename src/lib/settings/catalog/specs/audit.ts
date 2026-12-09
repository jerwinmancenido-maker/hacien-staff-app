/**
 * Specs — settings.audit (plan §6.4; Settings PR 9).
 *
 * These specs are the two audit cards' DOCUMENTS OF RECORD, not
 * their renderers (the PRINT_SPEC precedent, PR 7): both cards stay
 * bespoke hosts adopting the catalog components the specs name.
 * - The Audit log card (AuditLogTab) is a server component: its
 *   filters post a plain GET form, and its entries cells are
 *   host-rendered (record links, the plain-sentence summaries, the
 *   person pair) — DataTableView projects plain model values and
 *   cannot carry them. The host renders the app's DataTable with
 *   exactly the spec's columns, and the app's ListPager (§5 #30:
 *   the spec binds to the component; the host passes its
 *   filter-preserving hrefFor + jumpParams, which the view's
 *   {page}-only template cannot express).
 * - The Settings change log card (page.tsx's ChangeLog) repeats one
 *   DiffRow per changed leaf of each version — a dynamic count a
 *   static component list cannot enumerate. The host instantiates
 *   the spec's parameterised DiffRow template per leaf, in order
 *   (§6 intro's instantiation mechanism).
 *
 * What lands with PR 9, per §6.4 / §8's PR 9 row:
 * - O8: the change log renders one catalog `DiffRow` per change —
 *   the leaf's human label from the label registry (§4) instead of
 *   the raw key, values through the shared diff machinery, long
 *   values expandable in full.
 * - O7 (audit half): the person filter's options are SelectField's
 *   person variant (§5 #19 — name + email rendered as the label
 *   pair, "Name — email"), and the entries table's Who column
 *   renders the same name + email pair (the PrimaryCell pattern:
 *   name line, email line under it).
 * - O10 (counters, regression check): the pager is the shared
 *   ListPager, whose sentence is spaced by construction ("Page X
 *   of Y · N entries"); the card's "N versions recorded" count is
 *   the host's card-head text, recorded below as the count node.
 *
 * Named deltas from §6.4's drawing:
 * - From/To: §6.4 names TextField + formatHint "YYYY-MM-DD"; the
 *   shipped filter uses native date inputs, which embody the
 *   format. The spec records the TextField + formatHint; the host
 *   keeps the date inputs (§8 parity — the shipped shape wins,
 *   the booklet precedent).
 * - Person filter: AUDIT_LOG_SPEC binds f-user to SelectField's
 *   person variant (§5 #19); the host keeps a native <select>
 *   whose options carry the same name — email pair — the same
 *   class of named delta as the from/to date inputs above.
 * - Change-log count: the card-head "N versions recorded" count
 *   reflects the host's newest-200 window (page.tsx queries with
 *   take: 200), so the count caps at 200.
 * - The entries DataTable's Who column: §6.4 says the person
 *   column renders via PrimaryCell; in the catalog PrimaryCell is
 *   RecordList's row template, so inside a DataTable the host
 *   renders the pair itself (see O7 above) — same words, same
 *   two-line shape as the Record cell beside it.
 * - Filter option lists ride bindings (/audit/*Options): they are
 *   data (the AUDIT_ENTITIES / ACTIONS vocabularies and the user
 *   list), never spec literals.
 * - No StickySaveBar on either card: neither card has a save
 *   action (read-only surfaces; R-O1 governs cards WITH a
 *   card-level save — the API keys exception family).
 */

import type { SurfaceSpec } from "../catalog";

export const AUDIT_LOG_SPEC: SurfaceSpec = {
  protocolVersion: "1.0",
  surface: "settings.audit.log",
  components: [
    {
      id: "card",
      component: "SettingsCard",
      props: { title: "Audit log" },
      children: ["f-entity", "f-action", "f-user", "f-from", "f-to", "entries", "pager"],
    },
    {
      id: "f-entity",
      component: "SelectField",
      props: { name: "entity", options: { path: "/audit/entityOptions" } },
    },
    {
      id: "f-action",
      component: "SelectField",
      props: { name: "action", options: { path: "/audit/actionOptions" } },
    },
    {
      id: "f-user",
      component: "SelectField",
      props: { name: "user", options: { path: "/audit/userOptions" } },
    },
    {
      id: "f-from",
      component: "TextField",
      props: { name: "from", formatHint: "YYYY-MM-DD" },
    },
    {
      id: "f-to",
      component: "TextField",
      props: { name: "to", formatHint: "YYYY-MM-DD" },
    },
    {
      id: "entries",
      component: "DataTable",
      props: {
        label: "Audit log",
        stickyHeader: true,
        columns: [
          { key: "when", label: "When" },
          { key: "who", label: "Who" },
          { key: "record", label: "Record" },
          { key: "what", label: "What happened", sortable: false },
        ],
        rows: { path: "/audit/entries" },
      },
    },
    {
      id: "pager",
      component: "ListPager",
      props: {
        page: { path: "/audit/page" },
        totalPages: { path: "/audit/totalPages" },
        total: { path: "/audit/total" },
        noun: "entries",
        jumpAction: "/settings",
        hrefFor: "/settings?tab=audit&page={page}",
      },
    },
  ],
  dataModel: { audit: { path: "/audit" } },
  actions: {
    "audit.filter": { handler: "GET /settings?tab=audit — the host toolbar form (existing)" },
    "audit.page": { handler: "ListPager links + jump form, filters preserved (existing)" },
  },
};

export const CHANGELOG_SPEC: SurfaceSpec = {
  protocolVersion: "1.0",
  surface: "settings.audit.changelog",
  components: [
    {
      id: "card",
      component: "SettingsCard",
      props: { title: "Settings change log" },
      children: ["count", "row"],
    },
    {
      id: "count",
      component: "InlineNote",
      props: { text: { path: "/changelog/countText" } },
    },
    {
      // The row template: the host instantiates this DiffRow once
      // per changed leaf of each version, in changedLeaves order,
      // with {changedKey} = the version's changed key and {leaf} =
      // the leaf's dotted path inside that section's snapshot
      // (for withholding versions the leaf is "<CODE>.<field>").
      id: "row",
      component: "DiffRow",
      props: {
        fieldPath: "{changedKey}.{leaf}",
        before: { path: "/change/before" },
        after: { path: "/change/after" },
        expandable: true,
      },
    },
  ],
  dataModel: {
    changelog: { path: "/changelog" },
    change: { path: "/change" },
  },
  actions: {},
};

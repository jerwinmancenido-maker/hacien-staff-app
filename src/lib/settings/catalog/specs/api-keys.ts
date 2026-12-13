/**
 * Spec — settings.api-keys (plan §6.4; Settings PR 10).
 *
 * This spec is the card's DOCUMENT OF RECORD, not its renderer (the
 * PRINT_SPEC / AUDIT_SPEC precedent): the API keys card stays a
 * bespoke host (ApiKeysTab) because its body is stateful client
 * machinery no spec surface carries — the shown-once token panel, the
 * copy-to-clipboard button, the inline revoke confirm, and a create
 * form whose fields lock while a fresh key is on screen. The spec
 * records the card's structure, bindings and actions exactly as §6.4
 * draws them; the foundation suite validates it like every other
 * spec.
 *
 * What lands with PR 10, per §6.4 / §8's PR 10 row:
 * - O3: the explanation appears ONCE. §6.0 R-O3's ruling for this
 *   card: the card's InlineNote carries the explanation; the section
 *   intro keeps a one-line help. The intro help is trimmed to
 *   "Keys for other software using /api/v1." — the two claims it used
 *   to repeat (every key acts as the API / Bot user; the full key is
 *   shown once, at creation) now live only in the card's note, whose
 *   shipped text is the InlineNote below, verbatim.
 * - O9: no blank tail — the card ends at its content (the keys table
 *   is the last element; nothing pads the tab).
 * - O7: every row carries its revoke action (the spec's RowMenu);
 *   the row's person renders as the PrimaryCell pair (name + the
 *   prefix/created line as its second line in the host's table).
 *
 * Named deltas from §6.4's drawing (the shipped shape wins, §8
 * parity — the booklet precedent):
 * - The host renders the keys as a table (Name / Scopes / Created by
 *   / Last used / Status / action), not a RecordList; the spec's
 *   RecordList + PrimaryCell + ChipSet record the same content in
 *   the catalog's list shape: the name is the cell's title and the
 *   key prefix its data line (the binding below) — the host composes
 *   that line as "starts <prefix>… · created <date>", the date being
 *   host-rendered chrome, not a bound field; the
 *   status word its chip. Scopes render as the row's plain text in
 *   the host (a scope list, not a chip set) — the ChipSet binding
 *   below is the row's status/scopes data root, and the header delta
 *   is this sentence.
 * - §6.4 draws PrimaryButton("New key"); the shipped button reads
 *   "Create key" and submits the create form — the spec records the
 *   shipped label.
 * - §6.4's tree omits the create form's Expires select; the shipped
 *   form has it (Never / 30 / 90 / 365 days) and the spec records it.
 * - The Scopes group: the host renders one plain checkbox per
 *   API_SCOPES entry, all sharing the posted name "scopes" (a
 *   multi-value group — checking posts the scope's value). The
 *   spec's ToggleRows record each scope's label and membership; a
 *   ToggleRow's hidden-"false" pair does NOT apply to a value group
 *   and the host does not render one. When the server pepper is not
 *   set, every control in the group is disabled (the card fails
 *   closed with its alert) — §6.4's pepper-not-set disabled state.
 * - No StickySaveBar: key creation is its own action (R-O1 named
 *   exception). Creating and revoking are the card's existing
 *   actions — PR 10 changes neither; it records them.
 *
 * Credential hygiene (the surface manages live credentials'
 * metadata): only the key PREFIX is ever bound (the /keys rows carry
 * keyPrefix, never a full key); the full key exists only in the
 * create action's shown-once response, which no spec node binds.
 */

import type { SpecComponent, SurfaceSpec } from "../catalog";

/** API_SCOPES (src/lib/api/scopes.ts), transcribed; pinned by test. */
const API_SCOPES: { value: string; label: string }[] = [
  { value: "full", label: "Full access (every scope)" },
  { value: "read", label: "Read everything" },
  { value: "write", label: "Write (drafts and master data)" },
  { value: "customers:read", label: "Customers — read" },
  { value: "customers:write", label: "Customers — create and update" },
  { value: "items:read", label: "Items — read" },
  { value: "store-orders:write", label: "Store orders — create (web checkout intake)" },
  { value: "leads:write", label: "Leads — create (website intake)" },
  { value: "leads:read", label: "Leads — read tracking status" },
  { value: "store:read", label: "Store catalogue — read (website sync)" },
  { value: "pricelist:sweep", label: "Pricelist — run the freshness sweep" },
];

const scopeToggles: SpecComponent[] = API_SCOPES.map((s) => ({
  id: `scope-${s.value.replace(":", "-")}`,
  component: "ToggleRow",
  props: { name: "scopes", label: s.label, value: { path: `/create/scopes/${s.value}` } },
}));

export const API_KEYS_SPEC: SurfaceSpec = {
  protocolVersion: "1.0",
  surface: "settings.api-keys",
  components: [
    {
      id: "card",
      component: "SettingsCard",
      props: { title: "API keys" },
      children: ["note", "list", "f-name", "g-scopes", "f-expiry", "create"],
    },
    {
      id: "note",
      component: "InlineNote",
      props: {
        text: "Keys let other software use the staff app through /api/v1. Every key acts as the dedicated API / Bot user, so a key can never do more than that user could here — and it can never move money or send email. The full key is shown once, when it is created.",
      },
    },
    {
      id: "list",
      component: "RecordList",
      props: {
        view: { path: "/keys/view" },
        items: { path: "/keys/items" },
        sortColumns: ["name", "scopes", "createdBy", "lastUsed", "status"],
      },
      children: ["row"],
    },
    {
      id: "row",
      component: "PrimaryCell",
      props: {
        name: { path: "/keys/items/*/name" },
        email: { path: "/keys/items/*/keyPrefix" },
      },
      children: ["chips", "menu"],
    },
    {
      id: "chips",
      component: "ChipSet",
      props: { chips: { path: "/keys/items/*/chips" } },
    },
    {
      id: "menu",
      component: "RowMenu",
      props: {
        items: [{ label: "Revoke", action: "apiKeys.revoke", danger: true }],
      },
    },
    {
      id: "f-name",
      component: "FieldRow",
      props: { label: "Key name" },
      children: ["f-name-in"],
    },
    {
      id: "f-name-in",
      component: "TextField",
      props: { name: "name", value: { path: "/create/name" }, placeholder: "e.g. PepStack sync" },
    },
    {
      id: "g-scopes",
      component: "FieldGroup",
      props: { legend: "Scopes", root: "/create" },
      children: scopeToggles.map((t) => t.id),
    },
    ...scopeToggles,
    {
      id: "f-expiry",
      component: "FieldRow",
      props: { label: "Expires" },
      children: ["f-expiry-in"],
    },
    {
      id: "f-expiry-in",
      component: "SelectField",
      props: {
        name: "expiry",
        value: { path: "/create/expiry" },
        options: [
          { value: "none", label: "Never" },
          { value: "30", label: "In 30 days" },
          { value: "90", label: "In 90 days" },
          { value: "365", label: "In 1 year" },
        ],
      },
    },
    {
      id: "create",
      component: "PrimaryButton",
      props: { label: "Create key", action: "apiKeys.create" },
    },
  ],
  dataModel: {
    keys: { path: "/keys" },
    create: { path: "/create" },
  },
  actions: {
    "apiKeys.create": { handler: "createApiKeyAction (existing)" },
    "apiKeys.revoke": { handler: "revokeApiKeyAction (existing)" },
  },
};

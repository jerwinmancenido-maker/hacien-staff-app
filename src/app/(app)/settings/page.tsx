import Link from "next/link";
import { createHash } from "node:crypto";
import { AccessReviewCard } from "./AccessReviewCard";
import { requirePagePermission } from "@/lib/auth/current-user";
import { db } from "@/lib/db";
import { roleLabel } from "@/lib/permissions";
import { getSettingsSnapshot } from "@/lib/settings";
import { changedLeaves } from "@/lib/settings/form";
import { listWithholdingRates, WITHHOLDING_SETTINGS_KEY } from "@/lib/services/withholding";
import { fromScaled, toScaled } from "@/lib/quotes/calc";
import { SETTINGS_LABELS, isSettingsKey } from "@/lib/settings/schema";
import { formatDateTime, formatPeso } from "@/lib/format";
import { TAX_CALENDAR_PROVISIONAL_BANNER } from "@/lib/tax/calendar-constants";
import { incomeTaxMethodSelectYears } from "@/lib/tax/income-tax-method";
import { Chip, EmptyState } from "@/components/ui";
import { PlusIcon, UsersIcon, GearIcon } from "@/components/Icons";
import { SettingsForm } from "./SettingsForm";
import { featuresTabSpec } from "@/lib/settings/catalog/specs/features";
import { ALERTS_TAB_SPEC } from "@/lib/settings/catalog/specs/alerts";
import { IDENTITY_TAB_SPEC } from "@/lib/settings/catalog/specs/identity";
import { alertsModel, featuresModel, identityModel, registrationLabelDisplay, wordingModel } from "./company-model";
import {
  TAX_CATEGORY_CONFIRM_BODY,
  TAX_CATEGORY_TRIPWIRE_WARNING,
  taxCategoryTripwireActive,
} from "@/lib/print/tax-category";
import { WORDING_TAB_SPEC } from "@/lib/settings/catalog/specs/wording";
import { DOCUMENTS_TAB_SPEC } from "@/lib/settings/catalog/specs/documents";
import { documentsModel } from "./documents-model";
import { QUOTE_DEFAULTS_TAB_SPEC } from "@/lib/settings/catalog/specs/quote-defaults";
import { COLLECTIONS_TAB_SPEC } from "@/lib/settings/catalog/specs/collections";
import { taxYearTabSpec } from "@/lib/settings/catalog/specs/tax-year";
import { approvalTabSpec } from "@/lib/settings/catalog/specs/approval";
import { LISTS_TAB_SPEC } from "@/lib/settings/catalog/specs/lists";
import { taxYearModel } from "./tax-model";
import { approvalModel, listsModel, quotesModel } from "@/app/(app)/settings/quote-terms-model";
import { BOOKLET_TAB_SPEC } from "@/lib/settings/catalog/specs/booklet";
import { bookletModel, collectionsModel } from "./booklet-model";
import { TaxCalendarForm } from "./TaxCalendarForm";
import { NumberingForm } from "./NumberingForm";
import { PrintCompanyForm } from "./PrintCompanyForm";
import { redactPrintForForm } from "@/lib/print/account-number";
import { defaultQuoteTermsText } from "@/lib/print/quote-terms";
import { WithholdingForm } from "./WithholdingForm";
import { uploadMaxMb } from "@/lib/business-docs/sniff";
import { saveSettingsAction, savePrintCompanyAction, saveWithholdingAction, saveBusinessAction, setBusinessActiveAction, savePaymentTermPresetsAction, revealAccountNumberAction } from "./actions";
import { PaymentTermPresetsForm } from "./PaymentTermPresetsForm";
import { BusinessesForm } from "./BusinessesForm";
import { listBusinesses } from "@/lib/services/businesses";
import { AuditLogTab } from "./AuditLogTab";
import { ApiKeysTab, type ApiKeyRow } from "./ApiKeysTab";
import { listApiKeys } from "@/lib/api/keys-admin";
import { apiKeyPepper } from "@/lib/api/keys";
import { API_BOT_EMAIL } from "@/lib/api/bot-user";
import { SpecSurface } from "@/lib/settings/catalog/render";
import { DiffRow } from "@/lib/settings/catalog/components";
import { settingsShellModel, settingsShellSpec } from "@/lib/settings/catalog/specs/shell";
import { USERS_TAB_SPEC } from "@/lib/settings/catalog/specs/users";
import { userListRow } from "./users-model";

// S-85: Settings is a left list of sections. Old ?tab= keys still resolve
// to their section, so bookmarks and links keep working.
const SECTIONS = [
  { key: "company", label: "Company and letterhead", help: "Your company details and the letterhead on every print. Changes apply to new documents only." },
  { key: "documents", label: "Documents and numbering", help: "How document numbers run, and when business documents warn about expiry." },
  { key: "quote-terms", label: "Quote terms", help: "Approval limits, quote validity, and the payment terms offered on quotes." },
  { key: "tax", label: "Tax and BIR", help: "Tax year, BIR calendar, and withholding rates. Check with your accountant when unsure." },
  { key: "booklet", label: "Invoice booklet", help: "Booklet invoice numbers and how collections are recorded." },
  { key: "businesses", label: "Businesses", help: "Other businesses whose transactions you record in this app. Their orders stay out of this company's sales, Books and tax." },
  { key: "users", label: "Users and roles", help: "Who can sign in, and what each person may do." },
  { key: "api-keys", label: "API keys", help: "Keys for other software using /api/v1." },
  { key: "audit", label: "Audit log", help: "Every change, sign-in and settings save, plus past settings versions. Records are never deleted." },
] as const;
type Section = (typeof SECTIONS)[number]["key"];
const SECTION_BY_TAB: Record<string, Section> = {
  company: "company",
  print: "company",
  features: "company",
  alerts: "company",
  identity: "company",
  wording: "company",
  documents: "documents",
  numbering: "documents",
  "quote-terms": "quote-terms",
  approval: "quote-terms",
  lists: "quote-terms",
  tax: "tax",
  "tax-calendar": "tax",
  withholding: "tax",
  booklet: "booklet",
  billing: "booklet",
  businesses: "businesses",
  users: "users",
  "api-keys": "api-keys",
  audit: "audit",
  changelog: "audit",
};


export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ tab?: string; view?: string; entity?: string; action?: string; user?: string; from?: string; to?: string; page?: string }> }) {
  await requirePagePermission("manage_settings");
  const allParams = await searchParams;
  const { tab: raw } = allParams;
  const section: Section = SECTION_BY_TAB[raw ?? ""] ?? "company";
  const snap = await getSettingsSnapshot();
  const s = snap.settings;
  // PR 7: the Print & company form never receives a full account
  // number — it gets the redacted print section plus each account's
  // mask, so the page payload carries no full number (plan §4).
  const printForm = redactPrintForForm(s.print);
  // Print & company remount key: a hash of exactly the data the form
  // seeds its state from (company + print + the account masks), so
  // the form remounts when its OWN save lands (dropping cleared rows,
  // re-aligning the masks) but NOT when a sibling card's save bumps
  // the global settings version - keying by snap.versionId silently
  // discarded unsaved edits on this card (Release 27 scenario hunt,
  // Major 1). The legacy quoteTerms leaf is excluded from the basis:
  // the quotes card's best-effort clear of it must not remount this
  // form either - the field no longer lives here.
  const printSeed: Record<string, unknown> = { ...printForm.print };
  delete printSeed.quoteTerms;
  const printCompanyKey = createHash("sha256")
    .update(JSON.stringify({ company: s.company, print: printSeed, masks: printForm.masks }))
    .digest("hex");
  const businesses = section === "businesses" ? await listBusinesses() : [];
  const save = (key: string) => saveSettingsAction.bind(null, key);

  const activeSection = SECTIONS.find((t) => t.key === section) ?? SECTIONS[0];
  const versionLine = `Version ${snap.version} · in effect since ${formatDateTime(snap.effectiveFrom)}. Every save makes a new version; existing documents keep theirs.`;
  // PR 5: the Tax year card's visible method-by-year selects — computed
  // once, shared by the card's spec, its model and the host's hidden
  // preservation inputs (the conventional form computed the same list
  // inline three times).
  const taxMethodYears = incomeTaxMethodSelectYears(s.taxYear.year, s.taxYear.incomeTaxMethodsByYear ?? {});
  // Tax-category tripwire (plan section 4.7): stands while the
  // category is VAT-registered and any fenced prose still says
  // Non-VAT. No dismiss control by design — it ends only when the
  // gated wording pass lands (deployed) or the category flips back.
  const tripwireActive = taxCategoryTripwireActive(s);
  // PR 2: the frame — shell, section nav, section intro — renders from
  // the settings.shell spec through the catalog renderer. The section
  // bodies stay host content under the shell's id until their own card
  // PRs spec them (PRs 3-10); the header's Add user button rides the
  // shell's actions slot.
  const body = (
    <>
        {tripwireActive && (
          <div className="alert warn" role="status">
            {TAX_CATEGORY_TRIPWIRE_WARNING} The wording pass is Jerwin&apos;s — his approval plus
            legal/CPA engagement — and it is tracked until this warning clears.
          </div>
        )}

        {section === "users" && <UsersTab />}

        {section === "quote-terms" && (
          <>
            <SettingsForm
              title="Approval rules"
              label={SETTINGS_LABELS.approval}
              versionId={snap.versionId}
              action={save("approval")}
              spec={approvalTabSpec(
                `Now ${formatPeso(s.approval.totalAbove)}`,
                `At ${formatPeso(s.approval.poTotalAbove)} or less: no approval step. Strictly above: Approver/Admin sign-off (Admin may self-approve; Approver may not). Applies to new POs; each PO keeps the limit from when it was created.`,
              )}
              model={approvalModel(s.approval)}
            />
            <SettingsForm
              title="Quote defaults"
              label={SETTINGS_LABELS.quotes}
              versionId={snap.versionId}
              action={save("quotes")}
              spec={QUOTE_DEFAULTS_TAB_SPEC}
              // The model carries the EFFECTIVE quote-terms text (the
              // new home, or the legacy print leaf until the move
              // completes) — what prints actually use. Saving makes
              // the home authoritative (the quotes save clears the
              // legacy leaf when it supersedes it).
              model={quotesModel(s.quotes, defaultQuoteTermsText(s))}
            />
          </>
        )}

        {section === "documents" && (
          <NumberingForm
            label={SETTINGS_LABELS.numbering}
            versionId={snap.versionId}
            action={save("numbering")}
            numbering={s.numbering}
            taxYear={s.taxYear.year}
          />
        )}

        {section === "tax" && (
          <SettingsForm
            title="Tax year"
            label={SETTINGS_LABELS.taxYear}
            versionId={snap.versionId}
            action={save("taxYear")}
            spec={taxYearTabSpec(taxMethodYears, s.taxYear.year, `Now ${formatPeso(s.taxYear.nonVatLimit)}`)}
            model={taxYearModel(s.taxYear, taxMethodYears)}
            hiddenFields={[
              {
                name: "incomeTaxMethodsByYearPrior",
                value: JSON.stringify(s.taxYear.incomeTaxMethodsByYear ?? {}),
              },
              { name: "methodByYearYears", value: taxMethodYears.join(",") },
            ]}
            confirmBodyOnChange={{
              field: "isVatRegistered",
              from: String(s.taxYear.isVatRegistered),
              body: TAX_CATEGORY_CONFIRM_BODY,
            }}
          />
        )}

        {section === "tax" && (
          <TaxCalendarForm
            label={SETTINGS_LABELS.taxCalendar}
            versionId={snap.versionId}
            action={save("taxCalendar")}
            corUploadedAndChecked={s.taxCalendar.corUploadedAndChecked}
            obligations={s.taxCalendar.obligations}
            intro="Owner-only. Turn obligations on or off and edit due days. Dates are provisional until the COR is uploaded and checked. This never files or pays anything. Do not add the abolished 0605 fee."
            corHint={`When off, the calendar shows: “${TAX_CALENDAR_PROVISIONAL_BANNER}”`}
          />
        )}

        {section === "tax" && <WithholdingTab versionId={snap.versionId} />}

        {section === "booklet" && (
          <>
            <SettingsForm
              title="Invoice booklet"
              label={SETTINGS_LABELS.invoiceBooklet}
              versionId={snap.versionId}
              action={save("invoiceBooklet")}
              spec={BOOKLET_TAB_SPEC}
              model={bookletModel(s.invoiceBooklet)}
            />
            <p className="faint small settings-tab-link">
              <Link href="/billing/booklet">Open booklet usage grid →</Link> Voided invoice numbers are never reused.
            </p>
            <SettingsForm
              title="Collections"
              label={SETTINGS_LABELS.collections}
              versionId={snap.versionId}
              action={save("collections")}
              spec={COLLECTIONS_TAB_SPEC}
              model={collectionsModel(s.collections)}
            />
          </>
        )}

        {section === "company" && (
          <SettingsForm
            title="Features"
            label={SETTINGS_LABELS.features}
            versionId={snap.versionId}
            action={save("features")}
            spec={featuresTabSpec(s.identity.appShortName)}
            model={featuresModel(s.features)}
          />
        )}

        {section === "company" && (
          <>
            <p className="faint small settings-tab-link">
              Email alerts are one-way notes about things that just happened — they never approve, pay or
              change anything; approvals stay in the app. Alerts go out by email only: a chat channel would
              need a bot key, which is not set up.
            </p>
            <SettingsForm
              title="Email alerts"
              label={SETTINGS_LABELS.alerts}
              versionId={snap.versionId}
              action={save("alerts")}
              showDocumentsOnlyFooter={false}
              spec={ALERTS_TAB_SPEC}
              model={alertsModel(s.alerts)}
            />
          </>
        )}

        {section === "company" && (
          <PrintCompanyForm
            // Remount when the data this form seeds from changes
            // (printCompanyKey, above): its own save must drop
            // cleared rows and re-align the account masks, but a
            // sibling card's save must not discard unsaved edits.
            key={printCompanyKey}
            company={s.company}
            print={printForm.print}
            accountMasks={printForm.masks}
            versionId={snap.versionId}
            action={savePrintCompanyAction}
            revealAction={revealAccountNumberAction}
            isVatRegistered={s.taxYear.isVatRegistered}
            maxMb={uploadMaxMb()}
          />
        )}

        {section === "company" && (
          <SettingsForm
            title="App identity"
            label={SETTINGS_LABELS.identity}
            versionId={snap.versionId}
            action={save("identity")}
            spec={IDENTITY_TAB_SPEC}
            model={identityModel(s.identity)}
          />
        )}

        {section === "company" && (
          <>
            <p className="faint small settings-tab-link">
              Lawyer-governed texts (BIR-WORDING.md): the wording below is the settled legal text printed on
              documents. Changing any of it needs Jerwin&apos;s approval and legal verification first.
            </p>
            <SettingsForm
              title="Print wording (lawyer-governed)"
              label={SETTINGS_LABELS.wording}
              versionId={snap.versionId}
              action={save("wording")}
              spec={WORDING_TAB_SPEC}
              model={{
                ...wordingModel(s.wording),
                derived: { registrationLabel: registrationLabelDisplay(s.taxYear.isVatRegistered) },
              }}
              hiddenFields={[{ name: "nonVatLabel", value: s.wording.nonVatLabel }]}
            />
          </>
        )}

        {section === "quote-terms" && (
          <SettingsForm
            title="Lists"
            label={SETTINGS_LABELS.lists}
            versionId={snap.versionId}
            action={save("lists")}
            spec={LISTS_TAB_SPEC}
            model={listsModel(s.lists)}
            hiddenFields={[
              // Carried invisibly so saving the plain lists never resets the
              // presets edited in the card below (parsed in settings/form.ts).
              { name: "paymentTermPresets", value: JSON.stringify(s.lists.paymentTermPresets) },
            ]}
          />
        )}

        {section === "quote-terms" && (
          <PaymentTermPresetsForm presets={s.lists.paymentTermPresets} versionId={snap.versionId} action={savePaymentTermPresetsAction} />
        )}

        {section === "documents" && (
          <SettingsForm
            title="Business documents"
            label={SETTINGS_LABELS.documents}
            versionId={snap.versionId}
            action={save("documents")}
            spec={DOCUMENTS_TAB_SPEC}
            model={documentsModel(s.documents)}
          />
        )}

        {section === "businesses" && (
          <BusinessesForm
            ownCompanyName={s.company.name}
            businesses={businesses}
            saveAction={saveBusinessAction}
            toggleAction={setBusinessActiveAction}
          />
        )}

        {section === "api-keys" && <ApiKeysSection />}

        {section === "audit" && (
          <>
            <AuditLogTab
              search={{
                entity: allParams.entity,
                action: allParams.action,
                user: allParams.user,
                from: allParams.from,
                to: allParams.to,
                page: allParams.page,
              }}
            />
            <ChangeLog />
          </>
        )}
    </>
  );
  return (
    <SpecSurface
      spec={settingsShellSpec(versionLine)}
      model={settingsShellModel({
        navItems: SECTIONS.map((t) => ({ key: t.key, label: t.label })),
        activeSection: section,
        introTitle: activeSection.label,
        introHelp: activeSection.help,
      })}
      hostContent={{
        shell: body,
        "shell:actions":
          section === "users" ? (
            <Link className="btn" href="/settings/users/new">
              <PlusIcon /> Add user
            </Link>
          ) : undefined,
      }}
    />
  );
}

async function WithholdingTab({ versionId }: { versionId: string }) {
  const rates = await listWithholdingRates();
  return (
    <WithholdingForm
      versionId={versionId}
      action={saveWithholdingAction}
      rows={rates.map((r) => ({
        id: r.id,
        code: r.code,
        label: r.label,
        lineKind: r.lineKind,
        atcCode: r.atcCode ?? "",
        // 0.0150 → "1.5"
        ratePct: fromScaled(toScaled(Number(r.rate).toFixed(4), 4), 2).replace(/\.?0+$/, ""),
        active: r.active,
        note: r.note ?? "",
      }))}
    />
  );
}

async function UsersTab() {
  const users = await db.user.findMany({ orderBy: [{ active: "desc" }, { name: "asc" }] });
  const lastReview = await db.accessReview.findFirst({ orderBy: { reviewedAt: "desc" } });
  if (!users.length) {
    return (
      <div className="card settings-section">
        <EmptyState icon={<UsersIcon size={20} />} line="No users yet." />
      </div>
    );
  }

  // PR 3: the Users list renders from the §6.1 spec through the catalog
  // renderer. Rows are host-owned data (the userListRow mapping); the
  // Access review card rides as host content under its spec node id;
  // users.edit resolves to the real edit route per row. Every row —
  // including the API bot's — carries the Edit user menu (O7, §5 #27):
  // the bot's edit route is its [id] page, which explains its locked
  // state. The section intro is the shell's (PR 2), never repeated here.
  return (
    <SpecSurface
      spec={USERS_TAB_SPEC}
      model={{ users: { items: users.map(userListRow) } }}
      hostContent={{
        accessReview: <AccessReviewCard lastReviewedAt={lastReview?.reviewedAt ?? null} />,
      }}
      actionHrefs={{ "users.edit": "/settings/users/{id}" }}
    />
  );
}

async function ChangeLog() {
  const versions = await db.settingsVersion.findMany({
    orderBy: { version: "desc" },
    include: { createdBy: { select: { name: true } } },
    take: 200,
  });
  if (!versions.length) {
    return (
      <div className="card settings-section">
        <EmptyState icon={<GearIcon size={20} />} line="No settings changes yet." />
      </div>
    );
  }

  return (
    <div className="card settings-section changelog-card">
      <div className="card-head">
        <h2 className="settings-section-title">Settings change log</h2>
        <div className="right">
          <span className="faint small">{versions.length} versions recorded</span>
        </div>
      </div>
      <div className="activity-timeline changelog-timeline">
        {versions.map((v, i) => (
          <div key={v.id} className="activity-timeline-item">
            <div className="timeline-node">
              <span className="timeline-dot" aria-hidden />
              {i < versions.length - 1 && <span className="timeline-line" aria-hidden />}
            </div>
            <div className="timeline-content">
              <div className="changelog-item-head">
                <span className="chip dark">v{v.version}</span>
                <span className="strong">{v.createdBy?.name ?? "Seed defaults"}</span>
                <span className="faint small">{formatDateTime(v.effectiveFrom)}</span>
                <Chip tone="grey">
                  {v.changedKey === WITHHOLDING_SETTINGS_KEY
                    ? "Withholding rates"
                    : v.changedKey && isSettingsKey(v.changedKey)
                      ? SETTINGS_LABELS[v.changedKey]
                      : "Defaults"}
                </Chip>
              </div>
              <div className="changelog-item-body">
                {v.changedKey ? (
                  <div className="changelog-diff-list">
                    {changedLeaves(v.before, v.after).map((c) => (
                      <DiffRow
                        key={c.key}
                        fieldPath={v.changedKey ? `${v.changedKey}.${c.key}` : c.key}
                        before={c.before}
                        after={c.after}
                      />
                    ))}
                  </div>
                ) : (
                  <span className="muted small">First version loaded from seed defaults</span>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** REQ-API-001 PR-B: API keys section (server wrapper — loads keys, checks the pepper). */
async function ApiKeysSection() {
  const rows = await listApiKeys();
  let pepperSet = true;
  try {
    apiKeyPepper();
  } catch {
    pepperSet = false;
  }
  const keys: ApiKeyRow[] = rows.map((r) => ({
    id: r.id,
    name: r.name,
    keyPrefix: r.keyPrefix,
    scopes: r.scopes,
    createdByName: r.createdByName,
    createdAt: r.createdAt.toISOString(),
    expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
    lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
    status: r.status,
  }));
  return <ApiKeysTab keys={keys} pepperSet={pepperSet} />;
}

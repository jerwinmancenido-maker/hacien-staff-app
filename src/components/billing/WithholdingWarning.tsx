// Finding 1666: the collection form's withholding-plausibility warning
// banner. Presentational only — the text (and the percentage and amount
// inside it) comes from the ONE helper in src/lib/billing/deductions.ts,
// mirroring CreditLimitWarning. Warning only; it never blocks a save.
export function WithholdingWarning({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <div className="alert warn" role="status">
      {text}
    </div>
  );
}

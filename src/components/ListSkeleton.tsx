/**
 * Phase 1b B23: loading shapes for the main lists. The wrapper stays
 * invisible for the first 300ms (fast loads never flash a skeleton), then
 * fades in. Geometry matches the real lists, re-measured on main in the
 * R2 fix round (the first round read the wrong rows): table rows 57px
 * desktop / 56px phone — except Quotes on phone, whose real rows stack
 * to ~104px; customer cards 64px / 142px. The head zone and the table
 * header bar keep the real pages' header + toolbar heights, so the
 * first row lands at the same Y as the real first row and the page does
 * not jump when the data arrives. The shapes are static — no pulse: a
 * continuous animation on the whole skeleton subtree competed with
 * hydration on a throttled phone CPU during the content swap and cost
 * measurable direct-open time (R2 fix round).
 *
 * Phase 2 P2-F: every remaining list segment reuses this component via
 * its own loading.tsx. Pages without a per-page CSS override use the
 * base geometry (the standard list-table shape). The census of which
 * lists are covered — and which routes deliberately are not — is
 * locked in tests/p2f-skeletons.test.ts.
 */
export function ListSkeleton({
  label,
  page,
  variant = "rows",
}: {
  label: string;
  page: string;
  variant?: "rows" | "cards";
}) {
  return (
    <div className="skel" data-page={page} role="status" aria-label={`Loading ${label}`}>
      <div className="skel-head">
        <div className="skel-bar skel-title" />
        <div className="skel-bar skel-sub" />
        <div className="skel-bar skel-tools" />
      </div>
      {variant === "cards" ? (
        <div className="skel-cards">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="card skel-block" />
          ))}
        </div>
      ) : (
        <div className="card skel-card">
          <div className="skel-thead" />
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="skel-row">
              <div className="skel-bar" style={{ width: "22%" }} />
              <div className="skel-bar" style={{ width: "34%" }} />
              <div className="skel-bar" style={{ width: "14%", marginLeft: "auto" }} />
            </div>
          ))}
        </div>
      )}
      <span className="sr-only">Loading…</span>
    </div>
  );
}

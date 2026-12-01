// HACIEN service worker — push carrier only (Phase 3 #63, P3-D).
//
// This worker exists so P3-E can deliver Web Push notifications. It
// deliberately stores nothing and intercepts nothing: there is no
// fetch handler and no offline copy of any page or response — the app
// must never serve stale business data (the same staleness call that
// shaped the #45 page-cache decision). Keep it that way: if a future
// change needs the worker to touch a fetch, that is a new decision,
// not an edit here (tests/pwa-shell.test.ts pins this shape).

self.addEventListener("push", (event) => {
  // P3-E fills this in: show the privacy-safe notification the
  // payload names (section + count only). Until the server can send
  // pushes there is nothing to show.
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  // P3-E fills this in: focus the app on the named section.
});

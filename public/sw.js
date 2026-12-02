// HACIEN service worker — push carrier only (Phase 3 #63, P3-D;
// handlers filled in by P3-E #64/#65).
//
// This worker exists to deliver Web Push notifications. It
// deliberately stores nothing and intercepts nothing: there is no
// fetch handler and no offline copy of any page or response — the app
// must never serve stale business data (the same staleness call that
// shaped the #45 page-cache decision). Keep it that way: if a future
// change needs the worker to touch a fetch, that is a new decision,
// not an edit here (tests/pwa-shell.test.ts pins this shape).
//
// Payload contract (src/lib/push-payload.ts): the server sends ONLY
// { title, body, url, section, badge } — a section label, a generic
// line, the section page, and the unread count. No customer name, no
// amount, no document number ever reaches this worker, so nothing
// private can land on a lock screen.

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = {};
  }
  const title = typeof data.title === "string" && data.title ? data.title : "HACIEN";
  const body = typeof data.body === "string" ? data.body : "";
  const url = typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/";
  const tag = typeof data.section === "string" ? "hacien-" + data.section : "hacien";
  const badge = typeof data.badge === "number" && isFinite(data.badge) ? data.badge : null;

  event.waitUntil(
    (async () => {
      // #65: while the app is closed, a push arrival refreshes the
      // icon badge from the payload's unread count — the same rule
      // the bell applies while the app is open (set when positive,
      // cleared at zero). Unsupported platforms skip silently.
      try {
        if (badge !== null && self.navigator && "setAppBadge" in self.navigator) {
          if (badge > 0) await self.navigator.setAppBadge(badge);
          else await self.navigator.clearAppBadge();
        }
      } catch (e) {
        // A badge failure must never swallow the notification itself.
      }
      await self.registration.showNotification(title, {
        body: body,
        icon: "/brand/icon-192.png",
        tag: tag,
        data: { url: url },
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const url = typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/";
  event.waitUntil(
    (async () => {
      // Focus the app if it is already open (navigating it to the
      // section); otherwise open the section page in a new window.
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        if ("focus" in client) {
          await client.focus();
          if ("navigate" in client) {
            try {
              await client.navigate(url);
            } catch (e) {
              // Navigation can refuse cross-origin or dead clients;
              // the focused window still shows the app.
            }
          }
          return;
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});

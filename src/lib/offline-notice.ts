/**
 * Phase 2 P2-I (#51): the offline notice's state machine — pure, so the
 * banner component stays a thin shell over it.
 *
 * States:
 * - "online": nothing renders.
 * - "offline": the persistent notice renders for as long as the browser
 *   stays offline — it is NOT a timed toast; only the browser coming back
 *   online moves it on.
 * - "back": the brief "Back online" note; the component times it out with
 *   the "expire" event.
 */
export type OfflineNoticeState = "online" | "offline" | "back";
export type OfflineNoticeEvent = "went-offline" | "came-online" | "expire";

export function offlineNoticeReducer(state: OfflineNoticeState, event: OfflineNoticeEvent): OfflineNoticeState {
  switch (event) {
    case "went-offline":
      // From any state, offline wins and persists.
      return "offline";
    case "came-online":
      // Only a real offline stretch earns the "Back online" note; a stray
      // online event while already online changes nothing.
      return state === "offline" ? "back" : state;
    case "expire":
      // The timeout only dismisses the brief back-online note — it must
      // never clear the offline notice while still offline.
      return state === "back" ? "online" : state;
  }
}

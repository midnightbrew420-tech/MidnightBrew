// Copy paid orders into the Euphoria POS (branch "midnight"). See app/api/pos/route.ts.

/** Send one paid order to the POS. Never throws; safe to call more than once. */
export function sendToPos(orderId: string) {
  try {
    fetch("/api/pos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ orderId }),
      keepalive: true,
    }).catch(() => {});
  } catch {}
}

/** Send any paid orders from the last two days that didn't reach the POS yet. */
export function sendPendingToPos() {
  try {
    fetch("/api/pos", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => {});
  } catch {}
}

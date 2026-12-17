import { base44 } from "@/api/base44Client";

export const PRESETS = {
  g1: { id: "g1", label: "GAME 1", bubbles: 20, columns: 3, variant: "green" },
  g2: { id: "g2", label: "GAME 2", bubbles: 50, columns: 5, variant: "yellow" },
  g3: { id: "g3", label: "GAME 3", bubbles: 100, columns: 7, variant: "pink" },
};

export const PRESET_LIST = [PRESETS.g1, PRESETS.g2, PRESETS.g3];

const NAME_KEY = "matrix.player.name";
const CONN_KEY = "matrix.conn.id";

/** One connection id per TAB, so a reload reclaims the same seat. */
export function connId() {
  if (typeof window === "undefined") return "server";
  let id = window.sessionStorage.getItem(CONN_KEY);
  if (!id) {
    id = crypto.randomUUID();
    window.sessionStorage.setItem(CONN_KEY, id);
  }
  return id;
}

export function readName() {
  if (typeof window === "undefined") return "PLAYER";
  return window.localStorage.getItem(NAME_KEY) || "";
}

export function writeName(name) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(NAME_KEY, String(name || "").slice(0, 14));
}

export function playerName() {
  const stored = readName().trim();
  if (stored) return stored;
  const generated = `P${Math.floor(100 + Math.random() * 900)}`;
  writeName(generated);
  return generated;
}

export function shareLink(roomId) {
  if (typeof window === "undefined") return "";
  return `${window.location.origin}/room/${roomId}`;
}

export function connectQueue(preset) {
  return base44.actors.QueueRoom(`queue-${preset}`).connect({ id: connId() });
}

export function connectMatch(roomId) {
  return base44.actors.MatchRoom(roomId).connect({ id: connId() });
}

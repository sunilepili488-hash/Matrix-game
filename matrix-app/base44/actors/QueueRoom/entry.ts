import { Actor } from "base44:runtime/actors";

/** One matchmaking queue per preset. Pairs exactly two real players, never a robot. */

const PRESETS = ["g1", "g2", "g3"];

export default class QueueRoom extends Actor {
  waiting = [];

  async handleStart() {
    const saved = await this.storage.get("waiting");
    if (Array.isArray(saved)) this.waiting = saved;
    const live = new Set(this.getConnections().map((c) => c.id));
    this.waiting = this.waiting.filter((w) => live.has(w.connId));
  }

  async handleConnect(conn) {
    conn.send({ type: "queue", waiting: this.waiting.length });
  }

  async handleMessage(conn, msg) {
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "join") {
      if (!PRESETS.includes(msg.preset)) {
        conn.send({ type: "error", message: "Unknown game preset." });
        return;
      }
      const name = String(msg.name || "PLAYER").trim().slice(0, 14) || "PLAYER";
      if (!this.waiting.some((w) => w.connId === conn.id)) {
        this.waiting.push({ connId: conn.id, name, preset: msg.preset, at: Date.now() });
      }
      await this.storage.put("waiting", this.waiting);
      conn.send({ type: "searching", waiting: this.waiting.length });
      await this.tryPair();
      return;
    }

    if (msg.type === "leave") {
      this.waiting = this.waiting.filter((w) => w.connId !== conn.id);
      await this.storage.put("waiting", this.waiting);
      conn.send({ type: "left" });
    }
  }

  async handleClose(conn) {
    this.waiting = this.waiting.filter((w) => w.connId !== conn.id);
    await this.storage.put("waiting", this.waiting);
  }

  async tryPair() {
    if (this.waiting.length < 2) return;

    const first = this.waiting[0];
    const second = this.waiting.find(
      (w, i) => i > 0 && w.preset === first.preset && w.connId !== first.connId,
    );
    if (!second) return;

    this.waiting = this.waiting.filter(
      (w) => w.connId !== first.connId && w.connId !== second.connId,
    );
    await this.storage.put("waiting", this.waiting);

    const roomId = crypto.randomUUID();
    try {
      await this.client.asServiceRole.actors.MatchRoom(roomId).seed({
        kind: "matchmaking",
        preset: first.preset,
        roomId,
        players: [{ name: first.name }, { name: second.name }],
      });
    } catch (error) {
      const conns = this.getConnections();
      for (const id of [first.connId, second.connId]) {
        const conn = conns.find((c) => c.id === id);
        if (conn) conn.send({ type: "error", message: "Could not create the match. Try again." });
      }
      return;
    }

    const conns = this.getConnections();
    const pair = [
      { connId: first.connId, seat: 0 },
      { connId: second.connId, seat: 1 },
    ];
    for (const entry of pair) {
      const conn = conns.find((c) => c.id === entry.connId);
      if (conn) conn.send({ type: "matched", roomId, seat: entry.seat });
    }
  }
}

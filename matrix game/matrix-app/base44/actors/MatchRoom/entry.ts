import { Actor, ActorError } from "base44:runtime/actors";

/** Authoritative online match room: lobby, secret matrices, turns, attacks. */

const COLORS = [
  "red", "blue", "green", "yellow", "purple", "orange", "pink",
  "cyan", "brown", "white", "grey", "magenta", "lime", "teal",
];

const PRESETS = {
  g1: { bubbles: 20, columns: 3 },
  g2: { bubbles: 50, columns: 5 },
  g3: { bubbles: 100, columns: 7 },
};

const MAX_PLAYERS = 4;

const rand = (n) => Math.floor(Math.random() * n);
const randColor = () => COLORS[rand(COLORS.length)];

function randomColumns(total, n) {
  const cols = Array.from({ length: n }, () => []);
  for (let i = 0; i < total; i += 1) cols[rand(n)].push(randColor());
  return cols;
}

const totalOf = (seat) => (seat.columns || []).reduce((sum, c) => sum + c.length, 0);

function resolveNormal(column, color) {
  for (let i = column.length - 1; i >= 0; i -= 1) {
    if (column[i] === color) {
      let start = i;
      while (start > 0 && column[start - 1] === color) start -= 1;
      const indices = [];
      for (let k = start; k < column.length; k += 1) indices.push(k);
      return { hit: i, start, indices, remaining: column.slice(0, start) };
    }
  }
  return null;
}

function nextAlive(seats, from) {
  for (let step = 1; step <= seats.length; step += 1) {
    const i = (from + step) % seats.length;
    if (seats[i].alive) return i;
  }
  return from;
}

export default class MatchRoom extends Actor {
  seats = [];
  phase = "lobby";
  kind = "private";
  code = "";
  mode = "stair";
  bubbles = 50;
  columnCount = 5;
  targeting = "random";
  turnIndex = 0;
  winnerId = null;
  log = [];

  async handleStart() {
    const saved = await this.storage.get("room");
    if (saved) {
      this.seats = saved.seats || [];
      this.phase = saved.phase || "lobby";
      this.kind = saved.kind || "private";
      this.code = saved.code || "";
      this.mode = saved.mode || "stair";
      this.bubbles = saved.bubbles ?? 50;
      this.columnCount = saved.columnCount ?? 5;
      this.targeting = saved.targeting || "random";
      this.turnIndex = saved.turnIndex ?? 0;
      this.winnerId = saved.winnerId ?? null;
      this.log = saved.log || [];
    }
    const live = new Set(this.getConnections().map((c) => c.id));
    this.seats.forEach((s) => {
      s.connected = live.has(s.connId);
    });
    if (live.size) this.broadcastState();
  }

  persist() {
    return this.storage.put("room", {
      seats: this.seats,
      phase: this.phase,
      kind: this.kind,
      code: this.code,
      mode: this.mode,
      bubbles: this.bubbles,
      columnCount: this.columnCount,
      targeting: this.targeting,
      turnIndex: this.turnIndex,
      winnerId: this.winnerId,
      log: this.log,
    });
  }

  seatOf(connId) {
    return this.seats.findIndex((s) => s.connId === connId);
  }

  viewFor(viewer) {
    return {
      type: "state",
      you: viewer,
      phase: this.phase,
      kind: this.kind,
      code: this.code,
      mode: this.mode,
      bubbles: this.bubbles,
      columnCount: this.columnCount,
      targeting: this.targeting,
      turnIndex: this.turnIndex,
      winnerId: this.winnerId,
      log: this.log.slice(-12),
      players: this.seats.map((s, i) => ({
        seat: i,
        name: s.name,
        isHost: !!s.isHost,
        ready: !!s.ready,
        connected: !!s.connected,
        alive: !!s.alive,
        total: totalOf(s),
        targetId: s.targetId ?? null,
        columns: i === viewer ? s.columns : null,
        counts: i === viewer ? null : (s.columns || []).map((c) => c.length),
      })),
    };
  }

  broadcastState() {
    const conns = this.getConnections();
    for (const conn of conns) {
      const seat = this.seatOf(conn.id);
      if (seat < 0) {
        conn.send({ type: "room", phase: this.phase, code: this.code, kind: this.kind });
        continue;
      }
      conn.send(this.viewFor(seat));
    }
  }

  async handleConnect(conn) {
    const taken = this.seats.filter((s) => s.connId).length;
    if (taken >= MAX_PLAYERS) {
      conn.reject(4001, "room full");
      return;
    }
    conn.send({ type: "room", phase: this.phase, code: this.code, kind: this.kind });
    conn.send({ type: "waiting", message: "SEND YOUR NAME" });
  }

  async handleMessage(conn, msg) {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "hello") {
      const seat = await this.claimSeat(conn, msg.name);
      if (seat < 0) {
        conn.send({ type: "error", message: "This room is full." });
        return;
      }
      conn.send({ type: "state", ...this.viewFor(seat) });
      this.broadcastState();
      return;
    }

    const seat = this.seatOf(conn.id);
    if (seat < 0) {
      conn.send({ type: "error", message: "Join the room first." });
      return;
    }
    const me = this.seats[seat];

    if (msg.type === "start") {
      if (!me.isHost) {
        conn.send({ type: "error", message: "Only the host can start." });
        return;
      }
      if (this.phase !== "lobby") return;
      if (this.seats.filter((s) => s.connected).length < 2) {
        conn.send({ type: "error", message: "At least one friend must join." });
        return;
      }
      this.seats = this.seats.map((s) => ({
        ...s,
        columns: s.columns || randomColumns(this.bubbles, this.columnCount),
        ready: false,
        alive: true,
      }));
      this.phase = "arranging";
      await this.persist();
      this.broadcastState();
      return;
    }

    if (msg.type === "shuffle") {
      if (this.phase !== "arranging") return;
      me.columns = randomColumns(this.bubbles, this.columnCount);
      me.ready = false;
      await this.persist();
      this.broadcastState();
      return;
    }

    if (msg.type === "ready") {
      if (this.phase !== "arranging") return;
      me.ready = true;
      const active = this.seats.filter((s) => s.connected);
      if (active.length >= 2 && active.every((s) => s.ready)) {
        this.phase = "playing";
        const live = this.seats.map((s, i) => ({ s, i })).filter((x) => x.s.connected && x.s.alive);
        this.turnIndex = live.length ? live[rand(live.length)].i : 0;
      }
      await this.persist();
      this.broadcastState();
      return;
    }

    if (msg.type === "attack") {
      await this.attack(conn, seat, msg);
      return;
    }

    if (msg.type === "rematch") {
      if (!me.isHost || this.phase !== "finished") return;
      this.seats = this.seats.map((s) => ({
        ...s,
        columns: randomColumns(this.bubbles, this.columnCount),
        ready: false,
        alive: true,
        targetId: null,
      }));
      this.phase = "arranging";
      this.winnerId = null;
      this.log = [];
      this.turnIndex = 0;
      await this.persist();
      this.broadcastState();
    }
  }

  async claimSeat(conn, rawName) {
    const name = String(rawName || "").trim().slice(0, 14) || "PLAYER";
    let idx = this.seatOf(conn.id);

    if (idx < 0) {
      const reserved = this.seats.findIndex(
        (s) => !s.connId && s.name.toLowerCase() === name.toLowerCase(),
      );
      if (reserved >= 0) idx = reserved;
    }
    if (idx < 0) idx = this.seats.findIndex((s) => !s.connId);

    if (idx < 0) {
      if (this.seats.length >= MAX_PLAYERS) return -1;
      this.seats.push({
        name,
        connId: conn.id,
        isHost: this.seats.length === 0,
        ready: false,
        connected: true,
        alive: true,
        columns: null,
        targetId: null,
      });
      idx = this.seats.length - 1;
    }

    this.seats[idx] = { ...this.seats[idx], connId: conn.id, connected: true };
    if (!this.seats[idx].name) this.seats[idx].name = name;
    await this.persist();
    return idx;
  }

  async attack(conn, seat, msg) {
    if (this.phase !== "playing") {
      conn.send({ type: "error", message: "The match has not started." });
      return;
    }
    if (seat !== this.turnIndex) {
      conn.send({ type: "error", message: "It is not your turn." });
      return;
    }

    const targetSeat = Number(msg.targetSeat);
    const target = this.seats[targetSeat];
    if (!target || targetSeat === seat || !target.alive) {
      conn.send({ type: "error", message: "Pick a living opponent." });
      return;
    }
    const color = String(msg.color || "");
    if (!COLORS.includes(color)) {
      conn.send({ type: "error", message: "Pick a colour." });
      return;
    }
    const ci = Number(msg.columnIndex);
    if (!Number.isInteger(ci) || ci < 0 || ci >= this.columnCount) {
      conn.send({ type: "error", message: "Pick a column." });
      return;
    }
    const column = (target.columns || [])[ci];
    if (!column || column.length === 0) {
      conn.send({ type: "error", message: "That column is empty." });
      return;
    }

    const attacker = this.seats[seat];
    let result = null;
    let risk = false;

    if (msg.risk) {
      risk = true;
      const pos = Number(msg.position);
      if (!Number.isInteger(pos) || pos < 1 || pos > column.length) {
        conn.send({ type: "error", message: "Position is out of range." });
        return;
      }
      if (column[pos - 1] === color) {
        const columns = target.columns.map((c, i) => (i === ci ? [] : c));
        result = {
          success: true,
          indices: column.map((_, i) => i),
          removed: column.length,
          hitIndex: pos - 1,
        };
        this.seats[targetSeat] = { ...target, columns };
      } else {
        result = { success: false, indices: [], removed: 0, hitIndex: null };
      }
    } else {
      const res = resolveNormal(column, color);
      if (res) {
        const columns = target.columns.map((c, i) => (i === ci ? res.remaining : c));
        result = {
          success: true,
          indices: res.indices,
          removed: res.indices.length,
          hitIndex: res.hit,
        };
        this.seats[targetSeat] = { ...target, columns };
      } else {
        result = { success: false, indices: [], removed: 0, hitIndex: null };
      }
    }

    if (totalOf(this.seats[targetSeat]) === 0) {
      this.seats[targetSeat] = { ...this.seats[targetSeat], alive: false };
    }

    this.log = [
      ...this.log,
      {
        attackerSeat: seat,
        attackerName: attacker.name,
        targetSeat,
        targetName: target.name,
        color,
        columnIndex: ci,
        position: msg.position ?? null,
        risk,
        success: result.success,
        removed: result.removed,
        at: Date.now(),
      },
    ].slice(-40);

    const aliveCount = this.seats.filter((s) => s.alive).length;
    if (aliveCount <= 1) {
      this.phase = "finished";
      this.winnerId = this.seats.find((s) => s.alive)?.name ?? null;
    } else {
      this.turnIndex = nextAlive(this.seats, this.turnIndex);
    }

    await this.persist();
    this.broadcast({
      type: "attack",
      attackerSeat: seat,
      targetSeat,
      color,
      columnIndex: ci,
      risk,
      success: result.success,
      removed: result.removed,
      hitIndex: result.hitIndex,
    });
    this.broadcastState();
  }

  async handleClose(conn) {
    const seat = this.seatOf(conn.id);
    if (seat >= 0) {
      this.seats[seat] = { ...this.seats[seat], connId: null, connected: false, ready: false };
      await this.persist();
      this.broadcastState();
    }
    const live = this.getConnections().filter((c) => c.id !== conn.id);
    if (live.length === 0) {
      this.schedule("cleanup", Date.now() + 30 * 60 * 1000);
    }
  }

  async handleWake(key) {
    if (key !== "cleanup") return;
    if (this.getConnections().length) return;
    this.seats = [];
    this.phase = "lobby";
    this.log = [];
    await this.storage.put("room", { seats: [], phase: "lobby", log: [] });
  }

  static callable = ["seed"];

  async seed(args, { identity }) {
    if (identity.type !== "service") throw new ActorError(403, "Service only");
    const saved = await this.storage.get("room");
    if (saved && (saved.seats || []).length) return { ok: true, existing: true };

    const preset = PRESETS[args?.preset] || { bubbles: 50, columns: 5 };
    this.bubbles = preset.bubbles;
    this.columnCount = preset.columns;
    this.kind = args?.kind === "matchmaking" ? "matchmaking" : "private";
    this.code = typeof args?.code === "string" ? args.code : "";
    this.mode = "stair";
    this.targeting = "random";

    const names = Array.isArray(args?.players) ? args.players.slice(0, MAX_PLAYERS) : [];
    this.seats = names.map((p, i) => ({
      name: String(p?.name || `PLAYER ${i + 1}`).slice(0, 14),
      connId: null,
      isHost: i === 0,
      ready: false,
      connected: false,
      alive: true,
      columns: this.kind === "matchmaking" ? randomColumns(this.bubbles, this.columnCount) : null,
      targetId: null,
    }));

    this.phase = this.kind === "matchmaking" ? "arranging" : "lobby";
    this.turnIndex = 0;
    this.winnerId = null;
    this.log = [];
    await this.persist();
    return { ok: true, roomId: args?.roomId ?? null };
  }
}

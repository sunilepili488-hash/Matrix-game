import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

/** Codes avoid look-alike characters (0/O, 1/I) so they can be read aloud. */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function makeCode(length = 5) {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  }
  return out;
}

function rows(result) {
  if (Array.isArray(result)) return result;
  if (result && Array.isArray(result.items)) return result.items;
  return [];
}

export const createPrivateRoom = createServerFn({ method: "POST" })
  .validator(
    z.object({
      name: z.string().max(20).optional(),
      preset: z.enum(["g1", "g2", "g3"]).optional(),
    }),
  )
  .handler(async ({ data, context }) => {
    const admin = context.getBase44().asServiceRole;
    const preset = data.preset || "g2";
    const hostName = String(data.name || "PLAYER").trim().slice(0, 14) || "PLAYER";
    const roomId = crypto.randomUUID();

    let code = makeCode();
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const taken = rows(await admin.entities.Room.filter({ code }));
      if (!taken.some((r) => r.status !== "closed")) break;
      code = makeCode();
    }

    await admin.entities.Room.create({
      code,
      room_id: roomId,
      preset,
      host_name: hostName,
      status: "open",
    });

    await admin.actors.MatchRoom(roomId).seed({
      kind: "private",
      code,
      preset,
      roomId,
      players: [{ name: hostName }],
    });

    return { roomId, code };
  });

export const joinPrivateRoom = createServerFn({ method: "POST" })
  .validator(z.object({ code: z.string().min(3).max(8) }))
  .handler(async ({ data, context }) => {
    const admin = context.getBase44().asServiceRole;
    const code = data.code.trim().toUpperCase();
    const found = rows(await admin.entities.Room.filter({ code })).find(
      (r) => r.status !== "closed",
    );
    if (!found) return { error: "No open room with that code." };
    return { roomId: found.room_id, code: found.code, preset: found.preset };
  });

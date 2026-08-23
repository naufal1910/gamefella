import { NextResponse } from "next/server";

import { getAuthenticatedAnonymousActor } from "@/src/lib/supabase/actor";
import {
  createPrivilegedSupabaseClient,
  createServerSupabaseClient,
} from "@/src/lib/supabase/server";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  if (!isRecord(body) || typeof body.roomId !== "string") {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  const roomId = body.roomId.trim();
  try {
    const actorClient = await createServerSupabaseClient();
    if ((await getAuthenticatedAnonymousActor(actorClient)) === null) {
      return NextResponse.json({ ok: false }, { status: 401 });
    }
    const authorization = await actorClient.rpc("room_sync", {
      target_room_id: roomId,
    });
    if (
      authorization.error !== null ||
      !isRecord(authorization.data) ||
      authorization.data.kind !== "snapshot"
    ) {
      return NextResponse.json({ ok: false }, { status: 403 });
    }

    const privileged = createPrivilegedSupabaseClient();
    const channel = privileged.channel(`room:${roomId}`, {
      config: { private: true },
    });
    let activePlayerIds: string[];
    try {
      activePlayerIds = await new Promise<string[]>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error("presence timeout")),
          5_000,
        );
        channel.on("presence", { event: "sync" }, () => {
          clearTimeout(timeout);
          const ids = Object.values(channel.presenceState()).flatMap(
            (entries) =>
              entries.flatMap((entry) =>
                typeof entry.playerId === "string" ? [entry.playerId] : [],
              ),
          );
          resolve([...new Set(ids)]);
        });
        channel.subscribe((status) => {
          if (
            status === "CHANNEL_ERROR" ||
            status === "TIMED_OUT" ||
            status === "CLOSED"
          ) {
            clearTimeout(timeout);
            reject(new Error("presence unavailable"));
          }
        });
      });
    } finally {
      await privileged.removeChannel(channel);
    }
    const reconciled = await privileged.rpc("room_reconcile_presence", {
      target_room_id: roomId,
      active_player_ids: activePlayerIds,
    });
    if (reconciled.error !== null || reconciled.data !== true) {
      return NextResponse.json({ ok: false }, { status: 503 });
    }
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}

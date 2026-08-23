import { NextResponse } from "next/server";

import { getAuthenticatedAnonymousActor } from "@/src/lib/supabase/actor";
import { ensureRoomPresenceObserver } from "@/src/features/room/presence-observer";
import { createServerSupabaseClient } from "@/src/lib/supabase/server";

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

    ensureRoomPresenceObserver(roomId);
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}

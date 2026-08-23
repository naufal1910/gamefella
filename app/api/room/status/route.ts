import { NextResponse } from "next/server";

import { getAuthenticatedAnonymousActor } from "@/src/lib/supabase/actor";
import { createServerSupabaseClient } from "@/src/lib/supabase/server";
import { ensureRoomPresenceObserver } from "@/src/features/room/presence-observer";

const statuses = ["online", "reconnecting", "offline"] as const;

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  const payload = body as Record<string, unknown>;
  if (typeof payload.roomId !== "string") {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  if (
    typeof payload.status !== "string" ||
    !statuses.includes(payload.status as (typeof statuses)[number])
  ) {
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  try {
    const client = await createServerSupabaseClient();
    if ((await getAuthenticatedAnonymousActor(client)) === null) {
      return NextResponse.json({ ok: false }, { status: 401 });
    }
    ensureRoomPresenceObserver(payload.roomId.trim());
    const { data, error } = await client.rpc("room_set_connection_status", {
      target_room_id: payload.roomId.trim(),
      next_status: payload.status as (typeof statuses)[number],
    });
    if (error !== null || data !== true) {
      return NextResponse.json({ ok: false }, { status: 400 });
    }
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}

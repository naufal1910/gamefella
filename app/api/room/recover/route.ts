import { NextResponse } from "next/server";

import { clientSafeError } from "@/src/domain/errors";
import { getAuthenticatedAnonymousActor } from "@/src/lib/supabase/actor";
import { createServerSupabaseClient } from "@/src/lib/supabase/server";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    if (
      typeof body.idempotencyKey !== "string" ||
      body.idempotencyKey.length === 0 ||
      body.idempotencyKey.length > 128 ||
      (body.commandType !== "room.create" && body.commandType !== "room.join")
    ) {
      return NextResponse.json(
        { ok: false, error: clientSafeError("INVALID_COMMAND") },
        { status: 400 },
      );
    }
    const client = await createServerSupabaseClient();
    if ((await getAuthenticatedAnonymousActor(client)) === null) {
      return NextResponse.json(
        { ok: false, error: clientSafeError("UNAUTHENTICATED") },
        { status: 401 },
      );
    }
    const { data, error } = await client.rpc("room_recover_command", {
      p_idempotency_key: body.idempotencyKey,
      p_command_type: body.commandType,
    });
    if (error !== null) {
      return NextResponse.json(
        { ok: false, error: clientSafeError("SERVICE_UNAVAILABLE") },
        { status: 503 },
      );
    }
    return NextResponse.json({ ok: true, result: data });
  } catch {
    return NextResponse.json(
      { ok: false, error: clientSafeError("SERVICE_UNAVAILABLE") },
      { status: 503 },
    );
  }
}

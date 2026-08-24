import { NextResponse } from "next/server";

import { clientSafeError } from "@/src/domain/errors";
import { getAuthenticatedAnonymousActor } from "@/src/lib/supabase/actor";
import { createServerSupabaseClient } from "@/src/lib/supabase/server";

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: clientSafeError("INVALID_COMMAND") },
      { status: 400 },
    );
  }
  if (
    typeof body !== "object" ||
    body === null ||
    Array.isArray(body) ||
    typeof (body as Record<string, unknown>).idempotencyKey !== "string" ||
    ((body as Record<string, unknown>).idempotencyKey as string).length === 0 ||
    ((body as Record<string, unknown>).idempotencyKey as string).length > 128 ||
    ((body as Record<string, unknown>).commandType !== "room.create" &&
      (body as Record<string, unknown>).commandType !== "room.join")
  ) {
    return NextResponse.json(
      { ok: false, error: clientSafeError("INVALID_COMMAND") },
      { status: 400 },
    );
  }
  const payload = body as {
    idempotencyKey: string;
    commandType: "room.create" | "room.join";
  };

  try {
    const client = await createServerSupabaseClient();
    if ((await getAuthenticatedAnonymousActor(client)) === null) {
      return NextResponse.json(
        { ok: false, error: clientSafeError("UNAUTHENTICATED") },
        { status: 401 },
      );
    }
    const { data, error } = await client.rpc("room_recover_command", {
      p_idempotency_key: payload.idempotencyKey,
      p_command_type: payload.commandType,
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

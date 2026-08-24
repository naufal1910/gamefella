import type { Session, User } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import {
  anonymousSessionLost,
  ensureAnonymousSession,
  subscribeToAnonymousSession,
  type AnonymousAuthClient,
} from "../src/lib/supabase/anonymous-session";

const user = (id: string): User =>
  ({
    id,
    app_metadata: { provider: "anonymous", providers: ["anonymous"] },
  }) as User;

const session = (id: string): Session =>
  ({
    user: user(id),
  }) as Session;

const clientFor = (options: {
  readonly existing?: Session | null;
  readonly existingError?: unknown | null;
  readonly created?: Session | null;
  readonly createdError?: unknown | null;
}) => {
  let callback: ((event: string, nextSession: Session | null) => void) | null =
    null;
  const signInAnonymously = vi.fn(async () => ({
    data: {
      session: options.created ?? null,
      user:
        options.created === null || options.created === undefined
          ? null
          : options.created.user,
    },
    error: options.createdError ?? null,
  }));
  const client: AnonymousAuthClient = {
    auth: {
      getSession: vi.fn(async () => ({
        data: { session: options.existing ?? null },
        error: options.existingError ?? null,
      })),
      signInAnonymously,
      onAuthStateChange: (nextCallback) => {
        callback = nextCallback;
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      },
    },
  };
  return {
    client,
    signInAnonymously,
    emit: (event: string, nextSession: Session | null) => {
      callback?.(event, nextSession);
    },
  };
};

describe("anonymous session boundary", () => {
  it("restores an existing anonymous session without signing in again", async () => {
    const fake = clientFor({ existing: session("user-1") });

    await expect(ensureAnonymousSession(fake.client)).resolves.toEqual({
      kind: "ready",
      userId: "user-1",
      sessionId: "user-1",
    });
    expect(fake.signInAnonymously).not.toHaveBeenCalled();
  });

  it("creates an anonymous session only when no session is present", async () => {
    const fake = clientFor({ created: session("user-2") });

    await expect(ensureAnonymousSession(fake.client)).resolves.toMatchObject({
      kind: "ready",
      userId: "user-2",
    });
    expect(fake.signInAnonymously).toHaveBeenCalledOnce();
  });

  it("replaces a stale non-anonymous session with an anonymous session", async () => {
    const nonAnonymous = {
      ...session("user-3"),
      user: {
        ...user("user-3"),
        app_metadata: { provider: "email", providers: ["email"] },
        is_anonymous: false,
      },
    } as Session;
    const fake = clientFor({
      existing: nonAnonymous,
      created: session("user-4"),
    });

    await expect(ensureAnonymousSession(fake.client)).resolves.toMatchObject({
      kind: "ready",
      userId: "user-4",
    });
    expect(fake.signInAnonymously).toHaveBeenCalledOnce();
  });

  it("uses the stable session-lost path for auth failures and sign-out", async () => {
    const fake = clientFor({ existingError: new Error("provider failure") });
    await expect(ensureAnonymousSession(fake.client)).resolves.toEqual(
      anonymousSessionLost(),
    );

    const statuses: string[] = [];
    const unsubscribe = subscribeToAnonymousSession(fake.client, (result) => {
      statuses.push(result.kind);
    });
    fake.emit("SIGNED_OUT", null);
    expect(statuses).toEqual(["session_lost"]);
    unsubscribe();
  });
});

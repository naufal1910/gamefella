import type { Session, User } from "@supabase/supabase-js";

import type { SessionLostPath } from "../../domain/service";

export interface AnonymousAuthClient {
  readonly auth: {
    readonly getSession: () => Promise<{
      readonly data: { readonly session: Session | null };
      readonly error: unknown | null;
    }>;
    readonly signInAnonymously: () => Promise<{
      readonly data: {
        readonly session: Session | null;
        readonly user: User | null;
      };
      readonly error: unknown | null;
    }>;
    readonly onAuthStateChange: (
      callback: (event: string, session: Session | null) => void,
    ) => {
      readonly data: {
        readonly subscription: { unsubscribe: () => void };
      };
    };
  };
}

export type AnonymousSessionResult =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | {
      readonly kind: "ready";
      readonly userId: string;
      readonly sessionId: string;
    }
  | { readonly kind: "session_lost"; readonly path: SessionLostPath };

const lost = (): AnonymousSessionResult => ({
  kind: "session_lost",
  path: {
    kind: "session_lost",
    reason: "anonymous_identity_unavailable",
    reattachByDisplayName: false,
    nextActions: ["room.create", "room.join"],
  },
});

export const anonymousSessionLost = lost;

const isAnonymousUser = (user: User): boolean => {
  const candidate = user as User & {
    readonly is_anonymous?: boolean;
  };
  if (candidate.is_anonymous === false) {
    return false;
  }
  const provider = candidate.app_metadata?.provider;
  if (provider !== undefined && provider !== "anonymous") {
    return false;
  }
  const providers = candidate.app_metadata?.providers;
  return (
    candidate.is_anonymous === true ||
    provider === "anonymous" ||
    providers?.includes("anonymous") === true
  );
};

const ready = (session: Session): AnonymousSessionResult | null => {
  if (!isAnonymousUser(session.user) || session.user.id.trim() === "") {
    return null;
  }
  return {
    kind: "ready",
    userId: session.user.id,
    // The server derives its own authenticated actor. The browser only needs
    // a stable non-secret marker to know that restoration completed.
    sessionId: session.user.id,
  };
};

export const ensureAnonymousSession = async (
  client: AnonymousAuthClient,
): Promise<AnonymousSessionResult> => {
  try {
    const existing = await client.auth.getSession();
    if (existing.error !== null) {
      return lost();
    }
    if (existing.data.session !== null) {
      const restored = ready(existing.data.session);
      if (restored !== null) {
        return restored;
      }
      // Replace a stale or non-anonymous browser session with the MVP's
      // required anonymous identity instead of leaving the launcher stuck.
    }

    const created = await client.auth.signInAnonymously();
    if (
      created.error !== null ||
      created.data.session === null ||
      created.data.user === null
    ) {
      return lost();
    }
    const result = ready(created.data.session);
    return result ?? lost();
  } catch {
    return lost();
  }
};

export const subscribeToAnonymousSession = (
  client: AnonymousAuthClient,
  onLost: (result: AnonymousSessionResult) => void,
): (() => void) => {
  const { data } = client.auth.onAuthStateChange((event, session) => {
    if (
      (event === "SIGNED_OUT" || session === null) &&
      event !== "INITIAL_SESSION"
    ) {
      onLost(lost());
      return;
    }
    if (session !== null && ready(session) === null) {
      onLost(lost());
    }
  });
  return () => data.subscription.unsubscribe();
};

export const isAnonymousActor = (user: User): boolean => isAnonymousUser(user);

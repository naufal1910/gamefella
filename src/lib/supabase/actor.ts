import type { AuthenticatedActor } from "../../domain/types";
import { isAnonymousActor } from "./anonymous-session";
import type { ServerSupabaseClient } from "./server";

export const getAuthenticatedAnonymousActor = async (
  client: ServerSupabaseClient,
): Promise<AuthenticatedActor | null> => {
  try {
    const {
      data: { user },
      error,
    } = await client.auth.getUser();
    if (error !== null || user === null || !isAnonymousActor(user)) {
      return null;
    }
    return {
      authUserId: user.id,
      // Authenticated requests are scoped to this provider-issued identity.
      // The browser never supplies or chooses this actor marker.
      sessionId: user.id,
    };
  } catch {
    return null;
  }
};

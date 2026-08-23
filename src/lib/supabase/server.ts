import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";

import type { Database } from "./database.types";
import { getPublicSupabaseEnv, getServerSupabaseSecret } from "./env";

export type ServerSupabaseClient = SupabaseClient<Database>;

export const createServerSupabaseClient =
  async (): Promise<ServerSupabaseClient> => {
    const cookieStore = await cookies();
    const { url, publishableKey } = getPublicSupabaseEnv();

    return createServerClient<Database>(url, publishableKey, {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            for (const { name, value, options } of cookiesToSet) {
              cookieStore.set(name, value, options);
            }
          } catch {
            // Server Components cannot always write cookies. Middleware handles refreshes.
          }
        },
      },
    });
  };

export const createPrivilegedSupabaseClient = (): ServerSupabaseClient => {
  const { url } = getPublicSupabaseEnv();
  return createClient<Database>(url, getServerSupabaseSecret(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
};

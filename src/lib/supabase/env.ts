export interface PublicSupabaseEnv {
  readonly url: string;
  readonly publishableKey: string;
}

export class PublicSupabaseConfigurationError extends Error {
  constructor() {
    super("Supabase public configuration is unavailable.");
    this.name = "PublicSupabaseConfigurationError";
  }
}

const isValidUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
};

export const getPublicSupabaseEnv = (
  environment: Readonly<Record<string, string | undefined>> = process.env,
): PublicSupabaseEnv => {
  const url = environment.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const publishableKey =
    environment.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
  if (
    url === undefined ||
    url.length === 0 ||
    !isValidUrl(url) ||
    publishableKey === undefined ||
    publishableKey.length === 0
  ) {
    throw new PublicSupabaseConfigurationError();
  }
  return { url, publishableKey };
};

export const hasPublicSupabaseEnv = (
  environment: Readonly<Record<string, string | undefined>> = process.env,
): boolean => {
  try {
    getPublicSupabaseEnv(environment);
    return true;
  } catch {
    return false;
  }
};

import type { RoomMutationResponse } from "./response";

export type PendingCommandIdentity = {
  readonly fingerprint: string;
  readonly key: string;
};

export const commandIdentityFor = (
  current: PendingCommandIdentity | null,
  fingerprint: string,
  createKey: () => string,
): PendingCommandIdentity =>
  current?.fingerprint === fingerprint
    ? current
    : { fingerprint, key: createKey() };

export const isDefinitiveMutationResponse = (
  response: RoomMutationResponse,
): boolean => response.ok || !response.error.retryable;

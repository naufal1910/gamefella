export const DOMAIN_ERROR_CODES = [
  "UNAUTHENTICATED",
  "ROOM_NOT_FOUND",
  "ROOM_FULL",
  "ROOM_EXPIRED",
  "ROOM_CLOSED",
  "GAME_ALREADY_STARTED",
  "NOT_ROOM_MEMBER",
  "NOT_HOST",
  "INVALID_STATE",
  "STALE_STATE",
  "CURRENT_ROUND_MISMATCH",
  "PLAYER_NAME_TAKEN",
  "PLAYER_ALREADY_IN_ROOM",
  "INVALID_PLAYER_NAME",
  "INVALID_CATEGORY",
  "INVALID_ROUND_COUNT",
  "MIN_PLAYERS_REQUIRED",
  "INVALID_ANSWER",
  "SUBMISSION_LOCKED",
  "ROUND_ALREADY_REVEALED",
  "LETTER_ALREADY_USED",
  "NO_ELIGIBLE_LETTER",
  "INVALID_ROOM_CODE",
  "IDEMPOTENCY_KEY_REUSED",
  "SESSION_LOST",
  "RATE_LIMITED",
  "SERVICE_UNAVAILABLE",
  "INVALID_COMMAND",
  "NOT_IMPLEMENTED",
] as const;

export type DomainErrorCode = (typeof DOMAIN_ERROR_CODES)[number];

export interface ClientSafeDomainError {
  readonly code: DomainErrorCode;
  readonly message: string;
  readonly retryable: boolean;
}

const ERROR_DETAILS: Record<
  DomainErrorCode,
  Omit<ClientSafeDomainError, "code">
> = {
  UNAUTHENTICATED: {
    message: "Sesi anonim Anda tidak tersedia. Mulai atau gabung lagi.",
    retryable: false,
  },
  ROOM_NOT_FOUND: {
    message: "Ruang itu tidak ditemukan.",
    retryable: false,
  },
  ROOM_FULL: { message: "Ruang itu sudah penuh.", retryable: false },
  ROOM_EXPIRED: {
    message: "Ruang itu sudah kedaluwarsa. Buat atau gabung ke ruang lain.",
    retryable: false,
  },
  ROOM_CLOSED: { message: "Ruang itu sudah ditutup.", retryable: false },
  GAME_ALREADY_STARTED: {
    message:
      "Permainan ini sudah dimulai dan tidak dapat menerima pemain baru.",
    retryable: false,
  },
  NOT_ROOM_MEMBER: {
    message: "Anda bukan anggota ruang ini.",
    retryable: false,
  },
  NOT_HOST: {
    message: "Hanya Pengelola permainan yang dapat melakukan tindakan itu.",
    retryable: false,
  },
  INVALID_STATE: {
    message: "Tindakan itu belum tersedia sekarang.",
    retryable: false,
  },
  STALE_STATE: {
    message: "Tampilan ini sudah lama. Segarkan ruang lalu coba lagi.",
    retryable: true,
  },
  CURRENT_ROUND_MISMATCH: {
    message: "Perintah ini menargetkan ronde lama. Segarkan ruang.",
    retryable: true,
  },
  PLAYER_NAME_TAKEN: {
    message: "Nama tampilan itu sudah digunakan di ruang ini.",
    retryable: false,
  },
  PLAYER_ALREADY_IN_ROOM: {
    message: "Sesi anonim ini sudah berada di ruang tersebut.",
    retryable: false,
  },
  INVALID_PLAYER_NAME: {
    message: "Nama tampilan harus terdiri dari 1–20 karakter.",
    retryable: false,
  },
  INVALID_CATEGORY: {
    message: "Kategori harus unik dan terdiri dari 1–30 karakter.",
    retryable: false,
  },
  INVALID_ROUND_COUNT: {
    message: "Jumlah ronde harus antara 1 dan 10.",
    retryable: false,
  },
  MIN_PLAYERS_REQUIRED: {
    message: "Minimal dua pemain diperlukan untuk mulai.",
    retryable: false,
  },
  INVALID_ANSWER: {
    message:
      "Setiap jawaban harus berupa teks biasa dengan maksimal 80 karakter.",
    retryable: false,
  },
  SUBMISSION_LOCKED: {
    message: "Jawaban ini sudah final atau ronde sudah dibuka.",
    retryable: false,
  },
  ROUND_ALREADY_REVEALED: {
    message: "Ronde ini sudah dibuka.",
    retryable: false,
  },
  LETTER_ALREADY_USED: {
    message: "Huruf itu sudah diterima dalam permainan ini.",
    retryable: false,
  },
  NO_ELIGIBLE_LETTER: {
    message:
      "Tidak ada huruf yang tersedia. Coba lagi setelah konfigurasi diperbarui.",
    retryable: true,
  },
  INVALID_ROOM_CODE: {
    message:
      "Kode ruang terdiri dari enam huruf besar atau angka (tanpa I, O, 0, dan 1).",
    retryable: false,
  },
  IDEMPOTENCY_KEY_REUSED: {
    message: "Kunci percobaan ulang itu sudah digunakan untuk perintah lain.",
    retryable: false,
  },
  SESSION_LOST: {
    message: "Sesi anonim Anda hilang. Buat atau gabung ke ruang lagi.",
    retryable: false,
  },
  RATE_LIMITED: {
    message: "Terlalu banyak permintaan. Coba lagi sebentar.",
    retryable: true,
  },
  SERVICE_UNAVAILABLE: {
    message: "Layanan permainan sedang tidak tersedia. Coba lagi.",
    retryable: true,
  },
  INVALID_COMMAND: { message: "Perintah itu tidak valid.", retryable: false },
  NOT_IMPLEMENTED: {
    message: "Mulai permainan akan tersedia pada tahap berikutnya.",
    retryable: false,
  },
};

export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly retryable: boolean;

  constructor(code: DomainErrorCode) {
    super(ERROR_DETAILS[code].message);
    this.name = "DomainError";
    this.code = code;
    this.retryable = ERROR_DETAILS[code].retryable;
  }

  toClientError(): ClientSafeDomainError {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
    };
  }
}

export const clientSafeError = (
  code: DomainErrorCode,
): ClientSafeDomainError => ({
  code,
  ...ERROR_DETAILS[code],
});

export const toClientSafeError = (error: unknown): ClientSafeDomainError => {
  if (error instanceof DomainError) {
    return error.toClientError();
  }
  return clientSafeError("SERVICE_UNAVAILABLE");
};

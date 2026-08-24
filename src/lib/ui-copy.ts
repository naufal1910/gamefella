export type ConnectionStatus = "online" | "reconnecting" | "offline";
export type SessionStatusKind = "idle" | "loading" | "ready" | "session_lost";

export const connectionLabel = (status: ConnectionStatus): string => {
  switch (status) {
    case "online":
      return "Terhubung. Data permainan tetap resmi dari server.";
    case "reconnecting":
      return "Menghubungkan kembali. Data permainan tetap resmi dari server.";
    case "offline":
      return "Tidak terhubung. Hubungkan kembali untuk menyegarkan ruang.";
  }
};

export const playerConnectionLabel = (status: ConnectionStatus): string => {
  switch (status) {
    case "online":
      return "Terhubung";
    case "reconnecting":
      return "Menghubungkan kembali";
    case "offline":
      return "Tidak terhubung";
  }
};

export const sessionStatusLabel = (status: SessionStatusKind): string => {
  switch (status) {
    case "ready":
      return "Sesi anonim siap. Akun atau profil tidak diperlukan.";
    case "session_lost":
      return "Sesi anonim Anda tidak tersedia. Mulai lagi untuk membuat atau bergabung ke ruang.";
    case "loading":
      return "Membuat atau memulihkan sesi anonim pribadi…";
    case "idle":
      return "Akun tidak diperlukan. Browser Anda menerima identitas anonim sementara untuk keanggotaan ruang.";
  }
};

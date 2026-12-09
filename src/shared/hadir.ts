/**
 * Pure mapping from the Go APM Hadir result to UI state.
 *
 * There is no I/O here so the rules can be tested without a network. The BFF
 * returns the raw result; the browser decides success vs warning from
 * `pcare.status`, never from the HTTP status (a PCare failure is still a
 * successful Hadir request because the local attendance was saved).
 */
import type { HadirResult } from "@/shared/schema";

export interface HadirView {
  level: "success" | "warning";
  message: string;
  canRetry: boolean;
}

const PCARE_WARNING: Record<
  "failed" | "unknown" | "skipped",
  { message: string; canRetry: boolean }
> = {
  failed: {
    message: "Kehadiran tersimpan. Sinkronisasi PCare gagal. Klik lagi untuk mencoba.",
    canRetry: true,
  },
  unknown: {
    message: "Kehadiran tersimpan. Status PCare belum pasti. Klik lagi untuk mencoba sinkronisasi.",
    canRetry: true,
  },
  skipped: {
    message: "Kehadiran tersimpan. Sinkronisasi PCare dilewati. Klik lagi untuk mencoba.",
    canRetry: true,
  },
};

function withDetail(message: string, detail?: string): string {
  const trimmed = (detail ?? "").trim();
  return trimmed === "" ? message : `${message} (${trimmed})`;
}

/** Maps a resolved Hadir result to the Indonesian UI message and retry rule. */
export function describeHadirResult(result: HadirResult): HadirView {
  const detail = result.pcare.message;
  const hasWarnings = result.warnings.length > 0;

  switch (result.pcare.status) {
    case "synced": {
      const message =
        result.status === "repaired"
          ? "Kehadiran tersimpan dan PCare berhasil disinkronkan ulang."
          : "Kehadiran tersimpan dan PCare berhasil disinkronkan.";
      if (hasWarnings) {
        return {
          level: "warning",
          message: withDetail(
            "Kehadiran tersimpan dan PCare tersinkron, tetapi server mencatat peringatan audit.",
            detail,
          ),
          canRetry: false,
        };
      }
      return { level: "success", message: withDetail(message, detail), canRetry: false };
    }

    case "already_synced":
      return {
        level: "success",
        message: withDetail("Kehadiran tersimpan. PCare sudah tersinkron sebelumnya.", detail),
        canRetry: false,
      };

    case "duplicate":
      return {
        level: "warning",
        message: withDetail(
          "Kehadiran tersimpan. PCare menyatakan pasien sudah terdaftar hari ini.",
          detail,
        ),
        canRetry: false,
      };

    default: {
      const warning = PCARE_WARNING[result.pcare.status];
      return {
        level: "warning",
        message: withDetail(warning.message, detail),
        canRetry: warning.canRetry,
      };
    }
  }
}

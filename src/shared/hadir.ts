/**
 * Pure mapping from the Go APM Hadir result to UI state.
 *
 * There is no I/O here so the rules can be tested without a network. The BFF
 * returns the raw result; the browser decides success vs warning from
 * `pcare.status`, never from the HTTP status (a PCare failure is still a
 * successful Hadir request because the local attendance was saved).
 */
import type { HadirResult, PatientLogEntry, PatientLogHadirStatus } from "@/shared/schema";

export interface HadirView {
  level: "success" | "warning";
  message: string;
  canRetry: boolean;
}

/** Indonesian messages for the Hadir error codes returned by the BFF. */
export const HADIR_ERROR_MESSAGE: Record<string, string> = {
  HADIR_BUSY: "Kehadiran sedang diproses. Coba lagi.",
  HADIR_NOT_FOUND: "Antrian tidak ditemukan untuk hari ini.",
  VISIT_NOT_FOUND: "Kunjungan pasien tidak ditemukan. Muat ulang data antrian.",
  APM_NOT_CONFIGURED: "APM_API_KEY belum diset di BFF.",
  DB_UNAVAILABLE: "Database server sedang bermasalah. Coba lagi.",
  HADIR_TIMEOUT:
    "Permintaan kehadiran melebihi batas waktu. Cek status kehadiran sebelum mengulang.",
  UNAUTHORIZED: "API key APM ditolak.",
  INVALID_INPUT: "Kode antrian tidak valid.",
};

/** Maps a Hadir error code to the Indonesian UI copy, keeping unknown codes. */
export function hadirErrorText(code: string, fallback: string): string {
  return HADIR_ERROR_MESSAGE[code] ?? fallback;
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

/** Outcome written to the patient log; `belum` is never an outcome. */
export interface PatientLogHadirOutcome {
  status: Exclude<PatientLogHadirStatus, "belum">;
  message: string;
  canRetry: boolean;
}

/**
 * Maps a resolved Hadir response to the log. A successful local write with a
 * PCare problem is a retryable `peringatan`, not a failure: the operator may
 * click again to repair the sync. `duplicate` / PCare already registered is a
 * final warning, because retrying cannot change the answer.
 */
export function hadirLogOutcome(result: HadirResult): PatientLogHadirOutcome {
  const view = describeHadirResult(result);
  if (view.level === "success") {
    return { status: "terkirim", message: view.message, canRetry: false };
  }
  return { status: "peringatan", message: view.message, canRetry: view.canRetry };
}

/** Outcome when the Hadir request itself failed (local attendance not saved). */
export function hadirLogFailure(message: string): PatientLogHadirOutcome {
  return { status: "gagal", message, canRetry: true };
}

/**
 * Final hadir states must not be clicked again. `peringatan` with retry allowed
 * (PCare sync failed) stays open so the operator can repair it.
 */
export function isPatientLogHadirLocked(
  entry: Pick<PatientLogEntry, "hadirStatus" | "hadirCanRetry">,
): boolean {
  return (
    entry.hadirStatus === "terkirim" || (entry.hadirStatus === "peringatan" && !entry.hadirCanRetry)
  );
}

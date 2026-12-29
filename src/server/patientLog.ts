/**
 * Log pasien hari ini - hanya di memori proses BFF.
 *
 * Isinya pasien yang berhasil memperoleh nomor antrian lewat aplikasi ini
 * (Manual atau Batch), lengkap dengan data yang dibutuhkan terminal cetak.
 * Sengaja tidak ditulis ke SQLite, file, maupun penyimpanan browser: log
 * hilang saat proses berhenti dan otomatis dikosongkan saat tanggal lokal
 * berganti. Dengan begitu data pribadi pasien tidak menetap di disk.
 *
 * Yang disimpan hanya `KioskPrintQueue` (hasil `buildPrintQueue`), yaitu field
 * yang benar-benar dipakai kiosk untuk mencetak kartu - bukan seluruh respons
 * APM. Daftar untuk browser hanya memuat ringkasan, tanpa identitas/alamat.
 */
import type { PatientLogHadirOutcome } from "@/shared/hadir";
import { buildPrintQueue, type KioskPrintQueue } from "@/shared/loket";
import type {
  APMQueueResult,
  PatientLogEntry,
  PatientLogHadirStatus,
  PatientLogList,
  PatientLogPrintStatus,
  PatientLogSource,
} from "@/shared/schema";

/** Status yang boleh ditulis setelah percobaan cetak; `belum` hanya status awal. */
export type PatientLogPrintOutcome = Exclude<PatientLogPrintStatus, "belum">;

export interface PatientLogRecordInput {
  source: PatientLogSource;
  queue: APMQueueResult;
  /** Override untuk ALREADY_REGISTERED yang datang tanpa flag di queue. */
  sudahTerdaftar?: boolean;
}

/** Data internal untuk cetak ulang; tidak pernah dikirim ke browser. */
export interface PatientLogReprintData {
  id: string;
  queue: KioskPrintQueue;
}

/** Data internal untuk Hadir; visit_id tidak ikut dikirim ke browser. */
export interface PatientLogHadirData {
  id: string;
  kode: string;
  visitId: number | null;
  hadirStatus: PatientLogHadirStatus;
  hadirCanRetry: boolean;
}

interface StoredPatientLogEntry {
  id: string;
  createdAt: number;
  source: PatientLogSource;
  queue: KioskPrintQueue;
  visitId: number | null;
  sudahTerdaftar: boolean;
  printStatus: PatientLogPrintStatus;
  printError: string;
  lastPrintAt: number | null;
  reprintCount: number;
  hadirStatus: PatientLogHadirStatus;
  hadirMessage: string;
  hadirCanRetry: boolean;
  lastHadirAt: number | null;
}

export const DEFAULT_MAX_PATIENT_LOG_ENTRIES = 2000;

/** YYYY-MM-DD menurut kalender lokal BFF, bukan UTC (WIB bukan tengah malam UTC). */
export function localDateKey(timestamp: number): string {
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function validVisitId(value: number | undefined): number | null {
  return value !== undefined && Number.isInteger(value) && value > 0 ? value : null;
}

function toPublicEntry(entry: StoredPatientLogEntry): PatientLogEntry {
  const { queue } = entry;
  return {
    id: entry.id,
    createdAt: entry.createdAt,
    source: entry.source,
    mode: queue.mode,
    patientName: queue.patient?.nama ?? "",
    noRm: queue.patient?.no_rm ?? "",
    queueCode: queue.antrian.kode,
    poli: queue.poli.nama || queue.antrian.poli,
    doctor: queue.dokter.nama_dokter || queue.antrian.dokter,
    lokasi: queue.lokasi,
    sudahTerdaftar: entry.sudahTerdaftar,
    printStatus: entry.printStatus,
    printError: entry.printError,
    lastPrintAt: entry.lastPrintAt,
    reprintCount: entry.reprintCount,
    hadirStatus: entry.hadirStatus,
    hadirMessage: entry.hadirMessage,
    hadirCanRetry: entry.hadirCanRetry,
    lastHadirAt: entry.lastHadirAt,
  };
}

export class PatientLog {
  private entries: StoredPatientLogEntry[] = [];
  private day = "";

  constructor(
    private readonly now: () => number = Date.now,
    private readonly maxEntries = DEFAULT_MAX_PATIENT_LOG_ENTRIES,
  ) {}

  /** Buang log hari sebelumnya. Dipanggil sebelum setiap operasi. */
  private syncDay(): void {
    const today = localDateKey(this.now());
    if (today === this.day) return;
    this.day = today;
    this.entries = [];
  }

  /**
   * Catat satu pasien yang berhasil terdaftar. Mengembalikan id log, atau
   * `null` kalau hasil tidak punya kode antrian (tidak bisa dicetak).
   */
  record(input: PatientLogRecordInput): string | null {
    this.syncDay();
    const queue = buildPrintQueue(input.queue);
    if (queue.antrian.kode.trim() === "") return null;

    const entry: StoredPatientLogEntry = {
      id: crypto.randomUUID(),
      createdAt: this.now(),
      source: input.source,
      queue,
      visitId: validVisitId(input.queue.visit_id),
      sudahTerdaftar: input.sudahTerdaftar ?? queue.sudah_terdaftar,
      printStatus: "belum",
      printError: "",
      lastPrintAt: null,
      reprintCount: 0,
      hadirStatus: "belum",
      hadirMessage: "",
      hadirCanRetry: false,
      lastHadirAt: null,
    };
    this.entries.push(entry);

    // Batas aman supaya memori tidak tumbuh tanpa batas kalau aplikasi dibiarkan
    // hidup sangat lama. Entri terlama dibuang lebih dulu.
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }
    return entry.id;
  }

  /** Daftar ringkasan untuk halaman Log; terbaru lebih dulu. */
  list(): PatientLogList {
    this.syncDay();
    return {
      date: this.day,
      entries: [...this.entries].reverse().map(toPublicEntry),
    };
  }

  /** Ambil data cetak lengkap milik satu entri (hanya untuk dipakai server). */
  getForReprint(id: string): PatientLogReprintData | null {
    this.syncDay();
    const entry = this.entries.find((item) => item.id === id);
    return entry ? { id: entry.id, queue: entry.queue } : null;
  }

  /** Ambil kode + visit_id untuk Hadir; browser tidak pernah melihat visit_id. */
  getForHadir(id: string): PatientLogHadirData | null {
    this.syncDay();
    const entry = this.entries.find((item) => item.id === id);
    if (!entry) return null;
    return {
      id: entry.id,
      kode: entry.queue.antrian.kode,
      visitId: entry.visitId,
      hadirStatus: entry.hadirStatus,
      hadirCanRetry: entry.hadirCanRetry,
    };
  }

  /** Entri terbaru untuk satu kode antrian, dipakai aksi tanpa id log. */
  private latestByCode(kode: string): StoredPatientLogEntry | null {
    const wanted = kode.trim();
    if (wanted === "") return null;
    for (let index = this.entries.length - 1; index >= 0; index -= 1) {
      const entry = this.entries[index];
      if (entry && entry.queue.antrian.kode.trim() === wanted) return entry;
    }
    return null;
  }

  /** Perbarui status cetak berdasarkan id log. */
  markPrint(
    id: string,
    outcome: PatientLogPrintOutcome,
    error = "",
    options: { reprint?: boolean } = {},
  ): PatientLogEntry | null {
    this.syncDay();
    const entry = this.entries.find((item) => item.id === id);
    if (!entry) return null;

    entry.printStatus = outcome;
    entry.printError = outcome === "gagal" ? error : "";
    if (outcome === "terkirim") {
      entry.lastPrintAt = this.now();
      if (options.reprint) entry.reprintCount += 1;
    }
    return toPublicEntry(entry);
  }

  /**
   * Perbarui entri terbaru dengan kode antrian tertentu. Dipakai jalur cetak
   * manual (`POST /api/print`) yang tidak membawa id log.
   */
  markLatestByCode(
    kode: string,
    outcome: PatientLogPrintOutcome,
    error = "",
  ): PatientLogEntry | null {
    this.syncDay();
    const entry = this.latestByCode(kode);
    return entry ? this.markPrint(entry.id, outcome, error) : null;
  }

  /**
   * Perbarui status kehadiran berdasarkan id log. `lastHadirAt` hanya
   * diperbarui kalau kehadiran lokal benar-benar tersimpan (`gagal` tidak).
   */
  markHadir(id: string, outcome: PatientLogHadirOutcome): PatientLogEntry | null {
    this.syncDay();
    const entry = this.entries.find((item) => item.id === id);
    if (!entry) return null;

    entry.hadirStatus = outcome.status;
    entry.hadirMessage = outcome.message;
    entry.hadirCanRetry = outcome.canRetry;
    if (outcome.status !== "gagal") entry.lastHadirAt = this.now();
    return toPublicEntry(entry);
  }

  /**
   * Perbarui entri terbaru dengan kode antrian tertentu. Dipakai jalur Hadir
   * manual (`POST /api/hadir`) yang tidak membawa id log.
   */
  markLatestHadirByCode(kode: string, outcome: PatientLogHadirOutcome): PatientLogEntry | null {
    this.syncDay();
    const entry = this.latestByCode(kode);
    return entry ? this.markHadir(entry.id, outcome) : null;
  }
}

/**
 * Pure logic for the print terminal (Cetak Antrian).
 *
 * Shared by the BFF and the browser. There is no I/O here so the rules can be
 * tested without a network. Hadir no longer lives here; it goes through the Go
 * APM facade via `AntrianApi.apmHadir`.
 */
import type { APMQueueResult } from "@/shared/schema";

/**
 * The subset of the APM queue result that the kiosk print server decodes.
 *
 * The kiosk (`simpus-antrian-touch`) uses Go's `DisallowUnknownFields`, so one
 * extra field rejects the whole print request with `400 INVALID_REQUEST`.
 * The full APM result is intentionally not forwarded: send only what the card
 * renderer reads. Keep this list in sync with `simpus-antrian-touch/api.go`
 * and `docs/api.md`.
 */
export interface KioskPrintQueue {
  mode: APMQueueResult["mode"];
  patient?: {
    no_rm: string;
    nama: string;
    alamat: string;
    jenis_pasien?: string;
    desa?: string;
    tanggal_lahir?: string;
    no_bpjs?: string;
    nik?: string;
    is_bpjs: boolean;
  };
  bpjs?: {
    is_bpjs: boolean;
    no_kartu?: string;
    sumber: string;
    terverifikasi: boolean;
    aktif?: boolean;
    status?: string;
    jenis_peserta?: string;
    kelas?: string;
    nama_provider?: string;
    pesan?: string;
  };
  poli: {
    id: string;
    nama: string;
    prefix: string;
  };
  dokter: {
    kode_dokter: string;
    nama_dokter: string;
    jam_praktek: string;
    kapasitas: number;
  };
  antrian: {
    kode: string;
    no_urut_poli: number;
    tanggal: string;
    waktu?: string;
    poli: string;
    dokter: string;
    menunggu_di_depan: number;
    sisa_kuota: number;
  };
  lokasi: string;
  dry_run: boolean;
  sudah_terdaftar: boolean;
}

/** Strips APM fields the kiosk's strict JSON decoder would reject. */
export function buildPrintQueue(queue: APMQueueResult): KioskPrintQueue {
  return {
    mode: queue.mode,
    ...(queue.patient
      ? {
          patient: {
            no_rm: queue.patient.no_rm,
            nama: queue.patient.nama,
            alamat: queue.patient.alamat,
            jenis_pasien: queue.patient.jenis_pasien,
            desa: queue.patient.desa,
            tanggal_lahir: queue.patient.tanggal_lahir,
            no_bpjs: queue.patient.no_bpjs,
            nik: queue.patient.nik,
            is_bpjs: queue.patient.is_bpjs,
          },
        }
      : {}),
    ...(queue.bpjs
      ? {
          bpjs: {
            is_bpjs: queue.bpjs.is_bpjs,
            no_kartu: queue.bpjs.no_kartu,
            sumber: queue.bpjs.sumber,
            terverifikasi: queue.bpjs.terverifikasi,
            aktif: queue.bpjs.aktif,
            status: queue.bpjs.status,
            jenis_peserta: queue.bpjs.jenis_peserta,
            kelas: queue.bpjs.kelas,
            nama_provider: queue.bpjs.nama_provider,
            pesan: queue.bpjs.pesan,
          },
        }
      : {}),
    poli: {
      id: queue.poli.id,
      nama: queue.poli.nama,
      prefix: queue.poli.prefix,
    },
    dokter: {
      kode_dokter: queue.dokter.kode_dokter,
      nama_dokter: queue.dokter.nama_dokter,
      jam_praktek: queue.dokter.jam_praktek,
      kapasitas: queue.dokter.kapasitas,
    },
    antrian: {
      kode: queue.antrian.kode,
      no_urut_poli: queue.antrian.no_urut_poli,
      tanggal: queue.antrian.tanggal,
      waktu: queue.antrian.waktu,
      poli: queue.antrian.poli,
      dokter: queue.antrian.dokter,
      menunggu_di_depan: queue.antrian.menunggu_di_depan,
      sisa_kuota: queue.antrian.sisa_kuota,
    },
    lokasi: queue.lokasi ?? "",
    dry_run: queue.dry_run,
    sudah_terdaftar: queue.sudah_terdaftar ?? false,
  };
}

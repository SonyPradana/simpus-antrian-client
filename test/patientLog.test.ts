import { describe, expect, test } from "bun:test";
import { localDateKey, PatientLog } from "@/server/patientLog";
import { buildPrintQueue } from "@/shared/loket";
import { type APMQueueResult, APMQueueResultSchema } from "@/shared/schema";

function makeQueue(code = "A001"): APMQueueResult {
  return APMQueueResultSchema.parse({
    mode: "registration",
    needs_registration: false,
    patient: {
      no_rm: "000123",
      nama: "SUPARMAN",
      nama_kk: "SUPARMAN KK",
      alamat: "Jl. Uji",
      jenis_pasien: "BPJS NON PBI FASKES LUAR",
      desa: "Desa Uji",
      tanggal_lahir: "1948-05-12",
      no_bpjs: "0002270850862",
      nik: "3201234567890001",
      sex_id: "1",
      is_bpjs: true,
    },
    bpjs: {
      is_bpjs: true,
      no_kartu: "0002270850862",
      sumber: "pcare",
      terverifikasi: true,
      aktif: true,
      status: "aktif",
      jenis_peserta: "PBI",
      kelas: "3",
      kode_provider: "123",
      nama_provider: "Klinik Gracia",
      pesan: "",
    },
    poli: { id: "01", nama: "Poli Umum", prefix: "A" },
    dokter: {
      kode_dokter: "00001",
      nama_dokter: "dr. Contoh",
      jam_praktek: "08:00-12:00",
      kapasitas: 20,
    },
    antrian: { kode: code, tanggal: "2026-12-29", poli: "Poli Umum", dokter: "dr. Contoh" },
    lokasi: "Puskesmas Induk",
    visit_id: 987654,
    dry_run: false,
    sudah_terdaftar: false,
  });
}

function makeBlankQueue(code = "B001"): APMQueueResult {
  return APMQueueResultSchema.parse({
    mode: "blank",
    poli: { id: "01", nama: "Poli Umum", prefix: "B" },
    dokter: { kode_dokter: "00001", nama_dokter: "dr. Contoh" },
    antrian: { kode: code },
  });
}

describe("PatientLog.record", () => {
  test("menyimpan ringkasan dan hanya field cetak yang dibutuhkan kiosk", () => {
    const now = new Date(2026, 11, 29, 8, 15, 0).getTime();
    const log = new PatientLog(() => now);
    const id = log.record({ source: "manual", queue: makeQueue() });
    expect(id).toBeString();

    const listed = log.list();
    expect(listed.date).toBe(localDateKey(now));
    expect(listed.entries).toHaveLength(1);
    expect(listed.entries[0]).toEqual({
      id: id as string,
      createdAt: now,
      source: "manual",
      mode: "registration",
      patientName: "SUPARMAN",
      noRm: "000123",
      queueCode: "A001",
      poli: "Poli Umum",
      doctor: "dr. Contoh",
      lokasi: "Puskesmas Induk",
      sudahTerdaftar: false,
      printStatus: "belum",
      printError: "",
      lastPrintAt: null,
      reprintCount: 0,
      hadirStatus: "belum",
      hadirMessage: "",
      hadirCanRetry: false,
      lastHadirAt: null,
    });

    // Ringkasan untuk browser sengaja tidak membawa identitas/alamat/data cetak.
    const publicJson = JSON.stringify(listed.entries[0]);
    expect(publicJson).not.toContain("3201234567890001");
    expect(publicJson).not.toContain("0002270850862");
    expect(publicJson).not.toContain("Jl. Uji");
    expect(publicJson).not.toContain("987654");

    // Data internal sama persis dengan yang akan dikirim ke kiosk.
    const stored = log.getForReprint(id as string);
    expect(stored?.queue).toEqual(JSON.parse(JSON.stringify(buildPrintQueue(makeQueue()))));
    expect(JSON.stringify(stored?.queue)).not.toContain("nama_kk");
    expect(JSON.stringify(stored?.queue)).not.toContain("kode_provider");

    // visit_id disimpan terpisah untuk Hadir, tidak ikut payload cetak/browser.
    expect(log.getForHadir(id as string)).toEqual({
      id: id as string,
      kode: "A001",
      visitId: 987654,
      hadirStatus: "belum",
      hadirCanRetry: false,
    });
    expect(JSON.stringify(stored?.queue)).not.toContain("987654");
  });

  test("menolak hasil tanpa kode antrian karena tidak bisa dicetak", () => {
    const log = new PatientLog(() => new Date(2026, 11, 29, 8, 0, 0).getTime());
    expect(log.record({ source: "manual", queue: makeQueue("") })).toBeNull();
    expect(log.list().entries).toHaveLength(0);
  });

  test("entri terbaru tampil lebih dulu; mode blank dan sudah terdaftar tetap tercatat", () => {
    let now = new Date(2026, 11, 29, 8, 0, 0).getTime();
    const log = new PatientLog(() => now);

    log.record({ source: "manual", queue: makeQueue("A001") });
    now += 60_000;
    log.record({ source: "batch", queue: makeQueue("G017"), sudahTerdaftar: true });
    now += 60_000;
    log.record({ source: "manual", queue: makeBlankQueue("B001") });

    const entries = log.list().entries;
    expect(entries.map((entry) => entry.queueCode)).toEqual(["B001", "G017", "A001"]);
    expect(entries[0]).toMatchObject({
      source: "manual",
      mode: "blank",
      patientName: "",
      noRm: "",
      queueCode: "B001",
    });
    expect(entries[1]).toMatchObject({
      source: "batch",
      sudahTerdaftar: true,
      queueCode: "G017",
    });
  });

  test("membatasi jumlah entri di memori dengan membuang yang paling lama", () => {
    const now = new Date(2026, 11, 29, 8, 0, 0).getTime();
    const log = new PatientLog(() => now, 2);
    const first = log.record({ source: "manual", queue: makeQueue("A001") });
    log.record({ source: "manual", queue: makeQueue("A002") });
    log.record({ source: "manual", queue: makeQueue("A003") });

    expect(log.list().entries.map((entry) => entry.queueCode)).toEqual(["A003", "A002"]);
    expect(log.getForReprint(first as string)).toBeNull();
  });
});

describe("PatientLog print status", () => {
  test("markPrint memperbarui status, error, waktu kirim, dan hitungan cetak ulang", () => {
    let now = new Date(2026, 11, 29, 8, 0, 0).getTime();
    const log = new PatientLog(() => now);
    const id = log.record({ source: "manual", queue: makeQueue() }) as string;

    now += 1000;
    const failed = log.markPrint(id, "gagal", "printer offline");
    expect(failed).toMatchObject({
      printStatus: "gagal",
      printError: "printer offline",
      lastPrintAt: null,
      reprintCount: 0,
    });

    now += 1000;
    const sent = log.markPrint(id, "terkirim", "pesan lama diabaikan", { reprint: true });
    expect(sent).toMatchObject({
      printStatus: "terkirim",
      printError: "",
      lastPrintAt: now,
      reprintCount: 1,
    });

    now += 1000;
    const skipped = log.markPrint(id, "terlewat", "tidak dikirim", { reprint: true });
    expect(skipped).toMatchObject({
      printStatus: "terlewat",
      printError: "",
      lastPrintAt: now - 1000,
      reprintCount: 1,
    });

    expect(log.markPrint("tidak-ada", "terkirim")).toBeNull();
  });

  test("markLatestByCode hanya memperbarui entri terbaru dengan kode yang sama", () => {
    const now = new Date(2026, 11, 29, 8, 0, 0).getTime();
    const log = new PatientLog(() => now);
    const first = log.record({ source: "manual", queue: makeQueue("A001") }) as string;
    log.record({ source: "batch", queue: makeQueue("B001") });
    const latest = log.record({ source: "manual", queue: makeQueue("A001") }) as string;

    log.markLatestByCode(" A001 ", "terkirim");

    const byId = new Map(log.list().entries.map((entry) => [entry.id, entry]));
    expect(byId.get(first)?.printStatus).toBe("belum");
    expect(byId.get(latest)?.printStatus).toBe("terkirim");
    expect(byId.get(latest)?.lastPrintAt).toBe(now);
    expect(byId.get(latest)?.reprintCount).toBe(0);
    expect(log.list().entries.find((entry) => entry.queueCode === "B001")?.printStatus).toBe(
      "belum",
    );
    expect(log.markLatestByCode("Z999", "terkirim")).toBeNull();
    expect(log.markLatestByCode("", "terkirim")).toBeNull();
  });
});

describe("PatientLog hadir", () => {
  test("markHadir menyimpan status, pesan, retry, dan waktu kehadiran lokal", () => {
    let now = new Date(2026, 11, 29, 8, 0, 0).getTime();
    const log = new PatientLog(() => now);
    const id = log.record({ source: "manual", queue: makeQueue() }) as string;

    now += 1000;
    const warning = log.markHadir(id, {
      status: "peringatan",
      message: "Kehadiran tersimpan. Sinkronisasi PCare gagal.",
      canRetry: true,
    });
    expect(warning).toMatchObject({
      hadirStatus: "peringatan",
      hadirMessage: "Kehadiran tersimpan. Sinkronisasi PCare gagal.",
      hadirCanRetry: true,
      lastHadirAt: now,
    });

    now += 1000;
    const sent = log.markHadir(id, {
      status: "terkirim",
      message: "Kehadiran tersimpan dan PCare berhasil disinkronkan.",
      canRetry: false,
    });
    expect(sent).toMatchObject({
      hadirStatus: "terkirim",
      hadirMessage: "Kehadiran tersimpan dan PCare berhasil disinkronkan.",
      hadirCanRetry: false,
      lastHadirAt: now,
    });

    now += 1000;
    const failed = log.markHadir(id, {
      status: "gagal",
      message: "HADIR_TIMEOUT",
      canRetry: true,
    });
    // Request yang gagal tidak menghapus waktu kehadiran lokal sebelumnya.
    expect(failed).toMatchObject({
      hadirStatus: "gagal",
      hadirMessage: "HADIR_TIMEOUT",
      hadirCanRetry: true,
      lastHadirAt: now - 1000,
    });

    expect(log.getForHadir(id)).toMatchObject({
      hadirStatus: "gagal",
      hadirCanRetry: true,
      visitId: 987654,
    });
    expect(
      log.markHadir("tidak-ada", { status: "terkirim", message: "", canRetry: false }),
    ).toBeNull();
  });

  test("markLatestHadirByCode hanya memperbarui entri terbaru dengan kode yang sama", () => {
    const now = new Date(2026, 11, 29, 8, 0, 0).getTime();
    const log = new PatientLog(() => now);
    const first = log.record({ source: "manual", queue: makeQueue("A001") }) as string;
    log.record({ source: "batch", queue: makeQueue("B001") });
    const latest = log.record({ source: "manual", queue: makeQueue("A001") }) as string;

    log.markLatestHadirByCode(" A001 ", {
      status: "terkirim",
      message: "tersimpan",
      canRetry: false,
    });

    const byId = new Map(log.list().entries.map((entry) => [entry.id, entry]));
    expect(byId.get(first)?.hadirStatus).toBe("belum");
    expect(byId.get(latest)?.hadirStatus).toBe("terkirim");
    expect(byId.get(latest)?.lastHadirAt).toBe(now);
    expect(log.list().entries.find((entry) => entry.queueCode === "B001")?.hadirStatus).toBe(
      "belum",
    );
    expect(
      log.markLatestHadirByCode("Z999", { status: "terkirim", message: "", canRetry: false }),
    ).toBeNull();
  });

  test("mode blank tetap bisa Hadir tanpa visit_id", () => {
    const now = new Date(2026, 11, 29, 8, 0, 0).getTime();
    const log = new PatientLog(() => now);
    const id = log.record({ source: "manual", queue: makeBlankQueue("B001") }) as string;
    expect(log.getForHadir(id)).toEqual({
      id,
      kode: "B001",
      visitId: null,
      hadirStatus: "belum",
      hadirCanRetry: false,
    });
  });
});

describe("PatientLog harian", () => {
  test("localDateKey memakai tanggal kalender lokal, bukan UTC", () => {
    expect(localDateKey(new Date(2026, 11, 29, 0, 5, 0).getTime())).toBe("2026-12-29");
    expect(localDateKey(new Date(2026, 11, 29, 23, 55, 0).getTime())).toBe("2026-12-29");
    expect(localDateKey(new Date(2026, 11, 30, 0, 0, 0).getTime())).toBe("2026-12-30");
  });

  test("log hari sebelumnya dibuang otomatis saat berganti hari", () => {
    let now = new Date(2026, 11, 29, 23, 59, 0).getTime();
    const log = new PatientLog(() => now);
    const yesterdayId = log.record({ source: "manual", queue: makeQueue("A001") }) as string;
    expect(log.list().date).toBe("2026-12-29");
    expect(log.getForReprint(yesterdayId)).not.toBeNull();
    expect(log.getForHadir(yesterdayId)).not.toBeNull();

    now = new Date(2026, 11, 30, 0, 0, 0).getTime();
    expect(log.list()).toEqual({ date: "2026-12-30", entries: [] });
    expect(log.getForReprint(yesterdayId)).toBeNull();
    expect(log.getForHadir(yesterdayId)).toBeNull();
    expect(log.markPrint(yesterdayId, "terkirim")).toBeNull();
    expect(log.markLatestByCode("A001", "terkirim")).toBeNull();
    expect(
      log.markHadir(yesterdayId, { status: "terkirim", message: "", canRetry: false }),
    ).toBeNull();
    expect(
      log.markLatestHadirByCode("A001", { status: "terkirim", message: "", canRetry: false }),
    ).toBeNull();

    const todayId = log.record({ source: "manual", queue: makeQueue("A001") }) as string;
    expect(log.list().entries.map((entry) => entry.id)).toEqual([todayId]);
  });
});

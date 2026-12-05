import { describe, expect, test } from "bun:test";
import {
  classifyHadir,
  createDisabledLoketApi,
  createLoketApi,
  isPrintBackendReady,
  LoketApiError,
} from "@/server/loket";
import { buildLoketPayload, buildPrintQueue, dataUnitFor, validateHadir } from "@/shared/loket";
import { type APMQueueResult, APMQueueResultSchema } from "@/shared/schema";

const config = {
  hadirBaseUrl: "http://example.test/antrian/index.php/Antrian",
  printBaseUrl: "http://terminal.test:8080",
  apiKey: "test-token",
  unitId: "99",
  timeoutMs: 1000,
};

const hadirInput = {
  kode: "A004",
  poli: "Lintas Klaster Gigi",
  noKartu: "0002270850862",
  namaProvider: "Klinik Gracia",
};

interface Call {
  url: string;
  init?: RequestInit;
}

function fakeFetch(handler: (call: Call, index: number) => Response) {
  const calls: Call[] = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = { url: String(input), init };
    calls.push(call);
    return handler(call, calls.length - 1);
  };
  return { calls, fetchImpl: fetchImpl as typeof fetch };
}

function getHeader(call: Call | undefined, name: string): string | undefined {
  const headers = call?.init?.headers as Record<string, string> | undefined;
  return headers?.[name];
}

async function expectLoketError(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
    throw new Error(`expected LoketApiError ${code}`);
  } catch (error) {
    expect(error).toBeInstanceOf(LoketApiError);
    expect((error as LoketApiError).code).toBe(code);
  }
}

/** Simulates the two hydration GETs followed by POST /Hadir. */
function hydrateThenPost(postResponse: Response) {
  return fakeFetch((_call, index) => {
    if (index === 0) {
      return new Response("", {
        headers: { "Set-Cookie": "ci_session=root-session; path=/" },
      });
    }
    if (index === 1) {
      return new Response("", {
        headers: { "Set-Cookie": "ci_session=final-session; path=/" },
      });
    }
    return postResponse;
  });
}

/** A realistic APM result with every field the kiosk print server rejects. */
function fullPrintQueue(): APMQueueResult {
  return APMQueueResultSchema.parse({
    mode: "registration",
    needs_registration: false,
    patient: {
      no_rm: "000123",
      nama: "SUPARMAN",
      nama_kk: "SUPARMAN KK",
      alamat: "Jl. Uji",
      dusun: "Dusun Uji",
      desa: "Desa Uji",
      tanggal_lahir: "1948-05-12",
      no_bpjs: "0002270850862",
      nik: "3201234567890001",
      sex_id: "1",
      work_id: "1",
      orchard_id: "1",
      village_id: "1",
      typepatient_id: "1",
      education_id: "1",
      jenis_pasien: "BPJS",
      is_bpjs: true,
      gakin: false,
      bayar: false,
      prolanis: "0",
      prb: "0",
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
      tgl_mulai_aktif: "2020-01-01",
      tgl_akhir_berlaku: "2026-12-31",
      pesan: "",
    },
    poli: {
      id: "01",
      kode_antrian: "A",
      unit_id: "Pendaftaran",
      nama: "Poli Umum",
      kode_bpjs: "001",
      poli_sakit: false,
      prefix: "A",
      kode_hfis: "123",
      nama_unit: "Pendaftaran",
      nama_unit_antrian: "Pendaftaran",
      total_antrian: 10,
    },
    dokter: {
      kode_dokter: "00001",
      nama_dokter: "dr. Contoh",
      jam_praktek: "08:00-12:00",
      kapasitas: 20,
      kode_poli: "01",
    },
    antrian: {
      kode: "A001",
      no_urut_poli: 1,
      no_urut: 1,
      tanggal: "2026-12-05",
      waktu: "2026-12-05 08:14:32",
      poli: "Poli Umum",
      dokter: "dr. Contoh",
      kode_dokter: "00001",
      menunggu_di_depan: 2,
      sisa_kuota: 18,
    },
    petugas_id: "42",
    poscheck_id: "01",
    lokasi: "Puskesmas Induk",
    visit_id: 123,
    dry_run: false,
    sudah_terdaftar: false,
  });
}

const kioskQueue = {
  mode: "registration",
  patient: {
    no_rm: "000123",
    nama: "SUPARMAN",
    alamat: "Jl. Uji",
    desa: "Desa Uji",
    tanggal_lahir: "1948-05-12",
    no_bpjs: "0002270850862",
    nik: "3201234567890001",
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
  antrian: {
    kode: "A001",
    no_urut_poli: 1,
    tanggal: "2026-12-05",
    waktu: "2026-12-05 08:14:32",
    poli: "Poli Umum",
    dokter: "dr. Contoh",
    menunggu_di_depan: 2,
    sisa_kuota: 18,
  },
  lokasi: "Puskesmas Induk",
  dry_run: false,
  sudah_terdaftar: false,
};

describe("buildPrintQueue", () => {
  test("keeps only the fields the kiosk print server decodes", () => {
    const queue = buildPrintQueue(fullPrintQueue());

    expect(JSON.parse(JSON.stringify(queue))).toEqual(kioskQueue);
    expect(queue).not.toHaveProperty("needs_registration");
    expect(queue).not.toHaveProperty("petugas_id");
    expect(queue).not.toHaveProperty("poscheck_id");
    expect(queue.patient).not.toHaveProperty("nama_kk");
    expect(queue.patient).not.toHaveProperty("bayar");
    expect(queue.bpjs).not.toHaveProperty("kode_provider");
    expect(queue.poli).not.toHaveProperty("kode_bpjs");
    expect(queue.antrian).not.toHaveProperty("no_urut");
    expect(queue.antrian).not.toHaveProperty("kode_dokter");
  });

  test("omits patient and bpjs in blank mode", () => {
    const queue = APMQueueResultSchema.parse({
      mode: "blank",
      poli: { id: "01", nama: "Poli Umum" },
      dokter: { kode_dokter: "00001", nama_dokter: "dr. Contoh" },
      antrian: { kode: "B001" },
    });

    expect(JSON.parse(JSON.stringify(buildPrintQueue(queue)))).toEqual({
      mode: "blank",
      poli: { id: "01", nama: "Poli Umum", prefix: "" },
      dokter: {
        kode_dokter: "00001",
        nama_dokter: "dr. Contoh",
        jam_praktek: "",
        kapasitas: 0,
      },
      antrian: {
        kode: "B001",
        no_urut_poli: 0,
        tanggal: "",
        poli: "",
        dokter: "",
        menunggu_di_depan: 0,
        sisa_kuota: 0,
      },
      lokasi: "",
      dry_run: false,
      sudah_terdaftar: false,
    });
  });
});

describe("buildLoketPayload", () => {
  test("sends exactly the four verified fields with encoded spaces", () => {
    const payload = buildLoketPayload(
      { kode: " B001 ", poli: "Lintas Klaster Gigi" },
      { unitId: "99" },
    );
    expect([...payload.keys()]).toEqual(["kode", "unit", "poli", "unitId"]);
    expect(payload.toString()).toBe(
      "kode=B001&unit=Pendaftaran&poli=Lintas+Klaster+Gigi&unitId=99",
    );
  });

  test("rejects an empty queue code but always uses the hardcoded unit", () => {
    expect(() => buildLoketPayload({ kode: " " }, { unitId: "99" })).toThrow();
    expect(buildLoketPayload({ kode: "B001" }, { unitId: "96" }).get("unit")).toBe(
      "Pendaftaran",
    );
  });
});

describe("dataUnitFor", () => {
  test("maps known unit ids and falls back to the default", () => {
    expect(dataUnitFor("99")).toBe("Pendaftaran_1");
    expect(dataUnitFor("96")).toBe("Pendaftaran_2");
    expect(dataUnitFor("88")).toBe("Pendaftaran_3");
    expect(dataUnitFor(" 99 ")).toBe("Pendaftaran_1");
    expect(dataUnitFor("42")).toBe("Pendaftaran_1");
  });
});

describe("validateHadir", () => {
  test("rejects a missing BPJS number before any HTTP call", () => {
    const result = validateHadir({ noKartu: "", namaProvider: "Klinik Gracia" });
    expect(result).toMatchObject({ ok: false, code: "NO_KARTU_KOSONG" });
  });

  test("trims the provider name and accepts a valid one", () => {
    expect(validateHadir({ noKartu: " 0002270850862 ", namaProvider: " Klinik Gracia " })).toEqual({
      ok: true,
    });
  });

  test("rejects empty and sentinel provider names with the external messages", () => {
    const empty = validateHadir({ noKartu: "0002270850862", namaProvider: "  " });
    expect(empty).toMatchObject({ ok: false, code: "FASKES_KOSONG" });
    if (!empty.ok) expect(empty.message).toContain("Silahkan Lakukan Sinkronisasi");

    for (const name of ["lbl_namaprovider", "Tidak Ada", " Tidak Ada "]) {
      const invalid = validateHadir({ noKartu: "0002270850862", namaProvider: name });
      expect(invalid).toMatchObject({ ok: false, code: "FASKES_TIDAK_SESUAI" });
      if (!invalid.ok) expect(invalid.message).toContain("APM Touch");
    }
  });
});

describe("classifyHadir", () => {
  test("treats HTTP-independent success text as sent", () => {
    expect(classifyHadir("Anda Telah Mengirim Hadir No Antrian C008.", "C008")).toEqual({
      ok: true,
    });
  });

  test("keeps success when the local log fails", () => {
    expect(
      classifyHadir(
        "Anda Telah Mengirim Hadir No Antrian C008. Database Error Column 'visit_id' cannot be null",
        "C008",
      ),
    ).toEqual({ ok: true, warning: "log_lokal_gagal" });
  });

  test("keeps success when PCARE rejects a duplicate", () => {
    expect(
      classifyHadir(
        "Anda Telah Mengirim Hadir No Antrian A004. Gagal mengirim ke PCARE BPJS HTTP Code: 412",
        "A004",
      ),
    ).toEqual({ ok: true, warning: "pcare_sudah_terdaftar" });
  });

  test("flags a lost session as retryable and an invalid faskes as final", () => {
    expect(classifyHadir("Data BPJS tidak ditemukan di session", "C021")).toMatchObject({
      ok: false,
      retrySession: true,
    });
    expect(
      classifyHadir("kdProviderPeserta tidak ditemukan di data kunjungan", "C021"),
    ).toMatchObject({ ok: false, code: "HADIR_INVALID_FASKES" });
    expect(classifyHadir("<h1>Something else</h1>", "C021")).toMatchObject({
      ok: false,
      code: "HADIR_FAILED",
    });
  });
});

describe("isPrintBackendReady", () => {
  test("accepts only an ok healthz payload", async () => {
    const ok = fakeFetch(
      () =>
        new Response(JSON.stringify({ status: "ok", db: "ok", time: "2026-11-27T00:00:00Z" })),
    );
    await expect(
      isPrintBackendReady({ printBaseUrl: config.printBaseUrl, timeoutMs: 1000 }, ok.fetchImpl),
    ).resolves.toBe(true);
    expect(ok.calls[0]?.url).toBe(`${config.printBaseUrl}/healthz`);

    const degraded = fakeFetch(
      () =>
        new Response(JSON.stringify({ status: "ok", db: "error" }), { status: 503 }),
    );
    await expect(
      isPrintBackendReady(
        { printBaseUrl: config.printBaseUrl, timeoutMs: 1000 },
        degraded.fetchImpl,
      ),
    ).resolves.toBe(false);
  });

  test("returns false when the base URL is empty or the request fails", async () => {
    const { fetchImpl, calls } = fakeFetch(() => new Response("{}"));
    await expect(
      isPrintBackendReady({ printBaseUrl: "", timeoutMs: 1000 }, fetchImpl),
    ).resolves.toBe(false);
    expect(calls).toHaveLength(0);

    const failing = fakeFetch(() => {
      throw new Error("offline");
    });
    await expect(
      isPrintBackendReady(
        { printBaseUrl: config.printBaseUrl, timeoutMs: 1000 },
        failing.fetchImpl,
      ),
    ).resolves.toBe(false);
  });
});

describe("createLoketApi.print", () => {
  test("posts JSON to the terminal with the API key and no force by default", async () => {
    const { calls, fetchImpl } = fakeFetch(
      () =>
        new Response(
          JSON.stringify({
            kode: "B001",
            unit_id: "Pendaftaran",
            printer: "medium",
            rows_terubah: 1,
          }),
          { status: 200 },
        ),
    );
    const api = createLoketApi(config, fetchImpl);

    const result = await api.print({ kode: " B001 ", poli: "Lintas Klaster Gigi" });

    expect(result).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${config.printBaseUrl}/api/print`);
    expect(calls[0]?.init?.method).toBe("POST");
    expect(getHeader(calls[0], "X-API-Key")).toBe("test-token");
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ kode: "B001", force: false }));
  });

  test("sends force:true for a reprint", async () => {
    const { calls, fetchImpl } = fakeFetch(
      () => new Response(JSON.stringify({ rows_terubah: 1 })),
    );
    const api = createLoketApi(config, fetchImpl);

    await api.print({ kode: "C021", poli: "", force: true });

    expect(calls[0]?.init?.body).toBe(JSON.stringify({ kode: "C021", force: true }));
  });

  test("forwards only the kiosk queue fields, never the full APM result", async () => {
    const { calls, fetchImpl } = fakeFetch(() => new Response(JSON.stringify({ rows_terubah: 1 })));
    const api = createLoketApi(config, fetchImpl);

    await api.print({ kode: "A001", poli: "Poli Umum", queue: fullPrintQueue() });

    const body: unknown = JSON.parse(String(calls[0]?.init?.body));
    expect(body).toEqual({ kode: "A001", force: false, queue: kioskQueue });

    const serialized = JSON.stringify(body);
    for (const rejected of [
      "needs_registration",
      "petugas_id",
      "poscheck_id",
      "nama_kk",
      "bayar",
      "kode_provider",
      "kode_bpjs",
      "no_urut",
    ]) {
      expect(serialized).not.toContain(`"${rejected}"`);
    }
  });

  test("treats duplicate guards as an already-recorded command", async () => {
    for (const code of ["ALREADY_REQUESTED", "ALREADY_PRINTED"]) {
      const { fetchImpl } = fakeFetch(
        () =>
          new Response(JSON.stringify({ error: { code, message: "already" } }), { status: 409 }),
      );
      const api = createLoketApi(config, fetchImpl);
      await expect(api.print({ kode: "B001", poli: "" })).resolves.toEqual({ ok: true });
    }
  });

  test("surfaces non-duplicate terminal errors and config errors", async () => {
    const notEligible = fakeFetch(
      () =>
        new Response(
          JSON.stringify({ error: { code: "NOT_ELIGIBLE", message: "tgl_lahir invalid" } }),
          { status: 409 },
        ),
    );
    await expectLoketError(
      createLoketApi(config, notEligible.fetchImpl).print({ kode: "B001", poli: "" }),
      "NOT_ELIGIBLE",
    );

    const unauthorized = fakeFetch(
      () =>
        new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "bad key" } }), {
          status: 401,
        }),
    );
    await expectLoketError(
      createLoketApi(config, unauthorized.fetchImpl).print({ kode: "B001", poli: "" }),
      "UNAUTHORIZED",
    );

    const { fetchImpl, calls } = fakeFetch(() => new Response("{}"));
    await expectLoketError(
      createLoketApi({ ...config, apiKey: "" }, fetchImpl).print({ kode: "B001", poli: "" }),
      "PRINT_NOT_CONFIGURED",
    );
    expect(calls).toHaveLength(0);
  });
});

describe("createLoketApi.hadir", () => {
  test("hydrates ci_session, follows redirects, and sends only the four fields", async () => {
    const { calls, fetchImpl } = hydrateThenPost(
      new Response("Anda Telah Mengirim Hadir No Antrian A004."),
    );
    const api = createLoketApi(config, fetchImpl);

    const result = await api.hadir(hadirInput);

    expect(result).toEqual({ ok: true, state: "terkirim" });
    expect(calls).toHaveLength(3);
    expect(calls[0]?.url).toBe("http://example.test/antrian/");
    expect(calls[1]?.url).toBe(
      "http://example.test/antrian/index.php/Antrian/DataFingerUnit/99/Pendaftaran_1",
    );
    expect(getHeader(calls[1], "Cookie")).toBe("ci_session=root-session");
    expect(calls[2]?.url).toBe(`${config.hadirBaseUrl}/Hadir`);
    expect(getHeader(calls[2], "Cookie")).toBe("ci_session=final-session");
    expect(calls[2]?.init?.redirect).toBe("follow");
    expect(calls[2]?.init?.body).toBe(
      "kode=A004&unit=Pendaftaran&poli=Lintas+Klaster+Gigi&unitId=99",
    );
    expect(calls[2]?.init?.body).not.toContain("noKartu");
    expect(calls[2]?.init?.body).not.toContain("namaProvider");
  });

  test("returns pcare warning without retrying after a duplicate", async () => {
    const { calls, fetchImpl } = hydrateThenPost(
      new Response(
        "Anda Telah Mengirim Hadir No Antrian A004. Gagal mengirim ke PCARE BPJS: sudah di-entri. HTTP Code: 412",
      ),
    );
    const api = createLoketApi(config, fetchImpl);

    const result = await api.hadir(hadirInput);

    expect(result).toEqual({ ok: true, state: "terkirim", warning: "pcare_sudah_terdaftar" });
    expect(calls).toHaveLength(3);
  });

  test("returns a local-log warning for HTTP 500 with a success message", async () => {
    const { calls, fetchImpl } = hydrateThenPost(
      new Response(
        "Anda Telah Mengirim Hadir No Antrian C008. A Database Error Occurred Column 'visit_id' cannot be null",
        { status: 500 },
      ),
    );
    const api = createLoketApi(config, fetchImpl);

    const result = await api.hadir({ ...hadirInput, kode: "C008" });

    expect(result).toEqual({ ok: true, state: "terkirim", warning: "log_lokal_gagal" });
    expect(calls).toHaveLength(3);
  });

  test("refreshes the session at most once when BPJS data is missing", async () => {
    const responses = [
      new Response("", { headers: { "Set-Cookie": "ci_session=first" } }),
      new Response("", { headers: { "Set-Cookie": "ci_session=first" } }),
      new Response("Data BPJS tidak ditemukan di session"),
      new Response("", { headers: { "Set-Cookie": "ci_session=second" } }),
      new Response("", { headers: { "Set-Cookie": "ci_session=second" } }),
      new Response("Anda Telah Mengirim Hadir No Antrian A004."),
    ];
    const { calls, fetchImpl } = fakeFetch((_call, index) => responses[index] as Response);
    const api = createLoketApi(config, fetchImpl);

    const result = await api.hadir(hadirInput);

    expect(result).toEqual({ ok: true, state: "terkirim" });
    expect(calls).toHaveLength(6);
    expect(getHeader(calls[3], "Cookie")).toBeUndefined();
    expect(getHeader(calls[4], "Cookie")).toBe("ci_session=second");
    expect(getHeader(calls[5], "Cookie")).toBe("ci_session=second");
  });

  test("fails after one retry when the session is still missing", async () => {
    const { calls, fetchImpl } = fakeFetch((_call, index) => {
      if (index % 3 === 2) return new Response("Data BPJS tidak ditemukan di session");
      return new Response("", { headers: { "Set-Cookie": "ci_session=session" } });
    });
    const api = createLoketApi(config, fetchImpl);

    await expectLoketError(api.hadir(hadirInput), "HADIR_SESSION_FAILED");
    expect(calls).toHaveLength(6);
  });

  test("does not retry an invalid faskes response", async () => {
    const { calls, fetchImpl } = hydrateThenPost(
      new Response("kdProviderPeserta tidak ditemukan di data kunjungan"),
    );
    const api = createLoketApi(config, fetchImpl);

    await expectLoketError(api.hadir(hadirInput), "HADIR_INVALID_FASKES");
    expect(calls).toHaveLength(3);
  });

  test("fails a 500 response with no success message", async () => {
    const { calls, fetchImpl } = hydrateThenPost(new Response("Server error", { status: 500 }));
    const api = createLoketApi(config, fetchImpl);

    await expectLoketError(api.hadir(hadirInput), "HADIR_FAILED");
    expect(calls).toHaveLength(3);
  });

  test("rejects invalid BFF input before making a request", async () => {
    const { calls, fetchImpl } = fakeFetch(() => new Response("unexpected"));
    const api = createLoketApi(config, fetchImpl);

    await expectLoketError(api.hadir({ ...hadirInput, noKartu: "" }), "HADIR_INVALID");
    expect(calls).toHaveLength(0);
  });
});

describe("createDisabledLoketApi", () => {
  test("skips both actions without calling fetch", async () => {
    const api = createDisabledLoketApi();
    await expect(api.print({ kode: "B001", poli: "" })).resolves.toEqual({
      ok: true,
      skipped: true,
    });
    await expect(api.hadir(hadirInput)).resolves.toEqual({ ok: true, skipped: true });
  });
});

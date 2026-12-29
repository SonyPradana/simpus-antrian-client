import { describe, expect, test } from "bun:test";
import { Store } from "@/server/db";
import type { QueueItem } from "@/shared/types";

function makeItem(overrides: Partial<QueueItem> = {}): QueueItem {
  return {
    id: "item-1",
    jobId: "job-1",
    seq: 0,
    patient: { type: "nik", value: "3322184301690004" },
    patientName: "",
    poliId: "05",
    doctorCode: "45420",
    poscheckId: "06",
    lokasi: "PKD BANDARJO",
    tenaga: "44",
    fallback: false,
    cetak: false,
    status: "menunggu",
    queueCode: "",
    message: "",
    errorCode: "",
    sudah_terdaftar: false,
    ...overrides,
  };
}

describe("Store.updateItem", () => {
  test("memperbarui field edit dan mempertahankan status", () => {
    const store = new Store(":memory:");
    const job = store.createJob("job-1", "input", false);
    store.insertItems([makeItem()]);

    const updated = store.updateItem("item-1", {
      patient: { type: "bpjs", value: "0001234567890" },
      poliId: "20",
      doctorCode: "51002",
      poscheckId: "07",
      lokasi: "PUSTU BRANJANG",
      tenaga: "45",
      fallback: true,
      cetak: true,
    });

    expect(updated?.patient).toEqual({ type: "bpjs", value: "0001234567890" });
    expect(updated?.poliId).toBe("20");
    expect(updated?.doctorCode).toBe("51002");
    expect(updated?.poscheckId).toBe("07");
    expect(updated?.lokasi).toBe("PUSTU BRANJANG");
    expect(updated?.tenaga).toBe("45");
    expect(updated?.fallback).toBe(true);
    expect(updated?.cetak).toBe(true);
    expect(updated?.status).toBe("menunggu");

    const [stored] = store.listItems(job.id);
    expect(stored?.patient).toEqual({ type: "bpjs", value: "0001234567890" });
    expect(stored?.fallback).toBe(true);
    expect(stored?.cetak).toBe(true);
  });

  test("status gagal bisa dikembalikan ke menunggu dan pesan error dibersihkan", () => {
    const store = new Store(":memory:");
    store.createJob("job-1", "input", false);
    store.insertItems([
      makeItem({
        status: "gagal",
        message: "pasien tidak ditemukan",
        errorCode: "PATIENT_NOT_FOUND",
      }),
    ]);

    store.updateItem("item-1", {
      status: "menunggu",
      queueCode: "",
      message: "",
      errorCode: "",
      patientName: "",
      sudah_terdaftar: false,
    });

    const [stored] = store.listItems("job-1");
    expect(stored?.status).toBe("menunggu");
    expect(stored?.message).toBe("");
    expect(stored?.errorCode).toBe("");
    expect(stored?.queueCode).toBe("");
  });
});

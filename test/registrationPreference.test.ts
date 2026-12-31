import { describe, expect, test } from "bun:test";
import {
  parseRegistrationPreference,
  REGISTRATION_PREFERENCE_KEY,
  REGISTRATION_PREFERENCE_TTL_MS,
  resolveRegistrationDefaults,
} from "@/shared/registrationPreference";
import type { APMOptions, RegistrationOption } from "@/shared/schema";
import type { Settings } from "@/shared/types";
import {
  forgetRegistrationPreference,
  type PreferenceStorage,
  readRegistrationPreference,
  rememberRegistrationPreference,
} from "@/web/lib/registrationPreference";

const HOUR = 60 * 60 * 1000;
const NOW = 1_700_000_000_000;

function option(id: string, nama: string): RegistrationOption {
  return { id, nama };
}

function makeOptions(overrides: Partial<APMOptions> = {}): APMOptions {
  return {
    petugas: [option("44", "Petugas A"), option("45", "Petugas B")],
    poscheck: [option("06", "Lokasi A"), option("07", "Lokasi B")],
    terpilih: { petugas_id: "44", poscheck_id: "06", lokasi: "Lokasi A" },
    ...overrides,
  };
}

function makeSettings(
  overrides: Partial<Pick<Settings, "defaultPoscheckId" | "defaultTenaga">> = {},
): Pick<Settings, "defaultPoscheckId" | "defaultTenaga"> {
  return {
    defaultPoscheckId: "07",
    defaultTenaga: "45",
    ...overrides,
  };
}

class MemoryStorage implements PreferenceStorage {
  readonly data = new Map<string, string>();

  constructor(initial: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(initial)) this.data.set(key, value);
  }

  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }
}

describe("parseRegistrationPreference", () => {
  test("mengambil entri valid dan mengabaikan field lain", () => {
    const raw = JSON.stringify({
      poscheckId: { id: " 06 ", savedAt: NOW },
      tenaga: { id: "45", savedAt: NOW - 1000 },
      extra: true,
    });

    expect(parseRegistrationPreference(raw)).toEqual({
      poscheckId: { id: "06", savedAt: NOW },
      tenaga: { id: "45", savedAt: NOW - 1000 },
    });
  });

  test("bentuk lama tanpa savedAt, data rusak, dan nilai salah diabaikan", () => {
    expect(parseRegistrationPreference(null)).toEqual({});
    expect(parseRegistrationPreference("{rusak")).toEqual({});
    expect(parseRegistrationPreference("[]")).toEqual({});
    expect(parseRegistrationPreference(JSON.stringify({ poscheckId: "06", tenaga: "44" }))).toEqual(
      {},
    );
    expect(
      parseRegistrationPreference(
        JSON.stringify({
          poscheckId: { id: "06", savedAt: "baru" },
          tenaga: { id: "45", savedAt: NOW },
        }),
      ),
    ).toEqual({ tenaga: { id: "45", savedAt: NOW } });
    expect(
      parseRegistrationPreference(
        JSON.stringify({
          poscheckId: { id: "   ", savedAt: NOW },
          tenaga: { id: "45", savedAt: -1 },
        }),
      ),
    ).toEqual({});
  });
});

describe("resolveRegistrationDefaults", () => {
  test("pilihan lokal yang valid mengalahkan override Pengaturan dan default server", () => {
    const defaults = resolveRegistrationDefaults(makeOptions(), makeSettings(), {
      poscheckId: "06",
      tenaga: "44",
    });

    expect(defaults).toEqual({ poscheckId: "06", tenaga: "44" });
  });

  test("pilihan lokal yang sudah tidak ada di server jatuh ke override Pengaturan", () => {
    const defaults = resolveRegistrationDefaults(makeOptions(), makeSettings(), {
      poscheckId: "98",
      tenaga: "97",
    });

    expect(defaults).toEqual({ poscheckId: "07", tenaga: "45" });
  });

  test("override Pengaturan yang sudah tidak ada di server jatuh ke default server", () => {
    const defaults = resolveRegistrationDefaults(
      makeOptions(),
      makeSettings({ defaultPoscheckId: "98", defaultTenaga: "97" }),
      {},
    );

    expect(defaults).toEqual({ poscheckId: "06", tenaga: "44" });
  });

  test("tiap field diselesaikan sendiri-sendiri", () => {
    const defaults = resolveRegistrationDefaults(makeOptions(), makeSettings(), {
      poscheckId: "06",
    });

    expect(defaults).toEqual({ poscheckId: "06", tenaga: "45" });
  });

  test("tanpa sumber valid: lokasi memakai opsi pertama, petugas kosong", () => {
    const options = makeOptions({
      terpilih: { petugas_id: "", poscheck_id: "", lokasi: "" },
    });

    expect(resolveRegistrationDefaults(options, null, {})).toEqual({
      poscheckId: "06",
      tenaga: "",
    });
  });
});

describe("penyimpanan preferensi browser", () => {
  test("mengingat satu field tanpa menimpa field atau timestamp lainnya", () => {
    const storage = new MemoryStorage();

    rememberRegistrationPreference("poscheckId", "07", storage, NOW);
    rememberRegistrationPreference("tenaga", "45", storage, NOW + 1000);
    rememberRegistrationPreference("poscheckId", "06", storage, NOW + 2000);

    expect(readRegistrationPreference(storage, NOW + 2000)).toEqual({
      poscheckId: "06",
      tenaga: "45",
    });
    expect(JSON.parse(storage.data.get(REGISTRATION_PREFERENCE_KEY) ?? "{}")).toEqual({
      poscheckId: { id: "06", savedAt: NOW + 2000 },
      tenaga: { id: "45", savedAt: NOW + 1000 },
    });
  });

  test("kedaluwarsa 6 jam sejak dipilih, dihitung per field", () => {
    const storage = new MemoryStorage();
    rememberRegistrationPreference("poscheckId", "07", storage, NOW);
    rememberRegistrationPreference("tenaga", "45", storage, NOW + HOUR);

    expect(readRegistrationPreference(storage, NOW + REGISTRATION_PREFERENCE_TTL_MS - 1)).toEqual({
      poscheckId: "07",
      tenaga: "45",
    });

    // Tepat 6 jam: lokasi kedaluwarsa, petugas masih berlaku.
    expect(readRegistrationPreference(storage, NOW + REGISTRATION_PREFERENCE_TTL_MS)).toEqual({
      tenaga: "45",
    });
    expect(JSON.parse(storage.data.get(REGISTRATION_PREFERENCE_KEY) ?? "{}")).toEqual({
      tenaga: { id: "45", savedAt: NOW + HOUR },
    });

    // Petugas ikut kedaluwarsa setelah 6 jam sejak dipilih, lalu fallback server.
    const expiredAt = NOW + HOUR + REGISTRATION_PREFERENCE_TTL_MS;
    const selection = readRegistrationPreference(storage, expiredAt);
    expect(selection).toEqual({});
    expect(storage.data.has(REGISTRATION_PREFERENCE_KEY)).toBe(false);
    expect(resolveRegistrationDefaults(makeOptions(), null, selection)).toEqual({
      poscheckId: "06",
      tenaga: "44",
    });
  });

  test("memilih ulang satu field hanya memperpanjang field itu", () => {
    const storage = new MemoryStorage();
    rememberRegistrationPreference("poscheckId", "07", storage, NOW);
    rememberRegistrationPreference("tenaga", "45", storage, NOW);
    rememberRegistrationPreference("poscheckId", "06", storage, NOW + 5 * HOUR);

    expect(readRegistrationPreference(storage, NOW + REGISTRATION_PREFERENCE_TTL_MS)).toEqual({
      poscheckId: "06",
    });
    expect(
      readRegistrationPreference(storage, NOW + 5 * HOUR + REGISTRATION_PREFERENCE_TTL_MS - 1),
    ).toEqual({ poscheckId: "06" });
    expect(
      readRegistrationPreference(storage, NOW + 5 * HOUR + REGISTRATION_PREFERENCE_TTL_MS),
    ).toEqual({});
  });

  test("format lama tanpa timestamp diabaikan dan dibersihkan", () => {
    const storage = new MemoryStorage({
      [REGISTRATION_PREFERENCE_KEY]: JSON.stringify({ poscheckId: "07", tenaga: "45" }),
    });

    expect(readRegistrationPreference(storage, NOW)).toEqual({});
    expect(storage.data.has(REGISTRATION_PREFERENCE_KEY)).toBe(false);
  });

  test("data rusak di storage tidak menghalangi fallback ke default server", () => {
    const storage = new MemoryStorage({ [REGISTRATION_PREFERENCE_KEY]: "{rusak" });

    const selection = readRegistrationPreference(storage, NOW);
    expect(selection).toEqual({});
    expect(resolveRegistrationDefaults(makeOptions(), null, selection)).toEqual({
      poscheckId: "06",
      tenaga: "44",
    });
    expect(storage.data.has(REGISTRATION_PREFERENCE_KEY)).toBe(false);
  });

  test("melupakan satu field dan menghapus key saat keduanya kosong", () => {
    const storage = new MemoryStorage();
    rememberRegistrationPreference("poscheckId", "07", storage, NOW);
    rememberRegistrationPreference("tenaga", "45", storage, NOW);

    forgetRegistrationPreference("poscheckId", storage, NOW + 1000);
    expect(readRegistrationPreference(storage, NOW + 1000)).toEqual({ tenaga: "45" });
    expect(storage.data.has(REGISTRATION_PREFERENCE_KEY)).toBe(true);

    forgetRegistrationPreference("tenaga", storage, NOW + 1000);
    expect(readRegistrationPreference(storage, NOW + 1000)).toEqual({});
    expect(storage.data.has(REGISTRATION_PREFERENCE_KEY)).toBe(false);
  });

  test("storage yang selalu gagal tidak melempar error", () => {
    const broken: PreferenceStorage = {
      getItem() {
        throw new Error("diblokir");
      },
      setItem() {
        throw new Error("diblokir");
      },
      removeItem() {
        throw new Error("diblokir");
      },
    };

    expect(readRegistrationPreference(broken)).toEqual({});
    expect(() => rememberRegistrationPreference("poscheckId", "06", broken)).not.toThrow();
    expect(() => forgetRegistrationPreference("poscheckId", broken)).not.toThrow();
  });
});

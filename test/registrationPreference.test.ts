import { describe, expect, test } from "bun:test";
import {
  parseRegistrationPreference,
  REGISTRATION_PREFERENCE_KEY,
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
  test("mengambil id yang valid dan mengabaikan field lain", () => {
    expect(
      parseRegistrationPreference(JSON.stringify({ poscheckId: " 06 ", tenaga: 44, extra: true })),
    ).toEqual({ poscheckId: "06" });
  });

  test("data rusak atau bentuk salah dianggap kosong", () => {
    expect(parseRegistrationPreference(null)).toEqual({});
    expect(parseRegistrationPreference("{rusak")).toEqual({});
    expect(parseRegistrationPreference("[]")).toEqual({});
    expect(
      parseRegistrationPreference(JSON.stringify({ poscheckId: "   ", tenaga: null })),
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
  test("mengingat satu field tanpa menimpa field lainnya", () => {
    const storage = new MemoryStorage();

    rememberRegistrationPreference("poscheckId", "07", storage);
    rememberRegistrationPreference("tenaga", "45", storage);
    rememberRegistrationPreference("poscheckId", "06", storage);

    expect(readRegistrationPreference(storage)).toEqual({ poscheckId: "06", tenaga: "45" });
  });

  test("melupakan satu field dan menghapus key saat keduanya kosong", () => {
    const storage = new MemoryStorage();
    rememberRegistrationPreference("poscheckId", "07", storage);
    rememberRegistrationPreference("tenaga", "45", storage);

    forgetRegistrationPreference("poscheckId", storage);
    expect(readRegistrationPreference(storage)).toEqual({ tenaga: "45" });
    expect(storage.data.has(REGISTRATION_PREFERENCE_KEY)).toBe(true);

    forgetRegistrationPreference("tenaga", storage);
    expect(readRegistrationPreference(storage)).toEqual({});
    expect(storage.data.has(REGISTRATION_PREFERENCE_KEY)).toBe(false);
  });

  test("data rusak di storage tidak menghalangi fallback ke default server", () => {
    const storage = new MemoryStorage({ [REGISTRATION_PREFERENCE_KEY]: "{rusak" });

    expect(
      resolveRegistrationDefaults(makeOptions(), null, readRegistrationPreference(storage)),
    ).toEqual({ poscheckId: "06", tenaga: "44" });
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

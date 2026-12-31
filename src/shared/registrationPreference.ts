/**
 * Preferensi lokal lokasi pemeriksaan & petugas.
 *
 * Aturan murni (tanpa browser) supaya mudah diuji. Penyimpanan fisik ada di
 * `web/lib/registrationPreference.ts`.
 *
 * Urutan sumber nilai awal per field:
 * pilihan terakhir yang valid di browser -> override di Pengaturan -> default
 * server (`terpilih`). Lokasi tanpa sumber yang valid jatuh ke opsi pertama;
 * petugas tanpa sumber yang valid dibiarkan kosong.
 */
import type { APMOptions, RegistrationOption } from "./schema";
import type { Settings } from "./types";

export const REGISTRATION_PREFERENCE_KEY = "antrian-registration-preference";

export interface RegistrationPreference {
  poscheckId?: string;
  tenaga?: string;
}

export type RegistrationPreferenceField = keyof RegistrationPreference;

export interface RegistrationDefaults {
  poscheckId: string;
  tenaga: string;
}

function cleanId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const id = value.trim();
  return id === "" ? undefined : id;
}

export function parseRegistrationPreference(raw: string | null): RegistrationPreference {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const record = parsed as Record<string, unknown>;
    const poscheckId = cleanId(record.poscheckId);
    const tenaga = cleanId(record.tenaga);
    return {
      ...(poscheckId ? { poscheckId } : {}),
      ...(tenaga ? { tenaga } : {}),
    };
  } catch {
    return {};
  }
}

export function withRegistrationPreference(
  current: RegistrationPreference,
  field: RegistrationPreferenceField,
  value: string,
): RegistrationPreference {
  const id = cleanId(value);
  if (!id) return { ...current };
  if (field === "poscheckId") return { ...current, poscheckId: id };
  return { ...current, tenaga: id };
}

export function withoutRegistrationPreference(
  current: RegistrationPreference,
  field: RegistrationPreferenceField,
): RegistrationPreference {
  const next = { ...current };
  delete next[field];
  return next;
}

export function hasRegistrationPreference(preference: RegistrationPreference): boolean {
  return Boolean(preference.poscheckId || preference.tenaga);
}

function pickKnown(
  items: readonly RegistrationOption[],
  candidates: ReadonlyArray<string | undefined>,
): string | undefined {
  for (const candidate of candidates) {
    const id = cleanId(candidate);
    if (id && items.some((item) => item.id === id)) return id;
  }
  return undefined;
}

export function resolveRegistrationDefaults(
  options: Pick<APMOptions, "petugas" | "poscheck" | "terpilih">,
  settings: Pick<Settings, "defaultPoscheckId" | "defaultTenaga"> | null,
  preference: RegistrationPreference = {},
): RegistrationDefaults {
  const poscheckId =
    pickKnown(options.poscheck, [
      preference.poscheckId,
      settings?.defaultPoscheckId,
      options.terpilih.poscheck_id,
    ]) ??
    cleanId(options.poscheck[0]?.id) ??
    "";
  const tenaga =
    pickKnown(options.petugas, [
      preference.tenaga,
      settings?.defaultTenaga,
      options.terpilih.petugas_id,
    ]) ?? "";

  return { poscheckId, tenaga };
}

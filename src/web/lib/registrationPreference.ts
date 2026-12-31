/**
 * Akses localStorage untuk preferensi lokasi & petugas.
 *
 * Semua kegagalan storage (mode privat, kuota penuh, data rusak) dianggap
 * preferensi kosong: operator tetap bisa memakai default server.
 */
import {
  hasRegistrationPreference,
  parseRegistrationPreference,
  pruneRegistrationPreference,
  REGISTRATION_PREFERENCE_KEY,
  type RegistrationPreferenceField,
  type RegistrationSelection,
  type StoredRegistrationPreference,
  selectionFromPreference,
  withoutRegistrationPreference,
  withRegistrationPreference,
} from "@/shared/registrationPreference";

export interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function browserStorage(): PreferenceStorage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function persist(storage: PreferenceStorage, preference: StoredRegistrationPreference): void {
  try {
    if (hasRegistrationPreference(preference)) {
      storage.setItem(REGISTRATION_PREFERENCE_KEY, JSON.stringify(preference));
    } else {
      storage.removeItem(REGISTRATION_PREFERENCE_KEY);
    }
  } catch {
    // Preferensi lokal opsional; jangan halangi alur pendaftaran.
  }
}

/**
 * Baca preferensi mentah, buang field yang sudah kedaluwarsa, dan bersihkan
 * storage bila ada yang dibuang. Data lama tanpa `savedAt` dianggap kosong.
 */
function loadStored(storage: PreferenceStorage, now: number): StoredRegistrationPreference {
  let raw: string | null;
  try {
    raw = storage.getItem(REGISTRATION_PREFERENCE_KEY);
  } catch {
    return {};
  }
  const parsed = parseRegistrationPreference(raw);
  const active = pruneRegistrationPreference(parsed, now);
  const droppedExpiredEntry =
    (parsed.poscheckId !== undefined && active.poscheckId === undefined) ||
    (parsed.tenaga !== undefined && active.tenaga === undefined);
  const hasInvalidValue = raw !== null && !hasRegistrationPreference(parsed);
  if (droppedExpiredEntry || hasInvalidValue) persist(storage, active);
  return active;
}

export function readRegistrationPreference(
  storage: PreferenceStorage | null = browserStorage(),
  now: number = Date.now(),
): RegistrationSelection {
  if (!storage) return {};
  return selectionFromPreference(loadStored(storage, now));
}

export function rememberRegistrationPreference(
  field: RegistrationPreferenceField,
  value: string,
  storage: PreferenceStorage | null = browserStorage(),
  now: number = Date.now(),
): void {
  const id = value.trim();
  if (!id || !storage) return;
  // loadStored() sudah membuang field lain yang kedaluwarsa; field yang masih
  // segar dipertahankan dengan timestamp lamanya.
  const next = withRegistrationPreference(loadStored(storage, now), field, id, now);
  persist(storage, next);
}

export function forgetRegistrationPreference(
  field: RegistrationPreferenceField,
  storage: PreferenceStorage | null = browserStorage(),
  now: number = Date.now(),
): void {
  if (!storage) return;
  const next = withoutRegistrationPreference(loadStored(storage, now), field);
  persist(storage, next);
}

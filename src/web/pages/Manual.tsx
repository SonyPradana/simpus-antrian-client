import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { describeHadirResult, hadirErrorText } from "@/shared/hadir";
import { detectIdentifierType, normalizeIdentifier } from "@/shared/identifier";
import { actionForLookup, identifierKey, lookupReasonLabel } from "@/shared/mode";
import { formatTanggalLahirUsia } from "@/shared/patient";
import { resolveRegistrationDefaults } from "@/shared/registrationPreference";
import type {
  APMLookupResult,
  APMQueueBody,
  APMQueueResult,
  Doctor,
  Poli,
  RegistrationOption,
} from "@/shared/schema";
import type { IdentifierType } from "@/shared/types";
import { manualHasUnsavedWork } from "@/shared/unsaved";
import { api, ClientError, type HealthPayload } from "@/web/lib/api";
import { IDENTIFIER_LABEL } from "@/web/lib/format";
import {
  readRegistrationPreference,
  rememberRegistrationPreference,
} from "@/web/lib/registrationPreference";

const NONE = "__none__";

/** Radio choice: "auto" infers the identifier kind from the number format. */
type IdentifierChoice = IdentifierType | "auto";

type PrintStatus = "tidak" | "terkirim" | "gagal_kirim" | "terlewat";
type HadirStatus = "tidak" | "terkirim" | "warning" | "gagal_kirim";

function hadirErrorMessage(error: unknown): string {
  if (error instanceof ClientError) return hadirErrorText(error.code, error.message);
  if (error instanceof Error) return error.message;
  return "Gagal mengirim perintah kehadiran";
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ClientError) return error.message;
  if (error instanceof Error) return error.message;
  return fallback;
}

const IDENTIFIER_CHOICE_LABEL: Record<IdentifierChoice, string> = {
  auto: "Auto",
  nik: IDENTIFIER_LABEL.nik,
  bpjs: IDENTIFIER_LABEL.bpjs,
  no_rm: IDENTIFIER_LABEL.no_rm,
};

interface StepProps {
  step: number;
  label: string;
  active: boolean;
}

function StepIndicator({ steps }: { steps: StepProps[] }) {
  return (
    <ol className="flex flex-wrap items-center gap-2 text-sm">
      {steps.map((step, index) => (
        <li key={step.step} className="flex items-center gap-2">
          <span
            className={`flex size-6 items-center justify-center rounded-full text-xs font-semibold ${
              step.active ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
            }`}
          >
            {step.step}
          </span>
          <span className={step.active ? "font-medium" : "text-muted-foreground"}>
            {step.label}
          </span>
          {index < steps.length - 1 ? (
            <span className="mx-1 h-px w-6 bg-border" aria-hidden />
          ) : null}
        </li>
      ))}
    </ol>
  );
}

export function Manual({ onDirtyChange }: { onDirtyChange?: (dirty: boolean) => void }) {
  const [step, setStep] = useState(1);
  const [poli, setPoli] = useState<Poli[]>([]);
  const [poliLoading, setPoliLoading] = useState(true);

  // step 1
  const [identifierChoice, setIdentifierChoice] = useState<IdentifierChoice>("auto");
  const [identifierValue, setIdentifierValue] = useState("");
  const [lokasiId, setLokasiId] = useState(NONE);
  const [tenaga, setTenaga] = useState("");
  const [petugas, setPetugas] = useState<Array<{ id: string; nama: string }>>([]);
  const [poscheck, setPoscheck] = useState<RegistrationOption[]>([]);
  const [looking, setLooking] = useState(false);
  const lookupInFlight = useRef(false);
  const [lookupError, setLookupError] = useState<ClientError | null>(null);
  const [patient, setPatient] = useState<APMLookupResult | null>(null);

  // fallback pasien baru
  const [fallback, setFallback] = useState(false);
  /** Mode tanpa identitas: lewati pencarian, terbitkan nomor sebagai pasien baru. */
  const [blankQueue, setBlankQueue] = useState(false);

  // step 2
  const [poliId, setPoliId] = useState(NONE);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [doctorCode, setDoctorCode] = useState(NONE);
  const [doctorsLoading, setDoctorsLoading] = useState(false);

  // step 3
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<ClientError | null>(null);
  const [result, setResult] = useState<APMQueueResult | null>(null);
  const [issuedCode, setIssuedCode] = useState("");

  // External loket actions are read from BFF health, never from local settings.
  const [health, setHealth] = useState<HealthPayload | null>(null);
  const [printStatus, setPrintStatus] = useState<PrintStatus>("tidak");
  const [hadirStatus, setHadirStatus] = useState<HadirStatus>("tidak");
  const [hadirMessage, setHadirMessage] = useState("");
  const [hadirCanRetry, setHadirCanRetry] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [sendingHadir, setSendingHadir] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void api
      .health()
      .then((payload) => {
        if (!cancelled) setHealth(payload);
      })
      .catch(() => {
        // Hidden buttons are the safe default when health cannot be loaded.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Refresh flags when Step 4 opens so a failed first fetch cannot hide the
  // action buttons after a successful registration.
  useEffect(() => {
    if (step !== 4) return;
    let cancelled = false;
    void api
      .health()
      .then((payload) => {
        if (!cancelled) setHealth(payload);
      })
      .catch(() => {
        // Keep the previous value; the save path also retries once.
      });
    return () => {
      cancelled = true;
    };
  }, [step]);

  useEffect(() => {
    // Petugas + poscheck selalu dari server: nama lokasi tidak pernah
    // diketik manual di client, supaya tidak melenceng dari tabel `poschecks`.
    // Pilihan terakhir operator disimpan di browser dan dipakai bersama Batch.
    void (async () => {
      try {
        const [options, current] = await Promise.all([
          api.options(),
          api.getSettings().catch(() => null),
        ]);
        setPetugas(options.petugas);
        setPoscheck(options.poscheck);
        const defaults = resolveRegistrationDefaults(
          options,
          current,
          readRegistrationPreference(),
        );
        setTenaga(defaults.tenaga);
        setLokasiId(defaults.poscheckId || NONE);
      } catch {
        setPetugas([]);
        setPoscheck([]);
      }
    })();

    void (async () => {
      try {
        setPoli(await api.listPoli());
      } catch {
        setPoli([]);
      } finally {
        setPoliLoading(false);
      }
    })();
  }, []);

  const selectedPoscheck = useMemo(
    () => poscheck.find((item) => item.id === lokasiId),
    [poscheck, lokasiId],
  );

  const selectLokasi = (value: string) => {
    setLokasiId(value);
    if (value !== NONE) rememberRegistrationPreference("poscheckId", value);
  };

  const selectTenaga = (value: string) => {
    setTenaga(value);
    rememberRegistrationPreference("tenaga", value);
  };

  // Isian dianggap berjalan kalau operator sudah mengetik identitas atau
  // sudah masuk step 2/3. Step 4 (nomor terbit) bukan isian yang bisa hilang.
  const dirty = manualHasUnsavedWork(step, identifierValue);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const detectedType = useMemo(() => detectIdentifierType(identifierValue), [identifierValue]);
  const identifierType: IdentifierType =
    identifierChoice === "auto" ? detectedType : identifierChoice;

  const selectedPoli = useMemo(() => poli.find((item) => item.id === poliId), [poli, poliId]);

  // poli berubah -> daftar dokter berubah -> kode dokter reset
  useEffect(() => {
    if (poliId === NONE) {
      setDoctors([]);
      setDoctorCode(NONE);
      return;
    }
    let cancelled = false;
    setDoctorsLoading(true);
    void (async () => {
      try {
        const list = await api.listDoctors(poliId);
        if (cancelled) return;
        setDoctors(list.dokter);
        if (list.dipilih) setDoctorCode(list.dipilih.kode_dokter);
        else if (list.dokter.length === 1) setDoctorCode(list.dokter[0]?.kode_dokter ?? NONE);
        else setDoctorCode(NONE);
      } catch {
        if (!cancelled) {
          setDoctors([]);
          setDoctorCode(NONE);
        }
      } finally {
        if (!cancelled) setDoctorsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [poliId]);

  const reset = useCallback(() => {
    setStep(1);
    setBlankQueue(false);
    setIdentifierValue("");
    setPatient(null);
    setLookupError(null);
    setFallback(false);
    setPoliId(NONE);
    setDoctorCode(NONE);
    setSaveError(null);
    setResult(null);
    setIssuedCode("");
    setPrintStatus("tidak");
    setHadirStatus("tidak");
    setHadirMessage("");
    setHadirCanRetry(false);
    setPrinting(false);
    setSendingHadir(false);
  }, []);

  const startBlankQueue = () => {
    // Tanpa identitas: set flag lalu masuk Step 2. Penulisan terjadi di
    // Step 3 (mode=blank), supaya operator masih bisa membatalkan.
    setFallback(true);
    setBlankQueue(true);
    setPatient(null);
    setLookupError(null);
    setIdentifierValue("");
    setPoliId(NONE);
    setDoctorCode(NONE);
    setSaveError(null);
    setResult(null);
    setIssuedCode("");
    setPrintStatus("tidak");
    setHadirStatus("tidak");
    setHadirMessage("");
    setHadirCanRetry(false);
    setStep(2);
  };

  const continueWithoutId = () => {
    setFallback(true);
    setBlankQueue(true);
    setPatient(null);
    setLookupError(null);
    setPoliId(NONE);
    setDoctorCode(NONE);
    setSaveError(null);
    setResult(null);
    setIssuedCode("");
    setPrintStatus("tidak");
    setHadirStatus("tidak");
    setHadirMessage("");
    setHadirCanRetry(false);
    setStep(2);
  };

  const search = async () => {
    if (lookupInFlight.current) return;
    // Validasi bentuk dulu: lebih baik ditolak di sini daripada server
    // mengembalikan "pasien tidak ditemukan" untuk nomor yang rusak.
    const normalized = normalizeIdentifier(identifierType, identifierValue);
    if (!normalized.ok) {
      toast.error(normalized.message);
      return;
    }

    lookupInFlight.current = true;
    setLooking(true);
    setLookupError(null);
    setPatient(null);
    setFallback(false);
    try {
      const found = await api.lookup({ type: identifierType, value: normalized.value });
      setIdentifierValue(normalized.value);
      setPatient(found);
      // Keputusan registration vs blank datang dari server (docs/conventions.md 2.9),
      // bukan dari ada/tidaknya `patient`.
      setFallback(actionForLookup(found) === "blank");
      setStep(2);
    } catch (error) {
      if (error instanceof ClientError) setLookupError(error);
      else toast.error(error instanceof Error ? error.message : "Pencarian gagal");
    } finally {
      lookupInFlight.current = false;
      setLooking(false);
    }
  };

  const handleIdentifierKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter" || event.repeat || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (blankQueue || looking || lookupInFlight.current || identifierValue.trim() === "") return;
    void search();
  };

  const runPrint = async (queue: APMQueueResult, force = false) => {
    if (queue.antrian.kode === "") return;
    setPrinting(true);
    try {
      const sent = await api.print({
        kode: queue.antrian.kode,
        poli: queue.poli.nama,
        // The print server renders the card from this data.
        queue,
        ...(force ? { force: true } : {}),
      });
      if (sent.skipped) {
        setPrintStatus("terlewat");
        return;
      }
      if (!sent.ok) {
        setPrintStatus("gagal_kirim");
        toast.error("Gagal mengirim perintah cetak");
        return;
      }
      setPrintStatus("terkirim");
      toast.success(`Perintah cetak terkirim untuk ${queue.antrian.kode}`);
    } catch (error) {
      setPrintStatus("gagal_kirim");
      toast.error(errorMessage(error, "Gagal mengirim perintah cetak"));
    } finally {
      setPrinting(false);
    }
  };

  const save = async () => {
    if (poliId === NONE) return;
    setSaving(true);
    setSaveError(null);
    try {
      const mode = fallback ? "blank" : "registration";
      const body: APMQueueBody = {
        mode,
        poli_id: poliId,
        ...(doctorCode !== NONE ? { kode_dokter: doctorCode } : {}),
        ...(selectedPoscheck ? { poscheck_id: selectedPoscheck.id } : {}),
      };

      if (mode === "registration") {
        if (!tenaga) {
          setSaveError(null);
          toast.error("Tenaga pendaftaran wajib diisi untuk pendaftaran.");
          return;
        }
        const normalized = normalizeIdentifier(identifierType, identifierValue);
        if (!normalized.ok) {
          toast.error(normalized.message);
          return;
        }
        body[identifierKey(identifierType)] = normalized.value;
        // Always verify BPJS on registration so the provider name is populated.
        body.pcare = true;
        body.petugas_id = tenaga;
      }

      const queue = await api.queue(body);
      setResult(queue);
      setIssuedCode(queue.antrian.kode);
      setPrintStatus("tidak");
      setHadirStatus("tidak");
      setHadirMessage("");
      setHadirCanRetry(false);
      toast.success("Pendaftaran berhasil");
      setStep(4);

      // Both loket actions are manual from Step 4; `Simpan` only registers.
    } catch (error) {
      if (error instanceof ClientError) setSaveError(error);
      else toast.error(error instanceof Error ? error.message : "Pendaftaran gagal");
    } finally {
      setSaving(false);
    }
  };

  const sendHadir = async () => {
    if (!result || hadirStatus === "terkirim" || sendingHadir) return;
    if (hadirStatus === "warning" && !hadirCanRetry) return;
    setSendingHadir(true);
    try {
      const visitId = result.visit_id;
      const sent = await api.hadir({
        kode: result.antrian.kode,
        ...(visitId !== undefined && Number.isInteger(visitId) && visitId > 0
          ? { visit_id: visitId }
          : {}),
      });

      // HTTP 200 means the local attendance was saved; PCare detail only
      // decides success vs warning.
      const view = describeHadirResult(sent);
      if (sent.warnings.length > 0) {
        console.warn("[hadir] server warnings", sent.warnings);
      }
      setHadirMessage(view.message);
      setHadirCanRetry(view.canRetry);
      if (view.level === "success") {
        setHadirStatus("terkirim");
        toast.success(view.message);
      } else {
        setHadirStatus("warning");
        toast.warning(view.message);
      }
    } catch (error) {
      setHadirStatus("gagal_kirim");
      setHadirCanRetry(true);
      const message = hadirErrorMessage(error);
      setHadirMessage(message);
      toast.error(message);
    } finally {
      setSendingHadir(false);
    }
  };

  const canContinueToConfirm =
    poliId !== NONE &&
    (doctors.length <= 1 || doctorCode !== NONE) &&
    !(fallback === false && !tenaga);

  const printStatusText = {
    tidak: "Cetak belum dikirim",
    terkirim: "Perintah cetak terkirim",
    gagal_kirim: "Gagal mengirim perintah cetak",
    terlewat: "Perintah cetak terlewat",
  }[printStatus];

  const hadirStatusText =
    hadirMessage !== ""
      ? hadirMessage
      : {
          tidak: "Kehadiran belum dikirim",
          terkirim: "Perintah kehadiran terkirim",
          gagal_kirim: "Gagal mengirim perintah kehadiran",
          warning: "Perintah kehadiran terkirim",
        }[hadirStatus];

  // Full success (or a non-retryable warning) locks the button; a retryable
  // PCare warning keeps it available so the operator can repair the sync.
  const hadirAlreadySent =
    hadirStatus === "terkirim" || (hadirStatus === "warning" && !hadirCanRetry);
  const hadirDisabledReason = hadirAlreadySent ? "Kehadiran sudah dikirim. Jangan klik ulang." : "";

  const printDisabledReason = !health
    ? "Memeriksa status server cetak..."
    : !health.printBackendReady
      ? "Server cetak tidak siap. Tombol Cetak dinonaktifkan."
      : !health.printEnabled
        ? "Percetakan belum dikonfigurasi."
        : "";

  return (
    <div className="space-y-6">
      <StepIndicator
        steps={[
          { step: 1, label: "Identitas", active: step === 1 },
          { step: 2, label: "Poli & Dokter", active: step === 2 },
          { step: 3, label: "Konfirmasi", active: step === 3 },
        ]}
      />

      {step === 1 ? (
        <Card>
          <CardHeader>
            <CardTitle>Identitas pasien</CardTitle>
            <CardDescription>
              Masukkan salah satu identitas: NIK, nomor BPJS, atau nomor rekam medis. Mode Auto
              menebak jenisnya dari panjang nomor.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <label className="flex items-start gap-2 text-sm">
              <Checkbox
                checked={blankQueue}
                onCheckedChange={(checked) => {
                  const on = checked === true;
                  setBlankQueue(on);
                  if (on) setFallback(true);
                }}
              />
              <span>
                <span className="font-medium">Pasien tanpa identitas (baru)</span>
                <span className="block text-xs text-muted-foreground">
                  Melewati pencarian identitas. Poli & dokter dipilih di langkah berikutnya; lokasi
                  & tenaga ikut isian di atas.
                </span>
              </span>
            </label>

            {!blankQueue ? (
              <>
                <fieldset className="space-y-2">
                  <legend className="mb-2 text-sm font-medium">Jenis identitas</legend>
                  <RadioGroup
                    value={identifierChoice}
                    onValueChange={(value) => setIdentifierChoice(value as IdentifierChoice)}
                    className="flex flex-wrap gap-4"
                  >
                    {(Object.keys(IDENTIFIER_CHOICE_LABEL) as IdentifierChoice[]).map((choice) => (
                      <label key={choice} className="flex items-center gap-2 text-sm">
                        <RadioGroupItem value={choice} id={`id-${choice}`} />
                        <span>{IDENTIFIER_CHOICE_LABEL[choice]}</span>
                      </label>
                    ))}
                  </RadioGroup>
                </fieldset>

                <div className="space-y-1.5">
                  <Label htmlFor="identifier">{IDENTIFIER_LABEL[identifierType]}</Label>
                  <Input
                    id="identifier"
                    value={identifierValue}
                    onChange={(event) => setIdentifierValue(event.target.value)}
                    onKeyDown={handleIdentifierKeyDown}
                    placeholder="Masukkan nomor"
                    autoComplete="off"
                    enterKeyHint="search"
                  />
                  {identifierChoice === "auto" ? (
                    <p className="text-xs text-muted-foreground">
                      {identifierValue.trim() === ""
                        ? "NIK 16 digit, No. BPJS 13 digit, sisanya No. RM."
                        : `Terdeteksi: ${IDENTIFIER_LABEL[detectedType]}`}
                    </p>
                  ) : null}
                </div>
              </>
            ) : null}

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="lokasi">Lokasi pemeriksaan</Label>
                <Select value={lokasiId} onValueChange={selectLokasi}>
                  <SelectTrigger id="lokasi" className="w-full">
                    <SelectValue placeholder="Pilih lokasi" />
                  </SelectTrigger>
                  <SelectContent>
                    {poscheck.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.nama}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {poscheck.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    Daftar lokasi belum termuat dari server.
                  </p>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="tenaga">
                  Tenaga / petugas
                  {!fallback ? <span className="text-destructive"> *</span> : null}
                </Label>
                <Select value={tenaga} onValueChange={selectTenaga}>
                  <SelectTrigger id="tenaga" className="w-full">
                    <SelectValue placeholder="Pilih petugas" />
                  </SelectTrigger>
                  <SelectContent>
                    {petugas.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.nama}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {lookupError ? (
              <Alert variant="destructive">
                <AlertTitle>Pencarian gagal</AlertTitle>
                <AlertDescription>
                  {lookupError.code}: {lookupError.message}
                </AlertDescription>
              </Alert>
            ) : null}

            <div className="flex flex-wrap gap-2">
              {blankQueue ? (
                <Button onClick={continueWithoutId}>Lanjut ke Poli &amp; Dokter</Button>
              ) : (
                <>
                  <Button onClick={search} disabled={looking || identifierValue.trim() === ""}>
                    {looking ? "Mencari..." : "Cari"}
                  </Button>
                  <Button variant="outline" onClick={startBlankQueue} disabled={looking}>
                    Antrian baru (tanpa identitas)
                  </Button>
                </>
              )}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {step === 2 ? (
        <Card>
          <CardHeader>
            <CardTitle>Poli &amp; dokter</CardTitle>
            <CardDescription>
              {fallback
                ? "Pendaftaran sebagai pasien baru - tidak ada data pasien."
                : "Periksa data pasien lalu pilih poli dan dokter."}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {fallback ? (
              <Alert>
                <AlertTitle>Nomor antrian pasien baru</AlertTitle>
                <AlertDescription>
                  {lookupReasonLabel(patient?.reason) ??
                    "Pasien akan mendapat nomor antrian tanpa data kunjungan."}{" "}
                  Identitas pasien dicatat di loket pendaftaran.
                </AlertDescription>
              </Alert>
            ) : null}

            {patient?.patient ? (
              <div className="rounded-md border p-4 text-sm">
                <p className="text-base font-semibold">{patient.patient.nama || "-"}</p>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <div>
                    <span className="text-muted-foreground">No. RM</span>
                    <p className="font-medium">{patient.patient.no_rm || "-"}</p>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Tanggal lahir</span>
                    <p className="font-medium">
                      {formatTanggalLahirUsia(patient.patient.tanggal_lahir)}
                    </p>
                  </div>
                  <div className="sm:col-span-2">
                    <span className="text-muted-foreground">Alamat</span>
                    <p className="font-medium">
                      {[patient.patient.alamat, patient.patient.desa].filter(Boolean).join(", ") ||
                        "-"}
                    </p>
                  </div>
                  <div className="sm:col-span-2">
                    <span className="text-muted-foreground">BPJS</span>
                    <p className="font-medium">
                      {patient.bpjs?.is_bpjs
                        ? `${patient.bpjs.no_kartu ?? "-"} (${patient.bpjs.status ?? "aktif"})`
                        : "Bukan peserta BPJS"}
                    </p>
                  </div>
                </div>
                {patient.bpjs?.pesan ? (
                  <p className="mt-2 text-xs text-muted-foreground">{patient.bpjs.pesan}</p>
                ) : null}
              </div>
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor="poli">Poli</Label>
              {poliLoading ? (
                <Skeleton className="h-9 w-full" />
              ) : poli.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Tidak ada poli aktif. Periksa koneksi ke server.
                </p>
              ) : (
                <Select value={poliId} onValueChange={setPoliId}>
                  <SelectTrigger id="poli" className="w-full">
                    <SelectValue placeholder="Pilih poli" />
                  </SelectTrigger>
                  <SelectContent>
                    {poli.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.nama}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="dokter">Dokter</Label>
              {poliId === NONE ? (
                <p className="text-sm text-muted-foreground">Pilih poli terlebih dahulu.</p>
              ) : doctorsLoading ? (
                <Skeleton className="h-9 w-full" />
              ) : doctors.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Tidak ada dokter terjadwal di poli ini hari ini.
                </p>
              ) : (
                <Select
                  value={doctorCode}
                  onValueChange={setDoctorCode}
                  disabled={doctors.length === 1}
                >
                  <SelectTrigger id="dokter" className="w-full">
                    <SelectValue placeholder="Pilih dokter" />
                  </SelectTrigger>
                  <SelectContent>
                    {doctors.map((doctor) => (
                      <SelectItem key={doctor.kode_dokter} value={doctor.kode_dokter}>
                        {doctor.nama_dokter} ({doctor.jam_praktek})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>

            {!fallback && !tenaga ? (
              <p className="text-xs text-destructive">
                Tenaga pendaftaran belum dipilih. Kembali ke langkah Identitas untuk mengisinya.
              </p>
            ) : null}

            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setStep(1)}>
                Kembali
              </Button>
              <Button disabled={!canContinueToConfirm} onClick={() => setStep(3)}>
                Lanjut
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {step === 3 ? (
        <Card>
          <CardHeader>
            <CardTitle>Konfirmasi</CardTitle>
            <CardDescription>Periksa data sebelum menyimpan.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="rounded-md border p-4 text-sm">
              <dl className="grid gap-2 sm:grid-cols-2">
                <div>
                  <dt className="text-muted-foreground">Pasien</dt>
                  <dd className="font-medium">
                    {fallback ? "Pasien baru (tanpa data)" : (patient?.patient?.nama ?? "-")}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Identitas</dt>
                  <dd className="font-medium">
                    {fallback
                      ? "Tanpa identitas (dicatat di loket)"
                      : `${IDENTIFIER_LABEL[identifierType]}: ${identifierValue}`}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Poli</dt>
                  <dd className="font-medium">{selectedPoli?.nama ?? "-"}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Dokter</dt>
                  <dd className="font-medium">
                    {doctors.find((d) => d.kode_dokter === doctorCode)?.nama_dokter ?? "-"}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Lokasi</dt>
                  <dd className="font-medium">{selectedPoscheck?.nama ?? "-"}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Tenaga</dt>
                  <dd className="font-medium">
                    {fallback
                      ? "-"
                      : (petugas.find((p) => p.id === tenaga)?.nama ?? (tenaga || "-"))}
                  </dd>
                </div>
              </dl>
            </div>

            {saveError ? (
              <Alert variant="destructive">
                <AlertTitle>Pendaftaran gagal</AlertTitle>
                <AlertDescription>
                  {saveError.code}: {saveError.message}
                </AlertDescription>
              </Alert>
            ) : null}

            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setStep(2)}>
                Kembali
              </Button>
              <Button onClick={save} disabled={saving}>
                {saving ? "Menyimpan..." : "Simpan"}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {step === 4 ? (
        <Card>
          <CardHeader>
            <CardTitle>Nomor antrian terbit</CardTitle>
            <CardDescription>{issuedCode}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="rounded-md border p-4 text-sm">
              <dl className="grid gap-2 sm:grid-cols-2">
                <div>
                  <dt className="text-muted-foreground">Kode</dt>
                  <dd className="text-2xl font-semibold">{issuedCode}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Poli</dt>
                  <dd className="font-medium">{result?.poli.nama ?? "-"}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Dokter</dt>
                  <dd className="font-medium">{result?.dokter.nama_dokter ?? "-"}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Sisa kuota</dt>
                  <dd className="font-medium">{result?.antrian.sisa_kuota ?? "-"}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Lokasi</dt>
                  <dd className="font-medium">{result?.lokasi ?? "-"}</dd>
                </div>
              </dl>
            </div>

            <div className="space-y-1 text-sm">
              {health?.printEnabled ? (
                <p
                  className={
                    printStatus === "gagal_kirim" ? "text-destructive" : "text-muted-foreground"
                  }
                >
                  {printStatusText}
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">{printDisabledReason}</p>
              )}
              {health?.hadirEnabled ? (
                <p
                  className={
                    hadirStatus === "gagal_kirim"
                      ? "text-destructive"
                      : hadirStatus === "warning"
                        ? "text-amber-600 dark:text-amber-400"
                        : "text-muted-foreground"
                  }
                >
                  {hadirStatusText}
                </p>
              ) : null}
              {health?.hadirEnabled && hadirDisabledReason ? (
                <p className="text-xs text-muted-foreground">{hadirDisabledReason}</p>
              ) : null}
            </div>

            <Separator />

            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  if (result) void runPrint(result, printStatus === "terkirim");
                }}
                disabled={!health?.printEnabled || printing || !result}
                title={printDisabledReason || undefined}
              >
                {printing
                  ? "Mengirim..."
                  : printStatus === "terkirim"
                    ? "Cetak Ulang"
                    : "Cetak Antrian"}
              </Button>
              {health?.hadirEnabled ? (
                <Button
                  variant="outline"
                  onClick={() => void sendHadir()}
                  disabled={sendingHadir || hadirAlreadySent}
                  title={hadirDisabledReason || undefined}
                >
                  {sendingHadir ? "Mengirim..." : "Hadir & Sinkronisasi"}
                </Button>
              ) : null}
              <Button onClick={reset}>Daftar lagi</Button>
            </div>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}

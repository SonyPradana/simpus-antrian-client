import { Loader2, Printer, RefreshCw, Search, UserCheck } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { hadirErrorText, isPatientLogHadirLocked } from "@/shared/hadir";
import type {
  PatientLogEntry,
  PatientLogHadirStatus,
  PatientLogPrintStatus,
} from "@/shared/schema";
import { api, ClientError, type HealthPayload } from "@/web/lib/api";

const PRINT_STATUS: Record<PatientLogPrintStatus, { label: string; className: string }> = {
  belum: {
    label: "Belum dicetak",
    className: "border-border bg-muted text-muted-foreground",
  },
  terkirim: {
    label: "Terkirim",
    className: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  },
  terlewat: {
    label: "Terlewat",
    className: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  },
  gagal: {
    label: "Gagal dikirim",
    className: "border-destructive/40 bg-destructive/10 text-destructive",
  },
};

const HADIR_STATUS: Record<PatientLogHadirStatus, { label: string; className: string }> = {
  belum: {
    label: "Belum hadir",
    className: "border-border bg-muted text-muted-foreground",
  },
  terkirim: {
    label: "Sudah hadir",
    className: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  },
  peringatan: {
    label: "Hadir, perlu sync",
    className: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  },
  gagal: {
    label: "Gagal kirim",
    className: "border-destructive/40 bg-destructive/10 text-destructive",
  },
};

/** Label tombol Hadir: belum pernah dikirim vs perlu diulang. */
function hadirActionLabel(entry: PatientLogEntry): string {
  if (isPatientLogHadirLocked(entry)) return "Sudah Hadir";
  if (entry.hadirStatus === "gagal") return "Coba Hadir";
  if (entry.hadirStatus === "peringatan") return "Sinkron Ulang";
  return "Hadir";
}

type StatusFilter = "all" | PatientLogPrintStatus;

const STATUS_FILTER_LABEL: Record<StatusFilter, string> = {
  all: "Semua status",
  belum: "Belum dicetak",
  terkirim: "Terkirim",
  gagal: "Gagal dikirim",
  terlewat: "Terlewat",
};

function errorMessage(error: unknown): string {
  if (error instanceof ClientError) return error.message;
  if (error instanceof Error) return error.message;
  return "Terjadi kesalahan";
}

function formatClock(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/** `dateKey` berbentuk YYYY-MM-DD menurut kalender lokal BFF. */
function formatDateKey(dateKey: string): string {
  const [year, month, day] = dateKey.split("-").map(Number);
  if (!year || !month || !day) return dateKey;
  return new Date(year, month - 1, day).toLocaleDateString("id-ID", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function patientLabel(entry: PatientLogEntry): string {
  if (entry.patientName !== "") return entry.patientName;
  return entry.mode === "blank" ? "Pasien baru (tanpa identitas)" : "Tanpa nama";
}

export function Log() {
  const [entries, setEntries] = useState<PatientLogEntry[]>([]);
  const [dateKey, setDateKey] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [health, setHealth] = useState<HealthPayload | null>(null);
  const [healthError, setHealthError] = useState(false);

  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [printingId, setPrintingId] = useState<string | null>(null);
  const [hadirBusyId, setHadirBusyId] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const requestRef = useRef(0);

  const load = useCallback(async (initial = false) => {
    const requestId = ++requestRef.current;
    if (initial) setLoading(true);
    else setRefreshing(true);
    try {
      const [log, healthResult] = await Promise.all([
        api.patientLog(),
        api
          .health()
          .then((payload) => ({ ok: true as const, payload }))
          .catch(() => ({ ok: false as const })),
      ]);
      if (!mountedRef.current || requestId !== requestRef.current) return;
      setEntries(log.entries);
      setDateKey(log.date);
      setLoadError("");
      if (healthResult.ok) {
        setHealth(healthResult.payload);
        setHealthError(false);
      } else {
        setHealth(null);
        setHealthError(true);
      }
    } catch (error) {
      if (!mountedRef.current || requestId !== requestRef.current) return;
      setLoadError(errorMessage(error));
    } finally {
      if (mountedRef.current && requestId === requestRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void load(true);
    return () => {
      mountedRef.current = false;
    };
  }, [load]);

  const needsPrint = useMemo(
    () => entries.filter((entry) => entry.printStatus !== "terkirim").length,
    [entries],
  );

  const needsHadir = useMemo(
    () => entries.filter((entry) => !isPatientLogHadirLocked(entry)).length,
    [entries],
  );

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return entries.filter((entry) => {
      if (statusFilter !== "all" && entry.printStatus !== statusFilter) return false;
      if (needle === "") return true;
      return [
        entry.patientName,
        entry.noRm,
        entry.queueCode,
        entry.poli,
        entry.doctor,
        entry.lokasi,
        entry.mode === "blank" ? "pasien baru" : "",
      ].some((value) => value.toLowerCase().includes(needle));
    });
  }, [entries, query, statusFilter]);

  const canPrint = health?.printEnabled === true;
  const printDisabledReason = health
    ? health.printEnabled
      ? ""
      : health.mock
        ? "Mode mock: perintah cetak tidak dikirim ke terminal."
        : "Server cetak belum siap atau belum dikonfigurasi."
    : healthError
      ? "Status server cetak tidak dapat dimuat. Muat ulang halaman untuk mencoba lagi."
      : "Memeriksa status server cetak...";

  const canHadir = health?.hadirEnabled === true;
  const hadirDisabledReason = health
    ? health.hadirEnabled
      ? ""
      : health.mock
        ? "Mode mock: perintah hadir tidak dikirim ke server APM."
        : "Aksi hadir dinonaktifkan atau APM_API_KEY belum diset."
    : healthError
      ? "Status aksi hadir tidak dapat dimuat. Muat ulang halaman untuk mencoba lagi."
      : "Memeriksa status aksi hadir...";

  const reprint = async (entry: PatientLogEntry) => {
    if (printingId !== null || hadirBusyId === entry.id) return;
    setPrintingId(entry.id);
    try {
      const updated = await api.reprintPatientLog(entry.id);
      if (!mountedRef.current) return;
      setEntries((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      if (updated.printStatus === "terkirim") {
        toast.success(`Perintah cetak ulang terkirim untuk ${entry.queueCode}`);
      } else {
        toast.warning(`Perintah cetak ulang belum terkirim untuk ${entry.queueCode}`);
      }
    } catch (error) {
      if (!mountedRef.current) return;
      toast.error(errorMessage(error));
      // Server sudah menandai percobaan yang gagal; muat ulang agar status akurat.
      void load();
    } finally {
      if (mountedRef.current) setPrintingId(null);
    }
  };

  const sendHadir = async (entry: PatientLogEntry) => {
    if (hadirBusyId !== null || printingId === entry.id || isPatientLogHadirLocked(entry)) return;
    setHadirBusyId(entry.id);
    try {
      const updated = await api.hadirPatientLog(entry.id);
      if (!mountedRef.current) return;
      setEntries((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      if (updated.hadirStatus === "terkirim") {
        toast.success(updated.hadirMessage || `Kehadiran ${entry.queueCode} tersimpan`);
      } else if (updated.hadirStatus === "peringatan") {
        toast.warning(updated.hadirMessage || `Kehadiran ${entry.queueCode} perlu sinkron ulang`);
      } else {
        toast.warning(`Kehadiran ${entry.queueCode} belum tersimpan`);
      }
    } catch (error) {
      if (!mountedRef.current) return;
      toast.error(
        error instanceof ClientError
          ? hadirErrorText(error.code, error.message)
          : errorMessage(error),
      );
      // Server menandai kegagalan di log; muat ulang agar statusnya sesuai.
      void load();
    } finally {
      if (mountedRef.current) setHadirBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1.5">
              <CardTitle>Log pasien hari ini</CardTitle>
              <CardDescription>
                Pasien yang berhasil memperoleh nomor antrian lewat aplikasi ini
                {dateKey ? ` pada ${formatDateKey(dateKey)}` : ""}. Gunakan Hadir untuk pasien yang
                kehadirannya belum dikirim, lalu Cetak Ulang untuk kartu yang belum tercetak,
                terlewat, atau gagal. Data disimpan sementara di memori server dan hilang saat
                aplikasi dimulai ulang atau berganti hari.
              </CardDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void load()}
              disabled={loading || refreshing}
            >
              <RefreshCw className={refreshing ? "size-3.5 animate-spin" : "size-3.5"} />
              {refreshing ? "Memuat..." : "Muat ulang"}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {loadError ? (
            <Alert variant="destructive">
              <AlertTitle>Gagal memuat log</AlertTitle>
              <AlertDescription>{loadError}</AlertDescription>
            </Alert>
          ) : null}

          {!loading && (!canPrint || !canHadir) ? (
            <Alert>
              <AlertTitle>Aksi loket belum tersedia</AlertTitle>
              <AlertDescription>
                <ul className="list-disc space-y-1 pl-4">
                  {!canPrint ? <li>Cetak ulang: {printDisabledReason}</li> : null}
                  {!canHadir ? <li>Hadir: {hadirDisabledReason}</li> : null}
                </ul>
              </AlertDescription>
            </Alert>
          ) : null}

          {loading ? (
            <div className="space-y-2" role="status" aria-label="Memuat log pasien">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ) : loadError && entries.length === 0 ? null : (
            <>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <div className="flex-1 space-y-1.5">
                  <Label htmlFor="logSearch">Cari pasien</Label>
                  <div className="relative">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      id="logSearch"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      placeholder="Nama, No. RM, kode antrian, poli, dokter, atau lokasi"
                      className="pl-8"
                      autoComplete="off"
                    />
                  </div>
                </div>
                <div className="w-full space-y-1.5 sm:w-48">
                  <Label htmlFor="logStatus">Status cetak</Label>
                  <Select
                    value={statusFilter}
                    onValueChange={(value) => setStatusFilter(value as StatusFilter)}
                  >
                    <SelectTrigger id="logStatus" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(STATUS_FILTER_LABEL) as StatusFilter[]).map((value) => (
                        <SelectItem key={value} value={value}>
                          {STATUS_FILTER_LABEL[value]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <p className="text-xs text-muted-foreground">
                {entries.length} pasien tercatat hari ini · {needsPrint} cetak belum terkirim ·{" "}
                {needsHadir} hadir perlu tindakan
                {filtered.length !== entries.length ? ` · ${filtered.length} ditampilkan` : ""}
              </p>

              {entries.length === 0 ? (
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>Belum ada pasien hari ini</EmptyTitle>
                    <EmptyDescription>
                      Pasien yang berhasil didaftarkan lewat menu Manual atau Batch akan muncul di
                      sini dan bisa dicetak ulang.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : filtered.length === 0 ? (
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>Tidak ada log yang cocok</EmptyTitle>
                    <EmptyDescription>
                      Ubah kata kunci pencarian atau filter status untuk melihat entri lain.
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Waktu</TableHead>
                      <TableHead>Pasien</TableHead>
                      <TableHead>No. Antrian</TableHead>
                      <TableHead>Poli</TableHead>
                      <TableHead>Dokter</TableHead>
                      <TableHead>Lokasi</TableHead>
                      <TableHead>Sumber</TableHead>
                      <TableHead>Status cetak</TableHead>
                      <TableHead>Kehadiran</TableHead>
                      <TableHead className="text-right">Aksi</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filtered.map((entry) => {
                      const status = PRINT_STATUS[entry.printStatus];
                      const hadir = HADIR_STATUS[entry.hadirStatus];
                      const isPrinting = printingId === entry.id;
                      const isHadirBusy = hadirBusyId === entry.id;
                      const hadirLocked = isPatientLogHadirLocked(entry);
                      return (
                        <TableRow key={entry.id}>
                          <TableCell className="font-mono text-xs">
                            {formatClock(entry.createdAt)}
                          </TableCell>
                          <TableCell>
                            <div className="font-medium">{patientLabel(entry)}</div>
                            <div className="text-xs text-muted-foreground">
                              {entry.noRm
                                ? `No. RM ${entry.noRm}`
                                : entry.mode === "blank"
                                  ? "Tanpa data pasien"
                                  : "No. RM -"}
                              {entry.sudahTerdaftar ? " · Sudah terdaftar" : ""}
                            </div>
                          </TableCell>
                          <TableCell className="font-mono text-sm font-semibold">
                            {entry.queueCode}
                          </TableCell>
                          <TableCell className="text-xs">{entry.poli || "-"}</TableCell>
                          <TableCell className="text-xs">{entry.doctor || "-"}</TableCell>
                          <TableCell className="text-xs">{entry.lokasi || "-"}</TableCell>
                          <TableCell>
                            <Badge variant="outline">
                              {entry.source === "manual" ? "Manual" : "Batch"}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-col items-start gap-1">
                              <Badge variant="outline" className={status.className}>
                                {status.label}
                              </Badge>
                              {entry.reprintCount > 0 ? (
                                <span className="text-xs text-muted-foreground">
                                  Dicetak ulang {entry.reprintCount}×
                                </span>
                              ) : null}
                              {entry.printError ? (
                                <span
                                  className="max-w-48 truncate text-xs text-destructive"
                                  title={entry.printError}
                                >
                                  {entry.printError}
                                </span>
                              ) : null}
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-col items-start gap-1">
                              <Badge variant="outline" className={hadir.className}>
                                {hadir.label}
                              </Badge>
                              {entry.lastHadirAt ? (
                                <span className="text-xs text-muted-foreground">
                                  Dikirim {formatClock(entry.lastHadirAt)}
                                </span>
                              ) : null}
                              {entry.hadirStatus !== "terkirim" && entry.hadirMessage ? (
                                <span
                                  className="max-w-48 truncate text-xs text-muted-foreground"
                                  title={entry.hadirMessage}
                                >
                                  {entry.hadirMessage}
                                </span>
                              ) : null}
                            </div>
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="flex flex-wrap items-center justify-end gap-2">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => void sendHadir(entry)}
                                disabled={
                                  !canHadir || hadirLocked || isPrinting || hadirBusyId !== null
                                }
                                title={
                                  hadirLocked
                                    ? "Kehadiran sudah dikirim. Jangan klik ulang."
                                    : canHadir
                                      ? "Kirim kehadiran pasien ke server APM"
                                      : hadirDisabledReason
                                }
                              >
                                {isHadirBusy ? (
                                  <Loader2 className="size-3.5 animate-spin" />
                                ) : (
                                  <UserCheck className="size-3.5" />
                                )}
                                {isHadirBusy ? "Mengirim..." : hadirActionLabel(entry)}
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => void reprint(entry)}
                                disabled={!canPrint || isHadirBusy || printingId !== null}
                                title={
                                  canPrint
                                    ? "Kirim ulang kartu antrian dari data yang tersimpan di server"
                                    : printDisabledReason
                                }
                              >
                                {isPrinting ? (
                                  <Loader2 className="size-3.5 animate-spin" />
                                ) : (
                                  <Printer className="size-3.5" />
                                )}
                                {isPrinting ? "Mengirim..." : "Cetak Ulang"}
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

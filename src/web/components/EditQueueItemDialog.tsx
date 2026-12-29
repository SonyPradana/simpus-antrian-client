import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { partitionDuplicates } from "@/shared/dedupe";
import { normalizeIdentifier } from "@/shared/identifier";
import type { Doctor, Poli, RegistrationOption } from "@/shared/schema";
import type { IdentifierType, QueueItem } from "@/shared/types";
import { api } from "@/web/lib/api";
import { IDENTIFIER_LABEL } from "@/web/lib/format";

const NONE = "__none__";

interface EditQueueItemDialogProps {
  item: QueueItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  poli: Poli[];
  poscheck: RegistrationOption[];
  petugas: RegistrationOption[];
  printEnabled: boolean;
  /** Semua baris saat ini, dipakai untuk cek duplikat. */
  items: QueueItem[];
  onSaved: (item: QueueItem) => void;
}

interface FormState {
  identifierType: IdentifierType;
  identifierValue: string;
  poliId: string;
  doctorCode: string;
  poscheckId: string;
  tenaga: string;
  fallback: boolean;
  cetak: boolean;
}

function initialForm(item: QueueItem): FormState {
  return {
    identifierType: item.patient.type,
    identifierValue: item.patient.value,
    poliId: item.poliId || NONE,
    doctorCode: item.doctorCode || NONE,
    poscheckId: item.poscheckId || NONE,
    tenaga: item.tenaga || NONE,
    fallback: item.fallback,
    cetak: item.cetak,
  };
}

export function EditQueueItemDialog({
  item,
  open,
  onOpenChange,
  poli,
  poscheck,
  petugas,
  printEnabled,
  items,
  onSaved,
}: EditQueueItemDialogProps) {
  const [form, setForm] = useState<FormState | null>(null);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [doctorsLoading, setDoctorsLoading] = useState(false);
  const [doctorsError, setDoctorsError] = useState(false);
  const [saving, setSaving] = useState(false);

  // Form diisi ulang setiap dialog dibuka untuk baris yang berbeda. Edit hanya
  // menyentuh data baris; pengiriman tetap lewat tombol Kirim di halaman.
  useEffect(() => {
    if (!open || !item) {
      setForm(null);
      setDoctors([]);
      setDoctorsError(false);
      setSaving(false);
      return;
    }
    setForm(initialForm(item));
    setDoctors([]);
    setDoctorsError(false);
    setSaving(false);
  }, [open, item]);

  // Daftar dokter mengikuti poli. Dokter lama dipertahankan kalau masih ada di
  // poli yang sama; kalau poli berganti, pilihan dokter direset.
  useEffect(() => {
    const poliId = form?.poliId;
    if (!open || !poliId || poliId === NONE) {
      setDoctors([]);
      setDoctorsLoading(false);
      setDoctorsError(false);
      return;
    }

    let cancelled = false;
    setDoctorsLoading(true);
    setDoctorsError(false);
    void (async () => {
      try {
        const list = await api.listDoctors(poliId);
        if (cancelled) return;
        setDoctors(list.dokter);
        setForm((prev) => {
          if (!prev || prev.poliId !== poliId) return prev;
          if (
            prev.doctorCode !== NONE &&
            list.dokter.some((doctor) => doctor.kode_dokter === prev.doctorCode)
          ) {
            return prev;
          }
          const auto =
            list.dipilih?.kode_dokter ??
            (list.dokter.length === 1 ? list.dokter[0]?.kode_dokter : undefined);
          if (auto) return { ...prev, doctorCode: auto };
          if (prev.doctorCode !== NONE) return { ...prev, doctorCode: NONE };
          return prev;
        });
      } catch {
        if (!cancelled) {
          setDoctors([]);
          setDoctorsError(true);
        }
      } finally {
        if (!cancelled) setDoctorsLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, form?.poliId]);

  const save = async () => {
    if (!item || !form) return;
    if (form.poliId === NONE) {
      toast.error("Pilih poli dulu");
      return;
    }
    if (doctors.length > 1 && form.doctorCode === NONE) {
      toast.error("Pilih dokter dulu");
      return;
    }

    const normalized = normalizeIdentifier(form.identifierType, form.identifierValue);
    if (!normalized.ok) {
      toast.error(normalized.message);
      return;
    }

    const doctorCode = form.doctorCode === NONE ? "" : form.doctorCode;
    const duplicate = partitionDuplicates(
      [
        {
          identifierType: form.identifierType,
          identifierValue: normalized.value,
          poliId: form.poliId,
          doctorCode,
        },
      ],
      items
        .filter((row) => row.id !== item.id)
        .map((row) => ({
          identifierType: row.patient.type,
          identifierValue: row.patient.value,
          poliId: row.poliId,
          doctorCode: row.doctorCode,
        })),
    );
    if (duplicate.rejected.length > 0) {
      toast.error("Kombinasi identitas, poli, dan dokter sudah ada di antrean");
      return;
    }

    setSaving(true);
    try {
      const selectedPoscheck = poscheck.find((option) => option.id === form.poscheckId);
      const updated = await api.updateItem(item.jobId, item.id, {
        identifierType: form.identifierType,
        identifierValue: normalized.value,
        poliId: form.poliId,
        doctorCode,
        poscheckId: form.poscheckId === NONE ? "" : form.poscheckId,
        lokasi: selectedPoscheck?.nama ?? (form.poscheckId === item.poscheckId ? item.lokasi : ""),
        tenaga: form.tenaga === NONE ? "" : form.tenaga,
        fallback: form.fallback,
        cetak: form.cetak,
      });
      onSaved(updated);
      onOpenChange(false);
      toast.success(
        item.status === "gagal"
          ? "Data diperbarui. Baris kembali menunggu dan siap dikirim."
          : "Data antrean diperbarui",
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Gagal menyimpan perubahan");
    } finally {
      setSaving(false);
    }
  };

  const isFailed = item?.status === "gagal";
  const currentPoli = form ? poli.find((option) => option.id === form.poliId) : undefined;
  const currentPoscheck = form
    ? poscheck.find((option) => option.id === form.poscheckId)
    : undefined;
  const currentPetugas = form ? petugas.find((option) => option.id === form.tenaga) : undefined;
  const currentDoctor = form
    ? doctors.find((doctor) => doctor.kode_dokter === form.doctorCode)
    : undefined;

  return (
    <Dialog open={open && item !== null} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{isFailed ? "Edit data baris gagal" : "Edit data antrean"}</DialogTitle>
          <DialogDescription>
            {isFailed
              ? "Perbaiki data lalu simpan. Baris kembali ke status Menunggu dan akan dikirim saat tombol Kirim ditekan. Form ini tidak mengirim antrean."
              : "Perubahan disimpan ke antrean. Pengiriman tetap dilakukan lewat tombol Kirim."}
          </DialogDescription>
        </DialogHeader>

        {form && item ? (
          <div className="space-y-4">
            {isFailed && (item.errorCode || item.message) ? (
              <Alert>
                <AlertTitle>Penyebab gagal</AlertTitle>
                <AlertDescription>
                  {item.errorCode ? (
                    <span className="font-mono text-xs">{item.errorCode}</span>
                  ) : null}
                  {item.errorCode && item.message ? " · " : null}
                  {item.message}
                </AlertDescription>
              </Alert>
            ) : null}

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="editIdentifierType">Jenis identitas</Label>
                <Select
                  value={form.identifierType}
                  onValueChange={(value) =>
                    setForm({ ...form, identifierType: value as IdentifierType })
                  }
                >
                  <SelectTrigger id="editIdentifierType" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(IDENTIFIER_LABEL) as IdentifierType[]).map((type) => (
                      <SelectItem key={type} value={type}>
                        {IDENTIFIER_LABEL[type]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="editIdentifierValue">
                  {IDENTIFIER_LABEL[form.identifierType]} pasien
                </Label>
                <Input
                  id="editIdentifierValue"
                  value={form.identifierValue}
                  onChange={(event) => setForm({ ...form, identifierValue: event.target.value })}
                  placeholder="Masukkan nomor"
                  autoComplete="off"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="editPoli">Poli</Label>
                <Select
                  value={form.poliId}
                  onValueChange={(value) =>
                    setForm((prev) => (prev ? { ...prev, poliId: value, doctorCode: NONE } : prev))
                  }
                >
                  <SelectTrigger id="editPoli" className="w-full">
                    <SelectValue placeholder="Pilih poli" />
                  </SelectTrigger>
                  <SelectContent>
                    {poli.map((option) => (
                      <SelectItem key={option.id} value={option.id}>
                        {option.nama}
                      </SelectItem>
                    ))}
                    {form.poliId !== NONE && !currentPoli ? (
                      <SelectItem value={form.poliId}>{form.poliId}</SelectItem>
                    ) : null}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="editDokter">Dokter</Label>
                {doctorsLoading ? (
                  <Skeleton className="h-9 w-full" />
                ) : (
                  <Select
                    value={form.doctorCode}
                    onValueChange={(value) => setForm({ ...form, doctorCode: value })}
                    disabled={doctors.length === 1}
                  >
                    <SelectTrigger id="editDokter" className="w-full">
                      <SelectValue placeholder="Pilih dokter" />
                    </SelectTrigger>
                    <SelectContent>
                      {doctors.map((doctor) => (
                        <SelectItem key={doctor.kode_dokter} value={doctor.kode_dokter}>
                          {doctor.nama_dokter} ({doctor.jam_praktek})
                        </SelectItem>
                      ))}
                      {form.doctorCode !== NONE && !currentDoctor ? (
                        <SelectItem value={form.doctorCode}>{form.doctorCode}</SelectItem>
                      ) : null}
                    </SelectContent>
                  </Select>
                )}
                {doctorsError ? (
                  <p className="text-xs text-destructive">
                    Daftar dokter gagal dimuat. Data dokter yang ada tetap dipakai.
                  </p>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="editLokasi">Lokasi pemeriksaan</Label>
                <Select
                  value={form.poscheckId}
                  onValueChange={(value) => setForm({ ...form, poscheckId: value })}
                >
                  <SelectTrigger id="editLokasi" className="w-full">
                    <SelectValue placeholder="Pilih lokasi" />
                  </SelectTrigger>
                  <SelectContent>
                    {poscheck.map((option) => (
                      <SelectItem key={option.id} value={option.id}>
                        {option.nama}
                      </SelectItem>
                    ))}
                    {form.poscheckId !== NONE && !currentPoscheck ? (
                      <SelectItem value={form.poscheckId}>
                        {item.lokasi || form.poscheckId}
                      </SelectItem>
                    ) : null}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="editPetugas">Petugas</Label>
                <Select
                  value={form.tenaga}
                  onValueChange={(value) => setForm({ ...form, tenaga: value })}
                >
                  <SelectTrigger id="editPetugas" className="w-full">
                    <SelectValue placeholder="Pilih petugas" />
                  </SelectTrigger>
                  <SelectContent>
                    {petugas.map((option) => (
                      <SelectItem key={option.id} value={option.id}>
                        {option.nama}
                      </SelectItem>
                    ))}
                    {form.tenaga !== NONE && !currentPetugas ? (
                      <SelectItem value={form.tenaga}>{form.tenaga}</SelectItem>
                    ) : null}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-3">
              <label className="flex items-start gap-2 text-sm">
                <Checkbox
                  checked={form.fallback}
                  onCheckedChange={(checked) => setForm({ ...form, fallback: checked === true })}
                />
                <span>
                  <span className="font-medium">Fallback pasien baru</span>
                  <span className="block text-xs text-muted-foreground">
                    Kalau pasien tidak ditemukan saat dikirim, terbitkan nomor antrian sebagai
                    pasien baru.
                  </span>
                </span>
              </label>

              {printEnabled ? (
                <label className="flex items-start gap-2 text-sm">
                  <Checkbox
                    checked={form.cetak}
                    onCheckedChange={(checked) => setForm({ ...form, cetak: checked === true })}
                  />
                  <span>
                    <span className="font-medium">Cetak antrian setelah terbit</span>
                    <span className="block text-xs text-muted-foreground">
                      Perintah cetak dikirim saat baris ini berhasil diproses.
                    </span>
                  </span>
                </label>
              ) : null}
            </div>
          </div>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Batal
          </Button>
          <Button onClick={() => void save()} disabled={saving || doctorsLoading || !form}>
            {saving ? "Menyimpan..." : "Simpan perubahan"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

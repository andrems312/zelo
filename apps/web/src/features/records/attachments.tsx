import { useEffect, useRef, useState } from 'react';
import * as RadixDialog from '@radix-ui/react-dialog';
import { ChevronLeft, ChevronRight, Download, FileText, ImagePlus, Loader2, RotateCcw, Trash2, X } from 'lucide-react';
import { MAX_ATTACHMENTS_PER_ITEM, isImage, type Attachment } from '@zelo/shared';
import { useReturnFocus } from '@/components/ui/dialog';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { ACCEPT_ATTR, FileRejected, formatBytes, prepareFile } from '@/lib/image';
import { attachmentUrl, uploadAttachment, useDeleteAttachment, useInvalidateAfterUpload, type UploadTarget } from './queries';

// ---------------------------------------------------------------------------
// Arquivos escolhidos e ainda não enviados
// ---------------------------------------------------------------------------

export interface PendingFile {
  id: string;
  file: File;
  preview: string | null;
  status: 'waiting' | 'uploading' | 'done' | 'error';
  progress: number;
  error?: string;
}

/**
 * Fila de arquivos de um formulário. Os arquivos só sobem depois que o registro
 * existe (é preciso o id dele); até lá ficam aqui, com miniatura.
 */
export function usePendingFiles(existingCount = 0) {
  const [files, setFiles] = useState<PendingFile[]>([]);
  const toast = useToast();
  const invalidate = useInvalidateAfterUpload();
  const filesRef = useRef(files);
  filesRef.current = files;

  // Libera a memória das miniaturas ao sair.
  useEffect(() => () => filesRef.current.forEach((f) => f.preview && URL.revokeObjectURL(f.preview)), []);

  function add(list: FileList | null) {
    if (!list) return;
    const room = MAX_ATTACHMENTS_PER_ITEM - existingCount - filesRef.current.length;
    const chosen = Array.from(list).slice(0, Math.max(0, room));
    if (list.length > chosen.length) toast.error(`Cada item aceita até ${MAX_ATTACHMENTS_PER_ITEM} arquivos.`);
    setFiles((prev) => [
      ...prev,
      ...chosen.map((file) => ({
        id: crypto.randomUUID(),
        file,
        preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
        status: 'waiting' as const,
        progress: 0,
      })),
    ]);
  }

  function remove(id: string) {
    setFiles((prev) => {
      const f = prev.find((x) => x.id === id);
      if (f?.preview) URL.revokeObjectURL(f.preview);
      return prev.filter((x) => x.id !== id);
    });
  }

  function patch(id: string, data: Partial<PendingFile>) {
    setFiles((prev) => prev.map((f) => (f.id === id ? { ...f, ...data } : f)));
  }

  /**
   * Envia um por vez (celular com rede fraca agradece). Devolve quantos falharam.
   * Ao final, atualiza as listas: o item já foi salvo antes dos arquivos, sem eles.
   */
  async function uploadAll(propertyId: string, target: UploadTarget) {
    let failed = 0;
    let sent = 0;
    for (const f of filesRef.current.filter((x) => x.status !== 'done')) {
      patch(f.id, { status: 'uploading', progress: 0, error: undefined });
      try {
        const { blob, name } = await prepareFile(f.file);
        await uploadAttachment(propertyId, target, blob, name, (p) => patch(f.id, { progress: p }));
        patch(f.id, { status: 'done', progress: 1 });
        sent++;
      } catch (err) {
        failed++;
        patch(f.id, { status: 'error', error: err instanceof FileRejected ? err.message : errorMessage(err) });
      }
    }
    if (sent) await invalidate();
    return failed;
  }

  /** Tira da fila os que já subiram (eles passam a aparecer na galeria). */
  function clearDone() {
    setFiles((prev) => {
      prev.forEach((f) => f.status === 'done' && f.preview && URL.revokeObjectURL(f.preview));
      return prev.filter((f) => f.status !== 'done');
    });
  }

  function clear() {
    filesRef.current.forEach((f) => f.preview && URL.revokeObjectURL(f.preview));
    setFiles([]);
  }

  return { files, add, remove, uploadAll, clear, clearDone };
}

export function FilePicker({
  pending,
  disabled,
  label = 'Adicionar fotos ou PDF',
  hint = 'Fotos de antes e depois, nota fiscal, laudo.',
}: {
  pending: ReturnType<typeof usePendingFiles>;
  disabled?: boolean;
  label?: string;
  hint?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="space-y-2">
      {pending.files.length > 0 && (
        <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          {pending.files.map((f) => (
            <li key={f.id} className="relative aspect-square overflow-hidden rounded-lg bg-stone-100 ring-1 ring-stone-200">
              {f.preview ? (
                <img src={f.preview} alt="" className="size-full object-cover" />
              ) : (
                <div className="flex size-full flex-col items-center justify-center gap-1 p-2 text-center text-stone-500">
                  <FileText className="size-6" aria-hidden />
                  <span className="line-clamp-2 text-[11px] break-all">{f.file.name}</span>
                </div>
              )}
              {f.status === 'uploading' && (
                <div className="absolute inset-0 grid place-items-center bg-white/60">
                  <Loader2 className="size-6 animate-spin text-brand-700" aria-label="Enviando" />
                  <div className="absolute inset-x-2 bottom-2 h-1 overflow-hidden rounded-full bg-stone-200">
                    <div className="h-full bg-brand-600 transition-[width]" style={{ width: `${f.progress * 100}%` }} />
                  </div>
                </div>
              )}
              {f.status === 'error' && (
                <div className="absolute inset-0 flex items-end bg-red-950/60 p-1.5" title={f.error}>
                  <span className="line-clamp-3 text-[11px] leading-tight text-white">{f.error}</span>
                </div>
              )}
              {f.status !== 'uploading' && f.status !== 'done' && (
                <button
                  type="button"
                  onClick={() => pending.remove(f.id)}
                  className="absolute top-1 right-1 grid size-7 place-items-center rounded-full bg-stone-900/70 text-white hover:bg-stone-900"
                  aria-label={`Remover ${f.file.name}`}
                >
                  <X className="size-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <input
        ref={input}
        type="file"
        multiple
        accept={ACCEPT_ATTR}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          pending.add(e.target.files);
          e.target.value = '';
        }}
      />
      <button
        type="button"
        disabled={disabled}
        onClick={() => input.current?.click()}
        className="flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-stone-300 px-3 py-3 text-sm font-medium text-stone-700 hover:border-brand-400 hover:bg-brand-50/50 hover:text-brand-800 disabled:opacity-50"
      >
        <ImagePlus className="size-4" aria-hidden /> {label}
      </button>
      <p className="text-xs text-stone-500">
        {hint} As fotos são reduzidas no seu aparelho e a localização é removida.
      </p>
    </div>
  );
}

/** Seletor que envia na hora (para itens que já existem). */
export function InstantUpload({
  propertyId,
  target,
  existingCount,
  hint,
}: {
  propertyId: string;
  target: UploadTarget;
  existingCount: number;
  hint?: string;
}) {
  const pending = usePendingFiles(existingCount);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const waiting = pending.files.filter((f) => f.status === 'waiting').length;

  useEffect(() => {
    if (waiting === 0 || busy) return;
    setBusy(true);
    void pending.uploadAll(propertyId, target).then((failed) => {
      setBusy(false);
      if (failed) toast.error(failed === 1 ? 'Um arquivo não foi enviado.' : `${failed} arquivos não foram enviados.`);
      else toast.success('Arquivos adicionados.');
      pending.clearDone();
    });
  }, [waiting]); // Dispara quando chegam arquivos novos na fila.

  const failed = pending.files.filter((f) => f.status === 'error');
  return (
    <div className="space-y-2">
      <FilePicker pending={pending} disabled={busy} hint={hint} />
      {failed.length > 0 && !busy && (
        <button
          type="button"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-700 hover:underline"
          onClick={() => failed.forEach((f) => pending.remove(f.id))}
        >
          <RotateCcw className="size-3.5" aria-hidden /> Limpar os que falharam
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Galeria
// ---------------------------------------------------------------------------

/** Etapa da foto de reforma, marcada na miniatura. */
const STAGE_LABEL = { before: 'Antes', during: 'Durante', after: 'Depois' } as const;

export function AttachmentGallery({
  attachments,
  canDelete,
  showDate = false,
  onStageChange,
}: {
  attachments: Attachment[];
  /** Pode ser por arquivo: o arquivo de um documento só sai no prazo de correção. */
  canDelete: boolean | ((a: Attachment) => boolean);
  /** Mostra o dia em que cada arquivo chegou (comprovantes juntados depois do selo). */
  showDate?: boolean;
  /** Fotos de reforma: deixa mudar a etapa (enviada como "durante" por engano, por exemplo). */
  onStageChange?: (a: Attachment, stage: keyof typeof STAGE_LABEL) => void;
}) {
  const deletable = (a: Attachment) => (typeof canDelete === 'function' ? canDelete(a) : canDelete);
  const [viewing, setViewing] = useState<number | null>(null);
  const remove = useDeleteAttachment();
  const toast = useToast();
  const images = attachments.filter(isImage);
  const docs = attachments.filter((a) => !isImage(a));

  if (attachments.length === 0) return null;

  async function handleDelete(a: Attachment) {
    if (!window.confirm(`Remover "${a.filename}"?`)) return;
    try {
      await remove.mutateAsync(a.id);
      toast.success('Arquivo removido.');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <div className="space-y-2">
      {images.length > 0 && (
        <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          {images.map((a, i) => (
            <li key={a.id} className="group relative aspect-square">
              <button
                type="button"
                onClick={() => setViewing(i)}
                className="size-full overflow-hidden rounded-lg bg-stone-100 ring-1 ring-stone-200 focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:outline-none"
                aria-label={`Ver foto ${a.filename}`}
              >
                <img src={attachmentUrl(a)} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
              </button>
              {onStageChange && (
                <select
                  aria-label={`Etapa da foto ${a.filename}`}
                  value={a.stage ?? 'during'}
                  onChange={(e) => onStageChange(a, e.target.value as keyof typeof STAGE_LABEL)}
                  className="absolute bottom-1 left-1 h-7 max-w-[calc(100%-0.5rem)] rounded bg-stone-900/75 px-1 text-xs font-medium text-white focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:outline-none"
                >
                  {(Object.keys(STAGE_LABEL) as (keyof typeof STAGE_LABEL)[]).map((s) => (
                    <option key={s} value={s} className="text-stone-900">
                      {STAGE_LABEL[s]}
                    </option>
                  ))}
                </select>
              )}
              {!onStageChange && (showDate || a.stage) && (
                <span className="pointer-events-none absolute bottom-1 left-1 rounded bg-stone-900/70 px-1.5 py-0.5 text-[11px] font-medium text-white">
                  {showDate ? addedOn(a) : STAGE_LABEL[a.stage!]}
                </span>
              )}
              {deletable(a) && (
                <button
                  type="button"
                  onClick={() => handleDelete(a)}
                  className="absolute top-1 right-1 grid size-7 place-items-center rounded-full bg-stone-900/70 text-white opacity-100 hover:bg-red-700 sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100"
                  aria-label={`Remover ${a.filename}`}
                >
                  <Trash2 className="size-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {docs.length > 0 && (
        <ul className="divide-y divide-stone-100 rounded-lg ring-1 ring-stone-200">
          {docs.map((a) => (
            <li key={a.id} className="flex items-center gap-3 px-3 py-2.5">
              <FileText className="size-5 shrink-0 text-red-700" aria-hidden />
              <a
                href={attachmentUrl(a)}
                target="_blank"
                rel="noopener"
                className="min-w-0 flex-1 truncate text-sm font-medium text-stone-900 hover:underline"
              >
                {a.filename}
              </a>
              <span className="shrink-0 text-xs whitespace-nowrap text-stone-500">
                {showDate ? `em ${addedOn(a)} · ` : ''}
                {formatBytes(a.sizeBytes)}
              </span>
              <a
                href={attachmentUrl(a, true)}
                className="rounded-md p-1.5 text-stone-500 hover:bg-stone-100 hover:text-stone-800"
                aria-label={`Baixar ${a.filename}`}
              >
                <Download className="size-4" />
              </a>
              {deletable(a) && (
                <button
                  type="button"
                  onClick={() => handleDelete(a)}
                  className="rounded-md p-1.5 text-stone-500 hover:bg-red-50 hover:text-red-700"
                  aria-label={`Remover ${a.filename}`}
                >
                  <Trash2 className="size-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <Lightbox images={images} index={viewing} onIndex={setViewing} />
    </div>
  );
}

function addedOn(a: Attachment) {
  return new Date(a.createdAt).toLocaleDateString('pt-BR');
}

function Lightbox({ images, index, onIndex }: { images: Attachment[]; index: number | null; onIndex: (i: number | null) => void }) {
  const current = index !== null ? images[index] : undefined;
  const go = (delta: number) => index !== null && onIndex((index + delta + images.length) % images.length);
  const onCloseAutoFocus = useReturnFocus(Boolean(current));

  return (
    <RadixDialog.Root open={Boolean(current)} onOpenChange={(o) => !o && onIndex(null)}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-[60] animate-fade-in bg-stone-950/90" />
        <RadixDialog.Content
          className="fixed inset-0 z-[60] flex flex-col focus:outline-none"
          aria-describedby={undefined}
          onCloseAutoFocus={onCloseAutoFocus}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') go(1);
            if (e.key === 'ArrowLeft') go(-1);
          }}
        >
          <div className="flex items-center gap-3 p-3 text-white">
            <RadixDialog.Title className="min-w-0 flex-1 truncate text-sm font-medium">
              {current?.filename} {images.length > 1 && <span className="text-white/60">· {(index ?? 0) + 1} de {images.length}</span>}
            </RadixDialog.Title>
            {current && (
              <a href={attachmentUrl(current, true)} className="rounded-md p-2 hover:bg-white/10" aria-label="Baixar foto">
                <Download className="size-5" />
              </a>
            )}
            <RadixDialog.Close className="rounded-md p-2 hover:bg-white/10" aria-label="Fechar">
              <X className="size-5" />
            </RadixDialog.Close>
          </div>
          <div className="relative flex min-h-0 flex-1 items-center justify-center p-3 pt-0" onClick={() => onIndex(null)}>
            {current && (
              <img
                src={attachmentUrl(current)}
                alt={current.filename}
                className="max-h-full max-w-full rounded object-contain"
                onClick={(e) => e.stopPropagation()}
              />
            )}
            {images.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={(e) => (e.stopPropagation(), go(-1))}
                  className={cn(navBtn, 'left-3')}
                  aria-label="Foto anterior"
                >
                  <ChevronLeft className="size-6" />
                </button>
                <button
                  type="button"
                  onClick={(e) => (e.stopPropagation(), go(1))}
                  className={cn(navBtn, 'right-3')}
                  aria-label="Próxima foto"
                >
                  <ChevronRight className="size-6" />
                </button>
              </>
            )}
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

const navBtn = 'absolute top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-full bg-white/10 text-white hover:bg-white/20';

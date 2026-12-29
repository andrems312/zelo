import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Archive, ArchiveRestore, ChevronDown, FileText, Paperclip, Plus } from 'lucide-react';
import { z } from 'zod';
import {
  DOCUMENT_FIELD_LABELS,
  DOCUMENT_TYPES,
  DOCUMENT_UNDO_HOURS,
  diffDays,
  documentInput,
  todayIn,
  type DocumentEvent,
  type DocumentType,
  type DocumentValidity,
  type IsoDate,
  type PropertyDocument,
  type PropertyKind,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, SelectField, TextareaField } from '@/components/ui/field';
import { Alert, Card } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { EmptyState, formatIsoDate, relativeDue } from '@/features/properties/ui';
import { AttachmentGallery, FilePicker, InstantUpload, usePendingFiles } from '@/features/records/attachments';
import { ChangeLog, formatChangeValue } from '@/features/records/change-log';
import {
  documentEventsQuery,
  documentsQuery,
  useArchiveDocument,
  useDeleteDocument,
  useSaveDocument,
} from '@/features/records/queries';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useForm } from '@/lib/use-form';

/** Os papéis que todo imóvel deveria ter guardados (base das sugestões). */
const ESSENTIALS: Record<PropertyKind, DocumentType[]> = {
  apartment: ['deed', 'registry', 'occupancy', 'owner_manual', 'condominium', 'property_tax'],
  house: ['deed', 'registry', 'occupancy', 'owner_manual', 'floor_plan', 'property_tax'],
  building: ['condominium', 'owner_manual', 'fire_certificate', 'occupancy', 'minutes', 'inspection_report'],
};

const VALIDITY_STYLE: Record<Exclude<DocumentValidity, 'none'>, string> = {
  valid: 'bg-brand-50 text-brand-800 ring-brand-200',
  expiring: 'bg-amber-50 text-amber-900 ring-amber-200',
  expired: 'bg-red-50 text-red-800 ring-red-200',
};

function validityText(validity: DocumentValidity, expiresOn: IsoDate | null, today: IsoDate) {
  if (validity === 'none' || !expiresOn) return '';
  if (validity === 'expired') return `Venceu em ${formatIsoDate(expiresOn)}`;
  if (validity === 'expiring') {
    return diffDays(today, expiresOn) === 0 ? 'Vence hoje' : `Vence ${relativeDue(expiresOn, today).toLowerCase()}`;
  }
  return `Válido até ${formatIsoDate(expiresOn)}`;
}

export function ValidityBadge({
  doc,
  today,
  className,
}: {
  doc: { validity: DocumentValidity; expiresOn: IsoDate | null };
  today: IsoDate;
  className?: string;
}) {
  if (doc.validity === 'none') return null;
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset',
        VALIDITY_STYLE[doc.validity],
        className,
      )}
    >
      {validityText(doc.validity, doc.expiresOn, today)}
    </span>
  );
}

/** A pasta do imóvel: escritura, habite-se, manual, plantas, laudos, apólices. */
export function DocumentsTab({ propertyId, kind, canEdit }: { propertyId: string; kind: PropertyKind; canEdit: boolean }) {
  const list = useQuery(documentsQuery(propertyId));
  const [editing, setEditing] = useState<PropertyDocument | { type: DocumentType } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const today = todayIn();

  if (list.isPending) {
    return (
      <div className="flex justify-center py-16 text-brand-700">
        <Spinner className="size-6" label="Carregando documentos" />
      </div>
    );
  }
  if (list.isError) return <Alert tone="error">{errorMessage(list.error)}</Alert>;

  const active = list.data.filter((d) => !d.archivedAt);
  const archived = list.data.filter((d) => d.archivedAt);
  const have = new Set(active.map((d) => d.type));
  const missing = ESSENTIALS[kind].filter((t) => !have.has(t));
  const current = editing && 'id' in editing ? (list.data.find((d) => d.id === editing.id) ?? editing) : null;

  const suggestions = canEdit && missing.length > 0 && (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm text-stone-600">{active.length === 0 ? 'Comece por:' : 'Ainda faltam:'}</span>
      {missing.map((type) => (
        <button
          key={type}
          type="button"
          onClick={() => setEditing({ type })}
          className="inline-flex items-center gap-1 rounded-full bg-white px-3 py-1 text-sm font-medium text-stone-700 ring-1 ring-stone-200 hover:bg-stone-50 hover:ring-stone-300"
        >
          <Plus className="size-3.5" aria-hidden /> {DOCUMENT_TYPES[type]}
        </button>
      ))}
    </div>
  );

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-stone-600">
          {active.length === 0
            ? 'Nenhum documento guardado.'
            : `${active.length} ${active.length === 1 ? 'documento' : 'documentos'}`}
        </p>
        {canEdit && (
          <Button variant="secondary" size="sm" onClick={() => setEditing({ type: 'other' })}>
            <Plus className="size-4" aria-hidden /> Adicionar documento
          </Button>
        )}
      </div>

      {active.length === 0 ? (
        <Card>
          <EmptyState icon={FileText} title="A pasta do imóvel, sempre à mão">
            Escritura, matrícula, habite-se, manual do proprietário, plantas e laudos. Na hora de vender, alugar, reformar
            ou acionar o seguro, está tudo aqui. Avisamos antes de um documento vencer.
          </EmptyState>
          {suggestions && <div className="border-t border-stone-100 px-4 py-4 sm:px-5">{suggestions}</div>}
        </Card>
      ) : (
        <>
          <Card>
            <DocumentList docs={active} today={today} onOpen={setEditing} />
          </Card>
          {suggestions && <div className="mt-4">{suggestions}</div>}
        </>
      )}

      {archived.length > 0 && (
        <div className="mt-6">
          <button
            type="button"
            onClick={() => setShowArchived((v) => !v)}
            aria-expanded={showArchived}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-stone-600 hover:text-stone-900"
          >
            <ChevronDown className={cn('size-4 transition-transform', showArchived && 'rotate-180')} aria-hidden />
            Arquivados ({archived.length})
          </button>
          {showArchived && (
            <Card className="mt-3">
              <DocumentList docs={archived} today={today} onOpen={setEditing} />
            </Card>
          )}
        </div>
      )}

      <Dialog
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        size="lg"
        title={current ? current.title : 'Novo documento'}
      >
        {editing && (
          <DocumentForm
            kind={kind}
            key={current?.id ?? `new-${editing.type}`}
            propertyId={propertyId}
            doc={current}
            initialType={editing.type}
            canEdit={canEdit}
            onClose={() => setEditing(null)}
          />
        )}
      </Dialog>
    </>
  );
}

function DocumentList({
  docs,
  today,
  onOpen,
}: {
  docs: PropertyDocument[];
  today: IsoDate;
  onOpen: (d: PropertyDocument) => void;
}) {
  return (
    <ul className="divide-y divide-stone-100">
      {docs.map((d) => (
        <li key={d.id}>
          <button
            type="button"
            onClick={() => onOpen(d)}
            className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-stone-50/70 sm:px-5"
          >
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-stone-100 text-stone-600">
              <FileText className="size-5" aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium text-stone-900">{d.title}</span>
              <span className="mt-0.5 block text-sm text-stone-500">
                {[
                  // O tipo só aparece quando acrescenta algo ao nome.
                  d.title !== DOCUMENT_TYPES[d.type] && DOCUMENT_TYPES[d.type],
                  d.issuedOn && `emitido em ${formatIsoDate(d.issuedOn)}`,
                  d.residentsVisible && 'visível aos moradores',
                  d.attachments.length === 0 && 'sem arquivo',
                ]
                  .filter(Boolean)
                  .join(' · ')}
                {d.attachments.length > 0 && (
                  <span className="ml-1.5 inline-flex items-center gap-0.5 whitespace-nowrap">
                    <Paperclip className="size-3.5" aria-label="Arquivos:" /> {d.attachments.length}
                  </span>
                )}
              </span>
              <span className="mt-1.5 block sm:hidden">
                <ValidityBadge doc={d} today={today} />
              </span>
            </span>
            <span className="hidden shrink-0 sm:block">
              <ValidityBadge doc={d} today={today} />
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

const FILE_HINT = 'O PDF ou fotos de cada página.';

const formSchema = documentInput.extend({
  issuedOn: z.string().optional(),
  expiresOn: z.string().optional(),
  notes: z.string().optional(),
});

function DocumentForm({
  propertyId,
  doc,
  initialType,
  canEdit,
  onClose,
  kind,
}: {
  propertyId: string;
  doc: PropertyDocument | null;
  initialType: DocumentType;
  canEdit: boolean;
  onClose: () => void;
  kind: PropertyKind;
}) {
  const toast = useToast();
  const save = useSaveDocument(propertyId, doc?.id);
  const archive = useArchiveDocument();
  const remove = useDeleteDocument();
  const pending = usePendingFiles();
  const today = todayIn();
  const archived = Boolean(doc?.archivedAt);
  const editable = canEdit && !archived;

  const form = useForm({
    schema: formSchema,
    initial: {
      type: doc?.type ?? initialType,
      title: doc?.title ?? (initialType === 'other' ? '' : DOCUMENT_TYPES[initialType]),
      issuedOn: doc?.issuedOn ?? '',
      expiresOn: doc?.expiresOn ?? '',
      notes: doc?.notes ?? '',
      residentsVisible: doc?.residentsVisible ?? false,
    },
    onSubmit: async ({ issuedOn, expiresOn, ...data }) => {
      const saved = await save.mutateAsync({ ...data, issuedOn: issuedOn || null, expiresOn: expiresOn || null });
      if (!doc) {
        const failed = await pending.uploadAll(propertyId, { documentId: saved.id });
        if (failed) toast.error('Documento salvo, mas alguns arquivos não foram enviados.');
        else toast.success('Documento guardado.');
      } else {
        toast.success('Documento atualizado.');
      }
      onClose();
    },
  });

  async function toggleArchive() {
    if (!doc) return;
    try {
      await archive.mutateAsync({ id: doc.id, archived: !archived });
      toast.success(archived ? 'Documento desarquivado.' : 'Documento arquivado.');
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
      {form.formError && <Alert tone="error">{form.formError}</Alert>}
      {archived && (
        <Alert tone="info">
          Arquivado em {formatIsoDate(doc!.archivedAt!.slice(0, 10))}. Continua guardado, mas fora da lista e dos avisos
          de vencimento. {canEdit && 'Desarquive para editar ou anexar arquivos.'}
        </Alert>
      )}
      <fieldset disabled={!editable} className="space-y-5">
        <div className="grid gap-5 sm:grid-cols-2">
          <SelectField
            label="Tipo"
            {...form.field('type')}
            onChange={(e) => {
              const type = e.target.value as DocumentType;
              // Troca o nome sugerido, a menos que a pessoa já tenha escrito outro.
              const title = form.values.title.trim();
              const suggested = Object.values(DOCUMENT_TYPES) as string[];
              if (!title || suggested.includes(title)) form.setValue('title', type === 'other' ? '' : DOCUMENT_TYPES[type]);
              form.setValue('type', type);
            }}
          >
            {Object.entries(DOCUMENT_TYPES).map(([key, text]) => (
              <option key={key} value={key}>
                {text}
              </option>
            ))}
          </SelectField>
          <Field label="Nome" placeholder="Ex.: Escritura de compra e venda" {...form.field('title')} />
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Emitido em (opcional)" type="date" max={today} {...form.field('issuedOn')} />
          <Field
            label="Vence em (opcional)"
            type="date"
            hint="Para seguro, AVCB, laudos. Avisamos antes de vencer."
            {...form.field('expiresOn')}
          />
        </div>
        <TextareaField
          label="Observações"
          rows={2}
          placeholder="Ex.: cartório, número do registro, onde está o original"
          {...form.field('notes')}
        />
        {kind === 'building' && (
          <Checkbox
            label={
              <>
                Visível aos moradores
                <span className="block text-[13px] font-normal text-stone-500">
                  Aparece, com os arquivos, no painel do edifício das unidades ligadas. Bom para convenção, atas, AVCB e laudos.
                </span>
              </>
            }
            {...form.checkbox('residentsVisible')}
          />
        )}
      </fieldset>

      <section className="space-y-2">
        <h3 className="text-sm font-semibold text-stone-900">Arquivos (PDF ou foto)</h3>
        {doc ? (
          <>
            <AttachmentGallery
              attachments={doc.attachments}
              canDelete={(a) => editable && Boolean(doc.attachments.find((f) => f.id === a.id)?.deletable)}
            />
            {editable && (
              <InstantUpload propertyId={propertyId} target={{ documentId: doc.id }} existingCount={doc.attachments.length} hint={FILE_HINT} />
            )}
            {!editable && doc.attachments.length === 0 && <p className="text-sm text-stone-500">Nenhum arquivo.</p>}
          </>
        ) : (
          <FilePicker pending={pending} disabled={form.submitting} hint={FILE_HINT} />
        )}
        {editable && (
          <p className="text-xs text-stone-500">
            Arquivos e documentos podem ser excluídos nas primeiras {DOCUMENT_UNDO_HOURS} horas, para corrigir enganos.
            Depois, ficam na memória do imóvel e só podem ser arquivados.
          </p>
        )}
      </section>

      {doc && <DocumentChangeLog id={doc.id} />}

      {canEdit && (
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
          {doc?.deletable && (
            <Button
              variant="danger-outline"
              loading={remove.isPending}
              onClick={async () => {
                if (!window.confirm(`Excluir "${doc.title}" e os arquivos dele?`)) return;
                try {
                  await remove.mutateAsync(doc.id);
                  toast.success('Documento excluído.');
                  onClose();
                } catch (err) {
                  toast.error(errorMessage(err));
                }
              }}
            >
              Excluir
            </Button>
          )}
          {doc && (
            <Button variant="secondary" className="sm:mr-auto" loading={archive.isPending} onClick={toggleArchive}>
              {archived ? (
                <>
                  <ArchiveRestore className="size-4" aria-hidden /> Desarquivar
                </>
              ) : (
                <>
                  <Archive className="size-4" aria-hidden /> Arquivar
                </>
              )}
            </Button>
          )}
          <Button variant="secondary" onClick={onClose} className={doc ? '' : 'sm:ml-auto'}>
            {archived ? 'Fechar' : 'Cancelar'}
          </Button>
          {!archived && (
            <Button type="submit" loading={form.submitting}>
              {doc ? 'Salvar' : 'Guardar'}
            </Button>
          )}
        </div>
      )}
    </form>
  );
}

function describeDocumentEvent(ev: DocumentEvent) {
  const filename = (ev.changes as { filename?: string } | null)?.filename;
  switch (ev.action) {
    case 'created':
      return 'Cadastrou o documento';
    case 'archived':
      return 'Arquivou';
    case 'unarchived':
      return 'Desarquivou';
    case 'file_added':
      return `Anexou ${filename ?? 'um arquivo'}`;
    case 'file_removed':
      return `Removeu ${filename ?? 'um arquivo'}`;
    case 'updated':
      return null;
  }
}

function formatDocumentValue(field: string, value: unknown) {
  if (field === 'type' && typeof value === 'string') return DOCUMENT_TYPES[value as DocumentType] ?? value;
  return formatChangeValue(value);
}

/** O que mudou no documento, por quem e quando: nada muda em silêncio. */
function DocumentChangeLog({ id }: { id: string }) {
  const events = useQuery(documentEventsQuery(id));
  return (
    <ChangeLog events={events.data ?? []} labels={DOCUMENT_FIELD_LABELS} describe={describeDocumentEvent} format={formatDocumentValue} />
  );
}

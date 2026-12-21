import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Paperclip, ChevronDown, History, Pencil, Plus, Power, PowerOff, Refrigerator, Trash2, Wrench } from 'lucide-react';
import { z } from 'zod';
import {
  CATEGORIES,
  EQUIPMENT_FIELD_LABELS,
  EQUIPMENT_UNDO_HOURS,
  RECORD_KINDS,
  RETIRE_REASONS,
  diffDays,
  equipmentInput,
  formatMoney,
  isIsoDate,
  retireEquipmentInput,
  todayIn,
  type Category,
  type Equipment,
  type EquipmentEvent,
  type IsoDate,
  type RetireReason,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, SelectField, TextareaField } from '@/components/ui/field';
import { Alert, Card } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { CategoryIcon, EmptyState, formatIsoDate } from '@/features/properties/ui';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useForm } from '@/lib/use-form';
import { AttachmentGallery, FilePicker, InstantUpload, usePendingFiles } from './attachments';
import { ProviderSelect, WarrantyFields, warrantyUntil, type WarrantyMode } from './fields';
import { equipmentDetailQuery, equipmentQuery, type EquipmentDetail, useDeleteEquipment, useRetireEquipment, useSaveEquipment } from './queries';
import { NewRecordDialog, RecordDialog } from './record-dialog';
import { SealBadge } from './seal';
import { WarrantyBadge } from './warranty';

/** "há 3 anos", "há 8 meses": idade aproximada desde a instalação. */
function ageText(since: IsoDate, until: IsoDate) {
  const days = diffDays(since, until);
  if (days < 31) return 'menos de um mês';
  const months = Math.floor(days / 30.44);
  if (months < 12) return `${months} ${months === 1 ? 'mês' : 'meses'}`;
  const years = Math.floor(months / 12);
  return `${years} ${years === 1 ? 'ano' : 'anos'}`;
}

function servicesText(e: Equipment) {
  if (e.services.count === 0) return null;
  return `${e.services.count} ${e.services.count === 1 ? 'serviço' : 'serviços'}`;
}

/** Equipamentos do imóvel: garantia, manual, nota fiscal e a história de cada um. */
export function EquipmentTab({ propertyId, canEdit }: { propertyId: string; canEdit: boolean }) {
  const list = useQuery(equipmentQuery(propertyId));
  const [open, setOpen] = useState<string | 'new' | null>(null);
  const [showRetired, setShowRetired] = useState(false);
  const today = todayIn();

  if (list.isPending) {
    return (
      <div className="flex justify-center py-16 text-brand-700">
        <Spinner className="size-6" label="Carregando equipamentos" />
      </div>
    );
  }
  if (list.isError) return <Alert tone="error">{errorMessage(list.error)}</Alert>;

  // Garantias que acabam primeiro aparecem antes.
  const rank = { expiring: 0, active: 1, none: 2, expired: 3 } as const;
  const active = list.data
    .filter((e) => !e.retired)
    .sort((a, b) => rank[a.warranty] - rank[b.warranty] || a.name.localeCompare(b.name, 'pt-BR'));
  const retired = list.data.filter((e) => e.retired).sort((a, b) => b.retired!.on.localeCompare(a.retired!.on));

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-stone-600">
          {active.length === 0 ? 'Nenhum equipamento em uso.' : `${active.length} ${active.length === 1 ? 'equipamento' : 'equipamentos'} em uso`}
        </p>
        {canEdit && (
          <Button variant="secondary" size="sm" onClick={() => setOpen('new')}>
            <Plus className="size-4" aria-hidden /> Adicionar equipamento
          </Button>
        )}
      </div>

      {list.data.length === 0 ? (
        <Card>
          <EmptyState
            icon={Refrigerator}
            title="Guarde garantias e manuais num só lugar"
            action={
              canEdit && (
                <Button onClick={() => setOpen('new')}>
                  <Plus className="size-4" aria-hidden /> Adicionar equipamento
                </Button>
              )
            }
          >
            Ar-condicionado, aquecedor, bomba, portão, eletrodomésticos. Avisamos 30 dias antes de a garantia acabar,
            ainda a tempo de acionar o fabricante, e cada serviço feito neles fica na história do equipamento.
          </EmptyState>
        </Card>
      ) : (
        active.length > 0 && (
          <Card>
            <EquipmentList items={active} today={today} onOpen={setOpen} />
          </Card>
        )
      )}

      {retired.length > 0 && (
        <div className="mt-6">
          <button
            type="button"
            onClick={() => setShowRetired((v) => !v)}
            aria-expanded={showRetired}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-stone-600 hover:text-stone-900"
          >
            <ChevronDown className={cn('size-4 transition-transform', !showRetired && '-rotate-90')} aria-hidden />
            Fora de uso ({retired.length})
          </button>
          {showRetired && (
            <Card className="mt-3">
              <EquipmentList items={retired} today={today} onOpen={setOpen} />
            </Card>
          )}
        </div>
      )}

      <Dialog
        open={open === 'new'}
        onOpenChange={(o) => !o && setOpen(null)}
        size="lg"
        title="Novo equipamento"
      >
        <EquipmentForm key="new" propertyId={propertyId} item={null} canEdit={canEdit} onDone={() => setOpen(null)} onCancel={() => setOpen(null)} />
      </Dialog>
      <EquipmentSheetDialog
        propertyId={propertyId}
        id={open !== 'new' ? open : null}
        onOpen={setOpen}
        onClose={() => setOpen(null)}
      />
    </>
  );
}

function EquipmentList({ items, today, onOpen }: { items: Equipment[]; today: IsoDate; onOpen: (id: string) => void }) {
  return (
    <ul className="divide-y divide-stone-100">
      {items.map((e) => (
        <li key={e.id}>
          <button
            type="button"
            onClick={() => onOpen(e.id)}
            className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-stone-50/70 sm:px-5"
          >
            <CategoryIcon category={e.category} className={cn(e.retired && 'opacity-50')} />
            <span className="min-w-0 flex-1">
              <span className={cn('block truncate font-medium', e.retired ? 'text-stone-500' : 'text-stone-900')}>{e.name}</span>
              <span className="mt-0.5 block text-sm text-stone-500">
                {e.retired
                  ? `Fora de uso desde ${formatIsoDate(e.retired.on)}${e.retired.replacedByName ? ` · trocado por ${e.retired.replacedByName}` : ''}`
                  : [[e.brand, e.model].filter(Boolean).join(' ') || CATEGORIES[e.category], e.location, servicesText(e)]
                      .filter(Boolean)
                      .join(' · ')}
                {e.attachments.length > 0 && (
                  <span className="ml-1.5 inline-flex items-center gap-0.5 whitespace-nowrap">
                    <Paperclip className="size-3.5" aria-label="Arquivos:" /> {e.attachments.length}
                  </span>
                )}
              </span>
              {!e.retired && (
                <span className="mt-1.5 block sm:hidden">
                  <WarrantyBadge status={e.warranty} until={e.warrantyUntil} today={today} />
                </span>
              )}
            </span>
            {!e.retired && (
              <span className="hidden shrink-0 sm:block">
                <WarrantyBadge status={e.warranty} until={e.warrantyUntil} today={today} />
              </span>
            )}
          </button>
        </li>
      ))}
    </ul>
  );
}

type SheetMode = 'view' | 'edit' | 'retire';

/** A ficha do equipamento: dados, serviços, arquivos e o registro de alterações. */
function EquipmentSheetDialog({
  propertyId,
  id,
  onOpen,
  onClose,
}: {
  propertyId: string;
  id: string | null;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<SheetMode>('view');
  const [lastId, setLastId] = useState(id);
  if (id !== lastId) {
    setLastId(id);
    setMode('view');
  }
  const query = useQuery({ ...equipmentDetailQuery(id ?? ''), enabled: Boolean(id) });
  const item = query.data?.equipment;
  const canEdit = query.data ? query.data.role !== 'viewer' : false;

  return (
    <Dialog
      open={Boolean(id)}
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title={mode === 'edit' ? 'Editar equipamento' : mode === 'retire' ? 'Tirar de uso' : (item?.name ?? 'Equipamento')}
    >
      {query.isPending ? (
        <div className="flex justify-center py-10 text-brand-700">
          <Spinner className="size-6" label="Carregando equipamento" />
        </div>
      ) : query.isError ? (
        <Alert tone="error">{errorMessage(query.error)}</Alert>
      ) : mode === 'edit' ? (
        <EquipmentForm
          key={item!.id}
          propertyId={propertyId}
          item={item!}
          canEdit={canEdit}
          onDone={() => setMode('view')}
          onCancel={() => setMode('view')}
        />
      ) : mode === 'retire' ? (
        <RetireForm item={item!} onDone={() => setMode('view')} />
      ) : (
        <EquipmentSheet
          data={query.data!}
          canEdit={canEdit}
          onEdit={() => setMode('edit')}
          onRetire={() => setMode('retire')}
          onOpen={onOpen}
          onDeleted={onClose}
        />
      )}
    </Dialog>
  );
}

function EquipmentSheet({
  data,
  canEdit,
  onEdit,
  onRetire,
  onOpen,
  onDeleted,
}: {
  data: EquipmentDetail;
  canEdit: boolean;
  onEdit: () => void;
  onRetire: () => void;
  onOpen: (id: string) => void;
  onDeleted: () => void;
}) {
  const { equipment: e, records, events } = data;
  const toast = useToast();
  const today = todayIn();
  const remove = useDeleteEquipment();
  const reactivate = useRetireEquipment(e.id);
  const [recordId, setRecordId] = useState<string | null>(null);
  const [newService, setNewService] = useState(false);
  const [showEvents, setShowEvents] = useState(false);

  const facts = [
    ['Categoria', CATEGORIES[e.category]],
    ['Marca e modelo', [e.brand, e.model].filter(Boolean).join(' ') || null],
    ['Nº de série', e.serialNumber],
    ['Onde fica', e.location],
    [
      'Comprado/instalado em',
      e.installedOn ? `${formatIsoDate(e.installedOn)} (${ageText(e.installedOn, e.retired?.on ?? today)})` : null,
    ],
    ['Loja ou instalador', e.providerName],
  ].filter((f): f is [string, string] => Boolean(f[1]));

  return (
    <div className="space-y-6">
      {e.retired && (
        <Alert tone="info" title={`Fora de uso desde ${formatIsoDate(e.retired.on)}`}>
          {RETIRE_REASONS[e.retired.reason]}
          {e.retired.replacedById && e.retired.replacedByName && (
            <>
              {' · '}
              <button type="button" className="font-medium underline" onClick={() => onOpen(e.retired!.replacedById!)}>
                {e.retired.replacedByName}
              </button>
            </>
          )}
          {e.retired.note && <span className="mt-1 block">{e.retired.note}</span>}
        </Alert>
      )}
      {e.replaces && (
        <p className="text-sm text-stone-600">
          Substituiu{' '}
          <button type="button" className="font-medium text-brand-700 underline" onClick={() => onOpen(e.replaces!.id)}>
            {e.replaces.name}
          </button>
          .
        </p>
      )}

      <div className="flex items-start gap-3">
        <CategoryIcon category={e.category} />
        <dl className="grid min-w-0 flex-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs text-stone-500">{label}</dt>
              <dd className="text-stone-800">{value}</dd>
            </div>
          ))}
          <div>
            <dt className="text-xs text-stone-500">Garantia</dt>
            <dd className="flex flex-wrap items-center gap-1.5 text-stone-800">
              {e.warrantyUntil ? `Até ${formatIsoDate(e.warrantyUntil)}` : 'Não informada'}
              {!e.retired && <WarrantyBadge status={e.warranty} until={e.warrantyUntil} today={today} />}
            </dd>
          </div>
        </dl>
      </div>
      {e.notes && <p className="text-[15px] leading-relaxed whitespace-pre-line text-stone-700">{e.notes}</p>}

      <section className="space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold text-stone-900">Serviços neste equipamento</h3>
          {e.services.count > 0 && (
            <p className="text-sm text-stone-500">
              {servicesText(e)}
              {e.services.totalCents > 0 && ` · ${formatMoney(e.services.totalCents)}`}
              {e.services.lastOn && ` · último em ${formatIsoDate(e.services.lastOn)}`}
            </p>
          )}
        </div>
        {records.length === 0 ? (
          <p className="text-sm text-stone-500">
            Nenhum serviço ligado a este equipamento ainda. Ao registrar um serviço ou concluir uma manutenção, escolha o
            equipamento para ele entrar aqui.
          </p>
        ) : (
          <ul className="divide-y divide-stone-100 rounded-xl ring-1 ring-stone-200">
            {records.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => setRecordId(r.id)}
                  className="flex w-full items-center gap-3 px-3.5 py-3 text-left hover:bg-stone-50/70"
                >
                  <span className="min-w-0 flex-1">
                    <span className={cn('block truncate text-sm font-medium', r.voided ? 'text-stone-400 line-through' : 'text-stone-900')}>
                      {r.title}
                    </span>
                    <span className="mt-0.5 block text-xs text-stone-500">
                      {[r.kind && RECORD_KINDS[r.kind], formatIsoDate(r.performedOn), r.providerName, r.costCents !== null && formatMoney(r.costCents)]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  <SealBadge record={r} compact />
                </button>
              </li>
            ))}
          </ul>
        )}
        {canEdit && !e.retired && (
          <Button variant="ghost" size="sm" onClick={() => setNewService(true)}>
            <Wrench className="size-3.5" aria-hidden /> Registrar serviço neste equipamento
          </Button>
        )}
      </section>

      <section className="space-y-2">
        <h3 className="text-sm font-semibold text-stone-900">Nota fiscal, manual e fotos</h3>
        <AttachmentGallery
          attachments={e.attachments}
          canDelete={(a) => canEdit && Date.now() - new Date(a.createdAt).getTime() < EQUIPMENT_UNDO_HOURS * 3600_000}
          showDate
        />
        {canEdit && <InstantUpload propertyId={e.propertyId} target={{ equipmentId: e.id }} existingCount={e.attachments.length} />}
        {!canEdit && e.attachments.length === 0 && <p className="text-sm text-stone-500">Nenhum arquivo.</p>}
      </section>

      {events.length > 0 && (
        <section>
          <button
            type="button"
            onClick={() => setShowEvents((v) => !v)}
            aria-expanded={showEvents}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-stone-600 hover:text-stone-900"
          >
            <History className="size-4" aria-hidden />
            Registro de alterações ({events.length})
            <ChevronDown className={cn('size-4 transition-transform', !showEvents && '-rotate-90')} aria-hidden />
          </button>
          {showEvents && <EventList events={events} />}
        </section>
      )}

      {canEdit && (
        <div className="flex flex-wrap gap-2 border-t border-stone-100 pt-4">
          <Button variant="secondary" size="sm" onClick={onEdit}>
            <Pencil className="size-3.5" aria-hidden /> Editar
          </Button>
          {e.retired ? (
            <Button
              variant="secondary"
              size="sm"
              loading={reactivate.isPending}
              onClick={async () => {
                try {
                  await reactivate.mutateAsync(null);
                  toast.success('O equipamento voltou para a lista em uso.');
                } catch (err) {
                  toast.error(errorMessage(err));
                }
              }}
            >
              <Power className="size-3.5" aria-hidden /> Voltar a usar
            </Button>
          ) : (
            <Button variant="secondary" size="sm" onClick={onRetire}>
              <PowerOff className="size-3.5" aria-hidden /> Tirar de uso
            </Button>
          )}
          {e.deletable && (
            <Button
              variant="danger-outline"
              size="sm"
              loading={remove.isPending}
              onClick={async () => {
                if (!window.confirm(`Excluir "${e.name}" e os arquivos dele? Os serviços ligados a ele continuam no histórico.`)) return;
                try {
                  await remove.mutateAsync(e.id);
                  toast.success('Equipamento excluído.');
                  onDeleted();
                } catch (err) {
                  toast.error(errorMessage(err));
                }
              }}
            >
              <Trash2 className="size-3.5" aria-hidden /> Excluir
            </Button>
          )}
        </div>
      )}
      {canEdit && e.deletable && (
        <p className="-mt-3 text-xs text-stone-500">
          Cadastrou por engano? Dá para excluir nas primeiras {EQUIPMENT_UNDO_HOURS} horas. Depois, use "Tirar de uso": a
          história do equipamento continua no imóvel.
        </p>
      )}

      <RecordDialog recordId={recordId} onClose={() => setRecordId(null)} />
      <NewRecordDialog
        propertyId={e.propertyId}
        open={newService}
        onClose={() => setNewService(false)}
        defaults={{ equipmentId: e.id, category: e.category }}
      />
    </div>
  );
}

function formatValue(field: string, value: unknown) {
  if (value === null || value === undefined || value === '') return '—';
  if (field === 'category') return CATEGORIES[value as Category] ?? String(value);
  if (typeof value === 'string' && isIsoDate(value)) return formatIsoDate(value);
  return String(value);
}

function eventText(ev: EquipmentEvent) {
  const c = (ev.changes ?? {}) as Record<string, unknown>;
  switch (ev.action) {
    case 'created':
      return 'Cadastrou o equipamento';
    case 'retired':
      return `Tirou de uso: ${RETIRE_REASONS[c.reason as RetireReason] ?? 'motivo não informado'}`;
    case 'reactivated':
      return 'Voltou a usar';
    case 'file_added':
      return `Anexou ${String(c.filename ?? 'um arquivo')}`;
    case 'file_removed':
      return `Removeu ${String(c.filename ?? 'um arquivo')}`;
    case 'updated':
      return null;
  }
}

function EventList({ events }: { events: EquipmentEvent[] }) {
  return (
    <ol className="mt-3 space-y-3 border-l border-stone-200 pl-4">
      {events.map((ev) => {
        const text = eventText(ev);
        const changes = ev.action === 'updated' ? Object.entries((ev.changes ?? {}) as Record<string, { from: unknown; to: unknown }>) : [];
        return (
          <li key={ev.id} className="text-sm">
            {text ? (
              <p className="text-stone-800">{text}</p>
            ) : (
              <ul className="space-y-0.5 text-stone-800">
                {changes.map(([field, { from, to }]) => (
                  <li key={field}>
                    {EQUIPMENT_FIELD_LABELS[field] ?? field}: <span className="text-stone-500 line-through">{formatValue(field, from)}</span>{' '}
                    → {formatValue(field, to)}
                  </li>
                ))}
              </ul>
            )}
            <p className="text-xs text-stone-500">
              {ev.userName ?? 'Período anterior ou conta encerrada'} · {new Date(ev.createdAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}
            </p>
          </li>
        );
      })}
    </ol>
  );
}

const retireSchema = retireEquipmentInput.extend({ replacedById: z.string().optional(), note: z.string().max(500).optional() });

function RetireForm({ item, onDone }: { item: Equipment; onDone: () => void }) {
  const toast = useToast();
  const today = todayIn();
  const retire = useRetireEquipment(item.id);
  const others = useQuery(equipmentQuery(item.propertyId));
  const candidates = (others.data ?? []).filter((e) => e.id !== item.id && !e.retired);
  const form = useForm({
    schema: retireSchema,
    initial: { retiredOn: today, reason: 'replaced' as RetireReason, replacedById: '', note: '' },
    onSubmit: async ({ replacedById, note, ...data }) => {
      await retire.mutateAsync({ ...data, replacedById: data.reason === 'replaced' ? replacedById || null : null, note: note || null });
      toast.success('Equipamento fora de uso. A história dele continua aqui.');
      onDone();
    },
  });
  return (
    <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
      <p className="text-[15px] leading-relaxed text-stone-700">
        "{item.name}" sai da lista de equipamentos em uso e para de gerar avisos de garantia. Os serviços, arquivos e
        alterações continuam guardados, e você pode voltar atrás.
      </p>
      {form.formError && <Alert tone="error">{form.formError}</Alert>}
      <div className="grid gap-5 sm:grid-cols-2">
        <SelectField label="Motivo" {...form.field('reason')}>
          {Object.entries(RETIRE_REASONS).map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </SelectField>
        <Field label="Desde quando" type="date" max={today} min={item.installedOn ?? undefined} {...form.field('retiredOn')} />
      </div>
      {form.values.reason === 'replaced' && (
        <SelectField
          label="Substituído por (opcional)"
          hint={candidates.length === 0 ? 'Cadastre o equipamento novo para ligar um ao outro.' : 'Liga a história dos dois.'}
          {...form.field('replacedById')}
        >
          <option value="">Não informar</option>
          {candidates.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}
              {e.location ? ` · ${e.location}` : ''}
            </option>
          ))}
        </SelectField>
      )}
      <TextareaField label="Observação (opcional)" rows={2} placeholder="Ex.: compressor queimado, conserto não compensava" {...form.field('note')} />
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onDone}>
          Voltar
        </Button>
        <Button type="submit" loading={form.submitting}>
          Tirar de uso
        </Button>
      </div>
    </form>
  );
}

const formSchema = equipmentInput.extend({
  providerId: z.string().optional(),
  warrantyMode: z.string(),
  warrantyDate: z.string().optional(),
  brand: z.string().optional(),
  model: z.string().optional(),
  serialNumber: z.string().optional(),
  location: z.string().optional(),
  notes: z.string().optional(),
  installedOn: z.string().optional(),
});

function EquipmentForm({
  propertyId,
  item,
  canEdit,
  onDone,
  onCancel,
}: {
  propertyId: string;
  item: Equipment | null;
  canEdit: boolean;
  onDone: () => void;
  onCancel: () => void;
}) {
  const toast = useToast();
  const save = useSaveEquipment(propertyId, item?.id);
  const pending = usePendingFiles();
  const today = todayIn();

  const form = useForm({
    schema: formSchema,
    initial: {
      name: item?.name ?? '',
      category: item?.category ?? 'other',
      brand: item?.brand ?? '',
      model: item?.model ?? '',
      serialNumber: item?.serialNumber ?? '',
      location: item?.location ?? '',
      installedOn: item?.installedOn ?? '',
      warrantyMode: item?.warrantyUntil ? 'date' : 'none',
      warrantyDate: item?.warrantyUntil ?? '',
      providerId: item?.providerId ?? '',
      notes: item?.notes ?? '',
    },
    onSubmit: async ({ warrantyMode, warrantyDate, providerId, installedOn, ...data }) => {
      const saved = await save.mutateAsync({
        ...data,
        installedOn: installedOn || null,
        providerId: providerId || null,
        warrantyUntil: warrantyUntil(warrantyMode as WarrantyMode, warrantyDate, installedOn || today),
      });
      if (!item) {
        const failed = await pending.uploadAll(propertyId, { equipmentId: saved.id });
        if (failed) toast.error('Equipamento salvo, mas alguns arquivos não foram enviados.');
        else toast.success('Equipamento adicionado.');
      } else {
        toast.success('Equipamento atualizado.');
      }
      onDone();
    },
  });

  return (
    <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
      {form.formError && <Alert tone="error">{form.formError}</Alert>}
      <fieldset disabled={!canEdit} className="space-y-5">
        <Field label="Nome" placeholder="Ex.: Ar-condicionado do quarto" {...form.field('name')} />
        <div className="grid gap-5 sm:grid-cols-2">
          <SelectField label="Categoria" {...form.field('category')}>
            {Object.entries(CATEGORIES).map(([key, text]) => (
              <option key={key} value={key}>
                {text}
              </option>
            ))}
          </SelectField>
          <Field label="Onde fica" placeholder="Ex.: Suíte" {...form.field('location')} />
        </div>
        <div className="grid gap-5 sm:grid-cols-3">
          <Field label="Marca" {...form.field('brand')} />
          <Field label="Modelo" {...form.field('model')} />
          <Field label="Nº de série" {...form.field('serialNumber')} />
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Comprado/instalado em" type="date" max={today} {...form.field('installedOn')} />
          <ProviderSelect
            propertyId={propertyId}
            label="Loja ou instalador"
            emptyLabel="Não informar"
            value={form.values.providerId ?? ''}
            onChange={(id) => form.setValue('providerId', id)}
            error={form.errors.providerId}
          />
        </div>
        <WarrantyFields
          mode={form.values.warrantyMode as WarrantyMode}
          date={form.values.warrantyDate ?? ''}
          onMode={(m) => form.setValue('warrantyMode', m)}
          onDate={(d) => form.setValue('warrantyDate', d)}
          error={form.errors.warrantyUntil}
          hint="Contada da data de compra/instalação (ou de hoje, se vazia)."
        />
        {item?.warrantyUntil && form.values.warrantyMode === 'date' && (
          <p className="-mt-2 text-sm text-stone-500">Garantia até {formatIsoDate(item.warrantyUntil)}.</p>
        )}
        <TextareaField label="Observações" rows={2} placeholder="Ex.: filtro modelo X, assistência técnica autorizada Y" {...form.field('notes')} />
      </fieldset>

      {!item && (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold text-stone-900">Nota fiscal, manual e fotos</h3>
          <FilePicker pending={pending} disabled={form.submitting} />
        </section>
      )}

      {canEdit && (
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onCancel}>
            Cancelar
          </Button>
          <Button type="submit" loading={form.submitting}>
            {item ? 'Salvar' : 'Adicionar'}
          </Button>
        </div>
      )}
    </form>
  );
}

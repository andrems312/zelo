import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Bath,
  BedDouble,
  Briefcase,
  Car,
  ClipboardList,
  CookingPot,
  DoorClosed,
  DoorOpen,
  Home,
  PartyPopper,
  Pencil,
  Plus,
  Sofa,
  Sun,
  Trees,
  WashingMachine,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { z } from 'zod';
import {
  ROOM_KINDS,
  formatMoney,
  roomInput,
  suggestedRooms,
  todayIn,
  type FeatureKey,
  type PropertyKind,
  type Room,
  type RoomKind,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, SelectField, TextareaField } from '@/components/ui/field';
import { Alert, Card, CardHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { IssueFormDialog } from '@/features/issues/issue-form';
import { issuesQuery } from '@/features/issues/queries';
import { IssueStatusBadge } from '@/features/issues/ui';
import { EmptyState, formatIsoDate } from '@/features/properties/ui';
import { NewRecordDialog, RecordDialog } from '@/features/records/record-dialog';
import { equipmentQuery, recordsQuery } from '@/features/records/queries';
import { WarrantyBadge } from '@/features/records/warranty';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useForm } from '@/lib/use-form';
import { roomsQuery, useCreateRooms, useDeleteRoom, useReorderRooms, useSaveRoom } from './queries';

const ROOM_ICON: Record<RoomKind, LucideIcon> = {
  living: Sofa,
  kitchen: CookingPot,
  bedroom: BedDouble,
  bathroom: Bath,
  laundry: WashingMachine,
  balcony: Sun,
  office: Briefcase,
  garage: Car,
  outdoor: Trees,
  roof: Home,
  technical: Wrench,
  hall: DoorClosed,
  leisure: PartyPopper,
  other: DoorOpen,
};

export function RoomIcon({ kind, className }: { kind: RoomKind; className?: string }) {
  const Icon = ROOM_ICON[kind] ?? DoorOpen;
  return (
    <span className={cn('grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700', className)}>
      <Icon className="size-5" aria-hidden />
    </span>
  );
}

function countsText(r: Room) {
  const parts = [
    r.counts.equipment && `${r.counts.equipment} ${r.counts.equipment === 1 ? 'equipamento' : 'equipamentos'}`,
    r.counts.records && `${r.counts.records} ${r.counts.records === 1 ? 'serviço' : 'serviços'}`,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Nada registrado ainda';
}

/**
 * O imóvel organizado por lugar: em cada ambiente, os equipamentos que estão nele, o que já foi
 * feito e o que está pendente. É onde a pessoa procura "o que já fizemos no banheiro da suíte?".
 */
export function RoomsTab({
  propertyId,
  kind,
  features,
  canEdit,
}: {
  propertyId: string;
  kind: PropertyKind;
  features: string[];
  canEdit: boolean;
}) {
  const list = useQuery(roomsQuery(propertyId));
  const [openId, setOpenId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Room | 'new' | null>(null);
  const reorder = useReorderRooms(propertyId);
  const toast = useToast();

  if (list.isPending) {
    return (
      <div className="flex justify-center py-16 text-brand-700">
        <Spinner className="size-6" label="Carregando ambientes" />
      </div>
    );
  }
  if (list.isError) return <Alert tone="error">{errorMessage(list.error)}</Alert>;

  const rooms = list.data;
  const open = rooms.find((r) => r.id === openId);
  const dialog = (
    <RoomDialog
      key={editing === 'new' ? 'new' : (editing?.id ?? 'none')}
      propertyId={propertyId}
      room={editing && editing !== 'new' ? editing : undefined}
      open={editing !== null}
      onClose={() => setEditing(null)}
      onDeleted={() => setOpenId(null)}
    />
  );

  if (open) {
    return (
      <>
        <RoomPage room={open} canEdit={canEdit} onBack={() => setOpenId(null)} onEdit={() => setEditing(open)} />
        {dialog}
      </>
    );
  }

  if (rooms.length === 0) {
    return (
      <>
        {canEdit ? (
          <SuggestedRooms propertyId={propertyId} kind={kind} features={features} onCustom={() => setEditing('new')} />
        ) : (
          <Card>
            <EmptyState icon={DoorOpen} title="Nenhum ambiente cadastrado">
              Quando o imóvel for organizado por ambiente, você vê aqui o que há e o que já foi feito em cada cômodo.
            </EmptyState>
          </Card>
        )}
        {dialog}
      </>
    );
  }

  async function move(index: number, delta: -1 | 1) {
    const ids = rooms.map((r) => r.id);
    const [id] = ids.splice(index, 1);
    ids.splice(index + delta, 0, id!);
    try {
      await reorder.mutateAsync(ids);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-stone-600">
          {rooms.length} {rooms.length === 1 ? 'ambiente' : 'ambientes'}
        </p>
        {canEdit && (
          <Button variant="secondary" size="sm" onClick={() => setEditing('new')}>
            <Plus className="size-4" aria-hidden /> Novo ambiente
          </Button>
        )}
      </div>
      <ul className="grid gap-3 sm:grid-cols-2">
        {rooms.map((r, i) => (
          <li key={r.id} className="group relative">
            <Card className="h-full">
              <button
                type="button"
                onClick={() => setOpenId(r.id)}
                className="flex w-full items-start gap-3 rounded-xl p-4 text-left hover:bg-stone-50/70"
              >
                <RoomIcon kind={r.kind} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-stone-900">{r.name}</span>
                  <span className="mt-0.5 block text-sm text-stone-500">
                    {[r.floor, countsText(r)].filter(Boolean).join(' · ')}
                  </span>
                  <span className="mt-1 block text-sm">
                    {r.counts.openIssues > 0 ? (
                      <span className="font-medium text-amber-700">
                        {r.counts.openIssues} {r.counts.openIssues === 1 ? 'solicitação aberta' : 'solicitações abertas'}
                      </span>
                    ) : r.lastServiceOn ? (
                      <span className="text-stone-500">Último serviço em {formatIsoDate(r.lastServiceOn)}</span>
                    ) : null}
                  </span>
                </span>
              </button>
            </Card>
            {canEdit && rooms.length > 1 && (
              <div className="absolute top-2 right-2 flex gap-0.5 opacity-100 sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
                <IconButton label={`Subir ${r.name}`} disabled={i === 0 || reorder.isPending} onClick={() => move(i, -1)}>
                  <ArrowUp className="size-4" />
                </IconButton>
                <IconButton
                  label={`Descer ${r.name}`}
                  disabled={i === rooms.length - 1 || reorder.isPending}
                  onClick={() => move(i, 1)}
                >
                  <ArrowDown className="size-4" />
                </IconButton>
              </div>
            )}
          </li>
        ))}
      </ul>
      {dialog}
    </>
  );
}

function IconButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="rounded-md p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700 disabled:opacity-30 disabled:hover:bg-transparent"
    >
      {children}
    </button>
  );
}

/** Primeiro uso: a lista sugerida para o tipo de imóvel, já marcada; a pessoa tira o que não tem. */
function SuggestedRooms({
  propertyId,
  kind,
  features,
  onCustom,
}: {
  propertyId: string;
  kind: PropertyKind;
  features: string[];
  onCustom: () => void;
}) {
  const toast = useToast();
  const create = useCreateRooms(propertyId);
  const suggested = suggestedRooms(kind, features as FeatureKey[]);
  const [picked, setPicked] = useState(() => new Set(suggested.map((r) => r.name)));
  const [extraBaths, setExtraBaths] = useState(0);

  async function submit() {
    const rooms = suggested.filter((r) => picked.has(r.name));
    for (let i = 0; i < extraBaths; i++) rooms.push({ name: `Banheiro ${i + 2}`, kind: 'bathroom' });
    try {
      await create.mutateAsync({ rooms });
      toast.success('Ambientes criados. Agora é só ligar equipamentos e serviços a eles.');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <Card>
      <CardHeader
        title="Organize o imóvel por ambiente"
        description="Em cada cômodo você vê os equipamentos que estão nele, o que já foi feito e o que está pendente. Escolha os que o seu imóvel tem; dá para renomear e criar outros depois."
      />
      <div className="space-y-5 px-5 py-5 sm:px-6">
        <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          {suggested.map((r) => (
            <Checkbox
              key={r.name}
              label={r.name}
              checked={picked.has(r.name)}
              onChange={(e) => {
                const next = new Set(picked);
                if (e.target.checked) next.add(r.name);
                else next.delete(r.name);
                setPicked(next);
              }}
            />
          ))}
        </div>
        <SelectField
          label="Mais banheiros além do social"
          name="extraBaths"
          value={String(extraBaths)}
          onChange={(e) => setExtraBaths(Number(e.target.value))}
          className="sm:max-w-xs"
        >
          {[0, 1, 2, 3, 4].map((n) => (
            <option key={n} value={n}>
              {n === 0 ? 'Nenhum' : n}
            </option>
          ))}
        </SelectField>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onCustom}>
            Criar um por um
          </Button>
          <Button onClick={submit} loading={create.isPending} disabled={picked.size === 0 && extraBaths === 0}>
            Criar {picked.size + extraBaths} {picked.size + extraBaths === 1 ? 'ambiente' : 'ambientes'}
          </Button>
        </div>
      </div>
    </Card>
  );
}

/** Um ambiente: equipamentos nele, solicitações em aberto e a história de serviços. */
function RoomPage({ room, canEdit, onBack, onEdit }: { room: Room; canEdit: boolean; onBack: () => void; onEdit: () => void }) {
  const today = todayIn();
  const records = useQuery(recordsQuery(room.propertyId));
  const equipment = useQuery(equipmentQuery(room.propertyId));
  const issues = useQuery(issuesQuery(room.propertyId));
  const [recordId, setRecordId] = useState<string | null>(null);
  const [newRecord, setNewRecord] = useState(false);
  const [newIssue, setNewIssue] = useState(false);

  const here = {
    equipment: (equipment.data ?? []).filter((e) => e.room?.id === room.id && !e.retired),
    records: (records.data ?? []).filter((r) => r.room?.id === room.id && !r.voided),
    issues: (issues.data ?? []).filter((i) => i.room?.id === room.id && !i.closedAt),
  };
  const spent = here.records.reduce((sum, r) => sum + (r.costCents ?? 0), 0);
  const loading = records.isPending || equipment.isPending || issues.isPending;

  return (
    <>
      <button
        type="button"
        onClick={onBack}
        className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-stone-600 hover:text-stone-900"
      >
        <ArrowLeft className="size-4" aria-hidden /> Todos os ambientes
      </button>
      <div className="mb-6 flex flex-wrap items-start gap-4">
        <RoomIcon kind={room.kind} className="size-12" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-xl font-bold text-stone-900">{room.name}</h2>
          <p className="text-sm text-stone-600">
            {[
              // "Sala · Sala" não: o tipo só aparece quando o nome não diz.
              ROOM_KINDS[room.kind].toLowerCase() === room.name.toLowerCase() ? null : ROOM_KINDS[room.kind],
              room.floor,
              spent ? `${formatMoney(spent)} em serviços` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {room.notes && <p className="mt-1 text-sm whitespace-pre-line text-stone-600">{room.notes}</p>}
        </div>
        {canEdit && (
          <div className="flex w-full flex-wrap gap-2 lg:w-auto">
            <Button variant="secondary" size="sm" onClick={onEdit}>
              <Pencil className="size-4" aria-hidden /> Editar
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setNewIssue(true)}>
              <ClipboardList className="size-4" aria-hidden /> Nova solicitação
            </Button>
            <Button size="sm" onClick={() => setNewRecord(true)}>
              <Plus className="size-4" aria-hidden /> Registrar serviço
            </Button>
          </div>
        )}
      </div>

      {loading ? (
        <div className="flex justify-center py-16 text-brand-700">
          <Spinner className="size-6" label="Carregando o ambiente" />
        </div>
      ) : (
        <div className="space-y-6">
          {here.issues.length > 0 && (
            <Section title="Em aberto">
              {here.issues.map((i) => (
                <li key={i.id}>
                  <Link
                    to="/app/solicitacoes/$issueId"
                    params={{ issueId: i.id }}
                    className="flex items-center gap-3 px-4 py-3 hover:bg-stone-50/70 sm:px-5"
                  >
                    <span className="min-w-0 flex-1 truncate font-medium text-stone-900">{i.title}</span>
                    <IssueStatusBadge status={i.status} />
                  </Link>
                </li>
              ))}
            </Section>
          )}

          <Section
            title="Equipamentos"
            empty={here.equipment.length === 0 && 'Nenhum equipamento neste ambiente. Escolha o ambiente na ficha do equipamento.'}
          >
            {here.equipment.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 sm:px-5">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-stone-900">{e.name}</span>
                  <span className="block text-sm text-stone-500">
                    {[[e.brand, e.model].filter(Boolean).join(' '), e.location].filter(Boolean).join(' · ') || ' '}
                  </span>
                </span>
                <WarrantyBadge status={e.warranty} until={e.warrantyUntil} today={today} />
              </li>
            ))}
          </Section>

          <Section
            title="Histórico"
            empty={here.records.length === 0 && 'Nenhum serviço registrado neste ambiente ainda.'}
          >
            {here.records.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => setRecordId(r.id)}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-stone-50/70 sm:px-5"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-stone-900">{r.title}</span>
                    <span className="block text-sm text-stone-500">
                      {[formatIsoDate(r.performedOn), r.equipmentName, r.providerName].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  {r.costCents !== null && <span className="text-sm text-stone-600 tabular-nums">{formatMoney(r.costCents)}</span>}
                </button>
              </li>
            ))}
          </Section>
        </div>
      )}

      <RecordDialog recordId={recordId} onClose={() => setRecordId(null)} />
      <NewRecordDialog propertyId={room.propertyId} open={newRecord} onClose={() => setNewRecord(false)} defaults={{ roomId: room.id }} />
      <IssueFormDialog propertyId={room.propertyId} roomId={room.id} open={newIssue} onClose={() => setNewIssue(false)} />
    </>
  );
}

function Section({ title, empty, children }: { title: string; empty?: string | false; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold tracking-wide text-stone-500 uppercase">{title}</h3>
      <Card>
        {empty ? (
          <p className="px-4 py-4 text-sm text-stone-500 sm:px-5">{empty}</p>
        ) : (
          <ul className="divide-y divide-stone-100">{children}</ul>
        )}
      </Card>
    </section>
  );
}

const roomForm = roomInput.extend({
  floor: z.string().max(30, 'Andar longo demais.').optional(),
  notes: z.string().max(1000, 'Observação longa demais.').optional(),
});

function RoomDialog({
  propertyId,
  room,
  open,
  onClose,
  onDeleted,
}: {
  propertyId: string;
  room?: Room;
  open: boolean;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const toast = useToast();
  const save = useSaveRoom(propertyId, room?.id);
  const remove = useDeleteRoom();
  const initial = { name: room?.name ?? '', kind: room?.kind ?? 'other', floor: room?.floor ?? '', notes: room?.notes ?? '' };
  const form = useForm({
    schema: roomForm,
    initial,
    onSubmit: async (data) => {
      await save.mutateAsync({ ...data, floor: data.floor || null, notes: data.notes || null });
      toast.success(room ? 'Ambiente atualizado.' : 'Ambiente criado.');
      if (!room) form.reset(initial);
      onClose();
    },
  });
  const linked = room ? room.counts.equipment + room.counts.records + room.counts.openIssues : 0;

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={room ? 'Editar ambiente' : 'Novo ambiente'}
      description={room ? undefined : 'Um cômodo ou área do imóvel: "Banheiro da suíte", "Quintal", "Casa de máquinas".'}
    >
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <Field label="Nome" autoComplete="off" placeholder="Ex.: Banheiro da suíte" {...form.field('name')} />
        <div className="grid gap-5 sm:grid-cols-2">
          <SelectField label="Tipo" {...form.field('kind')}>
            {Object.entries(ROOM_KINDS).map(([key, text]) => (
              <option key={key} value={key}>
                {text}
              </option>
            ))}
          </SelectField>
          <Field label="Andar (opcional)" placeholder="Ex.: Térreo, superior" {...form.field('floor')} />
        </div>
        <TextareaField
          label="Observações (opcional)"
          rows={2}
          placeholder="Ex.: piso trocado em 2022, registro de água atrás da porta"
          {...form.field('notes')}
        />
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
          {room && (
            <Button
              variant="danger-outline"
              className="sm:mr-auto"
              loading={remove.isPending}
              onClick={async () => {
                const note = linked
                  ? ' Os equipamentos, serviços e solicitações ligados a ele continuam no imóvel, só sem ambiente.'
                  : '';
                if (!window.confirm(`Excluir o ambiente ${room.name}?${note}`)) return;
                try {
                  await remove.mutateAsync(room.id);
                  toast.success('Ambiente excluído.');
                  onDeleted();
                  onClose();
                } catch (err) {
                  toast.error(errorMessage(err));
                }
              }}
            >
              Excluir
            </Button>
          )}
          <Button variant="secondary" onClick={onClose} className={room ? '' : 'sm:ml-auto'}>
            Cancelar
          </Button>
          <Button type="submit" loading={form.submitting}>
            {room ? 'Salvar' : 'Criar'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

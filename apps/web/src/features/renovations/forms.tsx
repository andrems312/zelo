import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import {
  can,
  CATEGORIES,
  CONDO_APPROVALS,
  formatMoney,
  isoDateSchema,
  todayIn,
  type Category,
  type CondoApproval,
  type Renovation,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, SelectField, TextareaField } from '@/components/ui/field';
import { Alert } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { formatIsoDate } from '@/features/properties/ui';
import { propertyQuery } from '@/features/properties/queries';
import { centsToText, moneyText, ProviderSelect } from '@/features/records/fields';
import { documentsQuery } from '@/features/records/queries';
import { roomsQuery } from '@/features/rooms/queries';
import { useForm } from '@/lib/use-form';
import { useAddPayment, useCompleteRenovation, useSaveRenovation } from './queries';

function Actions({ onCancel, submitLabel, submitting }: { onCancel: () => void; submitLabel: string; submitting: boolean }) {
  return (
    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <Button variant="secondary" onClick={onCancel}>
        Cancelar
      </Button>
      <Button type="submit" loading={submitting}>
        {submitLabel}
      </Button>
    </div>
  );
}

const optionalDate = z.string().optional();

const renovationForm = z.object({
  title: z.string().trim().min(2, 'Dê um nome à reforma.').max(120, 'Use no máximo 120 caracteres.'),
  scope: z.string().max(4000, 'Escopo longo demais.').optional(),
  category: z.string(),
  status: z.string(),
  plannedStartOn: optionalDate,
  plannedEndOn: optionalDate,
  budgetCents: moneyText,
  providerId: z.string().optional(),
  technicalName: z.string().max(120, 'Nome longo demais.').optional(),
  technicalRegistry: z.string().max(40, 'Registro longo demais.').optional(),
  artNumber: z.string().max(60, 'Número longo demais.').optional(),
  artDocumentId: z.string().optional(),
  condoApproval: z.string(),
  condoDocumentId: z.string().optional(),
  condoDecidedOn: optionalDate,
  notes: z.string().max(2000, 'Observação longa demais.').optional(),
});

export function RenovationDialog({
  propertyId,
  renovation,
  onClose,
  onSaved,
}: {
  propertyId: string;
  renovation?: Renovation;
  onClose: () => void;
  onSaved?: (r: Renovation) => void;
}) {
  const toast = useToast();
  const save = useSaveRenovation(propertyId, renovation?.id);
  const rooms = useQuery(roomsQuery(propertyId));
  const docs = useQuery(documentsQuery(propertyId));
  const property = useQuery(propertyQuery(propertyId));
  const canBudget = property.data ? can(property.data.role, 'finance.edit') : false;
  const r = renovation;
  const form = useForm({
    schema: renovationForm.extend({ roomIds: z.array(z.string()) }),
    initial: {
      title: r?.title ?? '',
      scope: r?.scope ?? '',
      category: r?.category ?? 'finishes',
      status: r?.status === 'in_progress' ? 'in_progress' : 'planning',
      plannedStartOn: r?.plannedStartOn ?? '',
      plannedEndOn: r?.plannedEndOn ?? '',
      budgetCents: centsToText(r?.budgetCents ?? null),
      providerId: r?.provider?.id ?? '',
      technicalName: r?.technicalName ?? '',
      technicalRegistry: r?.technicalRegistry ?? '',
      artNumber: r?.artNumber ?? '',
      artDocumentId: r?.artDocument?.id ?? '',
      condoApproval: r?.condoApproval ?? 'not_needed',
      condoDocumentId: r?.condoDocument?.id ?? '',
      condoDecidedOn: r?.condoDecidedOn ?? '',
      notes: r?.notes ?? '',
      roomIds: r?.rooms.map((x) => x.id) ?? [],
    },
    onSubmit: async (v) => {
      const blank = (s: string | undefined) => (s ? s : null);
      const saved = await save.mutateAsync({
        title: v.title,
        scope: blank(v.scope),
        category: v.category as Category,
        ...((!r || r.status === 'planning' || r.status === 'in_progress') && { status: v.status as 'planning' | 'in_progress' }),
        plannedStartOn: blank(v.plannedStartOn),
        plannedEndOn: blank(v.plannedEndOn),
        budgetCents: v.budgetCents,
        providerId: blank(v.providerId),
        technicalName: blank(v.technicalName),
        technicalRegistry: blank(v.technicalRegistry),
        artNumber: blank(v.artNumber),
        artDocumentId: blank(v.artDocumentId),
        condoApproval: v.condoApproval as CondoApproval,
        condoDocumentId: blank(v.condoDocumentId),
        condoDecidedOn: blank(v.condoDecidedOn),
        notes: blank(v.notes),
        roomIds: v.roomIds,
      });
      toast.success(r ? 'Reforma atualizada.' : 'Reforma criada.');
      onSaved?.(saved);
      onClose();
    },
  });
  const docOptions = (docs.data ?? []).filter((d) => !d.archivedAt);
  const toggleRoom = (id: string) =>
    form.setValue('roomIds', form.values.roomIds.includes(id) ? form.values.roomIds.filter((x) => x !== id) : [...form.values.roomIds, id]);
  const canChangeStatus = !r || r.status === 'planning' || r.status === 'in_progress';

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title={r ? 'Editar reforma' : 'Nova reforma'}
      description={
        r
          ? undefined
          : 'O combinado da obra: o que vai ser feito, onde, quanto custa e quem responde por ela. Pagamentos e fotos você junta depois.'
      }
    >
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <Field label="Nome da reforma" autoComplete="off" placeholder="Ex.: Reforma da cozinha" {...form.field('title')} />
        <TextareaField
          label="Escopo (opcional)"
          rows={3}
          placeholder="O que vai ser feito: trocar o piso, refazer a elétrica, nova bancada…"
          {...form.field('scope')}
        />
        <div className="grid gap-5 sm:grid-cols-2">
          <SelectField label="Área principal" {...form.field('category')}>
            {Object.entries(CATEGORIES).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </SelectField>
          {canChangeStatus && (
            <SelectField label="Situação" {...form.field('status')}>
              <option value="planning">Planejando</option>
              <option value="in_progress">Em obra</option>
            </SelectField>
          )}
        </div>
        {(rooms.data?.length ?? 0) > 0 && (
          <fieldset>
            <legend className="text-sm font-medium text-stone-800">Ambientes</legend>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {rooms.data!.map((room) => {
                const on = form.values.roomIds.includes(room.id);
                return (
                  <button
                    key={room.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleRoom(room.id)}
                    className={
                      on
                        ? 'rounded-full bg-brand-700 px-3 py-1.5 text-sm font-medium text-white'
                        : 'rounded-full bg-white px-3 py-1.5 text-sm font-medium text-stone-700 ring-1 ring-stone-200 ring-inset hover:bg-stone-50'
                    }
                  >
                    {room.name}
                  </button>
                );
              })}
            </div>
          </fieldset>
        )}
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Início previsto (opcional)" type="date" {...form.field('plannedStartOn')} />
          <Field label="Fim previsto (opcional)" type="date" {...form.field('plannedEndOn')} />
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          {canBudget && (
            <Field
              label="Orçamento (R$, opcional)"
              inputMode="decimal"
              placeholder="0,00"
              hint="O planejado. O realizado vem dos pagamentos."
              {...form.field('budgetCents')}
            />
          )}
          <ProviderSelect
            propertyId={propertyId}
            label="Quem executa (opcional)"
            emptyLabel="Ainda não definido"
            value={form.values.providerId ?? ''}
            onChange={(id) => form.setValue('providerId', id)}
            error={form.errors.providerId}
          />
        </div>

        <fieldset className="space-y-4 rounded-xl bg-stone-50 p-4 ring-1 ring-stone-200 ring-inset">
          <legend className="sr-only">Responsável técnico</legend>
          <p className="text-sm font-medium text-stone-800">Responsável técnico e ART/RRT</p>
          <p className="-mt-3 text-[13px] text-stone-500">
            Obra que mexe em estrutura, elétrica, gás ou fachada pede engenheiro ou arquiteto com ART (CREA) ou RRT (CAU).
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Nome (opcional)" autoComplete="off" {...form.field('technicalName')} />
            <Field label="Registro (opcional)" autoComplete="off" placeholder="CREA-SP 123456" {...form.field('technicalRegistry')} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Número da ART/RRT (opcional)" autoComplete="off" {...form.field('artNumber')} />
            <SelectField label="Documento da ART/RRT" {...form.field('artDocumentId')}>
              <option value="">Nenhum</option>
              {docOptions.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))}
            </SelectField>
          </div>
        </fieldset>

        <fieldset className="space-y-4 rounded-xl bg-stone-50 p-4 ring-1 ring-stone-200 ring-inset">
          <legend className="sr-only">Condomínio</legend>
          <p className="text-sm font-medium text-stone-800">Aprovação do condomínio</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField label="Situação" {...form.field('condoApproval')}>
              {Object.entries(CONDO_APPROVALS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </SelectField>
            {(form.values.condoApproval === 'approved' || form.values.condoApproval === 'rejected') && (
              <Field label="Decidido em (opcional)" type="date" {...form.field('condoDecidedOn')} />
            )}
          </div>
          {form.values.condoApproval !== 'not_needed' && (
            <SelectField label="Documento (pedido ou aprovação)" {...form.field('condoDocumentId')}>
              <option value="">Nenhum</option>
              {docOptions.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))}
            </SelectField>
          )}
        </fieldset>

        <TextareaField label="Observações (opcional)" rows={2} {...form.field('notes')} />
        <Actions onCancel={onClose} submitting={form.submitting} submitLabel={r ? 'Salvar' : 'Criar reforma'} />
      </form>
    </Dialog>
  );
}

const paymentForm = z.object({
  title: z.string().trim().min(2, 'Descreva o pagamento.').max(120, 'Use no máximo 120 caracteres.'),
  amountCents: moneyText.refine((v) => v !== null && v > 0, { message: 'Informe o valor.' }),
  paid: z.boolean(),
  dueOn: isoDateSchema,
  paidOn: isoDateSchema,
});

export function PaymentDialog({ renovation, onClose }: { renovation: Renovation; onClose: () => void }) {
  const toast = useToast();
  const today = todayIn();
  const add = useAddPayment(renovation.id);
  const form = useForm({
    schema: paymentForm,
    initial: { title: '', amountCents: '', paid: true, dueOn: today, paidOn: today },
    onSubmit: async ({ title, amountCents, paid, dueOn, paidOn }) => {
      await add.mutateAsync({ title, amountCents: amountCents!, dueOn: paid ? paidOn : dueOn, paidOn: paid ? paidOn : null });
      toast.success(paid ? 'Pagamento lançado: já está em Gastos.' : 'Parcela lançada: aparece nas contas a pagar, com aviso.');
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Lançar pagamento"
      description="Sinal, parcela, material, mão de obra. Entra em Gastos na categoria Reforma."
    >
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <Field label="Descrição" autoComplete="off" placeholder="Ex.: Sinal da marcenaria" {...form.field('title')} />
        <Field label="Valor (R$)" inputMode="decimal" placeholder="0,00" {...form.field('amountCents')} />
        <Checkbox label="Já está pago" {...form.checkbox('paid')} />
        {form.values.paid ? (
          <Field label="Pago em" type="date" max={today} {...form.field('paidOn')} />
        ) : (
          <Field label="Vence em" type="date" hint="Avisamos 3 dias antes." {...form.field('dueOn')} />
        )}
        <Actions onCancel={onClose} submitting={form.submitting} submitLabel="Lançar" />
      </form>
    </Dialog>
  );
}

const completeForm = z.object({
  finishedOn: isoDateSchema,
  warrantyUntil: z.string().optional(),
  notes: z.string().max(2000, 'Observação longa demais.').optional(),
});

export function CompleteDialog({ renovation: r, onClose, onDone }: { renovation: Renovation; onClose: () => void; onDone: (recordId: string) => void }) {
  const toast = useToast();
  const today = todayIn();
  const complete = useCompleteRenovation(r.id);
  const form = useForm({
    schema: completeForm,
    initial: { finishedOn: today, warrantyUntil: '', notes: '' },
    onSubmit: async ({ finishedOn, warrantyUntil, notes }) => {
      const res = await complete.mutateAsync({ finishedOn, warrantyUntil: warrantyUntil || null, notes: notes || null });
      toast.success('Reforma concluída: o serviço entrou no Histórico e será selado.');
      onDone(res.recordId);
      onClose();
    },
  });
  const photos = r.photoCounts.before + r.photoCounts.after;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Concluir reforma"
      description="A reforma vira um serviço no Histórico do imóvel, selado como os outros. É ele que aparece no dossiê de venda."
    >
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <ul className="space-y-1.5 rounded-xl bg-stone-50 p-4 text-sm text-stone-700 ring-1 ring-stone-200 ring-inset">
          <li>
            Valor da obra no serviço:{' '}
            <strong>{r.paidCents + r.pendingCents ? formatMoney(r.paidCents + r.pendingCents) : 'sem pagamentos lançados'}</strong>
            {r.pendingCents > 0 && ` (inclui ${formatMoney(r.pendingCents)} a pagar, que continuam nas contas)`}
          </li>
          <li>
            Fotos: <strong>{r.photoCounts.before} de antes</strong> e <strong>{r.photoCounts.after} de depois</strong> vão para o serviço
            {r.photoCounts.during > 0 && `; as ${r.photoCounts.during} da obra ficam aqui na reforma`}.
          </li>
          {r.startedOn && <li>Obra desde {formatIsoDate(r.startedOn)}.</li>}
        </ul>
        {photos === 0 && <Alert tone="warning">Sem fotos de antes e depois. Dá para concluir assim, mas elas são a melhor prova da obra.</Alert>}
        {r.condoApproval === 'pending' && <Alert tone="warning">A aprovação do condomínio ainda está pendente.</Alert>}
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Concluída em" type="date" max={today} {...form.field('finishedOn')} />
          <Field label="Garantia até (opcional)" type="date" hint="O prazo dado por quem executou." {...form.field('warrantyUntil')} />
        </div>
        <TextareaField label="Observações (opcional)" rows={2} placeholder="Como ficou, o que trocou, cuidados…" {...form.field('notes')} />
        <p className="text-[13px] text-stone-500">Você tem 48 horas para corrigir. Depois o serviço é selado.</p>
        <Actions onCancel={onClose} submitting={form.submitting} submitLabel="Concluir e registrar" />
      </form>
    </Dialog>
  );
}

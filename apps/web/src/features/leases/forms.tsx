import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { z } from 'zod';
import {
  ADJUSTMENT_INDEXES,
  GUARANTEE_KINDS,
  INSPECTION_KINDS,
  formatMoney,
  monthLabel,
  monthOf,
  registryLabel,
  todayIn,
  type AdjustmentIndex,
  type GuaranteeKind,
  type InspectionKind,
  type Lease,
  type LeaseDetail,
  type RentMonth,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, SelectField, TextareaField } from '@/components/ui/field';
import { Alert } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { propertyTasksQuery } from '@/features/properties/queries';
import { formatIsoDate } from '@/features/properties/ui';
import { centsToText, moneyText } from '@/features/records/fields';
import { documentsQuery } from '@/features/records/queries';
import { roomsQuery } from '@/features/rooms/queries';
import { errorMessage } from '@/lib/api';
import { useForm } from '@/lib/use-form';
import { useCreateInspection, useLeaseAction, useSaveLease, useSaveTenantDuties } from './queries';
import { useCurrentUser } from '@/features/auth/queries';
import { myProfessionalProfileQuery } from '@/features/professionals/queries';

const today = () => todayIn();
const blank = (s: string | undefined) => (s && s.trim() ? s.trim() : null);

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

const requiredMoney = moneyText.refine((v) => v !== null && v > 0, 'Informe o valor.');
const date = z.string().min(1, 'Informe a data.');

const leaseForm = z.object({
  tenantName: z.string().trim().min(2, 'Informe o nome do inquilino.').max(120, 'Use no máximo 120 caracteres.'),
  tenantEmail: z.union([z.literal(''), z.email('E-mail inválido.')]).optional(),
  tenantPhone: z.string().max(30, 'Telefone longo demais.').optional(),
  startsOn: date,
  endsOn: z.string().optional(),
  firstDueOn: date,
  rentCents: moneyText,
  adjustmentIndex: z.string(),
  adjustmentNotes: z.string().max(300, 'Texto longo demais.').optional(),
  guaranteeKind: z.string(),
  guaranteeCents: moneyText,
  guaranteeNotes: z.string().max(500, 'Texto longo demais.').optional(),
  contractDocumentId: z.string().optional(),
  notes: z.string().max(2000, 'Observação longa demais.').optional(),
});

/** Cadastro e edição do contrato. O valor muda depois pelo reajuste, com o mês em que passa a valer. */
export function LeaseDialog({ propertyId, lease, onClose }: { propertyId: string; lease?: Lease; onClose: () => void }) {
  const toast = useToast();
  const save = useSaveLease(propertyId, lease?.id);
  const docs = useQuery(documentsQuery(propertyId));
  const l = lease;
  const form = useForm({
    schema: l ? leaseForm : leaseForm.extend({ rentCents: requiredMoney }),
    initial: {
      tenantName: l?.tenantName ?? '',
      tenantEmail: l?.tenantEmail ?? '',
      tenantPhone: l?.tenantPhone ?? '',
      startsOn: l?.startsOn ?? today(),
      endsOn: l?.endsOn ?? '',
      firstDueOn: l?.firstDueOn ?? '',
      rentCents: centsToText(l?.rentCents ?? null),
      adjustmentIndex: l?.adjustmentIndex ?? 'igpm',
      adjustmentNotes: l?.adjustmentNotes ?? '',
      guaranteeKind: l?.guaranteeKind ?? 'none',
      guaranteeCents: centsToText(l?.guaranteeCents ?? null),
      guaranteeNotes: l?.guaranteeNotes ?? '',
      contractDocumentId: l?.contractDocument?.id ?? '',
      notes: l?.notes ?? '',
    },
    onSubmit: async (v) => {
      const common = {
        tenantName: v.tenantName,
        tenantEmail: blank(v.tenantEmail),
        tenantPhone: blank(v.tenantPhone),
        startsOn: v.startsOn,
        endsOn: blank(v.endsOn),
        firstDueOn: v.firstDueOn,
        adjustmentIndex: v.adjustmentIndex as AdjustmentIndex,
        adjustmentNotes: blank(v.adjustmentNotes),
        guaranteeKind: v.guaranteeKind as GuaranteeKind,
        guaranteeCents: v.guaranteeKind === 'none' ? null : v.guaranteeCents,
        guaranteeNotes: v.guaranteeKind === 'none' ? null : blank(v.guaranteeNotes),
        contractDocumentId: blank(v.contractDocumentId),
        notes: blank(v.notes),
      };
      await save.mutateAsync(l ? common : { ...common, rentCents: v.rentCents! });
      toast.success(l ? 'Contrato atualizado.' : 'Contrato cadastrado.');
      onClose();
    },
  });
  const docOptions = (docs.data ?? []).filter((d) => !d.archivedAt);

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title={l ? 'Editar contrato' : 'Novo contrato de locação'}
      description={
        l
          ? undefined
          : 'O combinado com o inquilino. O Zelo não cobra o aluguel: você marca aqui cada mês que receber, e ele entra no financeiro do imóvel.'
      }
    >
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <Field label="Nome do inquilino" autoComplete="off" {...form.field('tenantName')} />
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="E-mail (opcional)" type="email" inputMode="email" autoComplete="off" {...form.field('tenantEmail')} />
          <Field label="Telefone (opcional)" type="tel" inputMode="tel" autoComplete="off" {...form.field('tenantPhone')} />
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Início da locação" type="date" {...form.field('startsOn')} />
          <Field label="Fim do prazo (opcional)" type="date" hint="Depois dele, a locação segue até você encerrar." {...form.field('endsOn')} />
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Primeiro vencimento" type="date" hint="Os seguintes caem no mesmo dia de cada mês." {...form.field('firstDueOn')} />
          {l ? (
            <div>
              <p className="text-sm font-medium text-stone-800">Aluguel</p>
              <p className="mt-2 text-sm text-stone-600">
                {formatMoney(l.rentCents)} por mês. Para mudar o valor, use <strong>Reajustar</strong> no contrato.
              </p>
            </div>
          ) : (
            <Field label="Aluguel (R$ por mês)" inputMode="decimal" placeholder="0,00" {...form.field('rentCents')} />
          )}
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <SelectField label="Reajuste" {...form.field('adjustmentIndex')}>
            {Object.entries(ADJUSTMENT_INDEXES).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </SelectField>
          {form.values.adjustmentIndex !== 'none' && (
            <Field label="Como reajusta (opcional)" placeholder="Ex.: anual, no aniversário do contrato" {...form.field('adjustmentNotes')} />
          )}
        </div>
        <fieldset className="space-y-4 rounded-xl bg-stone-50 p-4 ring-1 ring-stone-200 ring-inset">
          <legend className="sr-only">Garantia</legend>
          <p className="text-sm font-medium text-stone-800">Garantia</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField label="Tipo" {...form.field('guaranteeKind')}>
              {Object.entries(GUARANTEE_KINDS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </SelectField>
            {form.values.guaranteeKind !== 'none' && form.values.guaranteeKind !== 'guarantor' && (
              <Field label="Valor (R$, opcional)" inputMode="decimal" placeholder="0,00" {...form.field('guaranteeCents')} />
            )}
          </div>
          {form.values.guaranteeKind !== 'none' && (
            <Field
              label="Detalhes (opcional)"
              placeholder={form.values.guaranteeKind === 'guarantor' ? 'Nome e contato do fiador' : 'Seguradora, apólice, conta da caução…'}
              {...form.field('guaranteeNotes')}
            />
          )}
        </fieldset>
        <SelectField label="Contrato assinado (documento)" hint="Guarde o PDF em Documentos e ligue aqui." {...form.field('contractDocumentId')}>
          <option value="">Nenhum</option>
          {docOptions.map((d) => (
            <option key={d.id} value={d.id}>
              {d.title}
            </option>
          ))}
        </SelectField>
        <TextareaField label="Observações (opcional)" rows={2} {...form.field('notes')} />
        <Actions onCancel={onClose} submitLabel={l ? 'Salvar' : 'Cadastrar contrato'} submitting={form.submitting} />
      </form>
    </Dialog>
  );
}

/** Marca um mês como recebido: o valor que entrou de fato e o dia. */
export function ReceiveRentDialog({ lease, month, onClose }: { lease: LeaseDetail; month: RentMonth; onClose: () => void }) {
  const toast = useToast();
  const { receive } = useLeaseAction(lease.id);
  const form = useForm({
    schema: z.object({ amountCents: requiredMoney, receivedOn: date }),
    initial: { amountCents: centsToText(month.expectedCents), receivedOn: month.dueOn < today() ? month.dueOn : today() },
    onSubmit: async (v) => {
      await receive.mutateAsync({ month: month.month, amountCents: v.amountCents!, receivedOn: v.receivedOn });
      toast.success(`Aluguel de ${monthLabel(month.month)} marcado como recebido.`);
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Aluguel de ${monthLabel(month.month)}`}
      description={`Vencimento em ${formatIsoDate(month.dueOn)} · previsto ${formatMoney(month.expectedCents)}. Vira uma entrada “Aluguel” no financeiro.`}
    >
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Valor recebido (R$)" inputMode="decimal" hint="Com desconto, multa ou parcial, ponha o que entrou." {...form.field('amountCents')} />
          <Field label="Recebido em" type="date" max={today()} {...form.field('receivedOn')} />
        </div>
        <Actions onCancel={onClose} submitLabel="Marcar como recebido" submitting={form.submitting} />
      </form>
    </Dialog>
  );
}

/** Reajuste: o valor novo e o mês em que passa a valer. Os meses anteriores ficam como estavam. */
export function AdjustRentDialog({ lease, onClose }: { lease: LeaseDetail; onClose: () => void }) {
  const toast = useToast();
  const { adjust } = useLeaseAction(lease.id);
  const suggested = lease.nextAdjustmentOn ? monthOf(lease.nextAdjustmentOn) : monthOf(today());
  const form = useForm({
    schema: z.object({ rentCents: requiredMoney, fromMonth: z.string().regex(/^\d{4}-\d{2}$/, 'Escolha o mês.') }),
    initial: { rentCents: centsToText(lease.rentCents), fromMonth: suggested },
    onSubmit: async (v) => {
      await adjust.mutateAsync({ rentCents: v.rentCents!, fromMonth: v.fromMonth });
      toast.success(`Aluguel de ${formatMoney(v.rentCents!)} a partir de ${monthLabel(v.fromMonth)}.`);
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Reajustar o aluguel"
      description={`Hoje: ${formatMoney(lease.rentCents)} (${ADJUSTMENT_INDEXES[lease.adjustmentIndex]}). O Zelo não calcula o índice: informe o valor novo já reajustado.`}
    >
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Novo valor (R$ por mês)" inputMode="decimal" {...form.field('rentCents')} />
          <Field label="A partir do mês" type="month" {...form.field('fromMonth')} />
        </div>
        <Actions onCancel={onClose} submitLabel="Reajustar" submitting={form.submitting} />
      </form>
    </Dialog>
  );
}

/** Encerra: o inquilino perde o acesso; o contrato, os recebimentos e as vistorias ficam no histórico. */
export function EndLeaseDialog({ lease, onClose }: { lease: LeaseDetail; onClose: () => void }) {
  const toast = useToast();
  const { end } = useLeaseAction(lease.id);
  const hasExit = lease.inspections.some((i) => i.kind === 'move_out' && i.status === 'done');
  const form = useForm({
    schema: z.object({ endedOn: date, reason: z.string().max(500, 'Texto longo demais.').optional() }),
    initial: { endedOn: today(), reason: '' },
    onSubmit: async (v) => {
      await end.mutateAsync({ endedOn: v.endedOn, reason: blank(v.reason) });
      toast.success('Locação encerrada.');
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Encerrar a locação">
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        {!hasExit && (
          <Alert tone="warning" title="Ainda sem vistoria de saída">
            Faça a vistoria de saída antes de encerrar: ela compara item por item com a de entrada e é a sua prova na devolução da
            garantia.
          </Alert>
        )}
        <p className="text-sm text-stone-600">
          {lease.access.status === 'active'
            ? `${lease.access.name ?? lease.tenantName} deixa de ver o imóvel no Zelo. `
            : ''}
          O contrato, os aluguéis recebidos e as vistorias ficam guardados.
        </p>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Encerrada em" type="date" {...form.field('endedOn')} />
        </div>
        <TextareaField label="Motivo (opcional)" rows={2} placeholder="Ex.: fim do prazo, entrega das chaves" {...form.field('reason')} />
        <Actions onCancel={onClose} submitLabel="Encerrar locação" submitting={form.submitting} />
      </form>
    </Dialog>
  );
}

/** Convida o inquilino para o Zelo: ele vê o manual, o contrato, as vistorias e o que é com ele. */
export function InviteTenantDialog({ lease, onClose }: { lease: LeaseDetail; onClose: () => void }) {
  const toast = useToast();
  const { invite } = useLeaseAction(lease.id);
  const form = useForm({
    schema: z.object({ email: z.email('Informe um e-mail válido.') }),
    initial: { email: lease.access.email ?? lease.tenantEmail ?? '' },
    onSubmit: async (v) => {
      await invite.mutateAsync(v.email);
      toast.success(`Convite enviado para ${v.email}.`);
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Convidar o inquilino"
      description="Ele vê o manual do imóvel, o contrato, as vistorias e as tarefas que ficam com ele, e abre solicitações. Não vê o financeiro, os documentos nem o histórico."
    >
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <Field label="E-mail do inquilino" type="email" inputMode="email" autoComplete="off" {...form.field('email')} />
        <Actions onCancel={onClose} submitLabel="Enviar convite" submitting={form.submitting} />
      </form>
    </Dialog>
  );
}

/**
 * Quem cuida do quê: o proprietário marca as tarefas do plano que ficam com o inquilino. Não há
 * sugestão automática: vale o que está no contrato.
 */
export function TenantDutiesDialog({ propertyId, onClose }: { propertyId: string; onClose: () => void }) {
  const toast = useToast();
  const tasks = useQuery(propertyTasksQuery(propertyId));
  const save = useSaveTenantDuties(propertyId);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const chosen = picked ?? new Set((tasks.data ?? []).filter((t) => t.tenantDuty).map((t) => t.id));
  const toggle = (id: string) => {
    const next = new Set(chosen);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next);
  };
  async function submit() {
    try {
      await save.mutateAsync([...chosen]);
      toast.success(chosen.size === 1 ? '1 tarefa fica com o inquilino.' : `${chosen.size} tarefas ficam com o inquilino.`);
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title="Quem cuida do quê"
      description="Marque as tarefas do plano que ficam com o inquilino. Ele passa a vê-las e a receber os lembretes; o resto continua com você."
    >
      <div className="space-y-4">
        <Alert tone="info">
          Siga o que está no contrato. Em geral, o desgaste do dia a dia fica com quem mora e a estrutura com o proprietário,
          mas cada contrato pode combinar diferente.
        </Alert>
        {tasks.isPending ? (
          <p className="text-sm text-stone-500">Carregando tarefas…</p>
        ) : (tasks.data ?? []).length === 0 ? (
          <p className="text-sm text-stone-500">O plano deste imóvel ainda não tem tarefas.</p>
        ) : (
          <ul className="max-h-[50vh] divide-y divide-stone-100 overflow-y-auto rounded-xl ring-1 ring-stone-200">
            {tasks.data!.map((t) => (
              <li key={t.id} className="px-3 py-2.5">
                <Checkbox label={t.title} checked={chosen.has(t.id)} onChange={() => toggle(t.id)} />
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button onClick={submit} loading={save.isPending} disabled={tasks.isPending}>
            Salvar divisão
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** Nova vistoria: ambientes a vistoriar (a de saída repete os itens da de entrada). */
export function NewInspectionDialog({
  propertyId,
  lease,
  defaultKind,
  onClose,
}: {
  propertyId: string;
  lease: LeaseDetail | null;
  defaultKind: InspectionKind;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const create = useCreateInspection(propertyId);
  const rooms = useQuery(roomsQuery(propertyId));
  const me = useCurrentUser();
  const profile = useQuery(myProfessionalProfileQuery);
  const hasEntry = lease?.inspections.some((i) => i.kind === 'move_in') ?? false;
  const myRegistry = profile.data ? registryLabel(profile.data) : null;
  const form = useForm({
    schema: z.object({
      kind: z.string(),
      performedOn: date,
      inspectorName: z.string().max(120, 'Nome longo demais.').optional(),
      technicalRegistry: z.string().max(40, 'Registro longo demais.').optional(),
      artNumber: z.string().max(60, 'Número longo demais.').optional(),
      roomIds: z.array(z.string()),
    }),
    initial: {
      kind: defaultKind,
      performedOn: today(),
      // O laudo sai assinado: quem tem perfil profissional já vem preenchido.
      inspectorName: defaultKind === 'technical' && profile.data ? me.name : '',
      technicalRegistry: myRegistry ?? '',
      artNumber: '',
      roomIds: [] as string[],
    },
    onSubmit: async (v) => {
      const technical = v.kind === 'technical';
      const created = await create.mutateAsync({
        kind: v.kind as InspectionKind,
        performedOn: v.performedOn,
        inspectorName: blank(v.inspectorName),
        technicalRegistry: technical ? blank(v.technicalRegistry) : null,
        artNumber: technical ? blank(v.artNumber) : null,
        // A inspeção técnica é do imóvel, não do contrato.
        leaseId: technical ? null : (lease?.id ?? null),
        roomIds: v.roomIds,
      });
      onClose();
      void navigate({ to: '/app/vistorias/$inspectionId', params: { inspectionId: created.id } });
    },
  });
  const copiesEntry = form.values.kind === 'move_out' && hasEntry;
  const technical = form.values.kind === 'technical';
  const toggleRoom = (id: string) =>
    form.setValue('roomIds', form.values.roomIds.includes(id) ? form.values.roomIds.filter((x) => x !== id) : [...form.values.roomIds, id]);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={technical ? 'Nova inspeção técnica' : 'Nova vistoria'}
      description={
        technical
          ? 'Laudo por ambiente e por sistema, com fotos e a classificação de risco de cada problema. Os críticos e médios viram solicitações.'
          : 'Ambiente por ambiente, com o estado de cada item e fotos. Ao finalizar, a vistoria ganha uma impressão digital e não muda mais.'
      }
    >
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <div className="grid gap-5 sm:grid-cols-2">
          <SelectField label="Tipo" {...form.field('kind')}>
            {Object.entries(INSPECTION_KINDS)
              .filter(([k]) => lease || k === 'routine' || k === 'technical')
              .map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
          </SelectField>
          <Field label="Data" type="date" {...form.field('performedOn')} />
        </div>
        <Field
          label={technical ? 'Responsável técnico' : 'Quem vistoria (opcional)'}
          autoComplete="off"
          placeholder={technical ? 'Nome de quem assina o laudo' : 'Seu nome ou o da imobiliária'}
          {...form.field('inspectorName')}
        />
        {technical && (
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Registro (CREA, CAU)" autoComplete="off" placeholder="CREA-SP 5061234567" {...form.field('technicalRegistry')} />
            <Field label="ART ou RRT (opcional)" autoComplete="off" inputMode="numeric" {...form.field('artNumber')} />
          </div>
        )}
        {copiesEntry ? (
          <Alert tone="info">A vistoria de saída repete os itens da de entrada, para comparar lado a lado.</Alert>
        ) : (
          (rooms.data?.length ?? 0) > 0 && (
            <fieldset>
              <legend className="text-sm font-medium text-stone-800">Ambientes</legend>
              <p className="mt-0.5 text-[13px] text-stone-500">
                {technical
                  ? 'Nenhum marcado = todos. O bloco “Sistemas” (estrutura, impermeabilização, instalações) entra sempre.'
                  : 'Nenhum marcado = todos. Os itens “Gerais” (chaves, medidores) entram sempre.'}
              </p>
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
          )
        )}
        <Actions onCancel={onClose} submitLabel={technical ? 'Começar inspeção' : 'Começar vistoria'} submitting={form.submitting} />
      </form>
    </Dialog>
  );
}

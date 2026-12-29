import { z } from 'zod';
import {
  EXPENSE_CATEGORIES,
  FINANCE_CATEGORIES,
  RECURRENCE_MONTHS,
  formatMoney,
  isoDateSchema,
  todayIn,
  type Attachment,
  type Expense,
  type ExpenseCategory,
  type FinanceCategory,
  type FinanceOverview,
  type RecurrenceMonths,
  type RecurringExpense,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, SelectField, TextareaField } from '@/components/ui/field';
import { Alert } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { formatIsoDate } from '@/features/properties/ui';
import { AttachmentGallery, InstantUpload } from '@/features/records/attachments';
import { centsToText, moneyText } from '@/features/records/fields';
import { errorMessage } from '@/lib/api';
import { useForm } from '@/lib/use-form';
import {
  useDeleteExpense,
  useDeleteRecurring,
  usePayExpense,
  useSaveBudget,
  useSaveExpense,
  useSaveRecurring,
} from './queries';

/** Valor obrigatório e maior que zero. */
const requiredMoney = moneyText.refine((v) => v !== null && v > 0, { message: 'Informe o valor.' });

function Actions({
  onCancel,
  submitLabel,
  submitting,
  danger,
}: {
  onCancel: () => void;
  submitLabel: string;
  submitting: boolean;
  danger?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
      {danger}
      <Button variant="secondary" onClick={onCancel} className={danger ? '' : 'sm:ml-auto'}>
        Cancelar
      </Button>
      <Button type="submit" loading={submitting}>
        {submitLabel}
      </Button>
    </div>
  );
}

function CategorySelect(props: ReturnType<ReturnType<typeof useForm>['field']>) {
  return (
    <SelectField label="Categoria" hint="Consertos e reformas entram pelo Histórico, com o valor pago." {...props}>
      {EXPENSE_CATEGORIES.map((c) => (
        <option key={c} value={c}>
          {FINANCE_CATEGORIES[c]}
        </option>
      ))}
    </SelectField>
  );
}

// ---------------------------------------------------------------------------
// Despesa ou conta avulsa
// ---------------------------------------------------------------------------

const expenseForm = z.object({
  title: z.string().trim().min(2, 'Use pelo menos 2 caracteres.').max(80, 'Use no máximo 80 caracteres.'),
  category: z.string(),
  amountCents: requiredMoney,
  dueOn: isoDateSchema,
  paid: z.boolean(),
  paidOn: z.string().optional(),
  notes: z.string().max(500, 'Observação longa demais.').optional(),
});

export function ExpenseDialog({
  propertyId,
  expense,
  attachments,
  onClose,
}: {
  propertyId: string;
  expense?: Expense;
  attachments?: Attachment[];
  onClose: () => void;
}) {
  const toast = useToast();
  const today = todayIn();
  const save = useSaveExpense(propertyId, expense?.id);
  const remove = useDeleteExpense();
  const form = useForm({
    schema: expenseForm,
    initial: {
      title: expense?.title ?? '',
      category: expense?.category ?? 'condo',
      amountCents: centsToText(expense?.amountCents ?? null),
      dueOn: expense?.dueOn ?? today,
      paid: expense ? expense.paidOn !== null : true,
      paidOn: expense?.paidOn ?? today,
      notes: expense?.notes ?? '',
    },
    onSubmit: async ({ paid, paidOn, amountCents, category, notes, dueOn, ...data }) => {
      const paidDay = paid ? paidOn || today : null;
      await save.mutateAsync({
        ...data,
        category: category as ExpenseCategory,
        amountCents: amountCents!,
        // Paga sem vencimento: vale o dia do pagamento (numa conta já existente, o vencimento fica).
        dueOn: paidDay && !expense ? paidDay : dueOn,
        paidOn: paidDay,
        notes: notes || null,
      });
      toast.success(expense ? 'Despesa atualizada.' : paid ? 'Despesa lançada.' : 'Conta a pagar cadastrada.');
      onClose();
    },
  });
  const paid = form.values.paid;

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={expense ? 'Editar despesa' : 'Nova despesa'}
      description={
        expense?.recurringId
          ? 'Esta conta vem de uma conta recorrente: a mudança vale só para ela.'
          : expense
            ? undefined
            : 'Condomínio, IPTU, seguro, contas de consumo, faxina, móveis… Serviços e consertos ficam no Histórico.'
      }
    >
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <Field label="Descrição" autoComplete="off" placeholder="Ex.: IPTU 2027 (cota única)" {...form.field('title')} />
        <div className="grid gap-5 sm:grid-cols-2">
          <CategorySelect {...form.field('category')} />
          <Field label="Valor (R$)" inputMode="decimal" placeholder="0,00" {...form.field('amountCents')} />
        </div>
        <Checkbox label="Já está paga" {...form.checkbox('paid')} />
        {paid ? (
          <Field label="Pago em" type="date" max={today} {...form.field('paidOn')} />
        ) : (
          <Field label="Vence em" type="date" hint="Avisamos 3 dias antes e, se atrasar, de novo." {...form.field('dueOn')} />
        )}
        <TextareaField label="Observações (opcional)" rows={2} {...form.field('notes')} />
        {expense && (
          <section className="space-y-2" aria-labelledby="expense-files">
            <h3 id="expense-files" className="text-sm font-medium text-stone-800">
              Comprovantes
            </h3>
            <AttachmentGallery attachments={attachments ?? expense.attachments} canDelete />
            <InstantUpload
              propertyId={propertyId}
              target={{ expenseId: expense.id }}
              existingCount={(attachments ?? expense.attachments).length}
              hint="Boleto pago, nota ou recibo: ajuda no imposto de renda."
            />
          </section>
        )}
        <Actions
          onCancel={onClose}
          submitting={form.submitting}
          submitLabel={expense ? 'Salvar' : paid ? 'Lançar despesa' : 'Cadastrar conta'}
          danger={
            expense && (
              <Button
                variant="danger-outline"
                className="sm:mr-auto"
                loading={remove.isPending}
                onClick={async () => {
                  if (!window.confirm(`Excluir “${expense.title}” (${formatMoney(expense.amountCents)})?`)) return;
                  try {
                    await remove.mutateAsync(expense.id);
                    toast.success('Despesa excluída.');
                    onClose();
                  } catch (err) {
                    toast.error(errorMessage(err));
                  }
                }}
              >
                Excluir
              </Button>
            )
          }
        />
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Pagar uma conta
// ---------------------------------------------------------------------------

const payForm = z.object({ paidOn: isoDateSchema, amountCents: requiredMoney });

export function PayDialog({ expense, onClose }: { expense: Expense; onClose: () => void }) {
  const toast = useToast();
  const today = todayIn();
  const pay = usePayExpense();
  const form = useForm({
    schema: payForm,
    initial: { paidOn: today, amountCents: centsToText(expense.amountCents) },
    onSubmit: async ({ paidOn, amountCents }) => {
      await pay.mutateAsync({ id: expense.id, paidOn, amountCents: amountCents! });
      toast.success(`“${expense.title}” marcada como paga.`);
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`Pagar: ${expense.title}`} description={`Vencimento em ${formatIsoDate(expense.dueOn)}.`}>
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Pago em" type="date" max={today} {...form.field('paidOn')} />
          <Field
            label="Valor pago (R$)"
            inputMode="decimal"
            hint={expense.recurringId ? 'A conta variou? Ajuste aqui: as próximas seguem o valor de sempre.' : undefined}
            {...form.field('amountCents')}
          />
        </div>
        <Actions onCancel={onClose} submitting={form.submitting} submitLabel="Marcar como paga" />
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Conta recorrente
// ---------------------------------------------------------------------------

const recurringForm = z.object({
  title: z.string().trim().min(2, 'Use pelo menos 2 caracteres.').max(80, 'Use no máximo 80 caracteres.'),
  category: z.string(),
  amountCents: requiredMoney,
  intervalMonths: z.string(),
  firstDueOn: isoDateSchema,
  endsOn: z.string().optional(),
  remindDays: z.string().regex(/^\d{1,2}$/, 'Use de 0 a 30 dias.'),
  notes: z.string().max(500, 'Observação longa demais.').optional(),
});

export function RecurringDialog({ propertyId, rule, onClose }: { propertyId: string; rule?: RecurringExpense; onClose: () => void }) {
  const toast = useToast();
  const save = useSaveRecurring(propertyId, rule?.id);
  const remove = useDeleteRecurring();
  const form = useForm({
    schema: recurringForm,
    initial: {
      title: rule?.title ?? '',
      category: rule?.category ?? 'condo',
      amountCents: centsToText(rule?.amountCents ?? null),
      intervalMonths: String(rule?.intervalMonths ?? 1),
      firstDueOn: rule?.firstDueOn ?? todayIn(),
      endsOn: rule?.endsOn ?? '',
      remindDays: String(rule?.remindDays ?? 3),
      notes: rule?.notes ?? '',
    },
    onSubmit: async ({ amountCents, intervalMonths, remindDays, endsOn, notes, category, ...data }) => {
      await save.mutateAsync({
        ...data,
        category: category as ExpenseCategory,
        amountCents: amountCents!,
        intervalMonths: Number(intervalMonths) as RecurrenceMonths,
        remindDays: Number(remindDays),
        endsOn: endsOn || null,
        notes: notes || null,
      });
      toast.success(rule ? 'Conta recorrente atualizada.' : 'Conta recorrente cadastrada: as próximas aparecem nas contas a pagar.');
      onClose();
    },
  });

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={rule ? 'Editar conta recorrente' : 'Nova conta recorrente'}
      description={
        rule
          ? 'Novo valor ou nome vale para as contas ainda não pagas. Nova data ou frequência refaz as próximas. As pagas não mudam.'
          : 'Condomínio, parcelas do IPTU, seguro anual, internet… Cada vencimento vira uma conta a pagar 45 dias antes.'
      }
    >
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <Field label="Descrição" autoComplete="off" placeholder="Ex.: Condomínio" {...form.field('title')} />
        <div className="grid gap-5 sm:grid-cols-2">
          <CategorySelect {...form.field('category')} />
          <Field
            label="Valor de cada vez (R$)"
            inputMode="decimal"
            placeholder="0,00"
            hint="Se varia, use a média: dá para ajustar ao pagar."
            {...form.field('amountCents')}
          />
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <SelectField label="Frequência" {...form.field('intervalMonths')}>
            {Object.entries(RECURRENCE_MONTHS).map(([months, label]) => (
              <option key={months} value={months}>
                {label}
              </option>
            ))}
          </SelectField>
          <Field label={rule ? 'Primeiro vencimento' : 'Próximo vencimento'} type="date" {...form.field('firstDueOn')} />
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Termina em (opcional)" type="date" hint="Ex.: a última parcela do IPTU." {...form.field('endsOn')} />
          <Field label="Avisar quantos dias antes" inputMode="numeric" {...form.field('remindDays')} />
        </div>
        <TextareaField label="Observações (opcional)" rows={2} {...form.field('notes')} />
        <Actions
          onCancel={onClose}
          submitting={form.submitting}
          submitLabel={rule ? 'Salvar' : 'Cadastrar'}
          danger={
            rule && (
              <Button
                variant="danger-outline"
                className="sm:mr-auto"
                loading={remove.isPending}
                onClick={async () => {
                  if (!window.confirm(`Encerrar “${rule.title}”? As contas não pagas saem; as pagas continuam no histórico.`)) return;
                  try {
                    await remove.mutateAsync(rule.id);
                    toast.success('Conta recorrente encerrada.');
                    onClose();
                  } catch (err) {
                    toast.error(errorMessage(err));
                  }
                }}
              >
                Encerrar
              </Button>
            )
          }
        />
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Orçamento do ano
// ---------------------------------------------------------------------------

const CATEGORY_KEYS = Object.keys(FINANCE_CATEGORIES) as FinanceCategory[];
const budgetForm = z.object(Object.fromEntries(CATEGORY_KEYS.map((c) => [c, moneyText])) as Record<FinanceCategory, typeof moneyText>);

export function BudgetDialog({
  propertyId,
  overview,
  lastYear,
  onClose,
}: {
  propertyId: string;
  overview: FinanceOverview;
  /** Gasto do ano anterior por categoria, como referência. */
  lastYear?: FinanceOverview;
  onClose: () => void;
}) {
  const toast = useToast();
  const save = useSaveBudget(propertyId);
  const current = new Map(overview.byCategory.map((c) => [c.category, c]));
  const previous = new Map(lastYear?.byCategory.map((c) => [c.category, c.spentCents]) ?? []);
  const form = useForm({
    schema: budgetForm,
    initial: Object.fromEntries(CATEGORY_KEYS.map((c) => [c, centsToText(current.get(c)?.budgetCents ?? null)])) as Record<
      FinanceCategory,
      string
    >,
    onSubmit: async (data) => {
      await save.mutateAsync({
        year: overview.year,
        items: CATEGORY_KEYS.map((category) => ({ category, amountCents: data[category] ?? null })),
      });
      toast.success(`Orçamento de ${overview.year} salvo.`);
      onClose();
    },
  });

  return (
    <Dialog
      open
      size="lg"
      onOpenChange={(o) => !o && onClose()}
      title={`Orçamento de ${overview.year}`}
      description="Quanto você pretende gastar no ano em cada categoria. Deixe em branco o que não quer acompanhar."
    >
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <div className="grid gap-x-5 gap-y-4 sm:grid-cols-2">
          {CATEGORY_KEYS.map((c) => {
            const spent = current.get(c)?.spentCents ?? 0;
            const before = previous.get(c);
            const hint = [spent > 0 && `Gasto até agora: ${formatMoney(spent)}`, before && `em ${overview.year - 1}: ${formatMoney(before)}`]
              .filter(Boolean)
              .join(' · ');
            return (
              <Field
                key={c}
                label={`${FINANCE_CATEGORIES[c]} (R$)`}
                inputMode="decimal"
                placeholder="—"
                hint={hint || undefined}
                {...form.field(c)}
              />
            );
          })}
        </div>
        <Actions onCancel={onClose} submitting={form.submitting} submitLabel="Salvar orçamento" />
      </form>
    </Dialog>
  );
}


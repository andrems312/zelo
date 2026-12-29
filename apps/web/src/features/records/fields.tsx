import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Star } from 'lucide-react';
import { z } from 'zod';
import {
  CATEGORIES,
  RECORD_KINDS,
  addMonths,
  parseMoney,
  providerInput,
  type Category,
  type IsoDate,
  type MaintenanceTask,
  type Provider,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, SelectField, TextareaField } from '@/components/ui/field';
import { Alert } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useForm } from '@/lib/use-form';
import { propertyTasksQuery } from '@/features/properties/queries';
import { roomsQuery } from '@/features/rooms/queries';
import { equipmentQuery, providersQuery, useDeleteProvider, useSaveProvider } from './queries';

// ---------------------------------------------------------------------------
// Dinheiro
// ---------------------------------------------------------------------------

/** Texto digitado ("1.234,56") para centavos, com mensagem amigável. */
export const moneyText = z
  .string()
  .optional()
  .transform((v, ctx) => {
    const cents = parseMoney(v ?? '');
    if (Number.isNaN(cents)) {
      ctx.addIssue({ code: 'custom', message: 'Informe um valor como 180,00.' });
      return z.NEVER;
    }
    return cents;
  });

export function centsToText(cents: number | null) {
  if (cents === null) return '';
  return (cents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// ---------------------------------------------------------------------------
// Garantia
// ---------------------------------------------------------------------------

export const WARRANTY_OPTIONS = [
  ['none', 'Sem garantia'],
  ['3', '3 meses'],
  ['6', '6 meses'],
  ['12', '1 ano'],
  ['24', '2 anos'],
  ['60', '5 anos'],
  ['date', 'Até uma data…'],
] as const;
export type WarrantyMode = (typeof WARRANTY_OPTIONS)[number][0];

/** Data final da garantia a partir da opção escolhida e da data do serviço/instalação. */
export function warrantyUntil(mode: WarrantyMode, date: string | undefined, base: IsoDate): IsoDate | null {
  if (mode === 'none') return null;
  if (mode === 'date') return date || null;
  return addMonths(base, Number(mode));
}

export function WarrantyFields({
  mode,
  date,
  onMode,
  onDate,
  error,
  label = 'Garantia',
  hint,
}: {
  mode: WarrantyMode;
  date: string;
  onMode: (m: WarrantyMode) => void;
  onDate: (d: string) => void;
  error?: string;
  label?: string;
  hint?: string;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <SelectField label={label} value={mode} onChange={(e) => onMode(e.target.value as WarrantyMode)} hint={mode !== 'date' ? hint : undefined}>
        {WARRANTY_OPTIONS.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </SelectField>
      {mode === 'date' && (
        <Field label="Garantia até" type="date" name="warrantyUntil" value={date} onChange={(e) => onDate(e.target.value)} error={error} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Prestador
// ---------------------------------------------------------------------------

const NEW = '__new';

/** Escolha do prestador, com cadastro rápido sem sair do formulário. */
export function ProviderSelect({
  propertyId,
  value,
  onChange,
  error,
  label = 'Quem fez',
  emptyLabel = 'Eu mesmo / não informar',
}: {
  propertyId: string;
  value: string;
  onChange: (id: string) => void;
  error?: string;
  label?: string;
  emptyLabel?: string;
}) {
  const providers = useQuery(providersQuery(propertyId));
  const [creating, setCreating] = useState(false);

  return (
    <>
      <SelectField
        label={label}
        name="providerId"
        value={value}
        error={error}
        onChange={(e) => (e.target.value === NEW ? setCreating(true) : onChange(e.target.value))}
      >
        <option value="">{emptyLabel}</option>
        {providers.data?.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
            {p.specialty ? ` · ${CATEGORIES[p.specialty]}` : ''}
          </option>
        ))}
        <option value={NEW}>+ Cadastrar prestador…</option>
      </SelectField>
      <ProviderDialog
        propertyId={propertyId}
        open={creating}
        onClose={() => setCreating(false)}
        onSaved={(p) => onChange(p.id)}
      />
    </>
  );
}

const providerForm = providerInput.extend({
  rating: z.number().int().min(1).max(5).nullable().optional(),
});

export function ProviderDialog({
  propertyId,
  provider,
  open,
  onClose,
  onSaved,
}: {
  propertyId: string;
  provider?: Provider;
  open: boolean;
  onClose: () => void;
  onSaved?: (p: Provider) => void;
}) {
  const toast = useToast();
  const save = useSaveProvider(propertyId, provider?.id);
  const remove = useDeleteProvider();
  const initial = {
    name: provider?.name ?? '',
    phone: provider?.phone ?? '',
    email: provider?.email ?? '',
    specialty: provider?.specialty ?? null,
    notes: provider?.notes ?? '',
    rating: provider?.rating ?? null,
  };
  const form = useForm({
    schema: providerForm,
    initial,
    onSubmit: async (data) => {
      const saved = await save.mutateAsync(data);
      toast.success(provider ? 'Prestador atualizado.' : 'Prestador cadastrado.');
      onSaved?.(saved);
      if (!provider) form.reset(initial);
      onClose();
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={provider ? 'Editar prestador' : 'Novo prestador'}
      description={provider ? undefined : 'Guarde o contato de quem cuida do seu imóvel para chamar de novo.'}
    >
      <form
        onSubmit={(e) => {
          // O formulário pode estar dentro de outro (registro): não deixa o envio subir.
          e.stopPropagation();
          void form.handleSubmit(e);
        }}
        noValidate
        className="space-y-5"
      >
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <Field label="Nome ou empresa" autoComplete="off" {...form.field('name')} />
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Telefone / WhatsApp" type="tel" inputMode="tel" autoComplete="off" {...form.field('phone')} />
          <Field label="E-mail" type="email" autoComplete="off" {...form.field('email')} />
        </div>
        <SelectField
          label="Especialidade"
          name="specialty"
          value={form.values.specialty ?? ''}
          onChange={(e) => form.setValue('specialty', (e.target.value || null) as never)}
        >
          <option value="">Não informar</option>
          {Object.entries(CATEGORIES).map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </SelectField>
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium text-stone-800">Sua avaliação</legend>
          <StarRating value={form.values.rating ?? null} onChange={(r) => form.setValue('rating', r)} />
        </fieldset>
        <TextareaField label="Observações" rows={2} placeholder="Ex.: atende aos sábados, cobra visita" {...form.field('notes')} />
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
          {provider && (
            <Button
              variant="danger-outline"
              className="sm:mr-auto"
              loading={remove.isPending}
              onClick={async () => {
                if (!window.confirm(`Excluir ${provider.name}? Os registros antigos continuam com o nome.`)) return;
                try {
                  await remove.mutateAsync(provider.id);
                  toast.success('Prestador excluído.');
                  onClose();
                } catch (err) {
                  toast.error(errorMessage(err));
                }
              }}
            >
              Excluir
            </Button>
          )}
          <Button variant="secondary" onClick={onClose} className={provider ? '' : 'sm:ml-auto'}>
            Cancelar
          </Button>
          <Button type="submit" loading={form.submitting}>
            {provider ? 'Salvar' : 'Cadastrar'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function StarRating({ value, onChange }: { value: number | null; onChange?: (v: number | null) => void }) {
  const readOnly = !onChange;
  return (
    <div className="flex items-center gap-0.5" role={readOnly ? 'img' : 'radiogroup'} aria-label={value ? `${value} de 5 estrelas` : 'Sem avaliação'}>
      {[1, 2, 3, 4, 5].map((n) => {
        const on = value !== null && n <= value;
        const star = <Star className={cn(readOnly ? 'size-3.5' : 'size-6', on ? 'fill-amber-400 text-amber-400' : 'text-stone-300')} aria-hidden />;
        return readOnly ? (
          <span key={n}>{star}</span>
        ) : (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={value === n}
            aria-label={`${n} ${n === 1 ? 'estrela' : 'estrelas'}`}
            onClick={() => onChange(value === n ? null : n)}
            className="rounded p-0.5 hover:scale-110"
          >
            {star}
          </button>
        );
      })}
    </div>
  );
}

/** Tipo de serviço. "" = não informado (só aparece em registros antigos, sem tipo). */
export function RecordKindSelect({
  value,
  onChange,
  error,
  allowEmpty,
}: {
  value: string;
  onChange: (kind: string) => void;
  error?: string;
  allowEmpty?: boolean;
}) {
  return (
    <SelectField label="Tipo de serviço" name="kind" value={value} error={error} onChange={(e) => onChange(e.target.value)}>
      {allowEmpty && <option value="">Não informado</option>}
      {Object.entries(RECORD_KINDS).map(([key, text]) => (
        <option key={key} value={key}>
          {text}
        </option>
      ))}
    </SelectField>
  );
}

/**
 * Equipamento atendido pelo serviço. Some quando o imóvel não tem equipamentos
 * cadastrados (a não ser que o registro já aponte para um).
 */
export function EquipmentSelect({
  propertyId,
  value,
  onChange,
  error,
}: {
  propertyId: string;
  value: string;
  onChange: (id: string, category: Category | null) => void;
  error?: string;
}) {
  const all = useQuery(equipmentQuery(propertyId));
  // Fora de uso não entra em serviços novos, mas continua visível no registro que já aponta para ele.
  const list = { data: all.data?.filter((i) => !i.retired || i.id === value) };
  if (!list.data || (list.data.length === 0 && !value)) return null;
  return (
    <SelectField
      label="Equipamento (opcional)"
      name="equipmentId"
      value={value}
      error={error}
      hint="O serviço entra na história do equipamento."
      onChange={(e) => onChange(e.target.value, list.data!.find((i) => i.id === e.target.value)?.category ?? null)}
    >
      <option value="">Nenhum em especial</option>
      {list.data.map((i) => (
        <option key={i.id} value={i.id}>
          {i.name}
          {i.room || i.location ? ` · ${[i.room?.name, i.location].filter(Boolean).join(', ')}` : ''}
          {i.retired ? ' (fora de uso)' : ''}
        </option>
      ))}
    </SelectField>
  );
}

/**
 * Ambiente do item. Só aparece quando o imóvel já tem ambientes (ou o item já está em um):
 * quem não organiza por ambiente não vê um campo a mais.
 */
export function RoomSelect({
  propertyId,
  value,
  onChange,
  error,
  hint,
}: {
  propertyId: string;
  value: string;
  onChange: (id: string) => void;
  error?: string;
  hint?: string;
}) {
  const list = useQuery({ ...roomsQuery(propertyId), enabled: !!propertyId });
  if (!list.data || (list.data.length === 0 && !value)) return null;
  return (
    <SelectField
      label="Ambiente (opcional)"
      name="roomId"
      value={value}
      error={error}
      hint={hint}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">Sem ambiente</option>
      {list.data.map((r) => (
        <option key={r.id} value={r.id}>
          {r.name}
          {r.floor ? ` · ${r.floor}` : ''}
        </option>
      ))}
    </SelectField>
  );
}

/** Ambiente do equipamento escolhido, para preencher o campo de ambiente quando está vazio. */
export function useEquipmentRoom(propertyId: string) {
  const list = useQuery({ ...equipmentQuery(propertyId), enabled: !!propertyId });
  return (equipmentId: string) => list.data?.find((e) => e.id === equipmentId)?.room?.id ?? '';
}

// ---------------------------------------------------------------------------
// Manutenção do plano
// ---------------------------------------------------------------------------

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim()
    .toLowerCase();

/** Tarefa do plano com o mesmo nome do serviço ("Revisão do aquecedor a gás"), para sugerir a ligação. */
export function matchingTask(tasks: MaintenanceTask[] | undefined, title: string) {
  const key = normalize(title);
  return key.length >= 3 ? tasks?.find((t) => t.active && normalize(t.title) === key) : undefined;
}

/**
 * "Isso foi uma manutenção do plano?": o serviço conta como uma execução da tarefa,
 * e o plano anda a partir da data dele.
 */
export function PlanTaskSelect({
  propertyId,
  value,
  onChange,
  error,
  hint = 'O plano passa a contar a próxima vez a partir da data deste serviço.',
}: {
  propertyId: string;
  value: string;
  onChange: (task: MaintenanceTask | null) => void;
  error?: string;
  hint?: string;
}) {
  const tasks = useQuery(propertyTasksQuery(propertyId));
  // Tarefa pausada não recebe execuções.
  const active = tasks.data?.filter((t) => t.active) ?? [];
  if (active.length === 0) return null;
  return (
    <SelectField
      label="Conta como manutenção do plano? (opcional)"
      name="taskId"
      value={value}
      error={error}
      hint={hint}
      onChange={(e) => onChange(active.find((t) => t.id === e.target.value) ?? null)}
    >
      <option value="">Não, é um serviço avulso</option>
      {active.map((t) => (
        <option key={t.id} value={t.id}>
          {t.title}
        </option>
      ))}
    </SelectField>
  );
}

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Plus, ShieldCheck } from 'lucide-react';
import { z } from 'zod';
import {
  CONSTRUCTION_SYSTEMS,
  formatWarrantyMonths,
  MAX_WARRANTY_MONTHS,
  SYSTEM_SUGGESTED_TASKS,
  todayIn,
  type ConstructionSystem,
  type ConstructionWarranty,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, SelectField, TextareaField } from '@/components/ui/field';
import { Alert, Card, CardHeader } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { propertyTasksQuery } from '@/features/properties/queries';
import { documentsQuery } from '@/features/records/queries';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';
import { useForm } from '@/lib/use-form';
import { useDeleteWarranty, useSaveWarranty, warrantiesQuery } from './queries';

const SYSTEMS = Object.entries(CONSTRUCTION_SYSTEMS) as [ConstructionSystem, string][];

function StatusChip({ w }: { w: ConstructionWarranty }) {
  const map = {
    active: ['Vigente', 'bg-emerald-50 text-emerald-800 ring-emerald-200'],
    ending: [w.daysLeft === 0 ? 'Acaba hoje' : `Acaba em ${w.daysLeft} ${w.daysLeft === 1 ? 'dia' : 'dias'}`, 'bg-amber-50 text-amber-800 ring-amber-200'],
    expired: ['Encerrada', 'bg-stone-100 text-stone-600 ring-stone-200'],
    not_started: ['Ainda não começou', 'bg-sky-50 text-sky-800 ring-sky-200'],
  } as const;
  const [label, cls] = map[w.status];
  return <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium ring-1', cls)}>{label}</span>;
}

/**
 * Garantias da construção, na aba Documentos. Prazo e fonte vêm do termo de garantia ou do
 * manual: o Zelo não presume prazos. Para cada garantia, a manutenção que o termo exige e a
 * prova que o histórico tem dela.
 */
export function WarrantiesSection({
  propertyId,
  handoverDate,
  canEdit,
}: {
  propertyId: string;
  handoverDate: string | null;
  canEdit: boolean;
}) {
  const list = useQuery(warrantiesQuery(propertyId));
  const [editing, setEditing] = useState<ConstructionWarranty | { system: ConstructionSystem } | null>(null);
  if (list.isError) return <Alert tone="error">{errorMessage(list.error)}</Alert>;
  // Primeiro o que pede atenção: acabando, vigentes, ainda por começar e, no fim, as encerradas.
  const rank = { ending: 0, active: 1, not_started: 2, expired: 3 } as const;
  const warranties = [...(list.data ?? [])].sort((a, b) => rank[a.status] - rank[b.status] || a.endsOn.localeCompare(b.endsOn));
  if (!canEdit && warranties.length === 0) return null;
  const have = new Set(warranties.map((w) => w.system));
  const suggestions = (['structure', 'waterproofing', 'hydraulic', 'electrical', 'facade', 'frames'] as const).filter((s) => !have.has(s));

  return (
    <Card className="mb-6">
      <CardHeader
        title="Garantias da construção"
        description="Os prazos do termo de garantia ou do manual do proprietário, por sistema. Avisamos 90 dias antes do fim e mostramos a manutenção que o termo exige, com a prova no histórico."
      />
      <div className="space-y-4 p-5 sm:p-6">
        {warranties.length > 0 && (
          <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200">
            {warranties.map((w) => (
              <li key={w.id}>
                <button
                  type="button"
                  disabled={!canEdit}
                  onClick={() => setEditing(w)}
                  className="w-full px-4 py-3 text-left enabled:hover:bg-stone-50"
                  aria-label={`${w.title}${canEdit ? ', editar' : ''}`}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <ShieldCheck className="size-4 shrink-0 text-brand-700" aria-hidden />
                    <span className="font-medium text-stone-900">{w.title}</span>
                    <StatusChip w={w} />
                  </div>
                  <p className="mt-0.5 text-sm text-stone-600">
                    {CONSTRUCTION_SYSTEMS[w.system]} · {formatWarrantyMonths(w.months)}, de {formatDate(w.startsOn)} a{' '}
                    {formatDate(w.endsOn)}
                    {w.source && ` · ${w.source}`}
                    {w.documentTitle && ` · ${w.documentTitle}`}
                  </p>
                  {w.maintenance.length > 0 && (
                    <ul className="mt-2 space-y-1 text-sm">
                      {w.maintenance.map((m) => {
                        const late = m.active && m.status === 'overdue' && (w.status === 'active' || w.status === 'ending');
                        return (
                          <li key={m.taskId} className={cn('flex items-start gap-1.5', late ? 'text-amber-800' : 'text-stone-600')}>
                            {late ? (
                              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                            ) : (
                              <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-stone-400" aria-hidden />
                            )}
                            <span>
                              {m.title}:{' '}
                              {m.doneCount
                                ? `feita ${m.doneCount === 1 ? '1 vez' : `${m.doneCount} vezes`} na garantia, a última em ${formatDate(m.lastDoneOn!)}`
                                : 'ainda sem registro na garantia'}
                              {late && `. Atrasada desde ${formatDate(m.nextDueDate)}: confira no termo se isso afeta a garantia.`}
                              {!m.active && ' (pausada no plano)'}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
        {canEdit && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-stone-600">{warranties.length ? 'Adicionar:' : 'Comece pelo termo de garantia:'}</span>
            {suggestions.map((system) => (
              <button
                key={system}
                type="button"
                onClick={() => setEditing({ system })}
                className="inline-flex items-center gap-1 rounded-full bg-white px-3 py-1 text-sm font-medium text-stone-700 ring-1 ring-stone-200 hover:bg-stone-50"
              >
                <Plus className="size-3.5" aria-hidden /> {CONSTRUCTION_SYSTEMS[system]}
              </button>
            ))}
            <Button size="sm" variant="ghost" onClick={() => setEditing({ system: 'other' })}>
              <Plus className="size-4" aria-hidden /> Outra garantia
            </Button>
          </div>
        )}
      </div>
      {editing && (
        <WarrantyDialog
          key={'id' in editing ? editing.id : `new-${editing.system}`}
          propertyId={propertyId}
          handoverDate={handoverDate}
          warranty={'id' in editing ? editing : null}
          system={editing.system}
          onClose={() => setEditing(null)}
        />
      )}
    </Card>
  );
}

const digits = z.string().trim().regex(/^\d{0,3}$/, 'Use só números.');
const formSchema = z
  .object({
    system: z.string(),
    title: z.string().trim().min(3, 'Use pelo menos 3 caracteres.').max(120, 'Use no máximo 120 caracteres.'),
    startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Informe a data de início.'),
    years: digits,
    months: digits,
    source: z.string().max(200, 'Fonte longa demais.'),
    documentId: z.string(),
    conditions: z.string().max(1000, 'Condições longas demais.'),
  })
  .superRefine((v, ctx) => {
    const total = Number(v.years || 0) * 12 + Number(v.months || 0);
    if (total < 1) ctx.addIssue({ code: 'custom', path: ['years'], message: 'Informe o prazo do termo.' });
    if (total > MAX_WARRANTY_MONTHS) ctx.addIssue({ code: 'custom', path: ['years'], message: 'Prazo longo demais.' });
  });

function WarrantyDialog({
  propertyId,
  handoverDate,
  warranty,
  system,
  onClose,
}: {
  propertyId: string;
  handoverDate: string | null;
  warranty: ConstructionWarranty | null;
  system: ConstructionSystem;
  onClose: () => void;
}) {
  const toast = useToast();
  const tasks = useQuery(propertyTasksQuery(propertyId, true));
  const docs = useQuery(documentsQuery(propertyId));
  const save = useSaveWarranty(propertyId, warranty?.id);
  const remove = useDeleteWarranty(propertyId);
  const suggested = (tasks.data ?? []).filter((t) => t.templateKey && SYSTEM_SUGGESTED_TASKS[system].includes(t.templateKey));
  const [taskIds, setTaskIds] = useState<string[] | null>(warranty ? warranty.maintenance.map((m) => m.taskId) : null);
  // Garantia nova: as manutenções sugeridas vêm marcadas assim que o plano carrega.
  const chosen = taskIds ?? suggested.map((t) => t.id);

  const form = useForm({
    schema: formSchema,
    initial: {
      system: warranty?.system ?? system,
      title: warranty?.title ?? (system === 'other' ? '' : CONSTRUCTION_SYSTEMS[system]),
      startsOn: warranty?.startsOn ?? handoverDate ?? todayIn(),
      years: warranty ? String(Math.floor(warranty.months / 12) || '') : '',
      months: warranty ? String(warranty.months % 12 || '') : '',
      source: warranty?.source ?? '',
      documentId: warranty?.documentId ?? '',
      conditions: warranty?.conditions ?? '',
    },
    onSubmit: async (v) => {
      await save.mutateAsync({
        system: v.system as ConstructionSystem,
        title: v.title,
        startsOn: v.startsOn,
        months: Number(v.years || 0) * 12 + Number(v.months || 0),
        source: v.source.trim() || null,
        documentId: v.documentId || null,
        conditions: v.conditions.trim() || null,
        taskIds: chosen,
      });
      toast.success(warranty ? 'Garantia atualizada.' : 'Garantia cadastrada.');
      onClose();
    },
  });
  const toggle = (id: string) => setTaskIds(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);
  const activeTasks = (tasks.data ?? []).filter((t) => t.active || chosen.includes(t.id));
  const ordered = [...activeTasks].sort(
    (a, b) => Number(suggested.some((s) => s.id === b.id)) - Number(suggested.some((s) => s.id === a.id)) || a.title.localeCompare(b.title),
  );

  return (
    <Dialog
      open
      size="lg"
      onOpenChange={(o) => !o && onClose()}
      title={warranty ? 'Editar garantia' : 'Nova garantia da construção'}
      description="Use o prazo e as condições do termo de garantia ou do manual do seu imóvel. A ABNT NBR 17170 traz prazos recomendados, mas vale o que a construtora assumiu no termo."
    >
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <div className="grid gap-5 sm:grid-cols-2">
          <SelectField label="Sistema" {...form.field('system')}>
            {SYSTEMS.map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </SelectField>
          <Field label="O que a garantia cobre" autoComplete="off" {...form.field('title')} />
        </div>
        <div className="grid gap-5 sm:grid-cols-3">
          <Field
            label="Começa em"
            type="date"
            hint={handoverDate ? 'Sugerimos a entrega das chaves. Confira no termo de onde conta.' : 'Confira no termo de onde conta.'}
            {...form.field('startsOn')}
          />
          <Field label="Prazo: anos" inputMode="numeric" placeholder="0" {...form.field('years')} />
          <Field label="e meses" inputMode="numeric" placeholder="0" {...form.field('months')} />
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Onde está escrito (opcional)" placeholder="Ex.: Termo de garantia, item 4.2" {...form.field('source')} />
          <SelectField label="Documento (opcional)" {...form.field('documentId')}>
            <option value="">Nenhum</option>
            {(docs.data ?? [])
              .filter((d) => !d.archivedAt)
              .map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))}
          </SelectField>
        </div>
        <TextareaField
          label="O que o termo exige para manter a garantia (opcional)"
          rows={2}
          placeholder="Copie do termo: ex.: revisão anual dos rejuntes por empresa especializada"
          {...form.field('conditions')}
        />
        <fieldset>
          <legend className="text-sm font-medium text-stone-800">Manutenções do plano que o termo exige</legend>
          <p className="mt-0.5 text-sm text-stone-500">
            As sugeridas vêm marcadas; confira com o termo. Os serviços registrados nelas viram a prova da manutenção.
          </p>
          <div className="mt-2 max-h-56 space-y-1.5 overflow-y-auto rounded-lg border border-stone-200 p-3">
            {ordered.length === 0 && <p className="text-sm text-stone-500">O plano ainda não tem manutenções.</p>}
            {ordered.map((t) => (
              <label key={t.id} className="flex items-start gap-2 text-sm text-stone-700">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 accent-brand-700"
                  checked={chosen.includes(t.id)}
                  onChange={() => toggle(t.id)}
                />
                <span>
                  {t.title}
                  {suggested.some((s) => s.id === t.id) && <span className="ml-1 text-xs text-stone-400">sugerida</span>}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          {warranty ? (
            <Button
              type="button"
              variant="danger-outline"
              size="sm"
              loading={remove.isPending}
              onClick={() =>
                remove.mutate(warranty.id, {
                  onSuccess: () => {
                    toast.success('Garantia excluída.');
                    onClose();
                  },
                  onError: (e) => toast.error(errorMessage(e)),
                })
              }
            >
              Excluir
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" loading={form.submitting}>
              {warranty ? 'Salvar' : 'Cadastrar garantia'}
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}

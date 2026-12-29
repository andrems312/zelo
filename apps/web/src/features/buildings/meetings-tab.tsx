import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Eye, FileText, Gavel, Pencil, Plus, Trash2 } from 'lucide-react';
import { z } from 'zod';
import { MAX_DECISIONS_PER_MEETING, MEETING_KINDS, meetingInput, todayIn, type BuildingMeeting, type MeetingKind } from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, SelectField, TextareaField } from '@/components/ui/field';
import { Alert, Card, CardHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { documentsQuery } from '@/features/records/queries';
import { errorMessage } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { useForm } from '@/lib/use-form';
import { meetingsQuery, useDeleteMeeting, useSaveMeeting } from './queries';

/**
 * Assembleias: data, tipo, pauta e deliberações, ligadas à ata guardada nos documentos. É a
 * memória do que o condomínio decidiu; convocação, quórum, votação e rateio ficam fora do Zelo.
 */
export function MeetingsTab({ buildingId, canEdit }: { buildingId: string; canEdit: boolean }) {
  const meetings = useQuery(meetingsQuery(buildingId));
  const [editing, setEditing] = useState<BuildingMeeting | 'new' | null>(null);
  if (meetings.isPending) {
    return (
      <div className="flex justify-center py-12 text-brand-700">
        <Spinner className="size-6" label="Carregando assembleias" />
      </div>
    );
  }
  if (meetings.isError) return <Alert tone="error">{errorMessage(meetings.error)}</Alert>;
  const list = meetings.data;
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          title="Assembleias"
          description="O que foi decidido e quando, com a ata ao lado. A ata é o documento que vale; aqui fica o resumo para achar rápido e mostrar aos moradores."
          action={
            canEdit && (
              <Button onClick={() => setEditing('new')}>
                <Plus className="size-4" aria-hidden /> Registrar assembleia
              </Button>
            )
          }
        />
        {list.length === 0 && (
          <p className="px-5 pb-5 text-sm text-stone-500 sm:px-6">
            Nenhuma assembleia registrada. Guarde a ata em Documentos (tipo “Ata de assembleia”) e registre aqui as deliberações.
          </p>
        )}
      </Card>
      {list.map((m) => (
        <Card key={m.id}>
          <div className="flex flex-wrap items-start gap-3 p-5 sm:p-6">
            <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-700">
              <Gavel className="size-5" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <h3 className="font-semibold text-stone-900">{m.title}</h3>
              <p className="text-sm text-stone-600">
                {MEETING_KINDS[m.kind]} · {formatDate(m.heldOn)}
                {m.residentsVisible && (
                  <span className="ml-2 inline-flex items-center gap-1 text-[13px] text-emerald-800">
                    <Eye className="size-3.5" aria-hidden /> visível aos moradores
                  </span>
                )}
              </p>
              {m.agenda && <p className="mt-2 text-sm whitespace-pre-line text-stone-700">{m.agenda}</p>}
              {m.decisions.length > 0 && (
                <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-stone-800">
                  {m.decisions.map((d, i) => (
                    <li key={i}>{d}</li>
                  ))}
                </ol>
              )}
              <p className="mt-3 flex items-center gap-1.5 text-[13px] text-stone-500">
                <FileText className="size-3.5" aria-hidden />
                {m.document
                  ? `Ata: ${m.document.title}${m.residentsVisible && !m.document.residentsVisible ? ' (não liberada aos moradores)' : ''}`
                  : 'Sem ata ligada'}
              </p>
            </div>
            {canEdit && (
              <Button size="sm" variant="ghost" onClick={() => setEditing(m)} aria-label={`Editar ${m.title}`}>
                <Pencil className="size-4" aria-hidden />
              </Button>
            )}
          </div>
        </Card>
      ))}
      {editing && <MeetingDialog buildingId={buildingId} meeting={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

const formSchema = meetingInput.omit({ decisions: true, documentId: true }).extend({
  decisionsText: z.string().optional(),
  documentId: z.string().optional(),
});

function MeetingDialog({ buildingId, meeting, onClose }: { buildingId: string; meeting: BuildingMeeting | null; onClose: () => void }) {
  const toast = useToast();
  const save = useSaveMeeting(buildingId, meeting?.id);
  const remove = useDeleteMeeting(buildingId);
  const docs = useQuery(documentsQuery(buildingId));
  const minutes = (docs.data ?? []).filter((d) => d.type === 'minutes' || d.id === meeting?.document?.id);
  const today = todayIn();
  const form = useForm({
    schema: formSchema,
    initial: {
      kind: meeting?.kind ?? ('ordinary' as MeetingKind),
      heldOn: meeting?.heldOn ?? today,
      title: meeting?.title ?? '',
      agenda: meeting?.agenda ?? '',
      decisionsText: meeting?.decisions.join('\n') ?? '',
      documentId: meeting?.document?.id ?? '',
      residentsVisible: meeting?.residentsVisible ?? false,
    },
    onSubmit: async ({ decisionsText, documentId, ...v }) => {
      const decisions = (decisionsText ?? '')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      if (decisions.length > MAX_DECISIONS_PER_MEETING) throw new Error(`No máximo ${MAX_DECISIONS_PER_MEETING} deliberações.`);
      await save.mutateAsync({ ...v, agenda: v.agenda || null, decisions, documentId: documentId || null });
      toast.success(meeting ? 'Assembleia atualizada.' : 'Assembleia registrada.');
      onClose();
    },
  });
  return (
    <Dialog
      open
      size="lg"
      onOpenChange={(o) => !o && onClose()}
      title={meeting ? 'Editar assembleia' : 'Registrar assembleia'}
      description="Copie da ata o que foi deliberado. O Zelo não calcula quórum nem votos: isso fica na ata e na convenção."
    >
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <div className="grid gap-5 sm:grid-cols-3">
          <SelectField label="Tipo" {...form.field('kind')}>
            {Object.entries(MEETING_KINDS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </SelectField>
          <Field label="Data" type="date" max={today} {...form.field('heldOn')} />
          <SelectField label="Ata" {...form.field('documentId')}>
            <option value="">Sem ata ligada</option>
            {minutes.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </SelectField>
        </div>
        <Field label="Título" placeholder="Ex.: Assembleia geral ordinária 2026" {...form.field('title')} />
        <TextareaField label="Pauta (opcional)" rows={2} {...form.field('agenda')} />
        <TextareaField
          label="Deliberações (uma por linha)"
          rows={5}
          placeholder={'Aprovada a previsão orçamentária\nAprovada a troca do portão da garagem'}
          {...form.field('decisionsText')}
        />
        <Checkbox
          label={
            <>
              Visível aos moradores
              <span className="block text-[13px] font-normal text-stone-500">
                Aparece no painel das unidades ligadas. A ata só abre para eles se também estiver liberada em Documentos.
              </span>
            </>
          }
          {...form.checkbox('residentsVisible')}
        />
        <div className="flex flex-wrap justify-between gap-2">
          {meeting ? (
            <Button
              type="button"
              variant="ghost"
              loading={remove.isPending}
              onClick={async () => {
                if (!window.confirm(`Excluir o registro “${meeting.title}”? A ata continua nos documentos.`)) return;
                try {
                  await remove.mutateAsync(meeting.id);
                  toast.success('Registro excluído.');
                  onClose();
                } catch (err) {
                  toast.error(errorMessage(err));
                }
              }}
            >
              <Trash2 className="size-4" aria-hidden /> Excluir
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" loading={form.submitting}>
              Salvar
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}

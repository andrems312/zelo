import { useEffect } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import {
  can,
  ACTIVE_ISSUE_STATUSES,
  CATEGORIES,
  INCIDENT_CAUSES,
  ISSUE_PRIORITIES,
  ISSUE_STATUSES,
  isoDateSchema,
  issueInput,
  todayIn,
  type Category,
  type Issue,
  type IssueKind,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, SelectField, TextareaField } from '@/components/ui/field';
import { Alert } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { propertiesQuery } from '@/features/properties/queries';
import { EquipmentSelect, ProviderSelect, RoomSelect, useEquipmentRoom } from '@/features/records/fields';
import { useForm } from '@/lib/use-form';
import { useSaveIssue } from './queries';

/**
 * Nova solicitação ou edição. Sem `propertyId` (a partir da área Solicitações), a pessoa
 * escolhe o imóvel entre os que pode editar.
 */
export function IssueFormDialog({
  open,
  onClose,
  propertyId,
  issue,
  roomId,
  kind = 'request',
}: {
  open: boolean;
  onClose: () => void;
  propertyId?: string;
  issue?: Issue | null;
  /** Ambiente já escolhido (nova solicitação a partir da página do ambiente). */
  roomId?: string;
  /** Tipo da nova solicitação; na edição, vale o da própria solicitação. */
  kind?: IssueKind;
}) {
  const incident = (issue?.kind ?? kind) === 'incident';
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title={issue ? (incident ? 'Editar ocorrência' : 'Editar solicitação') : incident ? 'Registrar ocorrência' : 'Nova solicitação'}
      description={
        issue
          ? undefined
          : incident
            ? 'Vazamento, curto, quebra, furto: anote o que aconteceu e quando, enquanto está fresco. As fotos dos danos você põe na próxima tela.'
            : 'O que precisa de conserto. Orçamentos, datas e fotos você completa depois.'
      }
    >
      {open && (
        <IssueForm
          key={issue?.id ?? `new-${kind}`}
          propertyId={propertyId ?? issue?.propertyId}
          issue={issue ?? null}
          kind={issue?.kind ?? kind}
          defaultRoomId={roomId}
          onDone={onClose}
        />
      )}
    </Dialog>
  );
}

const issueForm = issueInput.extend({
  propertyId: z.string().min(1, 'Escolha o imóvel.'),
  status: z.enum(ACTIVE_ISSUE_STATUSES),
  providerId: z.string().optional(),
  equipmentId: z.string().optional(),
  roomId: z.string().optional(),
  requestedOn: isoDateSchema,
  scheduledOn: z.string().optional(),
  description: z.string().max(2000, 'Descrição longa demais.').optional(),
  occurredLocal: z.string().optional(),
  incidentCause: z.string().optional(),
  damages: z.string().max(4000, 'Texto longo demais.').optional(),
});

/** "2026-12-29T14:30" no fuso do navegador, para o campo de data e hora. */
function toLocalInput(iso: string | null | undefined) {
  const d = iso ? new Date(iso) : new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function IssueForm({
  propertyId,
  issue,
  kind,
  defaultRoomId,
  onDone,
}: {
  propertyId?: string;
  issue: Issue | null;
  kind: IssueKind;
  defaultRoomId?: string;
  onDone: () => void;
}) {
  const incident = kind === 'incident';
  const toast = useToast();
  const navigate = useNavigate();
  const today = todayIn();
  const properties = useQuery(propertiesQuery);
  const editable = properties.data?.filter((p) => can(p.role, 'issues.edit') || can(p.role, 'issues.report')) ?? [];
  const form = useForm({
    schema: issueForm,
    initial: {
      propertyId: propertyId ?? (editable.length === 1 ? editable[0]!.id : ''),
      title: issue?.title ?? '',
      category: issue?.category ?? 'other',
      // Ocorrência costuma pedir ação rápida: começa como urgente.
      priority: issue?.priority ?? (incident ? 'high' : 'normal'),
      status: issue && issue.status !== 'done' && issue.status !== 'canceled' ? issue.status : 'open',
      requestedOn: issue?.requestedOn ?? today,
      providerId: issue?.provider?.id ?? '',
      equipmentId: issue?.equipment?.id ?? '',
      roomId: issue?.room?.id ?? defaultRoomId ?? '',
      scheduledOn: issue?.scheduledOn ?? '',
      description: issue?.description ?? '',
      occurredLocal: incident ? toLocalInput(issue?.occurredAt) : '',
      incidentCause: issue?.incidentCause ?? '',
      damages: issue?.damages ?? '',
    },
    onSubmit: async ({
      propertyId: _target,
      providerId,
      equipmentId,
      roomId,
      scheduledOn,
      status,
      occurredLocal,
      incidentCause,
      damages,
      ...data
    }) => {
      const saved = await save.mutateAsync({
        ...data,
        kind,
        ...(incident && {
          occurredAt: occurredLocal ? new Date(occurredLocal).toISOString() : null,
          incidentCause: (incidentCause || null) as Issue['incidentCause'],
          damages: damages || null,
        }),
        ...(issue ? {} : { status }),
        providerId: providerId || null,
        equipmentId: equipmentId || null,
        roomId: roomId || null,
        scheduledOn: scheduledOn || null,
      });
      toast.success(
        issue
          ? incident
            ? 'Ocorrência atualizada.'
            : 'Solicitação atualizada.'
          : incident
            ? 'Ocorrência registrada.'
            : 'Solicitação criada.',
      );
      onDone();
      if (!issue) await navigate({ to: '/app/solicitacoes/$issueId', params: { issueId: saved.id } });
    },
  });
  const save = useSaveIssue(form.values.propertyId, issue?.id);
  const chosen = form.values.propertyId;
  // O inquilino só relata: prestador, situação e data marcada são com o proprietário.
  const chosenRole = properties.data?.find((p) => p.id === chosen)?.role;
  const reporter = chosenRole ? !can(chosenRole, 'issues.edit') : false;
  const equipmentRoom = useEquipmentRoom(chosen);
  // Um imóvel só: já vem escolhido.
  const onlyOne = !propertyId && editable.length === 1 ? editable[0]!.id : null;
  useEffect(() => {
    if (onlyOne && !form.values.propertyId) form.setValue('propertyId', onlyOne);
  }, [onlyOne]); // Só quando a lista de imóveis chega.

  return (
    <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
      {form.formError && <Alert tone="error">{form.formError}</Alert>}
      {!propertyId && (
        <SelectField
          label="Imóvel"
          {...form.field('propertyId')}
          onChange={(e) => {
            form.setValue('propertyId', e.target.value);
            // Prestador e equipamento são de cada imóvel.
            form.setValue('providerId', '');
            form.setValue('equipmentId', '');
            form.setValue('roomId', '');
          }}
        >
          <option value="">Escolha o imóvel</option>
          {editable.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </SelectField>
      )}
      <Field
        label={incident ? 'O que aconteceu' : 'O que precisa de conserto'}
        placeholder={incident ? 'Ex.: Vazamento do vizinho de cima manchou o teto do banheiro' : 'Ex.: Vazamento embaixo da pia da cozinha'}
        {...form.field('title')}
      />
      {incident && (
        <>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field
              label="Quando aconteceu"
              type="datetime-local"
              max={toLocalInput(null)}
              hint="A seguradora sempre pergunta. Se não souber a hora, use a aproximada."
              {...form.field('occurredLocal')}
            />
            <SelectField label="Causa" {...form.field('incidentCause')}>
              <option value="">Ainda não sei</option>
              {Object.entries(INCIDENT_CAUSES).map(([key, text]) => (
                <option key={key} value={key}>
                  {text}
                </option>
              ))}
            </SelectField>
          </div>
          <TextareaField
            label="Danos"
            rows={3}
            placeholder="O que foi atingido: forro, piso, móveis, aparelhos… Quanto mais detalhe, melhor para o seguro."
            {...form.field('damages')}
          />
        </>
      )}
      <div className="grid gap-5 sm:grid-cols-2">
        <SelectField label="Categoria" {...form.field('category')}>
          {Object.entries(CATEGORIES).map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </SelectField>
        <SelectField label="Prioridade" {...form.field('priority')}>
          {Object.entries(ISSUE_PRIORITIES).map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </SelectField>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label={incident ? 'Quando foi anotado' : 'Quando foi notado'} type="date" max={today} {...form.field('requestedOn')} />
        {!reporter && (
          <Field
            label="Data marcada (opcional)"
            type="date"
            hint="Visita ou serviço combinado. Aparece na Agenda."
            {...form.field('scheduledOn')}
          />
        )}
      </div>
      {!issue && !reporter && (
        <SelectField label="Situação" hint="Já pediu orçamento ou o serviço já começou? Ajuste aqui." {...form.field('status')}>
          {ACTIVE_ISSUE_STATUSES.map((s) => (
            <option key={s} value={s}>
              {ISSUE_STATUSES[s]}
            </option>
          ))}
        </SelectField>
      )}
      {chosen && (
        <div className="grid gap-5 sm:grid-cols-2">
          {chosenRole && !reporter && (
            <ProviderSelect
              propertyId={chosen}
              label="Prestador (opcional)"
              emptyLabel="Ainda não definido"
              value={form.values.providerId ?? ''}
              onChange={(id) => form.setValue('providerId', id)}
              error={form.errors.providerId}
            />
          )}
          <EquipmentSelect
            propertyId={chosen}
            value={form.values.equipmentId ?? ''}
            error={form.errors.equipmentId}
            onChange={(id, category) => {
              form.setValue('equipmentId', id);
              if (category && form.values.category === 'other') form.setValue('category', category as Category);
              if (id && !form.values.roomId) form.setValue('roomId', equipmentRoom(id));
            }}
          />
        </div>
      )}
      {chosen && <RoomSelect propertyId={chosen} value={form.values.roomId ?? ''} onChange={(id) => form.setValue('roomId', id)} />}
      <TextareaField
        label="Detalhes (opcional)"
        rows={3}
        placeholder="Onde fica, desde quando, o que já foi tentado…"
        {...form.field('description')}
      />
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onDone}>
          Cancelar
        </Button>
        <Button type="submit" loading={form.submitting}>
          {issue ? 'Salvar' : incident ? 'Registrar ocorrência' : 'Criar solicitação'}
        </Button>
      </div>
    </form>
  );
}

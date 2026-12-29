import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Building, CircleAlert, CircleCheck, FileText, Link2Off, MessageSquarePlus, ShieldCheck } from 'lucide-react';
import {
  CONSTRUCTION_SYSTEMS,
  DOCUMENT_TYPES,
  ISSUE_STATUSES,
  linkUnitInput,
  MEETING_KINDS,
  residentIssueInput,
  type BuildingPanel,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, TextareaField } from '@/components/ui/field';
import { Alert, Card, CardHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';
import { useForm } from '@/lib/use-form';
import { unitBuildingQuery, useLinkBuilding, useReportToBuilding, useUnlinkBuilding } from './queries';

/**
 * A aba Edifício da unidade: ligar com o código da gestão e, depois, o painel do prédio. É uma
 * janela só de leitura para o que a gestão compartilha; nada da unidade vai para o edifício.
 */
export function BuildingTab({ propertyId, canLink }: { propertyId: string; canLink: boolean }) {
  const state = useQuery(unitBuildingQuery(propertyId));
  if (state.isPending) {
    return (
      <div className="flex justify-center py-12 text-brand-700">
        <Spinner className="size-6" label="Carregando o edifício" />
      </div>
    );
  }
  if (state.isError) return <Alert tone="error">{errorMessage(state.error)}</Alert>;
  if (!state.data.linked) return <LinkCard propertyId={propertyId} canLink={canLink} />;
  return <Panel propertyId={propertyId} panel={state.data} canLink={canLink} />;
}

function LinkCard({ propertyId, canLink }: { propertyId: string; canLink: boolean }) {
  const toast = useToast();
  const link = useLinkBuilding(propertyId);
  const form = useForm({
    schema: linkUnitInput,
    initial: { code: '' },
    onSubmit: async ({ code }) => {
      await link.mutateAsync(code);
      toast.success('Unidade ligada ao edifício.');
    },
  });
  return (
    <Card>
      <CardHeader
        title="Ligue sua unidade ao edifício"
        description="Se o seu condomínio usa o Zelo, a gestão entrega um código para a sua unidade. Com ele, você acompanha aqui as manutenções das áreas comuns, as garantias, os documentos liberados e comunica problemas."
      />
      <div className="space-y-4 px-5 py-4 sm:px-6">
        <p className="flex items-start gap-2 text-sm text-stone-600">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-brand-700" aria-hidden />O edifício vê só que a unidade está ligada. Seu plano, seus gastos,
          seus documentos e quem mora aqui continuam só seus.
        </p>
        {canLink ? (
          <form onSubmit={form.handleSubmit} noValidate className="flex flex-wrap items-end gap-3">
            {form.formError && <Alert tone="error" className="basis-full">{form.formError}</Alert>}
            <Field
              label="Código da unidade"
              placeholder="ABCDE-FGHJK"
              autoComplete="off"
              autoCapitalize="characters"
              className="min-w-0 flex-1 sm:max-w-xs"
              {...form.field('code')}
            />
            <Button type="submit" loading={form.submitting}>
              Ligar unidade
            </Button>
          </form>
        ) : (
          <Alert tone="info">Só o proprietário da unidade pode ligá-la ao edifício.</Alert>
        )}
      </div>
    </Card>
  );
}

const STATUS_STYLE = {
  overdue: 'text-red-700',
  due_soon: 'text-amber-700',
  scheduled: 'text-stone-500',
} as const;

function Panel({ propertyId, panel, canLink }: { propertyId: string; panel: BuildingPanel; canLink: boolean }) {
  const [reporting, setReporting] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const unlink = useUnlinkBuilding(propertyId);
  const toast = useToast();
  const upcoming = panel.plan.tasks.slice(0, 8);

  return (
    <div className="space-y-6">
      <Card>
        <div className="flex flex-wrap items-center gap-4 p-5 sm:p-6">
          <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700">
            <Building className="size-6" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-semibold text-stone-900">{panel.building.name}</h2>
            <p className="text-sm text-stone-600">
              {panel.link.unitName}
              {panel.building.managerName && ` · síndico: ${panel.building.managerName}`}
              {` · ligada em ${formatDate(panel.link.linkedAt)}`}
            </p>
          </div>
          <div className="flex gap-2">
            <Button onClick={() => setReporting(true)}>
              <MessageSquarePlus className="size-4" aria-hidden /> Comunicar problema
            </Button>
            {canLink && (
              <Button variant="ghost" onClick={() => setUnlinking(true)} aria-label="Desligar do edifício" title="Desligar do edifício">
                <Link2Off className="size-4" aria-hidden />
              </Button>
            )}
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader
          title="Manutenção das áreas comuns"
          description={
            panel.plan.total
              ? panel.plan.overdue
                ? `${panel.plan.overdue} de ${panel.plan.total} manutenções estão atrasadas, segundo o plano do edifício.`
                : `As ${panel.plan.total} manutenções do plano do edifício estão em dia.`
              : 'O edifício ainda não tem plano de manutenção no Zelo.'
          }
        />
        {upcoming.length > 0 && (
          <ul className="divide-y divide-stone-100 border-t border-stone-100">
            {upcoming.map((t) => (
              <li key={t.id} className="flex items-center gap-3 px-5 py-2.5 text-sm sm:px-6">
                {t.status === 'overdue' ? (
                  <CircleAlert className="size-4 shrink-0 text-red-600" aria-hidden />
                ) : (
                  <CircleCheck className="size-4 shrink-0 text-stone-400" aria-hidden />
                )}
                <span className="min-w-0 flex-1 text-stone-800">{t.title}</span>
                <span className={cn('shrink-0 text-[13px]', STATUS_STYLE[t.status])}>
                  {t.status === 'overdue' ? 'atrasada desde ' : 'próxima em '}
                  {formatDate(t.nextDueDate)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {panel.warranties.length > 0 && (
        <Card>
          <CardHeader title="Garantias das áreas comuns" description="Os prazos do termo de garantia do edifício, como a gestão cadastrou." />
          <ul className="divide-y divide-stone-100 border-t border-stone-100">
            {panel.warranties.map((w) => (
              <li key={w.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2.5 text-sm sm:px-6">
                <span className="min-w-0 flex-1 text-stone-800">
                  {w.title} <span className="text-stone-500">· {CONSTRUCTION_SYSTEMS[w.system]}</span>
                </span>
                <span className="text-[13px] text-stone-600">
                  {w.status === 'expired' ? 'encerrada em ' : 'até '}
                  {formatDate(w.endsOn)}
                  {w.maintenanceOverdue && <span className="text-amber-700"> · manutenção exigida atrasada</span>}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card>
        <CardHeader title="Documentos do edifício" description="Os que a gestão liberou aos moradores: convenção, atas, AVCB, laudos." />
        {panel.documents.length ? (
          <ul className="divide-y divide-stone-100 border-t border-stone-100">
            {panel.documents.map((d) => (
              <li key={d.id} className="px-5 py-3 text-sm sm:px-6">
                <span className="block font-medium text-stone-900">{d.title}</span>
                <span className="block text-[13px] text-stone-500">
                  {DOCUMENT_TYPES[d.type]}
                  {d.issuedOn && ` · de ${formatDate(d.issuedOn)}`}
                  {d.expiresOn && ` · vence em ${formatDate(d.expiresOn)}`}
                </span>
                {d.files.length > 0 && (
                  <span className="mt-1.5 flex flex-wrap gap-2">
                    {d.files.map((f) => (
                      <a
                        key={f.id}
                        href={`/api/properties/${propertyId}/building/files/${f.id}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-md bg-stone-50 px-2 py-1 text-[13px] font-medium text-brand-800 ring-1 ring-stone-200 hover:bg-stone-100"
                      >
                        <FileText className="size-3.5" aria-hidden /> {f.filename}
                      </a>
                    ))}
                  </span>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-5 pb-5 text-sm text-stone-500 sm:px-6">Nenhum documento liberado ainda.</p>
        )}
      </Card>

      {panel.meetings.length > 0 && (
        <Card>
          <CardHeader title="Assembleias" description="O que o condomínio decidiu, como a gestão registrou. A ata é o documento que vale." />
          <ul className="divide-y divide-stone-100 border-t border-stone-100">
            {panel.meetings.map((m) => {
              const ata = m.documentId ? panel.documents.find((d) => d.id === m.documentId) : null;
              return (
                <li key={m.id} className="px-5 py-3 text-sm sm:px-6">
                  <span className="block font-medium text-stone-900">{m.title}</span>
                  <span className="block text-[13px] text-stone-500">
                    {MEETING_KINDS[m.kind]} · {formatDate(m.heldOn)}
                  </span>
                  {m.decisions.length > 0 && (
                    <ol className="mt-1.5 list-decimal space-y-0.5 pl-5 text-stone-700">
                      {m.decisions.map((d, i) => (
                        <li key={i}>{d}</li>
                      ))}
                    </ol>
                  )}
                  {ata?.files.map((f) => (
                    <a
                      key={f.id}
                      href={`/api/properties/${propertyId}/building/files/${f.id}`}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-1.5 mr-2 inline-flex items-center gap-1 rounded-md bg-stone-50 px-2 py-1 text-[13px] font-medium text-brand-800 ring-1 ring-stone-200 hover:bg-stone-100"
                    >
                      <FileText className="size-3.5" aria-hidden /> Ata: {f.filename}
                    </a>
                  ))}
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      {panel.services.length > 0 && (
        <Card>
          <CardHeader title="Últimos serviços nas áreas comuns" />
          <ul className="divide-y divide-stone-100 border-t border-stone-100">
            {panel.services.map((s) => (
              <li key={s.id} className="flex items-center gap-3 px-5 py-2.5 text-sm sm:px-6">
                <span className="min-w-0 flex-1 text-stone-800">{s.title}</span>
                <span className="text-[13px] text-stone-500">{formatDate(s.performedOn)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card>
        <CardHeader title="Minhas solicitações ao edifício" description="Só você vê as que abriu. A gestão acompanha e muda a situação." />
        {panel.myIssues.length ? (
          <ul className="divide-y divide-stone-100 border-t border-stone-100">
            {panel.myIssues.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-x-3 px-5 py-2.5 text-sm sm:px-6">
                <span className="min-w-0 flex-1 text-stone-800">{i.title}</span>
                <span className="text-[13px] text-stone-600">
                  {ISSUE_STATUSES[i.status]} · {formatDate(i.requestedOn)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-5 pb-5 text-sm text-stone-500 sm:px-6">Nenhuma ainda.</p>
        )}
      </Card>

      {reporting && <ReportDialog propertyId={propertyId} buildingName={panel.building.name} onClose={() => setReporting(false)} />}
      <Dialog
        open={unlinking}
        onOpenChange={setUnlinking}
        title="Desligar do edifício?"
        description="Você deixa de ver o painel do edifício. Para ligar de novo, peça um novo código à gestão."
        footer={
          <>
            <Button variant="secondary" onClick={() => setUnlinking(false)}>
              Cancelar
            </Button>
            <Button
              variant="danger"
              loading={unlink.isPending}
              onClick={() =>
                unlink.mutate(undefined, {
                  onSuccess: () => {
                    toast.success('Unidade desligada do edifício.');
                    setUnlinking(false);
                  },
                  onError: (e) => toast.error(errorMessage(e)),
                })
              }
            >
              Desligar
            </Button>
          </>
        }
      />
    </div>
  );
}

function ReportDialog({ propertyId, buildingName, onClose }: { propertyId: string; buildingName: string; onClose: () => void }) {
  const toast = useToast();
  const report = useReportToBuilding(propertyId);
  const form = useForm({
    schema: residentIssueInput,
    initial: { title: '', description: '' },
    onSubmit: async (v) => {
      await report.mutateAsync({ title: v.title, description: v.description ?? null });
      toast.success('Solicitação enviada à gestão do edifício.');
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Comunicar problema na área comum"
      description={`Vai para a gestão do ${buildingName}, com o seu nome e a sua unidade, para que possam responder.`}
    >
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <Field label="O que aconteceu" placeholder="Ex.: Lâmpada queimada na garagem, 2º subsolo" autoComplete="off" {...form.field('title')} />
        <TextareaField label="Detalhes (opcional)" rows={3} {...form.field('description')} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={form.submitting}>
            Enviar
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

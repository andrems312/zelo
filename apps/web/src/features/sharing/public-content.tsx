import type { ReactNode } from 'react';
import { AlertTriangle, Home, KeyRound } from 'lucide-react';
import {
  CATEGORIES,
  DOCUMENT_TYPES,
  FEATURES,
  formatInterval,
  ISSUE_STATUSES,
  PROPERTY_KIND_LABEL,
  taskStatus,
  formatAddress,
  todayIn,
  type ManifestChange,
  type PropertyIdentity,
  type PublicDossierContent,
} from '@zelo/shared';
import { Alert, Card } from '@/components/ui/misc';
import { ValidityBadge } from '@/features/documents/documents-tab';
import { IssueStatusBadge } from '@/features/issues/ui';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';

const day = (iso: string | null) => (iso ? formatDate(`${iso}T12:00:00`) : null);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const FEATURE_LABEL = new Map<string, string>(FEATURES.map((f) => [f.key, f.label]));

const CHANGE_TEXT: Record<Exclude<ManifestChange, 'unchanged'>, string> = {
  changed: 'alterado depois',
  archived: 'arquivado depois',
  retired: 'saiu de uso depois',
  removed: 'removido depois',
};

/** Marca o que mudou desde a emissão, como a anotação à margem de um documento conferido. */
function ChangeBadge({ change, fields, filesChanged }: { change: ManifestChange; fields: string[]; filesChanged: number }) {
  const notes = [
    change !== 'unchanged' && `${CHANGE_TEXT[change]}${fields.length ? `: ${fields.join(', ').toLowerCase()}` : ''}`,
    filesChanged > 0 && `${plural(filesChanged, 'arquivo removido ou trocado', 'arquivos removidos ou trocados')}`,
  ].filter(Boolean) as string[];
  if (!notes.length) return null;
  return (
    <span className="mt-1 flex flex-wrap gap-1.5">
      {notes.map((n) => (
        <span
          key={n}
          className={cn(
            'rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset',
            change === 'removed' ? 'bg-red-50 text-red-800 ring-red-200' : 'bg-amber-50 text-amber-900 ring-amber-200',
          )}
        >
          {n}
        </span>
      ))}
    </span>
  );
}

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <Card className="mt-6">
      <div className="border-b border-stone-100 px-5 py-4 sm:px-6">
        <h2 className="font-semibold text-stone-900">{title}</h2>
        {description && <p className="mt-0.5 text-sm text-stone-500">{description}</p>}
      </div>
      {children}
    </Card>
  );
}

function identityRows(i: PropertyIdentity): [string, string][] {
  const address = formatAddress(i);
  const rooms = [
    i.bedrooms !== null && plural(i.bedrooms, 'quarto', 'quartos'),
    i.bathrooms !== null && plural(i.bathrooms, 'banheiro', 'banheiros'),
    i.parkingSpaces !== null && plural(i.parkingSpaces, 'vaga', 'vagas'),
  ].filter(Boolean);
  const area = (n: number | null) => (n === null ? null : `${n.toLocaleString('pt-BR')} m²`);
  const rows: [string, string | null][] = [
    ['Endereço', address ? [address, i.postalCode && `CEP ${i.postalCode}`].filter(Boolean).join(' · ') : null],
    ['Matrícula', i.registryNumber],
    ['Cartório', i.registryOffice],
    ['Inscrição imobiliária', i.municipalTaxId],
    ['Área privativa ou construída', area(i.privateAreaM2)],
    ['Área do terreno', area(i.landAreaM2)],
    ['Cômodos', rooms.join(' · ') || null],
    ['Construtora', i.builderName],
    ['Condomínio ou empreendimento', i.developmentName],
  ];
  return rows.filter((r): r is [string, string] => Boolean(r[1]));
}

/** Resumo do que mudou desde a emissão, em frases curtas. */
export function contentChanges(c: PublicDossierContent): string[] {
  const out: string[] = [];
  const count = (list: { change: ManifestChange }[], change: ManifestChange) => list.filter((x) => x.change === change).length;
  const docs = c.documents;
  const eq = c.equipment;
  const push = (n: number, one: string, many: string) => n > 0 && out.push(plural(n, one, many));
  if (c.added.transfers) out.push('o imóvel mudou de proprietário');
  push(count(docs, 'changed'), 'documento alterado', 'documentos alterados');
  push(count(docs, 'archived'), 'documento arquivado', 'documentos arquivados');
  push(count(docs, 'removed'), 'documento removido', 'documentos removidos');
  push(count(eq, 'changed'), 'equipamento alterado', 'equipamentos alterados');
  push(count(eq, 'retired'), 'equipamento saiu de uso', 'equipamentos saíram de uso');
  push(count(eq, 'removed'), 'equipamento removido', 'equipamentos removidos');
  push(
    [...docs, ...eq].reduce((n, x) => n + x.filesChanged, 0),
    'arquivo removido ou trocado',
    'arquivos removidos ou trocados',
  );
  if (c.identityChanged.length) out.push(`identificação alterada (${c.identityChanged.join(', ').toLowerCase()})`);
  push(c.added.documents, 'documento novo', 'documentos novos');
  push(c.added.equipment, 'equipamento novo', 'equipamentos novos');
  return out;
}

/** O conteúdo da fotografia da emissão, com as mudanças apontadas item por item. */
export function DossierContent({ content: c }: { content: PublicDossierContent }) {
  const today = todayIn('America/Sao_Paulo');
  const changes = contentChanges(c);
  const identity = c.identity ? identityRows(c.identity) : [];

  return (
    <>
      {!c.intact ? (
        <Alert tone="error" title="A fotografia dos documentos e equipamentos não confere" className="mt-6">
          O registro do que este dossiê continha foi alterado depois da emissão. Não confie nas listas abaixo sem
          conversar com o proprietário.
        </Alert>
      ) : changes.length > 0 ? (
        <Alert tone="info" title="O que mudou desde a emissão" className="mt-6">
          {changes.join(' · ')}. Mudanças assim são normais na vida de um imóvel; as listas abaixo mostram cada item como
          estava no dossiê e o que aconteceu depois.
        </Alert>
      ) : (
        <p className="mt-6 text-sm text-stone-600">
          {c.comparedUntil
            ? 'Até a transferência, documentos e equipamentos continuavam como estavam na emissão.'
            : 'Documentos, equipamentos e proprietários continuam como estavam na emissão.'}
        </p>
      )}

      {c.profile && (
        <Section title="Sobre o imóvel">
          <dl className="divide-y divide-stone-100">
            {(
              [
                ['Tipo', PROPERTY_KIND_LABEL[c.profile.kind]],
                ['Ano de construção', c.profile.builtYear ? String(c.profile.builtYear) : null],
                ['Entrega das chaves', day(c.profile.handoverDate)],
                ['No Zelo desde', formatDate(c.profile.registeredAt)],
                ['Características', c.profile.features.map((k) => FEATURE_LABEL.get(k) ?? k).join(' · ') || null],
              ] as [string, string | null][]
            )
              .filter((r): r is [string, string] => Boolean(r[1]))
              .map(([label, value]) => (
                <div key={label} className="grid gap-1 px-5 py-2.5 text-sm sm:grid-cols-3 sm:px-6">
                  <dt className="text-stone-500">{label}</dt>
                  <dd className="text-stone-900 sm:col-span-2">{value}</dd>
                </div>
              ))}
          </dl>
        </Section>
      )}

      <Section title="Proprietários" description="Só as datas: o Zelo não identifica os proprietários anteriores.">
        <ol className="space-y-3 px-5 py-4 sm:px-6" aria-label="Passagens de proprietário">
          {c.ownership.map((o, i) => {
            const Icon = o.kind === 'registered' ? Home : KeyRound;
            return (
              <li key={`${o.kind}-${o.at}`} className="flex items-center gap-3 text-sm">
                <Icon className="size-4 shrink-0 text-brand-700" aria-hidden />
                <span className="font-medium text-stone-900">
                  {o.kind === 'registered' ? 'Cadastro no Zelo' : `Transferência ao ${i + 1}º proprietário`}
                </span>
                <span className="text-stone-500">{formatDate(o.at)}</span>
              </li>
            );
          })}
          {c.added.transfers > 0 && (
            <li className="flex items-center gap-3 text-sm font-medium text-amber-900">
              <AlertTriangle className="size-4 shrink-0" aria-hidden />
              Depois da emissão, o imóvel foi transferido{' '}
              {c.added.transfers === 1 ? 'mais uma vez' : `mais ${c.added.transfers} vezes`}.
            </li>
          )}
        </ol>
      </Section>

      {identity.length > 0 && (
        <Section title="Identificação do imóvel" description="Incluída pelo proprietário nesta emissão.">
          <dl className="divide-y divide-stone-100">
            {identity.map(([label, value]) => (
              <div key={label} className="grid gap-1 px-5 py-2.5 text-sm sm:grid-cols-3 sm:px-6">
                <dt className="text-stone-500">{label}</dt>
                <dd className="text-stone-900 sm:col-span-2">{value}</dd>
              </div>
            ))}
          </dl>
          {c.identityChanged.length > 0 && (
            <p className="border-t border-stone-100 px-5 py-3 text-sm text-amber-900 sm:px-6">
              Alterado depois da emissão: {c.identityChanged.join(', ').toLowerCase()}. Confira com o proprietário.
            </p>
          )}
        </Section>
      )}

      <Section
        title="Documentos"
        description={
          c.documents.length
            ? 'Como estavam na emissão. A validade é conferida hoje.'
            : 'Nenhum documento estava guardado no Zelo na emissão.'
        }
      >
        {c.documents.length > 0 && (
          <ul className="divide-y divide-stone-100">
            {c.documents.map((d, i) => (
              <li key={i} className="flex items-start gap-3 px-5 py-3 sm:px-6">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-stone-900">{d.title}</span>
                  <span className="block text-sm text-stone-500">
                    {[
                      DOCUMENT_TYPES[d.type],
                      d.issuedOn && `emitido em ${day(d.issuedOn)}`,
                      d.files > 0 ? plural(d.files, 'arquivo', 'arquivos') : 'sem arquivo',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  <ChangeBadge change={d.change} fields={d.changedFields} filesChanged={d.filesChanged} />
                </span>
                <ValidityBadge doc={d} today={today} />
              </li>
            ))}
          </ul>
        )}
        {c.added.documents > 0 && (
          <p className="border-t border-stone-100 px-5 py-3 text-sm text-stone-600 sm:px-6">
            Depois da emissão, {plural(c.added.documents, 'documento novo foi guardado', 'documentos novos foram guardados')}.
          </p>
        )}
      </Section>

      <Section
        title="Equipamentos"
        description={c.equipment.length ? 'Como estavam na emissão.' : 'Nenhum equipamento estava cadastrado na emissão.'}
      >
        {c.equipment.length > 0 && (
          <ul className="divide-y divide-stone-100">
            {c.equipment.map((e, i) => (
              <li key={i} className="px-5 py-3 sm:px-6">
                <span className={cn('block font-medium', e.retiredOn ? 'text-stone-500' : 'text-stone-900')}>{e.name}</span>
                <span className="block text-sm text-stone-500">
                  {[
                    CATEGORIES[e.category],
                    [e.brand, e.model].filter(Boolean).join(' '),
                    e.installedOn && `instalado em ${day(e.installedOn)}`,
                    e.retiredOn
                      ? `fora de uso desde ${day(e.retiredOn)}`
                      : e.warrantyUntil &&
                        `garantia até ${day(e.warrantyUntil)}${e.warrantyUntil < today ? ' (vencida)' : ''}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <ChangeBadge change={e.change} fields={e.changedFields} filesChanged={e.filesChanged} />
              </li>
            ))}
          </ul>
        )}
        {c.added.equipment > 0 && (
          <p className="border-t border-stone-100 px-5 py-3 text-sm text-stone-600 sm:px-6">
            Depois da emissão, {plural(c.added.equipment, 'equipamento novo foi cadastrado', 'equipamentos novos foram cadastrados')}.
          </p>
        )}
      </Section>

    </>
  );
}

type PublicRequest = NonNullable<PublicDossierContent['requests']>[number];

function RequestRow({ r }: { r: PublicRequest }) {
  const changed = r.now !== r.status;
  return (
    <li className="flex items-start gap-3 px-5 py-3 sm:px-6">
      <span className="min-w-0 flex-1">
        <span className="block font-medium text-stone-900">{r.title}</span>
        <span className="block text-sm text-stone-500">
          {[
            CATEGORIES[r.category],
            `aberta em ${day(r.requestedOn)}`,
            r.closedOn && `concluída em ${day(r.closedOn)}`,
            r.status !== 'done' && r.scheduledOn && `marcada para ${day(r.scheduledOn)}`,
            r.recordSeq && `serviço registrado, selo #${r.recordSeq}`,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {changed && (
          <span className="mt-1 inline-block rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-900 ring-1 ring-inset ring-amber-200">
            {r.now ? `hoje: ${ISSUE_STATUSES[r.now].toLowerCase()}` : 'removida depois'}
          </span>
        )}
      </span>
      <IssueStatusBadge status={r.status} />
    </li>
  );
}

/** Solicitações da emissão: concluídas separadas das em andamento, que não são serviço feito. */
export function RequestsSection({ requests, openIncluded }: { requests: PublicRequest[]; openIncluded: boolean }) {
  const done = requests.filter((r) => r.status === 'done');
  const open = requests.filter((r) => r.status !== 'done');
  return (
    <Section
      title="Solicitações"
      description="Como estavam na emissão. Só as concluídas viraram serviço realizado; canceladas não aparecem."
    >
      <h3 className="px-5 pt-4 text-sm font-semibold text-stone-700 sm:px-6">Concluídas</h3>
      {done.length ? (
        <ul className="divide-y divide-stone-100">
          {done.map((r, i) => (
            <RequestRow key={i} r={r} />
          ))}
        </ul>
      ) : (
        <p className="px-5 py-3 text-sm text-stone-500 sm:px-6">Nenhuma solicitação concluída.</p>
      )}
      <h3 className="border-t border-stone-100 px-5 pt-4 text-sm font-semibold text-stone-700 sm:px-6">
        Em andamento <span className="font-normal text-stone-500">· ainda não executadas</span>
      </h3>
      {!openIncluded ? (
        <p className="px-5 py-3 text-sm text-stone-500 sm:px-6">O proprietário não incluiu as solicitações em andamento.</p>
      ) : open.length ? (
        <ul className="divide-y divide-stone-100">
          {open.map((r, i) => (
            <RequestRow key={i} r={r} />
          ))}
        </ul>
      ) : (
        <p className="px-5 py-3 text-sm text-stone-500 sm:px-6">Nenhuma solicitação em andamento.</p>
      )}
    </Section>
  );
}

const TASK_STATUS = { overdue: 'Atrasada', due_soon: 'Próxima', scheduled: 'Em dia' } as const;

/** O plano é previsão: a próxima data não é serviço feito. */
export function PlanSection({ plan }: { plan: NonNullable<PublicDossierContent['plan']> }) {
  const today = todayIn('America/Sao_Paulo');
  return (
    <Section
      title="Plano de manutenção"
      description={
        plan.length
          ? 'Como estava na emissão. "Próxima" é uma previsão; o que foi feito aparece nos serviços.'
          : 'Nenhuma manutenção ativa no plano na emissão.'
      }
    >
      {plan.length > 0 && (
        <ul className="divide-y divide-stone-100">
          {plan.map((t, i) => {
            const status = taskStatus(t.nextDueDate, today);
            return (
              <li key={i} className="flex items-start gap-3 px-5 py-3 sm:px-6">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-stone-900">{t.title}</span>
                  <span className="block text-sm text-stone-500">
                    {[
                      formatInterval(t.intervalValue, t.intervalUnit).toLowerCase(),
                      t.lastDoneOn ? `última execução registrada em ${day(t.lastDoneOn)}` : 'nenhuma execução registrada',
                      `próxima prevista para ${day(t.nextDueDate)}`,
                    ].join(' · ')}
                  </span>
                </span>
                <span
                  className={cn(
                    'shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset',
                    status === 'overdue'
                      ? 'bg-red-50 text-red-800 ring-red-200'
                      : status === 'due_soon'
                        ? 'bg-amber-50 text-amber-900 ring-amber-200'
                        : 'bg-brand-50 text-brand-800 ring-brand-200',
                  )}
                >
                  {TASK_STATUS[status]}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

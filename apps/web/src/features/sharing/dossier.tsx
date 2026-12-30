import { Fragment, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, Copy, Download, Eye, FileCheck2, FileText, Fingerprint, Lock, Settings2 } from 'lucide-react';
import {
  can,
  DEFAULT_DOSSIER_VALIDITY,
  DOSSIER_VALIDITY_DAYS,
  DOSSIER_VALIDITY_LABEL,
  dossierExpired,
  formatDossierCode,
  type Dossier,
  type DossierManifestSummary,
  type DossierValidityDays,
  type PropertySummary,
} from '@zelo/shared';
import { Button, buttonClass } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { unitBuildingQuery } from '@/features/buildings/queries';
import { Checkbox, SelectField } from '@/components/ui/field';
import { Alert } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { recordsQuery } from '@/features/records/queries';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDate, formatRelative } from '@/lib/format';
import { formatBytes } from '@/lib/image';
import { dossierPdfUrl, dossiersQuery, useCreateDossier, useRevokeDossier, useUpdateDossier } from './queries';

export function verifyUrl(code: string) {
  return `${window.location.origin}/verificar/${formatDossierCode(code)}`;
}

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

/** O que a fotografia da emissão guardou, com o começo da impressão digital para conferir. */
function ManifestLine({ summary }: { summary: DossierManifestSummary }) {
  const parts = [
    plural(summary.documents, 'documento', 'documentos'),
    plural(summary.equipment, 'equipamento', 'equipamentos'),
    plural(summary.files, 'arquivo', 'arquivos'),
  ];
  if (summary.transfers > 0) parts.push(plural(summary.transfers, 'transferência', 'transferências'));
  return (
    <span className="mt-0.5 flex items-center gap-1 text-xs text-stone-500">
      <Fingerprint className="size-3.5 shrink-0 text-brand-700" aria-hidden />
      <span>
        Fotografia:{' '}
        {parts.map((part) => (
          <Fragment key={part}>
            <span className="whitespace-nowrap">{part} ·</span>{' '}
          </Fragment>
        ))}
        <span className="font-mono whitespace-nowrap" title={`Impressão digital (SHA-256): ${summary.hash}`}>
          {summary.hash.slice(0, 12)}
        </span>
      </span>
    </span>
  );
}

type Validity = DossierValidityDays | null;
const toValidity = (v: string): Validity => (v === 'none' ? null : (Number(v) as DossierValidityDays));

function ValidityOptions() {
  return (
    <>
      {DOSSIER_VALIDITY_DAYS.map((d) => (
        <option key={d} value={d}>
          {DOSSIER_VALIDITY_LABEL[d]}
        </option>
      ))}
      <option value="none">Máximo (5 anos desde a emissão)</option>
    </>
  );
}

function FilesCheckbox({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <Checkbox
      label={
        <>
          <span className="block">Deixar abrir os documentos, notas e manuais pelo link</span>
          <span className="block text-[13px] text-stone-500">
            Só os arquivos guardados até a emissão. Dá para fechar o acesso quando quiser.
          </span>
        </>
      }
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}

/** Situação do link: prazo, visitas de quem não tem acesso ao imóvel e arquivos liberados. */
function LinkLine({ dossier }: { dossier: Dossier }) {
  if (dossier.revokedAt) return null;
  const expired = dossierExpired(dossier);
  const parts = [
    dossier.views.count === 0
      ? 'nenhuma visita'
      : `${dossier.views.count} ${dossier.views.count === 1 ? 'visita' : 'visitas'}${
          dossier.views.lastAt ? `, a última ${formatRelative(dossier.views.lastAt)}` : ''
        }`,
  ];
  if (dossier.allowFiles) {
    parts.push(
      `arquivos liberados${dossier.fileDownloads ? ` (${dossier.fileDownloads} ${dossier.fileDownloads === 1 ? 'aberto' : 'abertos'})` : ''}`,
    );
  }
  return (
    <span className="mt-0.5 flex items-center gap-1 text-xs text-stone-500">
      <Eye className="size-3.5 shrink-0 text-brand-700" aria-hidden />
      <span>
        <span className={cn('whitespace-nowrap', expired && 'font-medium text-red-700')}>
          {expired ? `link vencido em ${formatDate(dossier.expiresAt)}` : `link válido até ${formatDate(dossier.expiresAt)}`}
        </span>
        {parts.map((part) => (
          <Fragment key={part}>
            {' '}
            <span className="whitespace-nowrap">· {part}</span>
          </Fragment>
        ))}
      </span>
    </span>
  );
}

/** Prorrogar o link (o prazo conta a partir de hoje, até 5 anos desde a emissão) e liberar ou fechar os arquivos. */
function LinkSettingsDialog({ dossier, open, onClose }: { dossier: Dossier; open: boolean; onClose: () => void }) {
  const toast = useToast();
  const update = useUpdateDossier(dossier.id);
  const [validity, setValidity] = useState<'keep' | string>('keep');
  const [allowFiles, setAllowFiles] = useState(dossier.allowFiles);
  const expired = dossierExpired(dossier);
  const current = expired ? `vencido em ${formatDate(dossier.expiresAt)}` : `até ${formatDate(dossier.expiresAt)}`;

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={`Link do dossiê ${formatDossierCode(dossier.code)}`}
      description="Quem recebeu o PDF ou o link confere o histórico enquanto o prazo valer. O PDF já enviado continua com a data impressa, mas a página passa a seguir o novo prazo."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            loading={update.isPending}
            onClick={async () => {
              try {
                await update.mutateAsync({
                  ...(validity !== 'keep' && { validDays: toValidity(validity) }),
                  ...(allowFiles !== dossier.allowFiles && { allowFiles }),
                });
                toast.success('Link atualizado.');
                onClose();
              } catch (err) {
                toast.error(errorMessage(err));
              }
            }}
            disabled={validity === 'keep' && allowFiles === dossier.allowFiles}
          >
            Salvar
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <SelectField label="Prazo do link" value={validity} onChange={(e) => setValidity(e.target.value)}>
          <option value="keep">Manter ({current})</option>
          <optgroup label="Valer por mais, a partir de hoje">
            <ValidityOptions />
          </optgroup>
        </SelectField>
        <FilesCheckbox checked={allowFiles} onChange={setAllowFiles} />
      </div>
    </Dialog>
  );
}

function DossierRow({ dossier }: { dossier: Dossier }) {
  const toast = useToast();
  const revoke = useRevokeDossier();
  const [confirm, setConfirm] = useState(false);
  const [settings, setSettings] = useState(false);
  const revoked = dossier.revokedAt !== null;

  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-1 py-3">
      <span
        className={cn(
          'grid size-9 shrink-0 place-items-center rounded-lg',
          revoked ? 'bg-stone-100 text-stone-400' : 'bg-brand-50 text-brand-700',
        )}
      >
        <FileText className="size-4" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn('block font-mono text-sm font-semibold', revoked ? 'text-stone-400 line-through' : 'text-stone-900')}>
          {formatDossierCode(dossier.code)}
        </span>
        <span className="block text-[13px] text-stone-500">
          {formatDate(dossier.createdAt)} · {dossier.recordsCount} {dossier.recordsCount === 1 ? 'serviço' : 'serviços'} ·{' '}
          {formatBytes(dossier.sizeBytes)}
          {dossier.includeIdentity && ' · com endereço'}
          {revoked && ' · revogado'}
        </span>
        {dossier.fromPreviousOwner && (
          <span className="mt-0.5 block text-xs text-stone-500">
            Veio com a entrega: emitido pelo proprietário anterior, só para consulta. O link segue as regras de quem o
            emitiu.
          </span>
        )}
        <LinkLine dossier={dossier} />
        {dossier.manifest && <ManifestLine summary={dossier.manifest} />}
      </span>
      <span className="flex w-full flex-wrap justify-end gap-1 pl-12">
        <a
          href={dossierPdfUrl(dossier.id)}
          download
          className={buttonClass({ variant: 'ghost', size: 'sm' })}
          aria-label={`Baixar dossiê ${formatDossierCode(dossier.code)}`}
        >
          <Download className="size-4" aria-hidden /> PDF
        </a>
        {!revoked && (
          <>
            <Button
              variant="ghost"
              size="sm"
              aria-label="Copiar link de verificação"
              title="Copiar link de verificação"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(verifyUrl(dossier.code));
                  toast.success('Link de verificação copiado.');
                } catch {
                  toast.error('Não foi possível copiar. Copie o código manualmente.');
                }
              }}
            >
              <Copy className="size-4" aria-hidden />
            </Button>
            {!dossier.fromPreviousOwner && (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Prazo e arquivos do link ${formatDossierCode(dossier.code)}`}
                  title="Prazo e arquivos do link"
                  onClick={() => setSettings(true)}
                >
                  <Settings2 className="size-4" aria-hidden />
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setConfirm(true)}>
                  Revogar
                </Button>
              </>
            )}
          </>
        )}
      </span>
      {settings && <LinkSettingsDialog dossier={dossier} open={settings} onClose={() => setSettings(false)} />}
      <Dialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Revogar este dossiê?"
        description="Quem tiver o PDF continua com o arquivo, mas a página de verificação passará a mostrar que ele foi revogado. Use se o dossiê foi enviado por engano."
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirm(false)}>
              Cancelar
            </Button>
            <Button
              variant="danger"
              loading={revoke.isPending}
              onClick={async () => {
                try {
                  await revoke.mutateAsync(dossier.id);
                  toast.success('Dossiê revogado.');
                  setConfirm(false);
                } catch (err) {
                  toast.error(errorMessage(err));
                }
              }}
            >
              Revogar
            </Button>
          </>
        }
      />
    </li>
  );
}

/**
 * O dossiê é o "laudo" do imóvel para vender, alugar ou mostrar ao seguro:
 * um PDF com o plano, o histórico selado e um código para qualquer pessoa conferir a autenticidade.
 */
export function DossierDialog({ property, open, onClose }: { property: PropertySummary; open: boolean; onClose: () => void }) {
  const toast = useToast();
  const list = useQuery({ ...dossiersQuery(property.id), enabled: open });
  const records = useQuery({ ...recordsQuery(property.id), enabled: open });
  const create = useCreateDossier(property.id);
  const [includeCosts, setIncludeCosts] = useState(false);
  const [includePhotos, setIncludePhotos] = useState(true);
  const [includeIdentity, setIncludeIdentity] = useState(false);
  const [includeOpenRequests, setIncludeOpenRequests] = useState(true);
  const [includeBuilding, setIncludeBuilding] = useState(true);
  // O dossiê do próprio edifício: a saúde entra por padrão; as assembleias, só se a gestão marcar.
  const isBuilding = property.kind === 'building';
  const [includeBuildingHealth, setIncludeBuildingHealth] = useState(true);
  const [includeMeetings, setIncludeMeetings] = useState(false);
  // A unidade ligada a um edifício pode levar o resumo dele no dossiê.
  const building = useQuery({
    ...unitBuildingQuery(property.id),
    enabled: open && property.kind !== 'building' && can(property.role, 'building.view'),
  });
  const linked = Boolean(building.data?.linked);
  const [validDays, setValidDays] = useState<Validity>(DEFAULT_DOSSIER_VALIDITY);
  const [allowFiles, setAllowFiles] = useState(false);
  const [created, setCreated] = useState<Dossier | null>(null);

  const sealed = records.data?.filter((r) => r.seal).length ?? 0;
  const unsealed = records.data?.filter((r) => !r.seal && !r.voided).length ?? 0;

  async function generate() {
    try {
      const dossier = await create.mutateAsync({
        includeCosts,
        includePhotos,
        includeIdentity,
        includeOpenRequests,
        includeBuilding: linked && includeBuilding,
        includeBuildingHealth: isBuilding && includeBuildingHealth,
        includeMeetings: isBuilding && includeMeetings,
        validDays,
        allowFiles,
      });
      setCreated(dossier);
      toast.success('Dossiê gerado.');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          setCreated(null);
          onClose();
        }
      }}
      size="lg"
      title="Dossiê do imóvel"
      description="Um PDF com a história do imóvel e o passaporte, com um código para qualquer pessoa conferir que nada foi alterado. Útil para vender, alugar ou mostrar ao seguro."
    >
      {created ? (
        <div className="rounded-xl bg-brand-50 p-5 text-center ring-1 ring-brand-200">
          <FileCheck2 className="mx-auto size-10 text-brand-700" aria-hidden />
          <p className="mt-3 font-semibold text-stone-900">Dossiê pronto</p>
          <p className="mt-1 text-sm text-stone-600">
            Código de verificação <span className="font-mono font-semibold text-stone-900">{formatDossierCode(created.code)}</span>
          </p>
          <div className="mt-4 flex flex-col justify-center gap-2 sm:flex-row">
            <a href={dossierPdfUrl(created.id)} download className={buttonClass({})}>
              <Download className="size-4" aria-hidden /> Baixar PDF
            </a>
            <Button variant="secondary" onClick={() => setCreated(null)}>
              Voltar
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {records.isSuccess && (
            <p className="flex items-start gap-2 text-sm text-stone-600">
              <Lock className="mt-0.5 size-4 shrink-0 text-brand-700" aria-hidden />
              <span>
                {sealed === 0
                  ? 'Ainda não há serviços selados. O dossiê terá o plano e os equipamentos.'
                  : `${sealed} ${sealed === 1 ? 'serviço selado entra' : 'serviços selados entram'} no dossiê.`}
                {unsealed > 0 &&
                  ` ${unsealed} ${unsealed === 1 ? 'registro recente ainda não foi selado e fica' : 'registros recentes ainda não foram selados e ficam'} de fora; sele no histórico se quiser incluí-los.`}
              </span>
            </p>
          )}
          {/* Padrões fortes: quem só quer o PDF não precisa decidir nada. O resto fica em "Mais opções". */}
          <div className="rounded-lg bg-stone-50 p-4 text-sm text-stone-600">
            <p className="font-medium text-stone-900">O que entra</p>
            <p className="mt-1">
              Histórico selado, plano de manutenção, documentos, equipamentos, ambientes, reformas, seguro vigente, vistorias e o
              passaporte do imóvel.
            </p>
            <p className="mt-2 font-medium text-stone-900">O que fica de fora</p>
            <p className="mt-1">
              {[
                !includeCosts && 'valores',
                !includeIdentity && 'endereço e matrícula',
                !allowFiles && 'os arquivos na página de verificação',
                !includePhotos && 'fotos',
                !includeOpenRequests && 'solicitações em andamento',
                linked && !includeBuilding && 'o resumo do edifício',
                isBuilding && !includeBuildingHealth && 'a saúde do edifício',
                isBuilding && !includeMeetings && 'as assembleias',
              ]
                .filter(Boolean)
                .join(', ')
                .replace(/^./, (c) => c.toUpperCase()) || 'Nada: tudo foi incluído'}
              . O código vale por{' '}
              {validDays === null ? '5 anos' : DOSSIER_VALIDITY_LABEL[validDays]}.
            </p>
          </div>
          <details className="group rounded-lg ring-1 ring-stone-200 open:bg-stone-50">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-4 py-3 text-sm font-semibold text-stone-800 hover:bg-stone-50">
              Mais opções
              <ChevronDown className="size-4 text-stone-500 transition-transform group-open:rotate-180" aria-hidden />
            </summary>
            <div className="space-y-3 px-4 pt-1 pb-4">
              <Checkbox
                label="Incluir fotos dos serviços (até 12)"
                checked={includePhotos}
                onChange={(e) => setIncludePhotos(e.target.checked)}
              />
              <Checkbox
                label={
                  <>
                    <span className="block">Incluir valores</span>
                    <span className="block text-[13px] text-stone-500">
                      Gastos dos serviços, orçamentos aprovados e o orçamento e o pago das reformas, só no PDF. A página de
                      verificação nunca mostra valores.
                    </span>
                  </>
                }
                checked={includeCosts}
                onChange={(e) => setIncludeCosts(e.target.checked)}
              />
              <Checkbox
                label={
                  <>
                    <span className="block">Incluir solicitações em andamento</span>
                    <span className="block text-[13px] text-stone-500">
                      Aparecem separadas dos serviços feitos. As concluídas entram sempre; as canceladas, nunca.
                    </span>
                  </>
                }
                checked={includeOpenRequests}
                onChange={(e) => setIncludeOpenRequests(e.target.checked)}
              />
              <Checkbox
                label={
                  <>
                    <span className="block">Incluir endereço, matrícula e áreas</span>
                    <span className="block text-[13px] text-stone-500">
                      Só para quem precisa desses dados, como um comprador ou o cartório.
                    </span>
                  </>
                }
                checked={includeIdentity}
                onChange={(e) => setIncludeIdentity(e.target.checked)}
              />
              {linked && (
                <Checkbox
                  label={
                    <>
                      <span className="block">Incluir o resumo do edifício</span>
                      <span className="block text-[13px] text-stone-500">
                        Situação do plano das áreas comuns, garantias e documentos que a gestão libera aos moradores. Sem pessoas nem
                        solicitações; o nome do edifício só entra com o endereço.
                      </span>
                    </>
                  }
                  checked={includeBuilding}
                  onChange={(e) => setIncludeBuilding(e.target.checked)}
                />
              )}
              {isBuilding && (
                <>
                  <Checkbox
                    label={
                      <>
                        <span className="block">Incluir a saúde do edifício</span>
                        <span className="block text-[13px] text-stone-500">
                          A situação de cada área na data da emissão, com as contagens. Sem a lista de solicitações nem de que unidade vieram.
                        </span>
                      </>
                    }
                    checked={includeBuildingHealth}
                    onChange={(e) => setIncludeBuildingHealth(e.target.checked)}
                  />
                  <Checkbox
                    label={
                      <>
                        <span className="block">Incluir as assembleias liberadas aos moradores</span>
                        <span className="block text-[13px] text-stone-500">
                          Data, título e deliberações, como estão registrados. Antes, confira se as deliberações citam pessoas ou unidades.
                        </span>
                      </>
                    }
                    checked={includeMeetings}
                    onChange={(e) => setIncludeMeetings(e.target.checked)}
                  />
                </>
              )}
              <SelectField
                label="Prazo do código e do link"
                hint="Depois do prazo, a página de verificação só confirma a emissão e informa que o link venceu. Dá para prorrogar até 5 anos desde a emissão."
                value={validDays === null ? 'none' : String(validDays)}
                onChange={(e) => setValidDays(toValidity(e.target.value))}
              >
                <ValidityOptions />
              </SelectField>
              <FilesCheckbox checked={allowFiles} onChange={setAllowFiles} />
            </div>
          </details>
          <div className="flex justify-end">
            <Button onClick={generate} loading={create.isPending}>
              <FileText className="size-4" aria-hidden /> Gerar dossiê
            </Button>
          </div>
        </div>
      )}

      <section className="mt-6 border-t border-stone-100 pt-4" aria-labelledby="dossier-list">
        <h3 id="dossier-list" className="text-xs font-semibold tracking-wide text-stone-500 uppercase">
          Dossiês emitidos
        </h3>
        {list.isPending ? (
          <div className="flex justify-center py-6 text-brand-700">
            <Spinner className="size-5" label="Carregando dossiês" />
          </div>
        ) : list.isError ? (
          <Alert tone="error" className="mt-2">
            {errorMessage(list.error)}
          </Alert>
        ) : list.data.length === 0 ? (
          <p className="py-3 text-sm text-stone-500">Nenhum dossiê emitido ainda.</p>
        ) : (
          <ul className="divide-y divide-stone-100">
            {list.data.map((d) => (
              <DossierRow key={d.id} dossier={d} />
            ))}
          </ul>
        )}
      </section>
    </Dialog>
  );
}

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, Download, FileCheck2, FileText, Fingerprint, Lock } from 'lucide-react';
import { formatDossierCode, type Dossier, type DossierManifestSummary, type PropertySummary } from '@zelo/shared';
import { Button, buttonClass } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Checkbox } from '@/components/ui/field';
import { Alert } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { recordsQuery } from '@/features/records/queries';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';
import { formatBytes } from '@/lib/image';
import { dossierPdfUrl, dossiersQuery, useCreateDossier, useRevokeDossier } from './queries';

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
          <span key={part} className="whitespace-nowrap">
            {part} ·{' '}
          </span>
        ))}
        <span className="font-mono whitespace-nowrap" title={`Impressão digital (SHA-256): ${summary.hash}`}>
          {summary.hash.slice(0, 12)}
        </span>
      </span>
    </span>
  );
}

function DossierRow({ dossier }: { dossier: Dossier }) {
  const toast = useToast();
  const revoke = useRevokeDossier();
  const [confirm, setConfirm] = useState(false);
  const revoked = dossier.revokedAt !== null;

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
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
        {dossier.manifest && <ManifestLine summary={dossier.manifest} />}
      </span>
      <span className="flex gap-1">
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
            <Button variant="ghost" size="sm" onClick={() => setConfirm(true)}>
              Revogar
            </Button>
          </>
        )}
      </span>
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
  const [created, setCreated] = useState<Dossier | null>(null);

  const sealed = records.data?.filter((r) => r.seal).length ?? 0;
  const unsealed = records.data?.filter((r) => !r.seal && !r.voided).length ?? 0;

  async function generate() {
    try {
      const dossier = await create.mutateAsync({ includeCosts, includePhotos, includeIdentity });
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
      description="Um PDF com os proprietários, os documentos, as reformas, o plano de manutenção, o histórico selado, os equipamentos e as fotos, com um código para qualquer pessoa conferir que nada foi alterado. Útil para vender, alugar ou mostrar ao seguro."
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
          <div className="space-y-3 rounded-lg bg-stone-50 p-4">
            <Checkbox
              label="Incluir fotos dos serviços (até 12)"
              checked={includePhotos}
              onChange={(e) => setIncludePhotos(e.target.checked)}
            />
            <Checkbox
              label="Incluir valores gastos"
              checked={includeCosts}
              onChange={(e) => setIncludeCosts(e.target.checked)}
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
          </div>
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

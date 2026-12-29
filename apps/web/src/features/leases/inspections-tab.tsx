import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ClipboardCheck, ShieldAlert } from 'lucide-react';
import type { InspectionKind } from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Alert, Card, CardHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { EmptyState } from '@/features/properties/ui';
import { errorMessage } from '@/lib/api';
import { NewInspectionDialog } from './forms';
import { InspectionList } from './lease-tab';
import { inspectionsQuery } from './queries';

/**
 * Todas as vistorias do imóvel: as inspeções técnicas (laudos), as periódicas e as da locação.
 * As de entrada e saída nascem do contrato, na aba Locação; aqui ficam as que não dependem dele.
 */
export function InspectionsTab({ propertyId, canEdit }: { propertyId: string; canEdit: boolean }) {
  const list = useQuery(inspectionsQuery(propertyId));
  const [creating, setCreating] = useState<InspectionKind | null>(null);
  const actions = canEdit && (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" onClick={() => setCreating('technical')}>
        <ShieldAlert className="size-4" aria-hidden /> Inspeção técnica
      </Button>
      <Button size="sm" variant="secondary" onClick={() => setCreating('routine')}>
        <ClipboardCheck className="size-4" aria-hidden /> Vistoria periódica
      </Button>
    </div>
  );
  return (
    <>
      <Card>
        <CardHeader
          title="Vistorias e laudos"
          description="Estado do imóvel item por item, com fotos e impressão digital. A inspeção técnica classifica cada problema por risco."
          action={list.data?.length ? actions : undefined}
        />
        {list.isPending ? (
          <div className="flex justify-center py-10 text-brand-700">
            <Spinner className="size-6" label="Carregando vistorias" />
          </div>
        ) : list.isError ? (
          <div className="p-5">
            <Alert tone="error">{errorMessage(list.error)}</Alert>
          </div>
        ) : list.data.length === 0 ? (
          <EmptyState icon={ClipboardCheck} title="Nenhuma vistoria ainda" action={actions || undefined}>
            {canEdit
              ? 'Faça uma inspeção técnica para gerar um laudo com classificação de risco, ou uma vistoria periódica para registrar o estado do imóvel.'
              : 'As vistorias e laudos do imóvel aparecem aqui.'}
          </EmptyState>
        ) : (
          <InspectionList inspections={list.data} />
        )}
      </Card>
      {creating && <NewInspectionDialog propertyId={propertyId} lease={null} defaultKind={creating} onClose={() => setCreating(null)} />}
    </>
  );
}

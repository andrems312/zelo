import { useState } from 'react';
import { can, type IssueKind } from '@zelo/shared';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { Button, buttonClass } from '@/components/ui/button';
import { SelectField } from '@/components/ui/field';
import { Alert, PageHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { IssueFormDialog } from '@/features/issues/issue-form';
import { allIssuesQuery } from '@/features/issues/queries';
import { IssueList } from '@/features/issues/ui';
import { propertiesQuery } from '@/features/properties/queries';
import { errorMessage } from '@/lib/api';

/** Área Solicitações: todos os consertos e serviços pedidos, de todos os imóveis. */
export function RequestsPage() {
  const [propertyId, setPropertyId] = useState('');
  const [creating, setCreating] = useState<IssueKind | null>(null);
  const properties = useQuery(propertiesQuery);
  const list = useQuery(allIssuesQuery(propertyId || undefined));
  const multiple = (properties.data?.length ?? 0) > 1;
  const canCreate = properties.data?.some((p) => can(p.role, 'issues.edit') || can(p.role, 'issues.report')) ?? false;

  return (
    <>
      <PageHeader
        title="Solicitações"
        description="Do pedido ao serviço pronto: orçamentos, aprovação e acompanhamento num lugar só."
        action={
          canCreate && (
            <Button onClick={() => setCreating('request')}>
              <Plus className="size-4" aria-hidden /> Nova solicitação
            </Button>
          )
        }
      />

      {multiple && (
        <div className="mb-5">
          <SelectField label="Imóvel" className="sm:w-64" value={propertyId} onChange={(e) => setPropertyId(e.target.value)}>
            <option value="">Todos os imóveis</option>
            {properties.data!.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </SelectField>
        </div>
      )}

      {list.isPending || properties.isPending ? (
        <div className="flex justify-center py-16 text-brand-700">
          <Spinner className="size-6" label="Carregando solicitações" />
        </div>
      ) : list.isError ? (
        <Alert tone="error">{errorMessage(list.error)}</Alert>
      ) : (
        <IssueList
          issues={list.data}
          showProperty={multiple && !propertyId}
          onNew={canCreate ? () => setCreating('request') : undefined}
          onNewIncident={canCreate ? () => setCreating('incident') : undefined}
          newInToolbar={false}
          emptyAction={
            properties.data?.length === 0 && (
              <Link to="/app/imoveis/novo" className={buttonClass()}>
                Cadastrar imóvel
              </Link>
            )
          }
        />
      )}

      <IssueFormDialog
        open={creating !== null}
        onClose={() => setCreating(null)}
        propertyId={propertyId || undefined}
        kind={creating ?? 'request'}
      />
    </>
  );
}

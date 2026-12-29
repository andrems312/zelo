import { useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Building2 } from 'lucide-react';
import { SelectField } from '@/components/ui/field';
import { Alert, Card, PageHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { buttonClass } from '@/components/ui/button';
import { propertiesQuery } from '@/features/properties/queries';
import { ConnectByCode } from '@/features/professionals/ui';
import { EmptyState } from '@/features/properties/ui';
import { errorMessage } from '@/lib/api';

/** Link que o profissional manda ao cliente: o proprietário escolhe o imóvel e confirma. */
export function ConnectPage() {
  const { codigo } = useSearch({ from: '/app/conectar' });
  const navigate = useNavigate();
  const properties = useQuery(propertiesQuery);
  const owned = properties.data?.filter((p) => p.role === 'owner' && !p.historyUntil) ?? [];
  const [propertyId, setPropertyId] = useState('');
  const selected = propertyId || owned[0]?.id || '';

  return (
    <>
      <PageHeader
        title="Dar acesso a um profissional"
        description="Engenheiro, arquiteto ou técnico que vai cuidar do imóvel com você. Confira o nome e o registro antes de confirmar."
      />
      <Card className="max-w-xl p-4 sm:p-5">
        {properties.isPending ? (
          <div className="flex justify-center py-8 text-brand-700">
            <Spinner className="size-6" label="Carregando imóveis" />
          </div>
        ) : properties.isError ? (
          <Alert tone="error">{errorMessage(properties.error)}</Alert>
        ) : owned.length === 0 ? (
          <EmptyState
            icon={Building2}
            title="Você ainda não tem um imóvel seu"
            action={
              <Link to="/app/imoveis/novo" className={buttonClass()}>
                Cadastrar imóvel
              </Link>
            }
          >
            Só o proprietário dá acesso a um profissional. Cadastre o imóvel primeiro.
          </EmptyState>
        ) : (
          <div className="space-y-5">
            {owned.length > 1 && (
              <SelectField label="Imóvel" value={selected} onChange={(e) => setPropertyId(e.target.value)}>
                {owned.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </SelectField>
            )}
            <ConnectByCode
              key={selected}
              propertyId={selected}
              initialCode={codigo ?? ''}
              onDone={() => void navigate({ to: '/app/imoveis/$propertyId', params: { propertyId: selected } })}
            />
          </div>
        )}
      </Card>
    </>
  );
}

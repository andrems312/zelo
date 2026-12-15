import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Mail, MessageCircle, Pencil, Phone, Plus, Users } from 'lucide-react';
import { CATEGORIES, formatMoney, whatsappLink, type Provider } from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Alert, Card } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { EmptyState, formatIsoDate } from '@/features/properties/ui';
import { errorMessage } from '@/lib/api';
import { ProviderDialog, StarRating } from './fields';
import { providersQuery } from './queries';

/** Agenda de contatos de quem presta serviço no imóvel, com o que cada um já fez. */
export function ProvidersTab({ propertyId, canEdit }: { propertyId: string; canEdit: boolean }) {
  const list = useQuery(providersQuery(propertyId));
  const [editing, setEditing] = useState<Provider | 'new' | null>(null);

  if (list.isPending) {
    return (
      <div className="flex justify-center py-16 text-brand-700">
        <Spinner className="size-6" label="Carregando prestadores" />
      </div>
    );
  }
  if (list.isError) return <Alert tone="error">{errorMessage(list.error)}</Alert>;

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-stone-600">
          {list.data.length === 0 ? 'Nenhum prestador cadastrado.' : `${list.data.length} ${list.data.length === 1 ? 'prestador' : 'prestadores'}`}
        </p>
        {canEdit && (
          <Button variant="secondary" size="sm" onClick={() => setEditing('new')}>
            <Plus className="size-4" aria-hidden /> Novo prestador
          </Button>
        )}
      </div>

      {list.data.length === 0 ? (
        <Card>
          <EmptyState
            icon={Users}
            title="Quem cuida do seu imóvel"
            action={
              canEdit && (
                <Button onClick={() => setEditing('new')}>
                  <Plus className="size-4" aria-hidden /> Novo prestador
                </Button>
              )
            }
          >
            Eletricista, encanador, a empresa da caixa d’água. Com o contato aqui, chamar de novo é um toque, e você vê
            quanto já pagou a cada um.
          </EmptyState>
        </Card>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {list.data.map((p) => {
            const wa = p.phone ? whatsappLink(p.phone) : null;
            return (
              <li key={p.id}>
                <Card className="flex h-full flex-col p-4">
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-stone-900">{p.name}</p>
                      <p className="text-sm text-stone-500">{p.specialty ? CATEGORIES[p.specialty] : 'Serviços gerais'}</p>
                      {p.rating && <StarRating value={p.rating} />}
                    </div>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => setEditing(p)}
                        className="-m-1 rounded-md p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
                        aria-label={`Editar ${p.name}`}
                      >
                        <Pencil className="size-4" />
                      </button>
                    )}
                  </div>
                  <p className="mt-3 text-sm text-stone-600">
                    {p.stats.services === 0
                      ? 'Nenhum serviço registrado ainda.'
                      : `${p.stats.services} ${p.stats.services === 1 ? 'serviço' : 'serviços'}${p.stats.totalCents ? ` · ${formatMoney(p.stats.totalCents)}` : ''}${p.stats.lastServiceOn ? ` · último em ${formatIsoDate(p.stats.lastServiceOn)}` : ''}`}
                  </p>
                  {p.notes && <p className="mt-1 line-clamp-2 text-sm text-stone-500">{p.notes}</p>}
                  {(p.phone || p.email) && (
                    <div className="mt-auto flex flex-wrap gap-2 pt-3">
                      {wa && (
                        <a href={wa} target="_blank" rel="noopener noreferrer" className={contactBtn}>
                          <MessageCircle className="size-4" aria-hidden /> WhatsApp
                        </a>
                      )}
                      {p.phone && (
                        <a href={`tel:${p.phone.replace(/[^\d+]/g, '')}`} className={contactBtn}>
                          <Phone className="size-4" aria-hidden /> Ligar
                        </a>
                      )}
                      {p.email && (
                        <a href={`mailto:${p.email}`} className={contactBtn}>
                          <Mail className="size-4" aria-hidden /> E-mail
                        </a>
                      )}
                    </div>
                  )}
                </Card>
              </li>
            );
          })}
        </ul>
      )}

      <ProviderDialog
        key={editing === 'new' ? 'new' : (editing?.id ?? 'none')}
        propertyId={propertyId}
        provider={editing && editing !== 'new' ? editing : undefined}
        open={editing !== null}
        onClose={() => setEditing(null)}
      />
    </>
  );
}

const contactBtn =
  'inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium text-brand-800 ring-1 ring-brand-200 ring-inset hover:bg-brand-50';

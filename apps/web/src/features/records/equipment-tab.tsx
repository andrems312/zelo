import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Camera, Plus, Refrigerator } from 'lucide-react';
import { z } from 'zod';
import { CATEGORIES, equipmentInput, todayIn, type Equipment } from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, SelectField, TextareaField } from '@/components/ui/field';
import { Alert, Card } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { CategoryIcon, EmptyState, formatIsoDate } from '@/features/properties/ui';
import { errorMessage } from '@/lib/api';
import { useForm } from '@/lib/use-form';
import { AttachmentGallery, FilePicker, InstantUpload, usePendingFiles } from './attachments';
import { ProviderSelect, WarrantyFields, warrantyUntil, type WarrantyMode } from './fields';
import { equipmentQuery, useDeleteEquipment, useSaveEquipment } from './queries';
import { WarrantyBadge } from './warranty';

/** Equipamentos do imóvel, com garantia, manual e nota fiscal. */
export function EquipmentTab({ propertyId, canEdit }: { propertyId: string; canEdit: boolean }) {
  const list = useQuery(equipmentQuery(propertyId));
  const [editing, setEditing] = useState<Equipment | 'new' | null>(null);
  const today = todayIn();

  if (list.isPending) {
    return (
      <div className="flex justify-center py-16 text-brand-700">
        <Spinner className="size-6" label="Carregando equipamentos" />
      </div>
    );
  }
  if (list.isError) return <Alert tone="error">{errorMessage(list.error)}</Alert>;

  // Garantias que acabam primeiro aparecem antes.
  const sorted = [...list.data].sort((a, b) => {
    const rank = { expiring: 0, active: 1, none: 2, expired: 3 } as const;
    return rank[a.warranty] - rank[b.warranty] || a.name.localeCompare(b.name, 'pt-BR');
  });
  const current = editing === 'new' ? null : editing ? (list.data.find((e) => e.id === editing.id) ?? editing) : null;

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-stone-600">
          {list.data.length === 0
            ? 'Nenhum equipamento cadastrado.'
            : `${list.data.length} ${list.data.length === 1 ? 'equipamento' : 'equipamentos'}`}
        </p>
        {canEdit && (
          <Button variant="secondary" size="sm" onClick={() => setEditing('new')}>
            <Plus className="size-4" aria-hidden /> Adicionar equipamento
          </Button>
        )}
      </div>

      {sorted.length === 0 ? (
        <Card>
          <EmptyState
            icon={Refrigerator}
            title="Guarde garantias e manuais num só lugar"
            action={
              canEdit && (
                <Button onClick={() => setEditing('new')}>
                  <Plus className="size-4" aria-hidden /> Adicionar equipamento
                </Button>
              )
            }
          >
            Ar-condicionado, aquecedor, bomba, portão, eletrodomésticos. Avisamos 30 dias antes de a garantia acabar,
            ainda a tempo de acionar o fabricante.
          </EmptyState>
        </Card>
      ) : (
        <Card>
          <ul className="divide-y divide-stone-100">
            {sorted.map((e) => (
              <li key={e.id}>
                <button
                  type="button"
                  onClick={() => setEditing(e)}
                  className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-stone-50/70 sm:px-5"
                >
                  <CategoryIcon category={e.category} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-stone-900">{e.name}</span>
                    <span className="mt-0.5 block text-sm text-stone-500">
                      {[[e.brand, e.model].filter(Boolean).join(' ') || CATEGORIES[e.category], e.location].filter(Boolean).join(' · ')}
                      {e.attachments.length > 0 && (
                        <span className="ml-1.5 inline-flex items-center gap-0.5 whitespace-nowrap">
                          <Camera className="size-3.5" aria-label="Arquivos:" /> {e.attachments.length}
                        </span>
                      )}
                    </span>
                    <span className="mt-1.5 block sm:hidden">
                      <WarrantyBadge status={e.warranty} until={e.warrantyUntil} today={today} />
                    </span>
                  </span>
                  <span className="hidden shrink-0 sm:block">
                    <WarrantyBadge status={e.warranty} until={e.warrantyUntil} today={today} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <EquipmentDialog
        propertyId={propertyId}
        item={current}
        open={editing !== null}
        canEdit={canEdit}
        onClose={() => setEditing(null)}
      />
    </>
  );
}

const formSchema = equipmentInput.extend({
  providerId: z.string().optional(),
  warrantyMode: z.string(),
  warrantyDate: z.string().optional(),
  brand: z.string().optional(),
  model: z.string().optional(),
  serialNumber: z.string().optional(),
  location: z.string().optional(),
  notes: z.string().optional(),
  installedOn: z.string().optional(),
});

function EquipmentDialog({
  propertyId,
  item,
  open,
  canEdit,
  onClose,
}: {
  propertyId: string;
  item: Equipment | null;
  open: boolean;
  canEdit: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} size="lg" title={item ? item.name : 'Novo equipamento'}>
      {/* A chave remonta o formulário ao trocar de item. */}
      <EquipmentForm key={item?.id ?? 'new'} propertyId={propertyId} item={item} canEdit={canEdit} onClose={onClose} />
    </Dialog>
  );
}

function EquipmentForm({
  propertyId,
  item,
  canEdit,
  onClose,
}: {
  propertyId: string;
  item: Equipment | null;
  canEdit: boolean;
  onClose: () => void;
}) {
  const toast = useToast();
  const save = useSaveEquipment(propertyId, item?.id);
  const remove = useDeleteEquipment();
  const pending = usePendingFiles();
  const today = todayIn();

  const form = useForm({
    schema: formSchema,
    initial: {
      name: item?.name ?? '',
      category: item?.category ?? 'other',
      brand: item?.brand ?? '',
      model: item?.model ?? '',
      serialNumber: item?.serialNumber ?? '',
      location: item?.location ?? '',
      installedOn: item?.installedOn ?? '',
      warrantyMode: item?.warrantyUntil ? 'date' : 'none',
      warrantyDate: item?.warrantyUntil ?? '',
      providerId: item?.providerId ?? '',
      notes: item?.notes ?? '',
    },
    onSubmit: async ({ warrantyMode, warrantyDate, providerId, installedOn, ...data }) => {
      const saved = await save.mutateAsync({
        ...data,
        installedOn: installedOn || null,
        providerId: providerId || null,
        warrantyUntil: warrantyUntil(warrantyMode as WarrantyMode, warrantyDate, installedOn || today),
      });
      if (!item) {
        const failed = await pending.uploadAll(propertyId, { equipmentId: saved.id });
        if (failed) toast.error('Equipamento salvo, mas alguns arquivos não foram enviados.');
        else toast.success('Equipamento adicionado.');
      } else {
        toast.success('Equipamento atualizado.');
      }
      onClose();
    },
  });

  return (
    <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
      {form.formError && <Alert tone="error">{form.formError}</Alert>}
      <fieldset disabled={!canEdit} className="space-y-5">
        <Field label="Nome" placeholder="Ex.: Ar-condicionado do quarto" {...form.field('name')} />
        <div className="grid gap-5 sm:grid-cols-2">
          <SelectField label="Categoria" {...form.field('category')}>
            {Object.entries(CATEGORIES).map(([key, text]) => (
              <option key={key} value={key}>
                {text}
              </option>
            ))}
          </SelectField>
          <Field label="Onde fica" placeholder="Ex.: Suíte" {...form.field('location')} />
        </div>
        <div className="grid gap-5 sm:grid-cols-3">
          <Field label="Marca" {...form.field('brand')} />
          <Field label="Modelo" {...form.field('model')} />
          <Field label="Nº de série" {...form.field('serialNumber')} />
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Comprado/instalado em" type="date" max={today} {...form.field('installedOn')} />
          <ProviderSelect
            propertyId={propertyId}
            label="Loja ou instalador"
            emptyLabel="Não informar"
            value={form.values.providerId ?? ''}
            onChange={(id) => form.setValue('providerId', id)}
            error={form.errors.providerId}
          />
        </div>
        <WarrantyFields
          mode={form.values.warrantyMode as WarrantyMode}
          date={form.values.warrantyDate ?? ''}
          onMode={(m) => form.setValue('warrantyMode', m)}
          onDate={(d) => form.setValue('warrantyDate', d)}
          error={form.errors.warrantyUntil}
          hint="Contada da data de compra/instalação (ou de hoje, se vazia)."
        />
        {item?.warrantyUntil && form.values.warrantyMode === 'date' && (
          <p className="-mt-2 text-sm text-stone-500">Garantia até {formatIsoDate(item.warrantyUntil)}.</p>
        )}
        <TextareaField label="Observações" rows={2} placeholder="Ex.: filtro modelo X, assistência técnica autorizada Y" {...form.field('notes')} />
      </fieldset>

      <section className="space-y-2">
        <h3 className="text-sm font-semibold text-stone-900">Nota fiscal, manual e fotos</h3>
        {item ? (
          <>
            <AttachmentGallery attachments={item.attachments} canDelete={canEdit} />
            {canEdit && <InstantUpload propertyId={propertyId} target={{ equipmentId: item.id }} existingCount={item.attachments.length} />}
            {!canEdit && item.attachments.length === 0 && <p className="text-sm text-stone-500">Nenhum arquivo.</p>}
          </>
        ) : (
          <FilePicker pending={pending} disabled={form.submitting} />
        )}
      </section>

      {canEdit && (
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
          {item && (
            <Button
              variant="danger-outline"
              className="sm:mr-auto"
              loading={remove.isPending}
              onClick={async () => {
                if (!window.confirm(`Excluir "${item.name}" e os arquivos dele?`)) return;
                try {
                  await remove.mutateAsync(item.id);
                  toast.success('Equipamento excluído.');
                  onClose();
                } catch (err) {
                  toast.error(errorMessage(err));
                }
              }}
            >
              Excluir
            </Button>
          )}
          <Button variant="secondary" onClick={onClose} className={item ? '' : 'sm:ml-auto'}>
            Cancelar
          </Button>
          <Button type="submit" loading={form.submitting}>
            {item ? 'Salvar' : 'Adicionar'}
          </Button>
        </div>
      )}
    </form>
  );
}

import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, History, Home, KeyRound, MapPin, Plus, RotateCcw, Trash2, Users } from "lucide-react";
import {
  PROPERTY_KIND_LABEL,
  todayIn,
  type IsoDate,
  type PropertySummary,
} from "@zelo/shared";
import { Button, buttonClass } from "@/components/ui/button";
import { Alert, Card, PageHeader } from "@/components/ui/misc";
import { Spinner } from "@/components/ui/spinner";
import { useToast } from "@/components/ui/toast";
import { propertiesQuery, trashQuery, useRestoreProperty } from "@/features/properties/queries";
import {
  EmptyState,
  PassportRing,
  UpToDateChip,
  formatIsoDate,
  relativeDue,
} from "@/features/properties/ui";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";

export function PropertiesPage() {
  const properties = useQuery(propertiesQuery);
  const today = todayIn();

  return (
    <>
      <PageHeader
        title="Imóveis"
        description="Cada imóvel tem o próprio plano de manutenção."
        action={
          properties.data?.length ? (
            <Link to="/app/imoveis/novo" className={buttonClass()}>
              <Plus className="size-4" aria-hidden /> Cadastrar imóvel
            </Link>
          ) : null
        }
      />

      {properties.isPending ? (
        <div className="flex justify-center py-16 text-brand-700">
          <Spinner className="size-6" label="Carregando imóveis" />
        </div>
      ) : properties.isError ? (
        <Alert tone="error">{errorMessage(properties.error)}</Alert>
      ) : properties.data.length === 0 ? (
        <Card>
          <EmptyState
            icon={Home}
            title="Cadastre seu primeiro imóvel"
            action={
              <Link
                to="/app/imoveis/novo"
                className={buttonClass({ size: "lg" })}
              >
                <Plus className="size-4" aria-hidden /> Cadastrar imóvel
              </Link>
            }
          >
            Conte o que existe na sua casa ou apartamento e o Zelo monta o plano
            de manutenção sob medida.
          </EmptyState>
        </Card>
      ) : (
        <ul className="grid gap-4 md:grid-cols-2">
          {properties.data.map((p) => (
            <li key={p.id}>
              <Link
                to="/app/imoveis/$propertyId"
                params={{ propertyId: p.id }}
                className="group flex items-center gap-4 rounded-xl bg-white p-5 shadow-card ring-1 ring-stone-200/70 transition-shadow hover:shadow-pop"
              >
                {p.historyUntil || p.role === 'tenant' ? (
                  <span className="flex size-14 shrink-0 items-center justify-center rounded-full bg-stone-100 text-stone-500">
                    {p.role === 'tenant' ? <KeyRound className="size-6" aria-hidden /> : <History className="size-6" aria-hidden />}
                  </span>
                ) : (
                  <PassportRing value={p.passport.percent} caption />
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-lg font-semibold text-stone-900">
                    {p.name}
                  </p>
                  {p.historyUntil ? (
                    <p className="mt-1 text-sm text-stone-600">
                      Histórico até a venda, em {formatDate(p.historyUntil)}
                    </p>
                  ) : (
                    <PropertyCardStatus p={p} today={today} />
                  )}
                </div>
                <ChevronRight
                  className="size-5 shrink-0 text-stone-300 group-hover:text-stone-500"
                  aria-hidden
                />
              </Link>
            </li>
          ))}
        </ul>
      )}
      <TrashSection />
    </>
  );
}

/** Imóveis na lixeira: aparecem só para a proprietária, enquanto ainda dá para restaurar. */
function TrashSection() {
  const trash = useQuery(trashQuery);
  const restore = useRestoreProperty();
  const toast = useToast();
  const navigate = useNavigate();
  if (!trash.data?.length) return null;
  return (
    <section aria-labelledby="lixeira" className="mt-10">
      <h2 id="lixeira" className="flex items-center gap-2 text-base font-semibold text-stone-900">
        <Trash2 className="size-4 text-stone-500" aria-hidden /> Lixeira
      </h2>
      <p className="mt-1 text-sm text-stone-600">
        Ninguém acessa estes imóveis enquanto estão aqui. Restaure antes do prazo; depois, a exclusão é definitiva.
      </p>
      <ul className="mt-4 space-y-3">
        {trash.data.map((p) => (
          <li
            key={p.id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-white p-4 ring-1 ring-stone-200/70"
          >
            <div className="min-w-0">
              <p className="truncate font-semibold text-stone-900">{p.name}</p>
              <p className="text-sm text-stone-600">
                {PROPERTY_KIND_LABEL[p.kind]}
                {p.city && ` · ${p.city}`} · Excluído em {formatDate(p.deletedAt)} · Apagado de vez em{" "}
                {formatDate(p.purgeAfter)}
              </p>
            </div>
            <Button
              variant="secondary"
              loading={restore.isPending && restore.variables === p.id}
              disabled={restore.isPending}
              onClick={async () => {
                try {
                  await restore.mutateAsync(p.id);
                  toast.success("Imóvel restaurado.");
                  await navigate({ to: "/app/imoveis/$propertyId", params: { propertyId: p.id } });
                } catch (err) {
                  toast.error(errorMessage(err));
                }
              }}
            >
              <RotateCcw className="size-4" aria-hidden /> Restaurar
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function PropertyCardStatus({
  p,
  today,
}: {
  p: PropertySummary;
  today: IsoDate;
}) {
  return (
    <>
      {(p.role !== "owner" || p.memberCount > 1) && (
        <p className="mt-1 inline-flex items-center gap-1 rounded-full bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-800">
          <Users className="size-3" aria-hidden />
          {p.role === "tenant"
            ? "Você mora de aluguel"
            : p.role === "professional"
            ? "Você é o profissional deste imóvel"
            : p.role !== "owner"
            ? "Compartilhado com você"
            : `Compartilhado · ${p.memberCount} pessoas`}
        </p>
      )}
      <p className="mt-0.5 flex items-center gap-1 truncate text-sm text-stone-500">
        {PROPERTY_KIND_LABEL[p.kind]}
        {p.city && (
          <>
            <MapPin className="ml-1 size-3.5 shrink-0" aria-hidden /> {p.city}
          </>
        )}
      </p>
      <p className="mt-2 text-sm">
        {p.stats.overdue > 0 ? (
          <span className="font-semibold text-red-700">
            {p.stats.overdue} {p.stats.overdue === 1 ? "atrasada" : "atrasadas"}
          </span>
        ) : p.stats.nextDueDate ? (
          <span
            className="text-stone-600"
            title={formatIsoDate(p.stats.nextDueDate)}
          >
            Próxima: {relativeDue(p.stats.nextDueDate, today).toLowerCase()}
          </span>
        ) : (
          <span className="text-stone-600">Nenhuma tarefa no plano</span>
        )}
        {p.stats.dueSoon > 0 && (
          <span className="text-amber-700"> · {p.stats.dueSoon} em breve</span>
        )}
      </p>
      <p className="mt-2">
        {p.role !== 'tenant' && <UpToDateChip stats={p.stats} />}
      </p>
    </>
  );
}

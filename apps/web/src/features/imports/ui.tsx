import { Link } from '@tanstack/react-router';
import { FileUp, Sparkles } from 'lucide-react';
import { DATA_ORIGINS, type DataOrigin } from '@zelo/shared';
import { buttonClass } from '@/components/ui/button';
import type { ImportKind } from '@/routes/app/import-new';

/** Atalho para importar, ao lado do "novo" de cada aba. */
export function ImportLink({ propertyId, kind, className }: { propertyId: string; kind: ImportKind; className?: string }) {
  return (
    <Link
      to="/app/imoveis/$propertyId/importar"
      params={{ propertyId }}
      search={{ tipo: kind }}
      className={buttonClass({ variant: 'secondary', size: 'sm', className })}
    >
      <FileUp className="size-4" aria-hidden /> Importar
    </Link>
  );
}

/** Selo discreto para o que não foi digitado à mão. */
export function OriginChip({ origin }: { origin: DataOrigin }) {
  if (origin === 'manual') return null;
  return (
    <span
      title={DATA_ORIGINS[origin]}
      className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-600"
    >
      {origin === 'ai_confirmed' && <Sparkles className="size-3" aria-hidden />}
      {origin === 'ai_confirmed' ? 'Lido por IA' : 'Importado'}
    </span>
  );
}

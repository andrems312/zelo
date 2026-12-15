import { Link } from '@tanstack/react-router';
import { CalendarCheck2, Check, FileCheck2, House, ShieldCheck, type LucideIcon } from 'lucide-react';
import { Card, CardHeader, PageHeader } from '@/components/ui/misc';
import { useCurrentUser } from '@/features/auth/queries';
import { VerifyEmailBanner } from '@/features/auth/verify-banner';
import { cn } from '@/lib/cn';

function greeting() {
  const h = new Date().getHours();
  if (h < 12) return 'Bom dia';
  if (h < 18) return 'Boa tarde';
  return 'Boa noite';
}

interface Step {
  title: string;
  description: string;
  icon: LucideIcon;
  done: boolean;
  /** Etapas que dependem de módulos ainda não lançados ficam marcadas como "em breve". */
  soon?: boolean;
  to?: string;
}

export function HomePage() {
  const user = useCurrentUser();
  const firstName = user.name.split(' ')[0];

  const steps: Step[] = [
    {
      title: 'Crie sua conta',
      description: 'Feito! Sua conta está protegida.',
      icon: ShieldCheck,
      done: true,
    },
    {
      title: 'Confirme seu e-mail',
      description: 'É por ele que chegam os lembretes e os avisos de garantia.',
      icon: Check,
      done: user.emailVerified,
    },
    {
      title: 'Cadastre seu imóvel',
      description: 'Conte o que existe na sua casa e o Zelo monta o plano de manutenção sob medida.',
      icon: House,
      done: false,
      soon: true,
    },
    {
      title: 'Receba seu plano de manutenção',
      description: 'Um calendário com o que fazer e quando, baseado nas normas técnicas brasileiras.',
      icon: CalendarCheck2,
      done: false,
      soon: true,
    },
    {
      title: 'Registre o primeiro serviço',
      description: 'Fotos, comprovante e prestador: a prova de que seu imóvel é bem cuidado.',
      icon: FileCheck2,
      done: false,
      soon: true,
    },
  ];
  const doneCount = steps.filter((s) => s.done).length;

  return (
    <>
      <PageHeader title={`${greeting()}, ${firstName}`} description="Vamos deixar seu imóvel em dia." />
      <VerifyEmailBanner />

      <Card>
        <CardHeader
          title="Primeiros passos"
          description={`${doneCount} de ${steps.length} concluídos`}
          action={
            <div
              className="h-2 w-32 overflow-hidden rounded-full bg-stone-100"
              role="progressbar"
              aria-label="Progresso dos primeiros passos"
              aria-valuemin={0}
              aria-valuemax={steps.length}
              aria-valuenow={doneCount}
            >
              <div
                className="h-full rounded-full bg-brand-600 transition-[width]"
                style={{ width: `${(doneCount / steps.length) * 100}%` }}
              />
            </div>
          }
        />
        <ol className="divide-y divide-stone-100">
          {steps.map((step) => (
            <li key={step.title} className="flex items-start gap-4 px-5 py-4 sm:px-6">
              <span
                className={cn(
                  'grid size-10 shrink-0 place-items-center rounded-full',
                  step.done ? 'bg-brand-600 text-white' : 'bg-stone-100 text-stone-500',
                )}
              >
                {step.done ? <Check className="size-5" aria-hidden /> : <step.icon className="size-5" aria-hidden />}
              </span>
              <div className="min-w-0 flex-1">
                <p className={cn('font-semibold', step.done ? 'text-stone-500 line-through' : 'text-stone-900')}>
                  {step.title}
                  <span className="sr-only">{step.done ? ' (concluído)' : ' (pendente)'}</span>
                </p>
                <p className="mt-0.5 text-sm text-stone-600">{step.description}</p>
              </div>
              {step.soon && (
                <span className="shrink-0 rounded-full bg-stone-100 px-2.5 py-1 text-xs font-medium text-stone-600">
                  Em breve
                </span>
              )}
              {step.to && !step.soon && (
                <Link to={step.to} className="shrink-0 text-sm font-semibold text-brand-700 hover:underline">
                  Começar
                </Link>
              )}
            </li>
          ))}
        </ol>
      </Card>
    </>
  );
}

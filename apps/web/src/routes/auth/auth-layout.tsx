import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { ShieldCheck } from 'lucide-react';
import { Logo } from '@/components/ui/misc';

/** Moldura das telas de acesso: formulário à esquerda, mensagem da marca à direita (desktop). */
export function AuthLayout({ title, subtitle, children, footer }: {
  title: string;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <main className="flex flex-col px-5 py-6 sm:px-10">
        <Link to="/" className="w-fit rounded-lg">
          <Logo />
        </Link>
        <div className="mx-auto flex w-full max-w-[400px] flex-1 flex-col justify-center py-10">
          <h1 className="text-2xl font-bold tracking-tight text-stone-900 sm:text-3xl">{title}</h1>
          {subtitle && <p className="mt-2 text-[15px] leading-relaxed text-stone-600">{subtitle}</p>}
          <div className="mt-8">{children}</div>
          {footer && <div className="mt-8 text-center text-sm text-stone-600">{footer}</div>}
        </div>
        <p className="flex items-center justify-center gap-1.5 text-xs text-stone-500">
          <ShieldCheck className="size-3.5" aria-hidden />
          Seus dados ficam protegidos e nunca são vendidos.
        </p>
      </main>

      <aside className="relative hidden overflow-hidden bg-brand-800 lg:block" aria-hidden>
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_30%_20%,rgb(76_159_137/0.45),transparent_55%),radial-gradient(circle_at_80%_90%,rgb(10_35_30/0.7),transparent_60%)]" />
        <div className="relative flex h-full flex-col justify-center px-14 xl:px-20">
          <p className="max-w-md text-3xl font-semibold leading-tight tracking-tight text-white xl:text-4xl">
            A caderneta de revisões que sua casa nunca teve.
          </p>
          <p className="mt-4 max-w-md text-lg leading-relaxed text-brand-100">
            Manutenções no tempo certo, garantias sob controle e um histórico que comprova o cuidado com o seu imóvel.
          </p>
          <ul className="mt-10 max-w-md space-y-3">
            {[
              { label: 'Limpeza da caixa d’água', due: 'em 12 dias', tone: 'bg-amber-300' },
              { label: 'Revisão do aquecedor a gás', due: 'em março', tone: 'bg-brand-300' },
              { label: 'Garantia da geladeira', due: 'vence em 40 dias', tone: 'bg-sky-300' },
            ].map((item) => (
              <li
                key={item.label}
                className="flex items-center gap-3 rounded-xl bg-white/10 px-4 py-3 text-white ring-1 ring-white/15 backdrop-blur"
              >
                <span className={`size-2.5 rounded-full ${item.tone}`} />
                <span className="flex-1 font-medium">{item.label}</span>
                <span className="text-sm text-brand-100">{item.due}</span>
              </li>
            ))}
          </ul>
        </div>
      </aside>
    </div>
  );
}

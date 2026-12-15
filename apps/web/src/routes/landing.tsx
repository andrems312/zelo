import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import {
  BellRing,
  CalendarCheck2,
  FileCheck2,
  FileText,
  House,
  KeyRound,
  ReceiptText,
  ShieldCheck,
  Users,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { buttonClass } from '@/components/ui/button';
import { Logo } from '@/components/ui/misc';
import { meQuery } from '@/features/auth/queries';

export function LandingPage() {
  const { data: me } = useQuery(meQuery);

  return (
    <div className="bg-white">
      <header className="sticky top-0 z-30 border-b border-stone-200/70 bg-white/85 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5 sm:px-8">
          <Link to="/" className="rounded-lg">
            <Logo />
          </Link>
          <nav className="flex items-center gap-2" aria-label="Conta">
            {me ? (
              <Link to="/app" className={buttonClass({ size: 'md' })}>
                Abrir o Zelo
              </Link>
            ) : (
              <>
                <Link to="/entrar" className={buttonClass({ variant: 'ghost' })}>
                  Entrar
                </Link>
                <Link to="/criar-conta" className={buttonClass()}>
                  Criar conta
                </Link>
              </>
            )}
          </nav>
        </div>
      </header>

      <main>
        <section className="relative overflow-hidden">
          <div className="absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_top_right,var(--color-brand-50),transparent_60%)]" />
          <div className="mx-auto grid max-w-6xl items-center gap-12 px-5 py-16 sm:px-8 lg:grid-cols-2 lg:py-24">
            <div>
              <p className="inline-flex items-center gap-2 rounded-full bg-brand-50 px-3 py-1 text-sm font-medium text-brand-800 ring-1 ring-brand-200">
                <ShieldCheck className="size-4" aria-hidden /> Baseado nas normas de manutenção predial
              </p>
              <h1 className="mt-6 text-4xl font-bold tracking-tight text-stone-900 sm:text-5xl lg:text-[56px] lg:leading-[1.05]">
                Seu imóvel em dia, com um histórico que vale.
              </h1>
              <p className="mt-6 max-w-xl text-lg leading-relaxed text-stone-600">
                O Zelo monta o plano de manutenção da sua casa, avisa na hora certa, guarda garantias e notas e
                registra cada serviço. Como a caderneta de revisões de um carro, só que para o seu imóvel.
              </p>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <Link to={me ? '/app' : '/criar-conta'} className={buttonClass({ size: 'lg' })}>
                  {me ? 'Abrir o Zelo' : 'Começar grátis'}
                </Link>
                <a href="#como-funciona" className={buttonClass({ size: 'lg', variant: 'secondary' })}>
                  Como funciona
                </a>
              </div>
            </div>
            <HeroPreview />
          </div>
        </section>

        <section className="border-y border-stone-200 bg-stone-50">
          <div className="mx-auto max-w-6xl px-5 py-16 sm:px-8 lg:py-20">
            <h2 className="max-w-2xl text-3xl font-bold tracking-tight text-stone-900">
              Manutenção esquecida sai caro. E sem comprovante, a garantia fica mais difícil.
            </h2>
            <div className="mt-10 grid gap-6 md:grid-cols-3">
              <Problem
                title="Ninguém lembra de tudo"
                text="Caixa d’água, impermeabilização, aquecedor, ar-condicionado, dedetização: cada item tem sua periodicidade. Esquecer vira infiltração, conserto caro ou risco à saúde."
              />
              <Problem
                title="A prova se perde"
                text="Para cobrar um reparo da construtora, é preciso mostrar que a manutenção foi feita. Notas e recibos espalhados em gavetas e conversas não ajudam."
              />
              <Problem
                title="O cuidado não aparece"
                text="Na hora de vender ou alugar, não há como mostrar que o imóvel foi bem cuidado. Um histórico organizado transmite confiança."
              />
            </div>
          </div>
        </section>

        <section id="como-funciona" className="scroll-mt-16">
          <div className="mx-auto max-w-6xl px-5 py-16 sm:px-8 lg:py-24">
            <h2 className="text-3xl font-bold tracking-tight text-stone-900">Como funciona</h2>
            <ol className="mt-10 grid gap-8 md:grid-cols-3">
              <HowStep
                n={1}
                icon={House}
                title="Conte como é seu imóvel"
                text="Tipo, idade e o que existe nele: piscina, aquecedor a gás, telhado, ar-condicionado..."
              />
              <HowStep
                n={2}
                icon={CalendarCheck2}
                title="Receba o plano sob medida"
                text="Um calendário com cada manutenção e sua periodicidade, com lembretes no celular e por e-mail."
              />
              <HowStep
                n={3}
                icon={FileCheck2}
                title="Registre e comprove"
                text="Fotos, nota e prestador em cada serviço. Tudo vira um dossiê do imóvel em PDF."
              />
            </ol>
          </div>
        </section>

        <section className="bg-brand-900 text-white">
          <div className="mx-auto max-w-6xl px-5 py-16 sm:px-8 lg:py-24">
            <h2 className="max-w-2xl text-3xl font-bold tracking-tight">Tudo sobre o seu imóvel, num lugar só</h2>
            <div className="mt-10 grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-3">
              <Feature icon={BellRing} title="Lembretes na hora certa" text="Avisos antes de cada manutenção vencer, sem precisar lembrar de nada." />
              <Feature icon={ReceiptText} title="Garantias e notas fiscais" text="Saiba quando cada garantia vence e encontre a nota em segundos." />
              <Feature icon={Wrench} title="Seus prestadores de confiança" text="Quem fez cada serviço, quanto custou e como foi." />
              <Feature icon={FileText} title="Dossiê do imóvel" text="Um PDF com todo o histórico para garantia, venda, aluguel ou imposto de renda." />
              <Feature icon={Users} title="Compartilhe com a família" text="Dê acesso ao cônjuge, ao zelador ou ao inquilino, cada um com sua permissão." />
              <Feature icon={KeyRound} title="Histórico que passa adiante" text="Vendeu o imóvel? Transfira o histórico para o novo dono, como a caderneta de um carro." />
            </div>
          </div>
        </section>

        <section>
          <div className="mx-auto max-w-3xl px-5 py-16 sm:px-8 lg:py-24">
            <h2 className="text-3xl font-bold tracking-tight text-stone-900">Perguntas frequentes</h2>
            <div className="mt-8 divide-y divide-stone-200 border-y border-stone-200">
              <Faq q="Serve para imóvel usado ou só para imóvel novo?">
                Para os dois. Imóveis novos ganham ainda mais, porque o histórico ajuda a preservar as garantias da
                construtora. Imóveis usados ganham um plano para colocar a manutenção em dia.
              </Faq>
              <Faq q="De onde vêm as periodicidades das manutenções?">
                Das normas técnicas brasileiras de manutenção de edificações e das recomendações usuais de fabricantes.
                Você pode ajustar cada tarefa à realidade do seu imóvel.
              </Faq>
              <Faq q="Meus dados ficam seguros?">
                Sim. Senhas são guardadas com criptografia forte, o acesso é protegido por sessão segura e você pode
                excluir sua conta e todos os seus dados a qualquer momento. Não vendemos dados.
              </Faq>
              <Faq q="Quanto custa?">
                Começar é grátis. Planos para quem tem vários imóveis virão depois, e o plano gratuito continua
                existindo.
              </Faq>
            </div>
          </div>
        </section>

        <section className="px-5 pb-20 sm:px-8">
          <div className="mx-auto max-w-6xl rounded-3xl bg-brand-50 px-6 py-14 text-center ring-1 ring-brand-100 sm:px-12">
            <h2 className="text-3xl font-bold tracking-tight text-stone-900">Comece a cuidar do seu imóvel hoje</h2>
            <p className="mx-auto mt-3 max-w-xl text-lg text-stone-600">Leva menos de um minuto para criar sua conta.</p>
            <Link to={me ? '/app' : '/criar-conta'} className={buttonClass({ size: 'lg', className: 'mt-8' })}>
              {me ? 'Abrir o Zelo' : 'Criar conta grátis'}
            </Link>
          </div>
        </section>
      </main>

      <footer className="border-t border-stone-200">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-5 py-8 text-sm text-stone-500 sm:flex-row sm:px-8">
          <Logo className="[&_span]:text-base" />
          <nav className="flex gap-6" aria-label="Rodapé">
            <Link to="/termos" className="hover:text-stone-800">
              Termos de Uso
            </Link>
            <Link to="/privacidade" className="hover:text-stone-800">
              Privacidade
            </Link>
          </nav>
          <p>© {new Date().getFullYear()} Zelo</p>
        </div>
      </footer>
    </div>
  );
}

function HeroPreview() {
  const items = [
    { label: 'Limpeza da caixa d’água', meta: 'Vence em 12 dias', dot: 'bg-amber-400' },
    { label: 'Higienização do ar-condicionado', meta: 'Vence em 3 semanas', dot: 'bg-amber-400' },
    { label: 'Revisão do aquecedor a gás', meta: 'Março', dot: 'bg-brand-400' },
    { label: 'Garantia da geladeira', meta: 'Vence em 40 dias', dot: 'bg-sky-400' },
  ];
  return (
    <div aria-hidden className="relative mx-auto w-full max-w-md lg:max-w-none">
      <div className="absolute -inset-4 -z-10 rounded-[32px] bg-brand-100/60 blur-2xl" />
      <div className="rounded-2xl bg-white p-5 shadow-pop ring-1 ring-stone-200 sm:p-6">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm text-stone-500">Apartamento · Pinheiros</p>
            <p className="text-lg font-semibold text-stone-900">Próximas manutenções</p>
          </div>
          <span className="rounded-full bg-brand-50 px-3 py-1 text-sm font-semibold text-brand-800">92% em dia</span>
        </div>
        <ul className="mt-5 space-y-2.5">
          {items.map((i) => (
            <li key={i.label} className="flex items-center gap-3 rounded-xl bg-stone-50 px-4 py-3 ring-1 ring-stone-200/70">
              <span className={`size-2.5 shrink-0 rounded-full ${i.dot}`} />
              <span className="flex-1 truncate text-sm font-medium text-stone-800">{i.label}</span>
              <span className="shrink-0 text-xs text-stone-500">{i.meta}</span>
            </li>
          ))}
        </ul>
        <div className="mt-5 flex items-center gap-3 rounded-xl bg-brand-800 px-4 py-3 text-white">
          <FileCheck2 className="size-5 shrink-0 text-brand-200" />
          <p className="flex-1 text-sm">
            <span className="font-semibold">Impermeabilização registrada</span>
            <span className="block text-brand-200">3 fotos · nota fiscal · R$ 1.850</span>
          </p>
        </div>
      </div>
    </div>
  );
}

function Problem({ title, text }: { title: string; text: string }) {
  return (
    <div className="rounded-2xl bg-white p-6 shadow-card ring-1 ring-stone-200/70">
      <h3 className="text-lg font-semibold text-stone-900">{title}</h3>
      <p className="mt-2 leading-relaxed text-stone-600">{text}</p>
    </div>
  );
}

function HowStep({ n, icon: Icon, title, text }: { n: number; icon: LucideIcon; title: string; text: string }) {
  return (
    <li>
      <div className="flex items-center gap-3">
        <span className="grid size-11 place-items-center rounded-xl bg-brand-50 text-brand-700 ring-1 ring-brand-100">
          <Icon className="size-5" aria-hidden />
        </span>
        <span className="text-sm font-semibold text-brand-700">Passo {n}</span>
      </div>
      <h3 className="mt-4 text-lg font-semibold text-stone-900">{title}</h3>
      <p className="mt-2 leading-relaxed text-stone-600">{text}</p>
    </li>
  );
}

function Feature({ icon: Icon, title, text }: { icon: LucideIcon; title: string; text: string }) {
  return (
    <div>
      <Icon className="size-6 text-brand-300" aria-hidden />
      <h3 className="mt-4 text-lg font-semibold">{title}</h3>
      <p className="mt-2 leading-relaxed text-brand-100">{text}</p>
    </div>
  );
}

function Faq({ q, children }: { q: string; children: React.ReactNode }) {
  return (
    <details className="group py-5">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-left text-[17px] font-semibold text-stone-900 [&::-webkit-details-marker]:hidden">
        {q}
        <span className="text-2xl leading-none font-light text-stone-400 transition-transform group-open:rotate-45" aria-hidden>
          +
        </span>
      </summary>
      <p className="mt-3 leading-relaxed text-stone-600">{children}</p>
    </details>
  );
}

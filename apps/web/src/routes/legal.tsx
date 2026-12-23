import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { Logo } from '@/components/ui/misc';

function LegalLayout({ title, updated, children }: { title: string; updated: string; children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-white">
      <header className="border-b border-stone-200">
        <div className="mx-auto flex h-16 max-w-3xl items-center px-5 sm:px-8">
          <Link to="/" className="rounded-lg">
            <Logo />
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-5 py-12 sm:px-8">
        <h1 className="text-3xl font-bold tracking-tight text-stone-900">{title}</h1>
        <p className="mt-2 text-sm text-stone-500">Última atualização: {updated}</p>
        <div className="mt-8 space-y-6 leading-relaxed text-stone-700 [&_h2]:mt-10 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-stone-900 [&_li]:ml-5 [&_li]:list-disc [&_ul]:space-y-2">
          {children}
        </div>
      </main>
    </div>
  );
}

export function TermsPage() {
  return (
    <LegalLayout title="Termos de Uso" updated="dezembro de 2026">
      <p>
        Estes termos regulam o uso do Zelo, serviço para organizar a manutenção, as garantias e o histórico de
        imóveis. Ao criar uma conta, você concorda com eles.
      </p>
      <h2>1. O serviço</h2>
      <p>
        O Zelo ajuda você a planejar manutenções, receber lembretes e guardar registros e documentos do seu imóvel. As
        periodicidades sugeridas são orientações gerais baseadas em normas técnicas e boas práticas; elas não substituem
        o manual do seu imóvel, as instruções dos fabricantes nem a avaliação de um profissional habilitado.
      </p>
      <h2>2. Sua conta</h2>
      <ul>
        <li>Você é responsável por manter sua senha em sigilo e pelas atividades feitas na sua conta.</li>
        <li>As informações que você cadastra devem ser verdadeiras.</li>
        <li>
          Você pode excluir sua conta a qualquer momento nas Configurações. Se você for proprietário de algum imóvel,
          precisa antes transferi-lo para quem vai continuar cuidando dele ou excluí-lo, para que nenhum imóvel fique sem
          responsável.
        </li>
        <li>
          Um imóvel excluído fica 30 dias na lixeira, e você pode restaurá-lo nesse prazo. Depois disso, ele é apagado de
          vez, com todos os arquivos.
        </li>
      </ul>
      <h2>3. Seu conteúdo</h2>
      <p>
        Os dados, fotos e documentos que você envia continuam sendo seus. Você nos autoriza a armazená-los e
        processá-los apenas para prestar o serviço a você.
      </p>
      <h2>4. Uso aceitável</h2>
      <p>
        Não use o Zelo para atividades ilegais, para enviar conteúdo de terceiros sem autorização nem para tentar
        acessar dados de outras pessoas ou comprometer a segurança do serviço.
      </p>
      <h2>5. Limitação de responsabilidade</h2>
      <p>
        Trabalhamos para manter o serviço disponível e seus dados seguros, mas não garantimos funcionamento
        ininterrupto. O Zelo não se responsabiliza por danos decorrentes de manutenções não realizadas ou realizadas de
        forma inadequada.
      </p>
      <h2>6. Alterações</h2>
      <p>Podemos atualizar estes termos. Mudanças relevantes serão avisadas por e-mail ou no próprio app.</p>
    </LegalLayout>
  );
}

export function PrivacyPage() {
  return (
    <LegalLayout title="Política de Privacidade" updated="dezembro de 2026">
      <p>
        Esta política explica quais dados o Zelo coleta, por que e quais são os seus direitos, de acordo com a Lei
        Geral de Proteção de Dados (Lei nº 13.709/2018).
      </p>
      <h2>Dados que coletamos</h2>
      <ul>
        <li>Dados da conta: nome, e-mail e senha (guardada apenas na forma de hash criptográfico).</li>
        <li>Dados do imóvel que você cadastra: características, tarefas, registros de serviço, documentos e fotos.</li>
        <li>
          Contatos de prestadores de serviço que você decide guardar (nome, telefone, e-mail). Cadastre apenas
          contatos profissionais que você tem o direito de usar.
        </li>
        <li>
          Dados de segurança: endereço IP, tipo de navegador e horários de acesso, para proteger sua conta e mostrar os
          dispositivos conectados.
        </li>
      </ul>
      <h2>Para que usamos</h2>
      <ul>
        <li>Prestar o serviço: montar seu plano, enviar lembretes e gerar relatórios.</li>
        <li>Proteger sua conta contra acessos indevidos.</li>
        <li>
          Fotos enviadas pelo app são reduzidas no seu próprio aparelho, e os metadados (como a localização GPS) são
          removidos antes do envio.
        </li>
        <li>Enviar e-mails essenciais, como confirmação de cadastro e redefinição de senha.</li>
        <li>
          Enviar convites e pedidos de transferência para os e-mails que você indicar. Esses e-mails são usados apenas
          para o convite e ficam guardados enquanto ele existir.
        </li>
      </ul>
      <h2>Compartilhamento e dossiê</h2>
      <ul>
        <li>
          As pessoas que você convida veem os dados do imóvel conforme o tipo de acesso. Ao transferir o imóvel, o novo
          proprietário recebe todo o histórico, inclusive fotos, documentos e contatos de prestadores.
        </li>
        <li>
          Quem tem o código de um dossiê que você emitiu vê, na página de verificação, o nome, a cidade do imóvel e a lista
          de serviços selados (título, data, categoria e prestador), sem valores. Você pode revogar o dossiê a qualquer
          momento. O link vale no máximo 5 anos depois da emissão.
        </li>
        <li>
          Para cada dossiê, guardamos um registro mínimo de autenticidade (código, datas e impressões digitais do
          histórico e do PDF), sem nome, endereço ou dados do imóvel. Ele permite confirmar que um PDF foi emitido pelo
          Zelo, mesmo depois que o imóvel ou a conta for excluída. Na página de verificação, a conferência do PDF é feita
          no seu aparelho: o arquivo não é enviado. Essa conferência mostra que a cópia é idêntica ao arquivo emitido; ela
          não é assinatura digital nem certificação (como a ICP-Brasil).
        </li>
        <li>
          Na entrega de uma transferência, ficam registrados os nomes de quem vendeu e de quem recebeu, a data e um
          resumo do que foi entregue. Os dossiês emitidos por proprietários anteriores não aparecem para o novo
          proprietário, a não ser o que foi anexado à entrega.
        </li>
      </ul>
      <h2>Exclusão e prazos de guarda</h2>
      <ul>
        <li>
          <strong>Imóvel excluído:</strong> fica 30 dias na lixeira. Nesse prazo nada é apagado, mas ninguém acessa o
          imóvel, os convites pendentes são cancelados e os links dos dossiês mostram só a autenticidade. Depois, o imóvel
          é apagado de vez, com fotos, documentos e arquivos.
        </li>
        <li>
          <strong>Conta excluída:</strong> seus dados de conta e suas sessões são apagados na hora. Nos imóveis de outras
          pessoas, o que você registrou continua no histórico delas, sem o seu nome. Convites e registros de entrega
          perdem o seu e-mail e o seu nome. Os PDFs dos dossiês que você emitiu em imóveis já vendidos são apagados,
          menos o que foi anexado à entrega, que faz parte do histórico recebido pelo comprador.
        </li>
        <li>
          <strong>Registro mínimo dos dossiês:</strong> guardado por 5 anos depois da emissão. Passado esse prazo, se o
          dossiê já não existir, o registro é apagado e o código deixa de ser conferível.
        </li>
        <li>
          <strong>Registros de segurança:</strong> tentativas de login falhas são apagadas em 30 dias; endereço IP e
          navegador, em 180 dias. Na exclusão da conta, os eventos ficam sem vínculo com você e sem IP, navegador ou
          e-mail.
        </li>
        <li>
          <strong>Cópias de segurança:</strong> um dado excluído ainda pode existir nos backups por até 180 dias (banco de
          dados) e 35 dias (arquivos), até a cópia expirar.
        </li>
      </ul>
      <h2>O que não fazemos</h2>
      <p>Não vendemos seus dados e não os compartilhamos para publicidade.</p>
      <h2>Seus direitos</h2>
      <p>
        Você pode acessar e corrigir seus dados a qualquer momento no app, e excluir sua conta e seus dados pessoais
        nas Configurações, nas condições descritas acima. Os serviços selados de um imóvel não são alterados depois da
        selagem, para que o histórico continue confiável para quem o recebe; com a exclusão da conta, eles deixam de
        estar ligados ao seu nome.
      </p>
      <h2>Cookies</h2>
      <p>
        Usamos apenas um cookie essencial, que mantém você conectado. Não usamos cookies de rastreamento ou de
        publicidade.
      </p>
    </LegalLayout>
  );
}

export function NotFoundPage() {
  return (
    <div className="grid min-h-dvh place-items-center px-5 text-center">
      <div>
        <p className="text-sm font-semibold text-brand-700">Erro 404</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight text-stone-900">Página não encontrada</h1>
        <p className="mt-3 text-stone-600">O endereço pode ter mudado ou não existir mais.</p>
        <Link to="/" className="mt-6 inline-block font-semibold text-brand-700 hover:underline">
          Voltar para o início
        </Link>
      </div>
    </div>
  );
}

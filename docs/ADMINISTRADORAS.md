# Carteira da administradora

Primeira versão para administradoras que cuidam de vários condomínios. A administradora acompanha
todos os edifícios numa carteira, com equipe e permissões próprias. O síndico decide quem entra e
quem sai, e as unidades nunca entram.

## 1. Como o modelo atual foi adaptado

O edifício já era um imóvel (`properties.kind = 'building'`) com pessoas em `property_members`:
- síndico = `owner`;
- gestão = `editor`;
- conselho = `viewer`.

As unidades são outros imóveis, de outras pessoas, ligadas por `building_units`. Por isso o
acesso a um edifício nunca alcança uma unidade. A administradora foi encaixada **por cima** desse
modelo, sem um segundo sistema de permissões.

| Tabela | Para quê |
|---|---|
| `organizations` | A administradora: nome, CNPJ (só identificação) e o código de conexão. |
| `organization_members` | A equipe, com o papel na administradora: `admin`, `manager` (gerente predial) ou `assistant`. |
| `organization_invites` | Convite por e-mail para a equipe (token de uso único, 7 dias; o banco guarda só o hash). |
| `building_managements` | O vínculo edifício ↔ administradora, do início ao fim. Guarda: teto de acesso (`editor` ou `viewer`), quem liberou, quem encerrou e por quê (`revoked`, `replaced`, `left`). Pertence ao edifício. Há no máximo um ativo por edifício (índice único parcial). |
| `management_assignments` | Quem da equipe (além dos administradores) cuida de cada edifício. |
| `property_members.organization_id` | Marca a linha de acesso que vem da administradora. |

**O acesso continua sendo uma linha em `property_members`.** A sincronização
(`syncManagementAccess`) mantém essas linhas iguais ao vínculo:
- **administradores**: entram em todos os edifícios da carteira;
- **gerentes e assistentes**: entram só nos edifícios atribuídos a eles;
- **papel**: o menor entre o teto que o síndico deu e o papel na administradora. O assistente é
  sempre `viewer`.

Toda a autorização existente (`requirePermission`, `roleCanSql`, filtros de visibilidade, a
varredura de segurança) vale sem mudança. A sincronização roda quando:
- o síndico liga, muda o nível ou encerra;
- alguém entra na equipe, sai dela ou muda de papel;
- a equipe de um edifício muda.

Ela nunca mexe em quem tem acesso direto (convidado pelo síndico, ou o próprio síndico).

## 2. Regras

- **Quem concede e revoga** é só o síndico (`members.manage`, que é exclusiva do proprietário).
  - Ele confere de quem é o código (`/administration/lookup`) e confirma com o nível.
  - Pode mudar o nível ou encerrar quando quiser.
  - A administradora pode encerrar por conta própria (`left`).
- **Trocar de administradora** encerra o vínculo anterior (`replaced`) e abre outro.
  - O histórico guarda o nome de cada uma, mesmo se ela for excluída depois.
  - Tudo o que a equipe registrou (solicitações, serviços selados, documentos, vistorias) fica no
    edifício.
  - Os dossiês do edifício não mudam.
- **Sem acesso automático às unidades.** A equipe só tem linhas no edifício. A carteira e o
  relatório mostram, de cada solicitação, só o nome da unidade, como a gestão já vê. Nunca
  mostram o nome ou o e-mail do morador. Há teste para isso.
- **Linhas da administradora são protegidas.**
  - O síndico não muda nem remove essas linhas pela lista de pessoas (409, com o caminho certo).
  - Ninguém da equipe vira síndico pela troca de síndico.
  - Se o síndico convidar alguém da equipe diretamente, a linha vira acesso direto e sai da
    sincronização.
- **Limites.**
  - A equipe não ocupa as 10 vagas do síndico e tem um limite próprio: 20 pessoas da
    administradora por edifício.
  - Uma equipe tem no máximo 100 pessoas, e uma conta participa de no máximo 5 administradoras.
  - Há limites diários de convites.
- **Exclusão de conta.**
  - O último administrador de uma equipe com outras pessoas precisa promover alguém antes.
  - Quem está sozinho leva a administradora junto, e os vínculos ficam encerrados no histórico do
    edifício.

## 3. Carteira (`GET /organizations/:id/portfolio`)

Por edifício, com o papel que a pessoa tem lá:
- a saúde de hoje (`buildingHealth`);
- a evolução, comparando com o retrato semanal guardado de cerca de 4 semanas atrás, na mesma
  versão das regras:
  - áreas que pioraram;
  - tendência (piorou, melhorou, estável ou sem histórico);
- solicitações abertas e urgentes;
- manutenções atrasadas;
- o próximo vencimento.

Consolidados da carteira:
- solicitações urgentes ou paradas há mais de 30 dias;
- vencimentos em 90 dias: documentos (AVCB, laudos, seguros e outros) e garantias da construtora;
- totais só com contagens.

O administrador vê todos os edifícios e pode filtrar pelos atribuídos a ele. Gerentes e
assistentes veem só os atribuídos.

## 4. Relatório mensal (`GET /properties/:id/reports/monthly[/pdf]?month=AAAA-MM`)

- **Saúde do mês**: vem só dos retratos semanais, que nunca são editados, com:
  - as semanas do mês;
  - o que piorou e o que melhorou;
  - os números do último retrato.
- **Também entram**:
  - os serviços do mês (marcando os selados);
  - as solicitações abertas e concluídas no mês e as que ficaram em aberto;
  - os documentos vencidos ou vencendo;
  - as assembleias.
- **Permissões**: cada parte respeita o papel de quem gera. Sem a permissão, a parte não sai.
- **Quem pode gerar**: síndico, gestão, conselho e administradora. Não pode quem só tem acesso de
  profissional.
- O PDF traz a mesma ressalva da saúde: são avisos de organização, não laudos.

## 5. Telas

- **Carteira (`/app/carteira`)**, no menu de quem é de alguma administradora:
  - **Painel**: indicadores, "Pioraram", solicitações, vencimentos e a lista de edifícios, com
    filtros e o relatório do mês.
  - **Edifícios e equipe**: os pré-cadastros aguardando o síndico (§8), o código, a atribuição da
    equipe e os vínculos encerrados.
  - **Pessoas**: convites, papéis e saída.
- **Cadastro**: em Configurações → Administradora.
- **Convite (`/convite-administradora`)**: funciona com ou sem conta.
- **Convite do pré-cadastro (`/convite-edificio`)**: o síndico confere, corrige e aceita, ou recusa
  sem precisar de conta.
- **Aba "Administradora" do edifício**:
  - a administradora atual, o nível e quem da equipe tem acesso;
  - ligar ou trocar pelo código, e encerrar;
  - as administradoras anteriores.
- **Saúde do edifício**: botão "Relatório do mês" para síndico, gestão e conselho.

## 6. Fora desta versão (de propósito)

- Cobrança, faturamento por edifício e qualquer integração financeira.
- Rateio, boletos e prestação de contas contábil: o Zelo continua não sendo um sistema contábil.
- IA: segue desligada em produção.
- Nenhum serviço externo novo. Os e-mails usam o mesmo envio que já existe.

## 7. O que falta para clientes reais

Detalhado na avaliação comercial em [MATURIDADE_COMERCIAL.md](MATURIDADE_COMERCIAL.md#carteira-da-administradora).

## 8. Pré-cadastro de edifício, com convite ao síndico

A administradora informa os dados básicos de um prédio e convida o síndico por e-mail. O
edifício só passa a existir no Zelo quando o síndico aceita.

### Modelo

- **`building_drafts`** (escopo da administradora, apagado junto com ela). Não é um imóvel:
  - guarda só o que a administradora informou (`data`: nome, endereço, ano, numeração das
    unidades por andar) e o contato do síndico;
  - o convite é um token de uso único (só o hash fica no banco), válido por 14 dias;
  - estados: `pending`, `accepted`, `declined`, `canceled`; "expirado" é um `pending` vencido.
- **Antes do aceite não existe edifício.** Por isso não há o que vazar:
  - nenhuma linha em `properties`, nenhum vínculo, nenhum acesso;
  - nada pode ser publicado (dossiê, relatório) nem apresentado como confirmado pelo síndico;
  - a carteira mostra o pré-cadastro só como "Aguardando o síndico", fora dos indicadores.
- **No aceite**, numa transação, com o convite travado (`for update`):
  - o síndico escolhe **criar um edifício novo** com os dados que conferiu e corrigiu, ou **usar um
    edifício que já é dele no Zelo** (a prévia sugere os que batem por nome ou endereço). No
    segundo caso nada é duplicado e o histórico, os documentos e os dossiês ficam como estavam;
  - o edifício fica com o síndico como dono (`owner`), exatamente como se ele o tivesse criado. A
    administradora não recebe propriedade de nada;
  - nasce um `building_management` com o nível que **o síndico** escolheu (gestão ou consulta),
    ligado ao pré-cadastro (`draftId`). Se o edifício já tinha outra administradora, aquele vínculo
    é encerrado como `replaced`, como na troca pelo código;
  - o pré-cadastro fecha como `accepted`, sem o token e sem o nome e o e-mail do síndico.
- **A aba Administradora** do edifício mostra que o vínculo veio de um pré-cadastro e quando os
  dados foram conferidos.

### Regras

- Só quem administra a administradora (`org.buildings`) cria, corrige, reenvia e cancela. Gerentes e
  assistentes veem a fila sem o contato do síndico.
- **Duplicidade**: barrada (409) quando o prédio já está na carteira (vínculo ativo) ou já tem
  pré-cadastro aberto. A comparação usa o nome sem "Edifício/Condomínio/Residencial" mais a
  cidade, ou rua e número na cidade. Um índice único parcial garante isso também sob concorrência.
- **Correção**: os dados novos aparecem no mesmo link. Trocar o e-mail do síndico gera outro link
  (o anterior deixa de valer) e envia para o novo endereço.
- **Reenvio**: gera outro link e mais 14 dias, também depois de vencido. No máximo 5 envios.
- **Cancelamento**: o link deixa de valer e o contato do síndico é apagado.
- **Expiração**: depois de 14 dias o link não abre nem aceita. Trinta dias depois de vencer, o job
  diário `building-drafts-cleanup` fecha o pré-cadastro e apaga o contato.
- **Aceite**: exige estar logado com o e-mail convidado e marcar a declaração.
- **Recusa**: funciona sem conta, só com o link (quem recebeu por engano também precisa poder
  recusar). Pede um motivo, avisa a administradora e apaga o contato do síndico.
- **Limites**: 200 pré-cadastros abertos e 30 por dia por administradora. A prévia e as respostas
  têm limite de requisições.
- **Auditoria**: `building_draft_created`, `_updated` (com os campos alterados), `_resent`,
  `_canceled`, `_declined` (com o motivo) e `_accepted`. O aceite registra o modo (novo ou
  existente), o nível autorizado, os campos que o síndico corrigiu, a administradora substituída e
  a declaração, e gera também `building_management_granted`. Os e-mails não vão para a auditoria.

### Privacidade e LGPD

- **Dados pessoais tratados antes do aceite**: só o nome e o e-mail do síndico, informados pela
  administradora para um fim único (o convite).
  - Ficam visíveis só para quem administra a administradora.
  - São apagados na recusa, no cancelamento, no aceite (o síndico passa a ser uma conta própria) e
    30 dias depois de vencer.
  - Os dados do prédio são de natureza pública (nome, endereço, ano, numeração). O formulário pede
    para não incluir dados de moradores.
- **Papéis, a validar com jurídico**:
  - antes do aceite, a administradora parece ser a controladora do contato do síndico, e o Zelo, o
    operador;
  - depois do aceite, o condomínio (representado pelo síndico) é o controlador dos dados do edifício;
  - base legal: provavelmente o legítimo interesse da administradora no contato e a execução de
    contrato depois do aceite, a confirmar.
  - Os termos de uso e a política de privacidade **ainda não falam do pré-cadastro**.
- **O convite não prova representação legal do condomínio.** O aceite registra só três coisas: que
  a conta com aquele e-mail aceitou, quando aceitou e que marcou a declaração "sou o síndico ou estou
  autorizado pelo condomínio". O Zelo **não verifica**:
  - a ata de eleição do síndico, o mandato vigente nem a convenção do condomínio;
  - o CNPJ do condomínio nem se o e-mail pertence de fato ao síndico;
  - a existência de contrato entre o condomínio e a administradora;
  - os poderes para autorizar terceiros a tratar dados do condomínio.

  Precisa de **validação jurídica** (advogado com experiência em direito condominial e LGPD):
  - se a declaração com registro é suficiente para o uso pretendido, ou se é preciso pedir a ata e
    o contrato antes de liberar o acesso de gestão;
  - o texto da declaração e da tela de aceite;
  - o que fazer em disputa de representação (dois "síndicos", troca de mandato, destituição);
  - o prazo de guarda dos registros de auditoria do aceite e da recusa;
  - as cláusulas dos termos e da política de privacidade sobre o pré-cadastro e sobre a relação
    entre administradora, condomínio e Zelo.
- **Risco residual conhecido**: uma pessoa que controle o e-mail informado pode aceitar mesmo sem
  ser o síndico. Mitigações atuais:
  - o edifício criado fica com ela, sem dados de ninguém;
  - a administradora recebe só o nível escolhido no aceite;
  - o síndico legítimo pode criar o próprio edifício, e o caso se resolve fora do sistema.

  Não há ainda um fluxo de contestação nem de transferência forçada. Ver
  [MATURIDADE_COMERCIAL.md](MATURIDADE_COMERCIAL.md#carteira-da-administradora).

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
  - **Edifícios e equipe**: o código, a atribuição da equipe e os vínculos encerrados.
  - **Pessoas**: convites, papéis e saída.
- **Cadastro**: em Configurações → Administradora.
- **Convite (`/convite-administradora`)**: funciona com ou sem conta.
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

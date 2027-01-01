# Avaliação comercial: o Zelo nas mãos de uma administradora

Janeiro de 2027. Como se uma administradora real fosse começar a gerenciar dezenas de condomínios
no Zelo. Nada foi implementado nesta avaliação.

## Veredito

**Pronto para um piloto assistido, não para venda aberta.**

- **Piloto possível:** uma ou duas administradoras pequenas (até uns 30 prédios), com contrato
  escrito, acompanhamento próximo e síndicos dispostos a aceitar o convite.
- **Venda aberta a administradoras de dezenas ou centenas de prédios:** há cinco bloqueadores
  (seção 3). O núcleo técnico é sólido (permissões, isolamento das unidades, histórico
  preservado). O que falta é:
  - a base jurídica;
  - a confiança do síndico (ver o que a administradora faz);
  - a segurança de contas corporativas;
  - as ferramentas de operação diária em volume.

## 1. Como foi avaliado

- **Código:** permissões, rotas, avisos, sessões, auditoria, limites e páginas legais.
- **Telas**, percorridas como administradora (Paula), gerente (Bruno), síndico (Roberto) e síndica
  convidada (Carla): Início, Imóveis, Solicitações, Notificações, Carteira, convite e aba
  Administradora.
- **Medição de escala.** Teste temporário, já apagado, com 20, 60 e 120 edifícios ligados a uma
  administradora, cada um com 40 unidades e 3 solicitações. Tempos no banco local, sem rede.

| Tela (API)                   | 20 prédios       | 60 prédios        | 120 prédios        |
| ---------------------------- | ---------------- | ----------------- | ------------------ |
| Carteira (1ª / 2ª abertura)  | 461 / 228 ms     | 1.031 / 671 ms    | 1.798 / 1.246 ms   |
| Edifícios e equipe           | 12 ms            | 14 ms             | 15 ms              |
| Imóveis                      | 15 ms · 48 KB    | 21 ms · 145 KB    | 24 ms · 290 KB     |
| Solicitações (todas)         | 20 ms · 33 KB    | 25 ms · 100 KB    | 28 ms · 199 KB     |
| Início                       | 30 ms            | 38 ms             | 39 ms · 128 KB     |
| Agenda                       | 21 ms · 187 KB   | 37 ms · 561 KB    | 54 ms · **1,1 MB** |

- **Carteira:** cresce linearmente, uns 10 ms por prédio. Daria de 5 a 9 segundos com 500 prédios.
- **Outras listas:** rápidas, mas sem paginação. O peso vai inteiro para o navegador.
- **Avisos:** com tarefas vencendo em 30 prédios, quem administra recebeu 30 avisos no sino. Cada
  pessoa que administra recebe os avisos de **todos** os prédios, sem filtro por responsável.

## 2. Diagnóstico por área

Legenda: ✅ funciona · ◐ incompleto · ⛔ impede a venda · ⏳ pode esperar.

### 2.1 Entrada e implantação de edifícios

- ✅ **Duas portas de entrada:**
  - o código da administradora, digitado pelo síndico;
  - o pré-cadastro com convite, que bloqueia duplicidade, permite usar um edifício que já existe,
    cria as unidades por andar e deixa o síndico escolher o nível de acesso.
- ✅ Depois do aceite, o edifício já nasce com o plano de manutenção do catálogo e a trilha de
  primeiros passos.
- ◐ **Um prédio por vez.** Não há importação de uma lista (CSV). Cinquenta prédios são cinquenta
  formulários.
- ◐ **Códigos das unidades, um por um.** São gerados individualmente, **e só pelo síndico**
  (`building.link` é exclusivo dele).
  - Num prédio de 200 apartamentos, são 200 cliques do síndico.
  - Não existe lista imprimível nem carta por unidade.
  - A administradora, que é quem faz a implantação na prática, não consegue ajudar.
- ◐ **Unidades por andar só em grade uniforme** no pré-cadastro. Prédios irregulares (coberturas,
  lojas, blocos) precisam de acerto manual depois.
- ◐ **Sem checklist de implantação na carteira.** A administradora não vê quais prédios já têm
  AVCB, documentos, unidades ligadas e plano revisado.
- ⛔ **Para venda em volume**, implantar dezenas de prédios depende de trabalho manual do síndico,
  prédio a prédio e unidade a unidade.
- ⏳ OCR e leitura automática de documentos antigos (IA continua desligada).

### 2.2 Equipe e distribuição de responsabilidades

- ✅ **Papéis próprios:** administrador, gerente e assistente.
  - Atribuição por prédio.
  - O papel final é o menor entre o teto do síndico e o papel na administradora; assistente só
    consulta.
  - Quem sai da equipe perde o acesso na hora, por sincronização automática.
  - Convites expiram. Limites de 100 pessoas e de 20 por prédio.
- ◐ **As solicitações não têm responsável.** Não existe um campo "com quem está", nem uma fila por
  pessoa.
- ◐ **Atribuição um prédio por vez**, por diálogo. Não dá para passar 15 prédios de um gerente para
  outro de uma vez (férias, desligamento).
- ◐ **Sem visão de carga:** quantos prédios e solicitações abertas cada pessoa tem.
- ◐ **Papéis fixos.** Não há perfis como "técnico" ou "financeiro". Por ora, é aceitável.
- ⛔ **Sem responsável nem fila por pessoa**, uma equipe de 5 a 10 pessoas com 50 prédios não
  consegue se organizar dentro do Zelo. Voltaria para a planilha.

### 2.3 Acompanhamento diário: solicitações, prazos e ocorrências

- ✅ **Carteira:**
  - solicitações urgentes ou paradas há mais de 30 dias;
  - vencimentos em 90 dias (AVCB, laudos, seguros, garantias);
  - prédios que pioraram.
- ✅ **Solicitações consolidadas** de todos os prédios, com orçamento, aprovação, visita,
  conclusão e ocorrência. Cada uma tem histórico com nome de quem fez cada passo.
- ✅ **Início** com "o que fazer agora" entre todos os prédios. Agenda assinável (.ics).
- ◐ **Filtros:** só por imóvel (uma caixa de seleção com todos os prédios) e por situação.
  - Sem busca.
  - Sem filtro por prioridade, categoria, idade ou responsável.
  - Sem ordenar pelo que está mais atrasado.
- ◐ **Sem prazo de atendimento** por solicitação ("responder em 24 h, resolver em 7 dias"). A
  administradora não mede o próprio serviço.
- ◐ **Notificações sem filtro por prédio nem por responsável.** Com 100 prédios, o sino e o e-mail
  diário de quem administra ficam ilegíveis.
- ◐ **Telas de dono de imóvel:**
  - Início diz "Veja o que seu imóvel precisa agora";
  - Imóveis é uma grade de cartões sem busca, com nomes cortados;
  - o botão principal é "Cadastrar imóvel".

  Com 120 prédios, a tela Imóveis não se usa.
- ◐ **Agenda com 120 prédios pesa 1,1 MB** e lista tudo, sem filtro.
- ⛔ **Filtros, busca e responsável são o mínimo** para uma fila de centenas de solicitações.
- ⏳ Ações em lote (fechar ou reatribuir várias), painel de indicadores de atendimento.

### 2.4 Auditoria visível ao síndico

- ✅ **O que já é registrado:**
  - auditoria interna (`audit_events`) de vínculos, equipe, pré-cadastro, exclusões, entradas e
    contas;
  - histórico de cada solicitação, com nomes;
  - registros selados com hash; exclusões só dentro da janela de desfazer.
- ✅ **A aba Administradora** mostra quem da equipe tem acesso hoje e os vínculos anteriores.
- ◐ **O síndico não vê a trilha.** Não há tela do tipo "o que a administradora fez no meu prédio"
  (quem subiu, trocou ou apagou documentos, mexeu no plano, lançou despesas, aprovou orçamentos).
  A auditoria existe no banco, sem tela.
- ◐ **Leituras não são registradas:** quem abriu ou baixou documentos. Para dados de condomínio, é
  uma pergunta comum de conselho.
- ⛔ **Alçada de aprovação.** Com acesso de gestão, a equipe da administradora pode **aprovar
  orçamentos e lançar despesas** (`finance.edit` faz parte da gestão). Hoje:
  - o síndico recebe o aviso de orçamento aguardando aprovação, mas a equipe pode aprovar antes
    dele;
  - ele não pode reservar essa decisão para si.

  Na prática, aprovar gasto é decisão do síndico ou da assembleia. É o primeiro ponto que um síndico
  cuidadoso vai questionar.
- ⛔ **Sem trilha visível**, o síndico não tem como confiar o acesso de gestão. Essa trilha é a
  contrapartida do acesso que ele concede.

### 2.5 Segurança de contas, sessões e permissões

- ✅ **Contas e sessões:**
  - senha com pelo menos 10 caracteres;
  - bloqueio por tentativas e limite de requisições;
  - sessões de 30 dias com lista e encerramento pela própria pessoa;
  - a troca de senha derruba todas as sessões;
  - tokens guardados só como hash.
- ✅ **Permissões:**
  - definidas por ação, com varredura automática de todas as rotas para estranhos;
  - quem não é membro recebe 404 (não descobre que o recurso existe);
  - as unidades ficam fora do alcance da administradora pelo próprio modelo.
- ◐ **Sessões longas (30 dias, renovadas com o uso)**, sem tempo máximo por organização.
- ◐ **A administradora não encerra as sessões de um funcionário.** Pode só removê-lo da equipe.
  Também não há aviso de entrada em aparelho novo.
- ⛔ **Sem verificação em duas etapas.** Uma conta de administradora dá acesso a dezenas de prédios.
  Um código de aplicativo autenticador (TOTP) não tem custo externo e costuma ser exigido em
  questionários de segurança de clientes.
- ⏳ SSO corporativo (Google/Microsoft) e registro de IP por ação.

### 2.6 Operação com dezenas ou centenas de edifícios

- ✅ **Até uns 50 prédios**, tudo responde bem. As regras de acesso não pioram com o volume.
- ◐ **A carteira recalcula a saúde de cada prédio a cada abertura:** 1,2 a 1,8 s com 120, e de 5 a
  9 s estimados com 500.
  - O retrato semanal da saúde já existe.
  - Falta manter a saúde atual pronta (atualizada por rotina ou a cada mudança) e paginar.
- ◐ **Listas sem paginação.** Imóveis, Solicitações, Agenda e Notificações mandam tudo de uma vez.
- ◐ **Telas gerais pensadas para poucos imóveis:** cartões em grade, caixa de seleção com todos os
  prédios, sem busca.
- ⛔ **Centenas de prédios (administradora média ou grande):** a carteira lenta e as telas sem busca
  impedem. Para dezenas, não.

### 2.7 Relatórios e comunicação com síndicos e conselhos

- ✅ **Relatório mensal por prédio** (tela e PDF) sobre o histórico confiável da saúde, com o que
  melhorou e piorou, solicitações, manutenção e vencimentos.
- ✅ **Outros canais:**
  - dossiê do edifício;
  - avisos aos moradores (documento, assembleia, andamento da própria solicitação);
  - assembleias com ata.
- ◐ **Um relatório por vez,** baixado à mão. Com 60 prédios, são 60 downloads por mês.
- ◐ **Sem envio direto ao síndico e ao conselho** (e-mail com PDF ou link), nem agenda mensal
  automática.
- ◐ **Sem relatório consolidado da carteira** para a diretoria da própria administradora.
- ◐ **Sem a marca da administradora no relatório**, que é o entregável que ela mostra ao cliente.
- ◐ **O conselho só entra convidado pelo síndico.** A administradora não pode sugerir nem pedir.
- ⏳ Canal de mensagens administradora ↔ síndico além das notas de cada solicitação.

### 2.8 Privacidade, LGPD e representação indevida

- ✅ **Unidades privadas por construção:**
  - o morador nunca vira membro do edifício;
  - a administradora vê só contagens;
  - os dados do prédio pertencem ao condomínio e ficam com ele na troca de administradora.
- ✅ **Pré-cadastro sem dados até o aceite.** O contato do síndico é apagado quando o convite
  termina; a declaração fica registrada.
- ⛔ **Páginas legais sem administradora.** Os termos de uso e a política de privacidade **não
  mencionam administradora nenhuma vez**: nem papéis (controlador e operador), nem pré-cadastro, nem
  encarregado de dados.
  - Não existe contrato de operador (DPA) para assinar com a administradora.
  - Uma administradora com departamento jurídico pede isso antes de começar.
- ⛔ **Representação.** O Zelo não verifica se quem aceita ou liga o prédio é o síndico (ata,
  mandato). Também não há procedimento para a **troca de síndico sem cooperação do anterior**:
  - a troca de responsável existe, mas depende do síndico atual;
  - um ex-síndico que não entrega a conta trava o prédio e a administradora junto.

  As duas coisas precisam de decisão jurídica e de um procedimento de suporte, mesmo que manual no
  começo.
- ◐ **Sem fluxo de contestação** ("essa pessoa não é o síndico").
- ◐ **Retenção da auditoria sem prazo definido**, exceto para tentativas de entrada.
- ◐ **E-mail em produção:** convites e avisos dependem de um servidor SMTP real, com remetente e
  reputação. Sem isso, os convites caem no spam. **Escolher o provedor pode ter custo**, e a
  decisão é sua.

## 3. O que realmente impede uma venda

Em ordem:

1. **Base jurídica e contratual:**
   - termos e política com a administradora;
   - contrato de operador (DPA);
   - encarregado de dados;
   - validação da declaração de representação;
   - procedimento de troca de síndico sem cooperação.

   É mais decisão e advogado do que código.
2. **Confiança do síndico:**
   - uma trilha visível do que a administradora fez no prédio;
   - uma alçada: o síndico decide se a gestão pode aprovar orçamentos e lançar despesas.
3. **Segurança de contas corporativas:**
   - verificação em duas etapas (TOTP), que a administradora possa exigir da equipe;
   - encerrar as sessões de um funcionário.
4. **Fila de trabalho:**
   - responsável por solicitação;
   - filtros e busca (prédio, prioridade, idade, responsável);
   - avisos para quem é responsável, não para todos os administradores.
5. **Implantação em volume:**
   - importação de uma lista de prédios (gera pré-cadastros);
   - códigos das unidades em lote, com PDF para imprimir e distribuir.

O item 5 bloqueia a venda para quem tem dezenas de prédios, mas não um piloto pequeno. Os itens 1 a
4 bloqueiam qualquer venda com contrato.

## 4. Proposta de evolução

Todas as fases podem ser feitas sem serviço externo, sem cobrança e sem IA. O PDF, o TOTP, o CSV e
as rotinas usam o que o projeto já tem.

### Fase A: Confiança (antes de qualquer piloto com contrato)

- **Trilha do prédio para o síndico:**
  - lista filtrável das ações da equipe da administradora (documentos, plano, finanças,
    solicitações, equipe), a partir da auditoria que já existe;
  - exportável;
  - sem mostrar dados de unidades.
- **Alçada:**
  - na aba Administradora, o síndico escolhe se a gestão pode aprovar orçamentos e lançar despesas;
  - padrão **não**: a equipe propõe e o síndico aprova;
  - o aviso de orçamento aguardando aprovação, que já existe, passa a deixar claro que a decisão é
    dele.
- **Duas etapas (TOTP):**
  - código de aplicativo autenticador, com códigos de recuperação;
  - a administradora pode exigir de toda a equipe;
  - sem SMS (que teria custo).
- **Sessões da equipe:**
  - o administrador encerra as sessões de um funcionário;
  - aviso por e-mail de entrada em aparelho novo;
  - tempo máximo de sessão definido pela organização.
- **Jurídico (com você e um advogado):**
  - termos, política e DPA;
  - texto da declaração;
  - procedimento de troca de síndico com ata (começar como atendimento manual do suporte,
    registrado na auditoria);
  - retenção da auditoria.

### Fase B: Operação diária

- **Solicitações:**
  - responsável (pessoa da equipe);
  - filtros por prioridade, idade, categoria, prédio e responsável;
  - busca;
  - ordenar pelo que está mais atrasado.
- **Prazos de atendimento por prioridade**, definidos pela própria administradora (o Zelo não
  inventa prazos). A carteira mostra o que estourou.
- **Avisos:**
  - quem é responsável pelo prédio ou pela solicitação recebe o aviso;
  - os administradores recebem um resumo diário por prédio, não cada item.
- **Modo administradora nas telas gerais:**
  - Início e Imóveis em lista com busca;
  - linguagem de "carteira", não de "seu imóvel".
- **Equipe:** atribuição em massa e visão de carga por pessoa.

### Fase C: Implantação em volume

- **Importação CSV de prédios:** gera pré-cadastros, com revisão antes de enviar, usando a
  importação com revisão que já existe.
- **Códigos das unidades em lote**, com PDF de cartas ou cartazes por unidade (pdfkit, que já está
  no projeto).
- **Decidir se a gestão pode gerar códigos** (recomendação abaixo).
- **Checklist de implantação por prédio na carteira:** documentos essenciais, unidades ligadas,
  plano revisado, conselho convidado.
- **Unidades irregulares** (coberturas, lojas, blocos) no pré-cadastro.

### Fase D: Relatórios e comunicação

- Relatório mensal **em lote** (todos os prédios do mês).
- **Envio ao síndico e ao conselho**, com consentimento e opção de parar de receber.
- Logo e nome da administradora no PDF.
- Relatório consolidado da carteira.
- Pedido de convite ao conselho: a administradora sugere e o síndico aprova.

### Fase E: Escala técnica

- Saúde atual materializada (mantida por rotina ou por evento), no lugar do recálculo a cada
  abertura.
- Paginação em Imóveis, Solicitações, Agenda e Notificações.
- Teste de carga fixo com 500 prédios no CI, como guarda.

### Pode esperar

- Cobrança e faturamento (continua fora, por decisão sua).
- SSO, aplicativo móvel e IA (continua desligada em produção).
- Boletos, rateio, contabilidade e integrações financeiras.
- Portal com a marca da administradora e API pública.

## 5. Decisões recomendadas (suas)

| # | Decisão | Recomendação |
| - | ------- | ------------ |
| 1 | Público do primeiro piloto | Administradoras pequenas, de 10 a 40 prédios, sem cobrança ou com contrato manual. |
| 2 | A gestão pode aprovar orçamentos e lançar despesas? | Por padrão, não. O síndico libera na aba Administradora. |
| 3 | Duas etapas obrigatórias? | Sim, para quem administra uma administradora. A administradora escolhe se exige do resto da equipe. TOTP, sem SMS. |
| 4 | A gestão pode gerar os códigos das unidades? | Sim, com registro na trilha do síndico e a opção de ele desligar. Sem isso, a implantação não anda. |
| 5 | Como tratar a representação do condomínio | Começar com a declaração mais o envio opcional da ata (guardada, sem validação automática). Troca forçada de síndico por atendimento manual com ata. Tudo a validar com advogado. |
| 6 | Prazo de guarda da auditoria | Proposta de 5 anos, exportável pelo síndico. A validar com advogado. |
| 7 | E-mail em produção | Precisa de um servidor SMTP com remetente próprio. Escolher o provedor pode ter custo: fica com você. |
| 8 | Ordem | A → B → C → D → E. A e B são pré-requisitos para cobrar de alguém. C é pré-requisito para passar de 30 prédios. |

Detalhes do que já existe: [ADMINISTRADORAS.md](ADMINISTRADORAS.md) e
[MATURIDADE_COMERCIAL.md](MATURIDADE_COMERCIAL.md).

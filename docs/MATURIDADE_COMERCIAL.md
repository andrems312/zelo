# Maturidade e diferenciação comercial: edifícios, garantias e prova temporal

Análise de dezembro de 2026. Avalia três caminhos pelo encaixe na arquitetura, pelo valor para quem usa e pelo impacto em permissões, privacidade, transferências e dossiês. Termina com a escolha e com o que **precisa de validação** em fonte oficial ou com especialista.

## Resumo

| Caminho | Valor | Encaixe | Esforço | Decisão |
|---|---|---|---|---|
| **Garantias da construção por sistema** | Alto e imediato: a dor é concreta (provar a manutenção para não perder a garantia) e serve ao morador, à construtora e ao comprador | Usa o que existe: entrega, plano, histórico selado, documentos, dossiê, avisos | Médio | **Feito** (migration 0039, manifesto v5) |
| Edifícios e gestão por síndicos | Alto, com público novo e recorrente (síndicos e administradoras) | Exige um modelo novo: unidades, áreas comuns, papéis de condomínio | Grande | Em andamento: proposta e primeira versão em [EDIFICIOS.md](EDIFICIOS.md) |
| Comprovação temporal externa | Alto para peritos e disputas; invisível para o morador comum | Encaixa no selo atual (corrente de SHA-256) | Médio, com dependência externa | Analisado; adiado por decisão do produto (29/12/2026) |

## 1. Garantias da construção por sistema (implementado)

**O que é.** Na aba Documentos, cada garantia do termo tem:

- sistema, o que cobre, início, prazo e fim;
- de onde veio (termo, manual) e o documento do imóvel onde está;
- as condições do termo, nas palavras dele;
- as **manutenções do plano que o termo exige**.

Para cada manutenção exigida, o Zelo mostra quantos serviços foram registrados dentro da garantia e quando foi o último. Se a manutenção estiver atrasada enquanto a garantia vale, aparece: "confira no termo se isso afeta a garantia".

**Decisão normativa: o Zelo não traz prazos prontos.**

- A ABNT NBR 17170:2022 recomenda prazos e diretrizes para incorporadoras, construtoras e prestadores. Mas o texto é pago, os prazos podem ser outros no termo de cada empreendimento, e a norma trata de início, perda e atendimento de garantias com regras que não conseguimos conferir no texto oficial.
- Por isso quem cadastra informa o prazo e a fonte. O app sugere só os **sistemas** e as **manutenções do catálogo** que costumam se ligar a cada um, como sugestão do Zelo, não como exigência normativa.
- O app nunca afirma que uma garantia foi perdida.

**Encaixe e impactos**

- **Permissões:** as mesmas dos documentos. O dono e o editor alteram, o leitor vê, o profissional vê e edita (o engenheiro costuma cadastrar), e o inquilino não vê. Ex-proprietário não vê.
- **Transferência:** a garantia é do imóvel e fica com ele na venda, como os documentos. Quem compra vê as garantias e a prova de manutenção do dono anterior.
- **Dossiê:** manifesto versão 5, com as garantias e a prova de manutenção congeladas na emissão. O PDF tem a subseção "Garantias da construção" e avisa que o que vale é o termo.
- **Privacidade:** sem dado pessoal novo; as condições escritas do termo ficam fora do manifesto.
- **Avisos:** 90 dias antes do fim, na tela inicial e no sino. Esse prazo dá tempo de vistoriar e acionar a construtora.
- **Exportação ZIP:** entra como `dados/garantias.json`.
- **Exclusão:** apagar o imóvel apaga as garantias. Tarefa ou documento apagado só desfaz o vínculo.

**Próximos passos naturais**

- Acionar a garantia: abrir uma solicitação ligada a ela, com o prazo e a prova de manutenção anexados.
- Importar a tabela de garantias do manual (a estrutura de importação existe; a leitura por IA continua desligada).
- Visão da construtora: o mesmo cadastro para todas as unidades de um empreendimento (ver seção 2).

## 2. Edifícios e gestão por síndicos (analisado)

**O que o síndico precisa.**

- A NBR 5674 põe a gestão da manutenção das áreas comuns com o síndico, com registro e comprovação. Cada proprietário cuida da sua unidade.
- A documentação típica que o síndico confere inclui AVCB válido, SPDA (NBR 5419) e inspeção predial (NBR 16747).

**Como caberia no Zelo.**

- **Tipo de imóvel "edifício"**, com catálogo próprio: bombas, SPDA, AVCB, elevadores, reservatórios, gerador, portões. A estrutura de catálogo por característica (`FEATURES`, `TEMPLATES`) já suporta isso.
- **Unidades ligadas ao edifício:** cada apartamento continua sendo um imóvel do seu dono. A ligação mostra ao morador o plano das áreas comuns (só leitura) e a situação das garantias do prédio.
- **Papéis novos:**
  - síndico ou administradora: gestão do edifício, sem acesso às unidades;
  - conselho: leitura.
  - O papel de profissional e o painel de clientes já cobrem o técnico.
- **Dinheiro:** o rateio e a prestação de contas são outro produto, com risco regulatório e de suporte. Recomendo deixar fora no começo.

**Impactos**

- **Permissões:**
  - o síndico nunca vê dado da unidade (finanças, locação, documentos pessoais);
  - o morador vê das áreas comuns só o que o síndico publicar;
  - é a mudança mais delicada.
- **Transferências:**
  - a troca de síndico é troca de gestão, não de dono: o edifício não "vende";
  - precisa de um fluxo próprio (passagem de gestão), e o histórico fica com o edifício.
- **Dossiê:** o dossiê da unidade pode citar a situação do edifício (AVCB, manutenção das áreas comuns em dia), o que agrega na venda.
- **Privacidade:** a lista de moradores é dado pessoal com base legal diferente (condomínio). Exige revisão de LGPD antes de construir.

**Por que não agora.** É grande (modelo de dados, papéis, telas próprias) e depende de validar com síndicos o que eles realmente usariam. O estudo de utilidade já recomendava conversar com síndicos profissionais e administradoras antes.

## 3. Comprovação temporal do histórico (analisado)

**O que existe.**

- Cada serviço selado entra numa corrente de SHA-256: mudar o passado quebra a corrente.
- O dossiê guarda a impressão digital do manifesto, e o registro mínimo do dossiê fica 5 anos.
- A porta que resta: quem controla o servidor poderia recalcular a corrente inteira. Um perito vai perguntar isso.

**Opções avaliadas**

| Opção | Custo | Força da prova | Restrições |
|---|---|---|---|
| **OpenTimestamps** (âncora no Bitcoin) | Grátis, sem chave | Forte: a prova é conferida no Bitcoin, sem depender de quem emitiu | Os servidores de agregação são mantidos por voluntários, sem SLA. Dá para rodar um próprio. A confirmação leva horas. Uso comercial dos servidores públicos não é tratado nos termos: confirmar com os mantenedores |
| **Carimbo do tempo ICP-Brasil** (RFC 3161) | **Pago**, por carimbo ou pacote | Forte e com presunção legal no Brasil | Fora por regra de custo, por ora |
| **TSA gratuitas** (RFC 3161) | Grátis | Média: depende da reputação de quem carimba | Sem SLA nem validade jurídica especial |
| **Testemunha por e-mail** (enviar o hash do topo da corrente ao dono) | Grátis | Fraca a média: o provedor de e-mail do dono guarda a data | Nenhuma: usa o envio de e-mail que já existe |

> **Decisão (29/12/2026): adiado.** O OpenTimestamps não será integrado agora. O caminho abaixo fica registrado para quando a prova temporal externa voltar à pauta; nada no código depende dele.

**Recomendação (para o futuro)**

1. Primeiro, a âncora OpenTimestamps diária do topo da corrente, num job:
   - um hash por dia, de todos os imóveis juntos;
   - nenhum dado do imóvel sai do Zelo, só um hash;
   - a prova `.ots` fica guardada e vai no dossiê, e a página de verificação mostra "ancorado no Bitcoin em …".
   - Sem custo, mas é dependência externa. Proponho que você decida, como fez com o INMET.
2. Depois, se houver demanda de perícia, avaliar o carimbo ICP-Brasil, que é pago, por dossiê emitido.

**Impactos.** Nenhum em permissões e transferências: é uma camada sobre o selo. No dossiê, ganha uma linha de prova temporal. Em privacidade, só hashes saem do Zelo.

## Carteira da administradora

Primeira versão implementada; o modelo e as regras estão em [ADMINISTRADORAS.md](ADMINISTRADORAS.md).

### O que já sustenta uma venda

- **Uma tela para a manhã do gerente.** Mostra o que tem prioridade, o que piorou no mês, as
  urgências e os vencimentos de AVCB, laudos e garantias em todos os prédios.
- **Relatório mensal pronto para o conselho.** Sai do histórico da saúde, que não é editado depois.
  Ajuda a defender a renovação do contrato de administração.
- **Consentimento claro.** O síndico liga pelo código, define o nível e encerra quando quiser.
- **Histórico que fica com o condomínio.** A troca de administradora não apaga nada. Isso diferencia
  o Zelo das planilhas e dos sistemas que somem com o contrato.
- **Privacidade das unidades garantida pelo modelo.** Não depende de um filtro de tela. Há testes de
  isolamento.

### O que falta para clientes reais

Avaliação integrada, com medição de escala e proposta de evolução: [AVALIACAO_ADMINISTRADORAS.md](AVALIACAO_ADMINISTRADORAS.md).

Em ordem de impacto:

1. **Entrada em escala.** O pré-cadastro com convite ao síndico já existe
   ([ADMINISTRADORAS.md §8](ADMINISTRADORAS.md#8-pré-cadastro-de-edifício-com-convite-ao-síndico)).
   Ainda falta, para uso comercial:
   - **validação jurídica** do aceite como autorização. A declaração registrada não prova
     representação do condomínio: falta decidir se é preciso pedir a ata e o contrato;
   - termos de uso e política de privacidade cobrindo o pré-cadastro e os papéis de controlador;
   - um fluxo de contestação, para quando quem aceitou não era o síndico;
   - importação de uma lista de prédios (CSV) em vez de um por um;
   - envio de e-mail com domínio e reputação próprios: convites para quem não conhece o Zelo caem
     fácil no spam, e hoje não há métrica de entrega.
2. **Desempenho com carteiras grandes.** A carteira calcula a saúde de cada edifício a cada
   abertura.
   - Funciona bem até algumas dezenas de prédios.
   - Para centenas, é preciso guardar os indicadores no job diário e paginar.
3. **Rotina da equipe.** Faltam:
   - responsável e prazo por solicitação;
   - comentários com o síndico;
   - agenda de todos os prédios;
   - resumo semanal por e-mail com o que piorou.
4. **Relatório com a marca da administradora** e envio direto ao conselho. Mais exportação em CSV da
   carteira.
5. **Transparência para o síndico.** A trilha de auditoria (o que cada pessoa da administradora fez)
   já é gravada, mas não aparece para ele.
6. **Segurança de contas corporativas.** Faltam:
   - verificação em duas etapas obrigatória para a equipe;
   - política de sessão;
   - saída rápida de quem deixou a empresa (hoje é manual, pela tela Pessoas).
7. **Base contratual.**
   - Termos B2B.
   - Acordo de tratamento de dados entre o condomínio (controlador) e a administradora (operadora).
   - Suporte e nível de serviço.
   - Precisa de **profissional jurídico**.
8. **Cobrança por edifício ou por carteira.** Não implementada, como combinado. O modelo
   (`building_managements` ativos por administradora) já dá a base para medir o uso.

### Validar com administradoras antes de investir mais

- Quais indicadores elas usam no dia a dia.
- Qual formato de relatório os conselhos aceitam.
- Se o código digitado pelo síndico é aceitável, ou se elas precisam do fluxo de cadastro pela
  administradora.
- Quanto pagariam por edifício.

## O que precisa de validação

| Ponto | Com quem ou onde |
|---|---|
| Prazos recomendados, início da contagem (entrega, habite-se, auto de conclusão) e regras de perda da NBR 17170 | Texto oficial da ABNT (pago) e um engenheiro diagnóstico ou perito (IBAPE) |
| Se manutenção atrasada afasta a garantia, e em que condições | Advogado de direito imobiliário e do consumidor. O Zelo só avisa e pede para conferir o termo |
| Prazos legais que convivem com o termo (Código de Defesa do Consumidor e Código Civil, como a responsabilidade pela solidez e segurança) e a relação deles com a garantia contratual | Advogado. Não colocamos prazos legais no app |
| Se a garantia segue com o novo dono na venda | Advogado (o Zelo mantém as garantias com o imóvel por padrão) |
| Obrigações do síndico, validade do AVCB (estadual) e periodicidade de inspeção do SPDA | Legislação do Corpo de Bombeiros de cada estado, NBR 5419 e NBR 5674, e síndicos profissionais |
| Uso comercial dos servidores públicos do OpenTimestamps | Mantenedores do projeto |

Fontes: [NBR 17170 no SíndicoNet](https://www.sindiconet.com.br/legislacao/nbr-17-170-garantias-e-prazos-da-edificacao), [lançamento pela CBIC](https://cbic.org.br/norma-abnt-nbr-17170-e-lancada/), [apresentação de Carlos Del Mar (IBAPE)](https://biblioteca.ibape-nacional.com.br/wp-content/uploads/2023/12/CARLOS-DEL-MAR-ABNT-NBR-17170-edificacoes.pdf), [garantias na construção (Target)](https://www.normas.com.br/visualizar/artigo-tecnico/4482/as-condicoes-e-os-prazos-de-garantias-em-servicos-de-construcao-de-edificacoes), [NBR 5674 no SíndicoNet](https://www.sindiconet.com.br/informese/nbr-5674-a-bussola-da-gestao-de-manutencao-predial-manutencao-manutencao-predial), [inspeção predial em condomínios](https://www.sindiconet.com.br/informese/norma-inspecao-predial-aplicada-em-condominios-manutencao-manutencao-predial), [OpenTimestamps](https://opentimestamps.org/), [servidor do OpenTimestamps](https://github.com/opentimestamps/opentimestamps-server).

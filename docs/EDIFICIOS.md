# Edifícios e condomínios

Proposta de evolução (dezembro de 2026) e o que a primeira versão entrega. A pergunta de partida: como levar o Zelo para o síndico e a administradora sem enfraquecer o que já protege o morador (permissões por papel, LGPD, transferências, dossiês selados).

## 1. O que a arquitetura atual já oferece

| Peça | Como é hoje | Serve para o edifício? |
|---|---|---|
| Imóvel (`properties`) | Unidade de tudo: plano, histórico selado, documentos, equipamentos, ambientes, vistorias, garantias, gastos, seguros, reformas, dossiê, avisos, exportação | Sim. O edifício é um imóvel; as áreas comuns são os ambientes dele |
| Vínculos (`property_members`) | Um proprietário obrigatório, mais editor, leitor, inquilino e profissional, com permissões ação por ação (`ROLE_PERMISSIONS`) | Sim, com outros nomes: síndico, gestão, conselho, profissional |
| Guarda de acesso (`requirePermission`) | Só vínculos diretos; quem não tem vínculo recebe 404 | Precisa continuar assim: morador não vira membro do edifício |
| Transferência | Venda: o comprador vira dono, o vendedor perde o acesso (ou fica só com o histórico) e o período anterior fica escondido do novo dono | **Não serve**: o condomínio não é vendido e o novo síndico precisa do histórico inteiro |
| Locação e inquilino | Contrato do imóvel | Não se aplica ao edifício |
| Catálogo | Características (`FEATURES`) e tarefas (`TEMPLATES`) pensadas para a unidade | Precisa de um catálogo próprio de áreas comuns |

**Conclusão.** Um módulo paralelo de "condomínio" duplicaria plano, histórico, documentos, selo e dossiê, e cada correção teria de ser feita duas vezes. A expansão reaproveita o imóvel e acrescenta três coisas: o tipo `building`, as unidades e uma ponte de leitura controlada entre a unidade e o edifício.

## 2. Modelo proposto

```
 Edifício (property kind=building)          Unidade (property kind=apartment|house)
 ├─ membros: síndico, gestão, conselho,     ├─ membros: dono, família, inquilino...
 │  profissionais                           │
 ├─ áreas comuns (rooms), equipamentos,     │
 │  plano, histórico, garantias, dossiê     │
 └─ building_units ──────── vínculo ────────┘
    rótulo "Apto 84", bloco, andar           (o dono da unidade digita o código)
```

- **Edifício** é um imóvel do tipo `building`:
  - as áreas comuns são os ambientes dele;
  - os equipamentos compartilhados (bombas, elevadores, gerador) são os equipamentos dele;
  - plano, histórico selado, documentos, vistorias, garantias, seguros, obras e dossiê funcionam como já funcionam.
- **Unidades** (`building_units`) são linhas do edifício: rótulo, bloco e andar.
  - Uma unidade pode estar ligada ao imóvel que o dono dela tem no Zelo. Esse imóvel continua sendo **do dono**, com o cadastro individual de sempre.
  - O vínculo guarda só o id da unidade, a data e quem ligou.
- **Ligação** por código de uso único:
  - a gestão gera um código por unidade (só o hash fica guardado) e entrega ao morador;
  - o dono da unidade digita o código no próprio imóvel.
  - Sem diretório e sem busca: ninguém descobre um edifício ou uma unidade de fora.
- **Painel do edifício na unidade:** a pessoa da unidade vê uma **projeção escolhida** do edifício, servida por uma rota da unidade (`/properties/:unidade/building`):
  - situação das manutenções das áreas comuns;
  - garantias das áreas comuns;
  - documentos que a gestão liberou aos moradores;
  - últimos serviços feitos (sem valores);
  - as solicitações que a pessoa abriu.
  - Ela nunca vira membro do edifício, e as rotas do edifício continuam respondendo 404 para ela.

### Papéis no edifício

| Papel no Zelo | Nome no edifício | Pode |
|---|---|---|
| `owner` | Síndico (responsável) | Tudo, inclusive gerir pessoas, dossiê, exportação, excluir e passar a gestão |
| `editor` | Gestão (administradora, subsíndico, zelador) | Plano, histórico, documentos, unidades e códigos, gastos e seguros; não gere pessoas |
| `viewer` | Conselho (leitura) | Vê tudo, inclusive os gastos, sem alterar |
| `professional` | Profissional | O mesmo conjunto de hoje: técnico, sem dinheiro e sem pessoas |
| (sem vínculo) | Morador | Só o painel, pela própria unidade |

O inquilino como membro (`tenant`) não existe no edifício: a locação é da unidade. Se a unidade está alugada, o inquilino dela vê o painel do edifício pela unidade, com a permissão `building.view`.

### Separação dos dados de cada unidade (LGPD)

- O edifício **nunca** lê dados da unidade: nenhuma consulta vai de `building_units` para o conteúdo do imóvel ligado.
  - A gestão vê, de cada unidade, só rótulo, bloco, andar, "ligada ou não" e a data da ligação.
  - Não vê o nome do imóvel nem do dono, e nada do plano, das finanças, da locação ou dos documentos da unidade.
- O morador vê do edifício só a projeção acima. Ficam de fora:
  - gastos e orçamentos;
  - valores dos serviços e prestadores;
  - pessoas com acesso;
  - as outras unidades;
  - solicitações de outros moradores;
  - documentos não liberados.
- **Solicitação de morador:** quando ele abre uma solicitação de área comum, a gestão vê o nome dele e a unidade. O formulário avisa isso antes do envio, porque sem identificação não há como responder.
- **Base legal a validar** (seção 7): o síndico já tem os dados dos condôminos pela administração do condomínio. O Zelo não importa nem guarda lista de moradores: o morador se identifica ao ligar a unidade, por escolha dele.

### Transferências

- **Venda da unidade:** o vínculo é da unidade, não da pessoa.
  - Quem compra passa a ver o painel do edifício na hora, e quem vendeu deixa de ver, sem nenhum passo da gestão.
  - Solicitações abertas pelo vendedor continuam no edifício, mas não aparecem para o comprador (o painel mostra só as da própria pessoa).
- **Troca de síndico:** não usa a transferência de venda. O síndico atual escolhe uma pessoa que já tem acesso ao edifício:
  - ela vira síndica e ele passa a "gestão" (e pode sair depois);
  - o histórico inteiro continua visível, porque o condomínio é o mesmo;
  - fica registrado na auditoria.
- A transferência de venda e a locação respondem com erro para edifícios.
- **Lixeira e exclusão:**
  - unidade na lixeira ou apagada de vez: o vínculo fica sem efeito ou é desfeito;
  - edifício na lixeira: o painel some para os moradores;
  - edifício apagado de vez: as unidades vão junto.

### Dossiê e histórico do edifício

- O dossiê do edifício é o dossiê de sempre: manutenção das áreas comuns, garantias, documentos, vistorias e o selo. O nome do tipo é "Edifício".
- Ele **não** lista unidades nem moradores.
- Fica para uma próxima etapa: o dossiê da unidade citar a situação do edifício (manutenção das áreas comuns em dia, AVCB válido). É um atrativo forte na venda, mas pede regras de atualização e de consentimento da gestão.

## 3. Catálogo das áreas comuns: sem inventar requisitos

As tarefas do edifício são **referências usuais para começar**, como o catálogo da unidade. As que dependem de lei municipal ou estadual, ou de norma com periodicidade variável, saem marcadas **"Confirme a periodicidade"**. O Zelo não afirma prazo legal nenhum.

| Característica | Tarefa sugerida | Ponto de partida | Validar com |
|---|---|---|---|
| Elevadores | Manutenção preventiva pela conservadora | Mensal | Lei municipal (muitas capitais exigem contrato de conservação) e fabricante |
| Reservatórios | Limpeza e desinfecção | Semestral | Vigilância sanitária e lei local |
| Reservatórios | Análise de potabilidade da água | Semestral | Vigilância sanitária |
| Bombas de recalque | Revisar e alternar as bombas | Mensal | Fabricante |
| SPDA (para-raios) | Inspeção com laudo | Anual | ABNT NBR 5419 (o intervalo depende da estrutura) e responsável técnico |
| Combate a incêndio | Inspeção de extintores, hidrantes e mangueiras | Anual | Corpo de Bombeiros do estado e normas ABNT aplicáveis |
| Combate a incêndio | Testar iluminação de emergência e alarme | Mensal | Corpo de Bombeiros e projeto aprovado |
| Gerador | Teste em carga | Mensal | Fabricante |
| Central de gás | Inspeção e estanqueidade | Anual | Distribuidora e normas ABNT aplicáveis |
| Fachada | Inspeção de revestimentos e juntas | Anual | Lei municipal de inspeção de fachadas, onde houver |
| Todo edifício | Inspeção predial | A cada 5 anos | ABNT NBR 16747 (não fixa intervalo) e lei municipal |
| Todo edifício | Revisar o programa de manutenção (NBR 5674) | Anual | ABNT NBR 5674 e responsável técnico |
| Todo edifício | Controle de pragas das áreas comuns | Semestral | Vigilância sanitária |
| Todo edifício | Revisar quadros elétricos das áreas comuns | Anual | Responsável técnico |

O AVCB é um documento com validade: entra em Documentos com a data de vencimento e o aviso de sempre. A validade depende do estado e não é sugerida.

## 4. Experiência de uso

- **Síndico:**
  - cria o edifício em "Novo imóvel → Edifício";
  - marca o que o prédio tem (elevador, reservatórios, SPDA...) e recebe o plano das áreas comuns;
  - cadastra as unidades de uma vez (uma por linha, ou "Apto 11 a 84" por andar);
  - gera os códigos e distribui (impressos ou no grupo do condomínio).
- **Administradora:** recebe acesso de "gestão" em cada edifício e vê todos na lista de imóveis, com o tipo Edifício.
- **Morador:**
  - no imóvel dele, aba **Edifício**, digita o código;
  - passa a ver como andam as manutenções do prédio, as garantias e os documentos liberados;
  - comunica problemas das áreas comuns sem grupo de mensagem.
- **Conselho:** leitura de tudo, inclusive gastos, para acompanhar a gestão.

## 5. Potencial comercial

- **Quem paga:** síndicos profissionais e administradoras, que cuidam de dezenas de prédios e respondem pela manutenção das áreas comuns (NBR 5674). Hoje usam planilhas e sistemas financeiros que não guardam o histórico técnico com prova.
- **Efeito de rede:** cada edifício traz as unidades, e cada unidade ligada é um proprietário que passa a usar o Zelo para o próprio imóvel. É o canal de aquisição mais barato que o produto já teve.
- **Diferencial:** o histórico selado, o dossiê e as garantias por sistema servem à prestação de contas na assembleia, à troca de síndico e a perícias, coisas que um sistema de boletos não cobre.
- **Fora da primeira versão, de propósito:** rateio, boletos, prestação de contas financeira e reserva de áreas. São outro produto, com risco regulatório e de suporte. A cobrança do Zelo também não foi definida (não há serviço pago contratado).
- **Validar antes de investir mais:** entrevistas com 5 a 10 síndicos profissionais e uma administradora (ver docs/ESTUDO_UTILIDADE.md).

## 6. Primeira versão (implementada)

- Tipo `building`, com:
  - catálogo de características e tarefas das áreas comuns;
  - ambientes de área comum sugeridos;
  - documentos do tipo "Ata de assembleia".
- Unidades:
  - cadastro em lote;
  - código de ligação de uso único, guardado só como hash;
  - ligar e desligar pelos dois lados.
- Painel do edifício na unidade: projeção somente leitura, arquivos só dos documentos liberados aos moradores, e solicitações do morador para as áreas comuns.
- Troca de síndico. A transferência de venda e a locação ficam bloqueadas para edifícios.
- Nomes dos papéis no edifício: síndico, gestão, conselho e profissional.
- Testes de isolamento:
  - o morador não alcança as rotas do edifício;
  - o edifício não vê nada da unidade;
  - a venda da unidade troca quem vê o painel;
  - a matriz de segurança cobre as rotas novas.
- Telas:
  - no cadastro, o tipo Edifício com as características das áreas comuns;
  - no edifício, a aba Unidades (cadastro por andar ou uma por linha, código mostrado uma vez, situação de cada unidade) e o cartão "Passar a gestão";
  - na unidade, a aba Edifício (ligar com o código, painel, comunicar problema, desligar);
  - nos documentos do edifício, a opção "Visível aos moradores";
  - nas tarefas com periodicidade a confirmar, o aviso "confirme a periodicidade".
- Na demo, o "Edifício Jardim Pinheiros" (síndico Roberto, roberto@zelo.local) tem a unidade da Ana ligada.

### Segunda etapa (implementada)

- **Unidade nas solicitações.** A solicitação aberta pelo painel do morador mostra a unidade de origem (bloco e nome) para quem vê as solicitações do edifício: na lista, no detalhe, na visão geral e na saúde. O morador continua sem alcançar as rotas do edifício. Desligada a unidade, a origem fica registrada.
- **Inquilino.** A página do inquilino ganhou a aba Edifício quando o dono já ligou a unidade. Ele vê o painel e comunica problemas, mas não liga nem desliga (`building.link` é só do dono). Ao fim da locação, perde o acesso junto com o resto do imóvel.
- **Dossiê da unidade (manifesto 6).** Leva um resumo do edifício: plano das áreas comuns (total e atrasadas), última vistoria, garantias vigentes e documentos liberados aos moradores. Ficam fora o síndico, as outras unidades, as solicitações, os valores, os arquivos e as assembleias. O nome do edifício e da unidade só entra com a identificação, e o dono pode tirar o edifício do dossiê. Aparece no PDF e na página de verificação.
- **Saúde do edifício.** Primeira aba do edifício (`GET /properties/:id/health`), com cinco áreas: manutenção, solicitações, vistorias, garantias, e documentos e assembleias.
  - Cada área tem uma situação (em dia, pede atenção, prioridade, sem dados) e o motivo.
  - As regras são do produto (`healthVerdicts`): a página diz que é um resumo dos dados, não laudo nem atestado.
  - Cada área só vem para quem vê aquilo no resto do Zelo, e não há valores.
- **Assembleias.** Aba no edifício para registrar data, tipo (ordinária ou extraordinária), pauta e deliberações, ligadas à ata guardada em Documentos.
  - Quando liberada, a assembleia aparece no painel dos moradores. A ata só abre para eles se também estiver liberada.
  - Ver e editar seguem as permissões de documentos: o conselho consulta e a gestão edita.
  - A ata precisa ser do mesmo edifício. Não se registra assembleia com data futura.
  - Entra na exportação ZIP, junto com a saúde.

### Por que as assembleias param aí

O Zelo guarda o que foi decidido e onde está a ata. Ficam fora, de propósito:

- convocação, quórum, votação, procuração e assembleia virtual: dependem da convenção e da lei, e um erro aqui tem efeito jurídico;
- rateio, prestação de contas e boletos: são contabilidade da administradora.

Se síndicos pedirem, o próximo passo natural é ligar uma deliberação a uma reforma ou solicitação, para mostrar o que já foi cumprido. Isso é acompanhamento, não deliberação.

### Terceira etapa (implementada)

- **Unidade nos avisos da gestão.** O aviso de solicitação (central e resumo diário) diz de que unidade veio. A solicitação nova de morador também entra no e-mail diário da gestão, para quem não fica olhando o painel; as outras atualizações de solicitação continuam só na central.
- **Avisos aos moradores.** Há três tipos de aviso, na categoria "Edifício" da central e no resumo diário:
  - um documento foi liberado aos moradores;
  - uma assembleia foi liberada aos moradores;
  - a solicitação que o morador abriu foi iniciada, concluída, cancelada ou reaberta.
- **Quem recebe.** Pessoas das unidades ligadas que veem o painel (`building.view`: dono, gestão e leitor da unidade, e o inquilino). O profissional da unidade não recebe, nem quem liberou. O aviso fica no imóvel da unidade, porque é por ele que a central confere o acesso.
- **Preferência.** "Novidades do edifício", em Configurações, desliga os avisos do edifício na central e no e-mail.
- **Privacidade.** O aviso de andamento não leva os comentários internos da gestão, o motivo do cancelamento nem o nome de quem mexeu.
- **Duplicidade.** Há um aviso por pessoa e por item, para sempre: esconder e liberar de novo não avisa outra vez. Enquanto o item está escondido, o aviso sai da central e do e-mail. Quando volta a ser liberado, o aviso volta como lido.
- **Fim do acesso.** O aviso some quando a unidade é desligada, a pessoa perde o acesso ao painel, o item é arquivado ou o edifício vai para a lixeira. O filtro é `buildingNoticeVisibleSql`.
- **Histórico da saúde.** A aba Saúde ganhou "Evolução", com uma linha por área e uma coluna por semana (26 semanas).
  - Um job diário tira um retrato por semana, e a primeira consulta da semana também tira.
  - O retrato tem chave única (edifício, segunda-feira) e nunca é atualizado.
  - É calculado com a visão completa e no fuso padrão, para não depender de quem abriu a aba. Guarda a versão das regras (`HEALTH_RULES_VERSION`): mudar a regra não reescreve o passado.
  - Guarda só situações e contagens, sem títulos, nomes ou unidades.
  - Na leitura, cada papel vê só as áreas que já veria.
- **Dossiê do próprio edifício (manifesto 7).**
  - A saúde na emissão (situação, motivo e contagens de cada área) entra por padrão.
  - As assembleias liberadas aos moradores (data, tipo, título, deliberações e se a ata está entre os documentos) entram só se a gestão marcar, porque deliberação é texto livre e pode citar pessoas.
  - Ficam fora a lista de solicitações, a unidade de cada uma e as assembleias não liberadas.
  - A página pública compara com o estado atual: a assembleia é marcada como alterada ou como retirada, quando foi apagada ou recolhida.
  - Dossiês das versões anteriores abrem como antes.
- **Síndico e inquilino.**
  - Quem começa por um edifício tem primeiros passos de edifício: unidades, documento liberado, primeiro código usado, garantias e gestão convidada.
  - Quem só mora de aluguel não vê mais os passos de dono.
  - A tela inicial e a agenda dizem de que unidade veio cada solicitação.

### Limites que continuam

- Não há aviso de manutenção programada que afeta os moradores (falta d'água, elevador parado). É o próximo aviso natural.
- O histórico da saúde começa no dia em que esta versão entrou: não há como reconstruir semanas anteriores com confiança. Na demo, as semanas anteriores são fictícias e só existem lá.
- O retrato é semanal. Uma piora e uma melhora na mesma semana não aparecem.
- Na demo, o inquilino (Júlia) mora num imóvel que não está ligado a um edifício: a aba Edifício dele só aparece nos testes.

## 7. O que precisa de validação

| Ponto | Com quem |
|---|---|
| Base legal para o síndico tratar nome e unidade de quem abre solicitação, e o aviso de privacidade | Advogado (LGPD e direito condominial) |
| Periodicidades marcadas "confirme" na seção 3 | Legislação municipal e estadual, Corpo de Bombeiros, vigilância sanitária e responsável técnico |
| Inspeção predial: obrigação e periodicidade por cidade | Lei municipal e engenheiro diagnóstico (IBAPE) |
| Se a troca de síndico precisa registrar a ata de eleição no Zelo | Advogado e síndicos profissionais |
| Se liberar atas e deliberações aos moradores (e ao inquilino) pede cuidado com nomes de condôminos citados na ata | Advogado (LGPD e direito condominial) |
| As regras de "atenção" e "prioridade" da saúde do edifício fazem sentido para síndicos | Síndicos e administradoras (pesquisa de uso) |
| Se as deliberações de assembleia podem ir a um dossiê entregue a terceiros (comprador, seguradora, nova administradora) | Advogado (LGPD e direito condominial) |
| Responsabilidades do síndico e do condômino pela manutenção (NBR 5674 e convenção) | Responsável técnico e convenção de cada condomínio |

## 8. Próximos passos sugeridos

1. **Carteira da administradora (maior valor comercial).** Uma tela com todos os edifícios: a saúde de cada um, o que piorou na semana, os AVCB e laudos vencendo, as solicitações urgentes. A partir dela, um relatório mensal por edifício para o conselho, feito do histórico da saúde. Quem paga é quem cuida de dezenas de prédios, e o histórico confiável vira argumento na renovação do contrato.
2. Avisos aos moradores de manutenção programada que afeta a unidade (falta d'água, elevador parado).
3. Perguntas de validação com síndicos antes de rateio ou financeiro do condomínio.

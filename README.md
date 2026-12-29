# Zelo · O histórico digital do seu imóvel

O Zelo é a caderneta de revisões que a casa nunca teve. Ele monta o plano de manutenção do imóvel, avisa na hora certa, guarda garantias e notas fiscais e registra cada serviço com provas. Com isso, o proprietário evita gastos com manutenção esquecida, preserva garantias e tem um histórico que valoriza o imóvel na venda ou no aluguel.

## Experimente em 5 minutos

Com Docker instalado, na pasta do projeto:

```bash
docker compose up --build -d
```

```bash
docker compose exec app node dist/tools/demo.js
```

Abra http://localhost:3333 e entre com `demo@zelo.local` e a senha `casa-azul-2026!`. A conta de demonstração já tem um apartamento com plano de manutenção, serviços selados, documentos, ambientes, equipamentos, garantias, solicitações com orçamentos para comparar, gastos e um dossiê emitido. Rodar o comando de novo recria a conta do zero. Os e-mails que o app enviar aparecem no Mailpit, em http://localhost:8025.

Sem Docker, veja [Rodando localmente](#rodando-localmente).

## O que o Zelo faz

| Área | O que tem |
|---|---|
| **Plano de manutenção** | Montado a partir do que existe no imóvel, com 57 manutenções do catálogo (inspiradas nas ABNT NBR 5674 e NBR 14037). Tarefas personalizadas, pausa, conclusão com valor, prestador e garantia. |
| **Notificações** | Uma central com tudo o que pede atenção em todos os seus imóveis: manutenção chegando e atrasada, garantia acabando, documento vencendo, orçamento esperando decisão, serviço marcado e novidades nas solicitações compartilhadas. Filtros por categoria e por lidas/não lidas, marcação individual ou em lote, contador no menu. Os prazos também chegam num e-mail-resumo diário. |
| **Histórico com provas** | Cada serviço vira um registro com tipo, equipamento, prestador, valor, garantia, fotos e notas. Depois de 48 horas, ele é selado numa corrente de hashes verificável. |
| **Solicitações** | Consertos e serviços fora do plano (vazamento, tomada solta), do pedido à conclusão: prioridade, fotos, orçamentos opcionais para comparar e aprovar, situação (aberta, aguardando orçamento, aguardando aprovação, aprovada, em execução, concluída, cancelada), observações e linha do tempo. Têm área própria e uma aba em cada imóvel. Ao concluir, a pessoa escolhe registrar o serviço no histórico, com o valor pago confirmado por ela. |
| **Ambientes** | Cozinha, banheiro da suíte, quintal: o imóvel organizado por lugar. Cada ambiente mostra os equipamentos que estão nele, os serviços feitos e as solicitações abertas. No primeiro uso, a lista sugerida para o tipo de imóvel cria tudo de uma vez. O ambiente de um serviço fica fora do selo, então dá para organizar até o histórico antigo. |
| **Equipamentos** | Marca, modelo, série, local, nota, manual e garantia. Cada um tem a linha do tempo dos serviços que recebeu e pode ser tirado de uso sem perder o histórico. Nota, manual e fotos só podem ser removidos nas primeiras 48 horas. |
| **Documentos** | Matrícula, escritura, habite-se, manual, ART, laudos, AVCB, seguro, IPTU. Validade com aviso antes de vencer. Registro de alterações com o antes e o depois de cada campo, arquivamento e arquivos, como nos equipamentos. |
| **Passaporte do imóvel** | Mostra quanto da documentação e da história já está guardado, item por item, com atalho para completar. É separado de "em dia", que olha só o plano. |
| **Financeiro** | Todos os custos do imóvel num lugar só: serviços do histórico (sem contar duas vezes) e despesas como condomínio, IPTU e seguro. Contas recorrentes viram contas a pagar com aviso antes do vencimento, há orçamento anual por categoria e uma previsão de 12 meses que separa o confirmado do estimado. Exporta CSV para o Excel. |
| **Agenda** | Manutenções, solicitações com data marcada, garantias e documentos de todos os imóveis numa lista só. |
| **Compartilhamento e transferência** | Convite como editor ou leitor. Transferência para o comprador com todo o histórico e os selos válidos. |
| **Dossiê em PDF** | O "laudo" do imóvel para vender, alugar ou mostrar ao seguro. Tem código, QR e página pública de verificação, com prazo, revogação e liberação opcional dos arquivos. |

## Como funciona por dentro

```
zelo/
├── apps/
│   ├── api/        API REST · Node.js + Fastify + Drizzle ORM (PostgreSQL)
│   │   ├── src/modules/   Um módulo por domínio (auth, properties, records, issues, dossiers...)
│   │   ├── src/plugins/   Segurança (headers, CSRF) e sessão
│   │   ├── src/db/        Esquema e migrações
│   │   ├── src/tools/     Ferramentas de linha de comando (backup, dados de demonstração)
│   │   └── test/          Testes de integração contra um banco real
│   ├── web/        Frontend · React + Vite + TanStack Router/Query + Tailwind (PWA)
│   └── e2e/        Testes de ponta a ponta no navegador (Playwright)
└── packages/
    └── shared/     Esquemas de validação (Zod), tipos, catálogo e regras usadas pelos dois lados
```

**Monólito modular:** uma única aplicação com módulos bem separados por domínio. É simples de operar no começo, e cada módulo pode virar um serviço próprio se crescer. Em produção, a API também serve o frontend compilado, então tudo roda na mesma origem, com um contêiner só.

**Plano de manutenção:** o catálogo em `packages/shared/src/catalog.ts` reúne 57 manutenções recorrentes, inspiradas nas recomendações das normas ABNT NBR 5674 e NBR 14037. O plano de cada imóvel é montado a partir do que existe nele (caixa d'água, piscina, gás...). Quando o imóvel acabou de ser entregue, as datas seguem a entrega. Para um imóvel antigo, as primeiras datas são espalhadas pelas próximas semanas, para não acumular tudo de uma vez.

**Lembretes:** uma fila de jobs no próprio PostgreSQL ([pg-boss](https://github.com/timgit/pg-boss)) roda todo dia às 7h55 (horário de Brasília). Ela gera avisos no app 7 dias antes do vencimento e quando a tarefa atrasa, 30 dias antes de uma garantia acabar e 60 dias antes de um documento vencer. Também procura solicitações esperando decisão sobre orçamento e serviços marcados para os próximos 3 dias. Além disso, cada mudança numa solicitação atualiza esses avisos na hora e avisa as outras pessoas do imóvel (quem fez a mudança não recebe aviso dela). Solicitação concluída ou cancelada tem os avisos pendentes marcados como lidos; apagada, eles somem. Tudo fica na tabela `notifications`, com o imóvel de cada aviso, e a central só mostra avisos de imóveis a que a pessoa ainda tem acesso. O job também manda um único e-mail-resumo por pessoa, só com os prazos (manutenção, garantia e documento). Cada aviso é criado uma vez só, mesmo que o job rode duas vezes. O e-mail só vai para contas confirmadas e pode ser desligado nas configurações.

**Histórico com provas:** cada manutenção concluída vira um registro de serviço, e também dá para registrar consertos avulsos ou concluir uma solicitação e registrá-la. O orçamento aprovado de uma solicitação não é gasto: só o registro, com o valor que a pessoa confirma, entra nos gastos, e uma solicitação tem no máximo um registro. Cada registro guarda tipo (manutenção, conserto, troca...), equipamento atendido, prestador, valor, garantia, fotos e documentos (nota fiscal, laudo). Um serviço registrado à parte que foi, na verdade, uma manutenção do plano pode contar como ela, na hora de registrar ou depois, mesmo selado: o plano anda a partir da data do serviço, o gasto entra uma vez só, como preventivo, e desfazer pela tarefa só desliga o serviço dela, sem apagá-lo.

**Selo de integridade:** funciona como o livro de um cartório, com páginas numeradas em que cada página carrega a impressão digital da anterior.
- Durante 48 horas, o registro fica aberto para correções.
- Depois disso (ou antes, se a pessoa pedir), ele é selado com o SHA-256 de uma versão canônica do conteúdo, dos hashes dos arquivos e do selo do registro anterior do mesmo imóvel.
- Alterar o registro, trocar um arquivo ou apagar um registro antigo quebra a corrente. O botão "Verificar integridade" refaz todas as contas e aponta onde.
- Um registro selado não pode ser editado nem apagado, só anulado, com o motivo, sem sair da corrente. Só o proprietário anula, e só o que foi registrado no período dele: serviços de proprietários anteriores ficam como foram selados. A classificação (tipo e equipamento) continua ajustável, porque não faz parte do selo.
- Quem esqueceu a nota pode juntá-la depois, como comprovante complementar. Ele fica marcado e datado, fora da conta do selo, como um envelope grampeado do lado de fora do lacre, e só pode ser removido nas primeiras 48 horas.
- Limite conhecido: quem controla o servidor e o banco poderia recalcular a corrente inteira. Para fechar essa porta, um próximo passo é ancorar a impressão digital do histórico num serviço externo de carimbo de tempo.

**Passaporte do imóvel:** soma sete itens: endereço e área, matrícula e cartório, três documentos essenciais (para casa: matrícula ou escritura, habite-se e planta; para apartamento: matrícula ou escritura, manual do proprietário e convenção), equipamentos com nota ou manual e serviços com comprovante. Um documento cadastrado sem arquivo vale metade.

**Arquivos:** as fotos são reduzidas no próprio aparelho (lado maior de 2048 px, JPEG), o que deixa o envio de 10 a 20 vezes menor e remove os metadados EXIF, inclusive a localização GPS. O servidor identifica o tipo pelo conteúdo do arquivo e só aceita JPEG, PNG, WebP e PDF. Os limites são 15 MB por arquivo, 20 por item e 1 GB por imóvel. Cada arquivo é servido apenas para quem tem acesso ao imóvel, com `nosniff` e CSP restritiva. O armazenamento fica atrás de uma interface pequena (`apps/api/src/lib/storage.ts`): grava em disco (`STORAGE_DIR`) ou num armazenamento de objetos compatível com S3 (`STORAGE_DRIVER=s3`).

**Compartilhamento:** o proprietário convida outras pessoas por e-mail como *editor* (registra serviços e fotos) ou *leitor* (só acompanha). O convite vale 7 dias, é de uso único e só pode ser aceito por uma conta com aquele mesmo e-mail. Os limites são 10 pessoas por imóvel e 20 convites pendentes. Quem sai ou é removido deixa de ver o imóvel e os avisos dele.

**Transferência:** funciona como a passagem de escritura do histórico, em uma tela própria (Imóvel › Sobre › Preparar transferência) com quatro etapas:

1. **Preparar:** uma checklist mostra o estado da entrega: documentos essenciais, vencidos ou sem arquivo, histórico selado, equipamentos e garantias, solicitações em andamento, compromissos do plano, dossiê atualizado e quem tem acesso. São recomendações; nada bloqueia o envio.
2. **Entregar:** o e-mail do comprador, a opção de o vendedor continuar vendo o histórico de serviços até a transferência e a de anexar o dossiê mais recente.
3. **Revisar e enviar:** o resumo do que vai junto, do que acontece com cada acesso e do que não muda. O envio exige uma confirmação marcada.
4. **Aguardar aceite:** reenviar o e-mail ou cancelar o pedido. O pedido vale 7 dias.

O comprador vê o mesmo resumo no link do convite. Ele pode recusar sem entrar na conta; nesse caso o vendedor é avisado. Para aceitar, precisa entrar com o e-mail convidado e marcar a confirmação.

**Depois do aceite:**
- O comprador vira proprietário, com o plano, o histórico, as fotos, os documentos e as garantias.
- O Zelo guarda um registro do que foi entregue: contagens, último selo, dossiê anexado e os nomes das partes. Esse registro só aparece para o novo dono.
- Quem perde o acesso (editores, leitores e um ex-dono anterior que via só o histórico) recebe um e-mail curto: o imóvel mudou de proprietário, sem o nome de quem comprou. O ex-dono é lembrado de que os dossiês e PDFs que já tem continuam conferíveis. Uma falha de e-mail não desfaz a transferência.
- O que o vendedor registrou e ainda esperava o selo automático é selado no aceite: o novo dono não consegue alterar nem excluir esses serviços. A corrente de selos continua a mesma.
- Documentos e arquivos de documentos e equipamentos só podem ser apagados nas primeiras 48 horas; depois, fazem parte da memória do imóvel.
- Solicitações também só podem ser excluídas nas primeiras 48 horas (abertas por engano). Depois, só cancelar: a linha do tempo, os orçamentos e os arquivos ficam guardados, inclusive as solicitações herdadas do dono anterior.
- Na biblioteca do novo dono aparecem só os dossiês que ele emitir e o que veio anexado à entrega (este, só para consulta e download). Os demais dossiês do vendedor não aparecem para ele, e só um dossiê emitido na posse de quem vende pode ir junto.
- Os dossiês já emitidos seguem válidos. Quem tem o link de um dossiê emitido antes da transferência vê o conteúdo como foi emitido e a data da passagem, mas não o que o novo dono fez depois (nem o nome atual do imóvel).
- O histórico de proprietários registra a data da passagem, sem nomes. Nos serviços, documentos, solicitações e equipamentos, o nome de quem registrou algo num período anterior não aparece para os donos seguintes (cada pessoa continua vendo o próprio nome).
- Na aba Histórico, os serviços anteriores à última transferência levam a marca do proprietário da época.
- As demais pessoas perdem o acesso. O vendedor pode continuar vendo, só para consulta, os serviços registrados até a transferência e as datas de passagem de dono. Plano, documentos, gastos, solicitações, avisos e o que o novo dono registrar deixam de aparecer para ele, e os avisos antigos do imóvel são apagados. Se o novo dono o convidar de novo ou o promover a editor, ele volta a ser um membro comum.
- O banco garante um único proprietário por imóvel.

A tela lista as tentativas da posse atual: pendente, aceita, recusada, cancelada ou expirada. O novo dono não vê as tentativas do dono anterior.

**A transferência no Zelo não substitui escritura, registro em cartório ou outros procedimentos legais.**

**Financeiro (aba Gastos):** manutenção, consertos e reformas entram só pelos serviços do histórico, com o valor pago; o resto (condomínio, IPTU, seguro, contas de consumo, faxina, móveis) é lançado como despesa, para nada ser somado duas vezes. Uma conta recorrente gera as contas a pagar dos próximos 45 dias (de forma idempotente: uma conta excluída não volta), e o job diário avisa proprietário e editores alguns dias antes e no atraso. A previsão de 12 meses separa o **confirmado** (contas lançadas e orçamentos aprovados de solicitações) do **estimado** (próximas recorrências e manutenções do plano, pelo custo estimado da tarefa ou pela média dos últimos serviços). O orçamento é anual, por categoria. Quem só lê vê tudo; lançar e pagar exige ser proprietário ou editor. Na venda, recorrências, contas não pagas e orçamento do vendedor são encerrados, e as despesas dele não aparecem para o comprador (os serviços, que são história do imóvel, seguem). A análise dos serviços mostra preventiva x corretiva, por tipo e por prestador. A planilha CSV reúne serviços e despesas no formato do Excel em português, e células que começam com `=`, `+`, `-` ou `@` são neutralizadas para evitar injeção de fórmulas.

**Dossiê em PDF:** é o "laudo" do imóvel para vender, alugar ou mostrar ao seguro.
- **Organização:** capa, índice com links e nove seções numeradas: resumo e estado documental, identificação (dados, características, entrada no Zelo e passagens de dono), histórico de serviços (com equipamento, prestador, comprovantes e solicitação de origem), solicitações, equipamentos e garantias (dos equipamentos e dos serviços, vigentes e expiradas), documentação (com situação da validade), manutenção, fotos e autenticidade.
- **Previsto × feito:** solicitações concluídas aparecem ligadas ao selo do serviço; as em andamento ficam à parte, rotuladas como não executadas; as canceladas nunca entram. O plano mostra a última execução registrada separada da próxima data prevista. Orçamento aprovado aparece como orçamento, e o total de gastos soma só os serviços registrados.
- **Opcionais:** valores (gastos e orçamentos aprovados) e dados de identificação (endereço, matrícula e áreas) só entram se o proprietário escolher. As solicitações em andamento entram por padrão e podem ser deixadas de fora.
- **Emissão:** o PDF é gerado no servidor (pdfkit) e guardado como foi emitido. Ele leva um código e um QR que abrem `/verificar/<código>`, uma página pública que refaz a verificação da corrente e mostra o que mudou desde a emissão. A página mostra o perfil do imóvel, os serviços, as solicitações e o plano da fotografia da emissão (manifesto versão 2), nunca valores. Dossiês antigos (versão 1) continuam conferindo.
- **Validade:** o link vale 30, 90 ou 365 dias, ou o máximo de 5 anos contados da emissão, e pode ser prorrogado (nunca além desses 5 anos) ou revogado. Dossiês antigos sem prazo passaram a valer até 5 anos depois da emissão original. O proprietário também pode liberar os arquivos (notas, manuais, documentos) para quem tem o link.
- **Autenticidade separada do conteúdo:** cada código tem um registro mínimo (`dossier_receipts`), criado na emissão, com as datas, o selo do último serviço, a impressão digital da fotografia e o SHA-256 do PDF. Ele não guarda imóvel, nomes, endereço nem caminho de arquivo. A página pública sempre mostra essa camada; o conteúdo só aparece com o dossiê ativo. Revogado ou vencido, a página confirma a emissão sem mostrar o imóvel. O registro mínimo é guardado por 5 anos depois da emissão: quando o dossiê já não existe (imóvel ou conta excluídos), o job diário `dossier-receipts-retention` o apaga ao fim desse prazo, e o código passa a ser desconhecido (a página explica o prazo). Enquanto o dossiê existe, ele mesmo responde pelo código, como vencido.
- **Conferência do PDF:** na página de verificação, quem recebeu o PDF pode conferir se ele é o arquivo emitido. O navegador calcula o SHA-256 localmente e compara com o registrado; o arquivo não é enviado. Isso mostra que o arquivo é igual ao gerado pelo Zelo; não é assinatura digital nem certificação. Nos dossiês emitidos antes desta conferência, um job diário registra o SHA-256 a partir do PDF guardado; a página avisa que essa impressão foi registrada depois da emissão, com a data. Se o arquivo não existir mais, a página informa que o dossiê é anterior à conferência.
- **Limite:** a geração é limitada a 10 por hora por imóvel.

**Primeiros passos:** uma conta nova encontra, no início, um roteiro de sete etapas com barra de progresso:
1. cadastrar o imóvel;
2. confirmar o e-mail;
3. guardar um documento;
4. registrar um serviço já feito;
5. guardar uma garantia;
6. convidar alguém;
7. gerar o dossiê.

Cada etapa se marca sozinha, a partir do que a pessoa já fez (o servidor calcula, então vale em qualquer aparelho), e leva direto à tela certa. O roteiro pode ser ocultado.

**Excluir um imóvel:** o proprietário confirma com a senha e o imóvel vai para a lixeira por 30 dias. Nesse tempo nada é apagado, mas ninguém acessa: o imóvel some da lista, da agenda, das solicitações e dos avisos de todos os membros, os convites pendentes são cancelados e os links públicos dos dossiês mostram só a autenticidade, como "indisponível". A exclusão fica bloqueada enquanto houver uma transferência em andamento. A lixeira aparece no fim da lista de imóveis, com o prazo e o botão Restaurar. A restauração devolve tudo como estava e confere que o imóvel tem um único proprietário. Depois do prazo, o job `properties-purge` (de hora em hora) faz a exclusão definitiva: registra o SHA-256 dos PDFs de dossiês que ainda não o tinham, fecha o registro mínimo de cada dossiê (data da remoção, revogação e prazo que valiam), apaga o imóvel e manda os arquivos para a fila de exclusão. Cada imóvel é travado com `SKIP LOCKED`, então uma restauração em curso ou outra instância nunca é atropelada. O código do dossiê continua conferível como "removido" (a página diz que o conteúdo foi removido, sem citar o imóvel), e uma cópia já baixada do PDF continua conferível no navegador.

**Excluir a conta:** quem ainda é proprietário de algum imóvel ativo precisa transferi-lo ou excluí-lo antes (a tela lista os imóveis, com atalho; a API responde 409). Quem não tem imóvel próprio confirma com a senha e a conta sai na hora: os imóveis dela na lixeira são apagados de vez; nos imóveis de outras pessoas sai só o vínculo, e o que ela registrou fica sem o nome; os PDFs dos dossiês que ela emitiu em imóveis já vendidos são apagados, menos o que foi anexado à entrega, e o registro mínimo de cada um continua conferível; convites perdem o e-mail (os abertos são cancelados), entregas perdem o nome dela e os avisos de solicitação perdem o nome de quem agiu. Um gatilho no banco garante que todo imóvel ativo tenha exatamente um proprietário, inclusive na restauração; a exclusão e o aceite de transferência travam a conta, para não deixar imóvel sem dono numa corrida.

**Jobs agendados** (pg-boss, no próprio PostgreSQL; com várias instâncias, cada um roda uma vez):

| Job | Quando | O que faz |
|---|---|---|
| `reminders-daily` | 7h55 | Lembretes de tarefas, garantias e documentos |
| `records-seal` | de hora em hora | Sela os serviços que passaram do prazo de correção |
| `properties-purge` | de hora em hora | Exclusão definitiva dos imóveis com a lixeira vencida |
| `storage-cleanup` | a cada 15 min | Cumpre as ordens de apagar arquivos que ficaram na fila |
| `sessions-cleanup` | 3h17 | Sessões vencidas e prazos da trilha de auditoria |
| `dossier-pdf-backfill` | 4h13 | SHA-256 dos PDFs de dossiês antigos que ainda não têm |
| `dossier-receipts-retention` | 4h47 | Apaga o registro mínimo dos dossiês removidos 5 anos depois da emissão |
| `backup-daily` | 3h41 | Backup independente (com `BACKUP_ENABLED=true`) |

**Validação única:** as regras (e-mail válido, força da senha, datas, valores...) estão em `packages/shared` e são as mesmas no formulário e no servidor.

## Segurança

- Senhas com **Argon2id** (parâmetros da OWASP). O login leva o mesmo tempo exista ou não a conta, para que não dê para descobrir quais e-mails estão cadastrados.
- **Sessão em cookie** `HttpOnly`, `SameSite=Lax`, `Secure` e com prefixo `__Host-` em produção. O banco guarda só o hash SHA-256 do token. A sessão dura 30 dias e é renovada com o uso.
- **CSRF:** requisições que alteram dados exigem origem permitida e um cabeçalho customizado.
- **Limites de tentativas** por IP e por conta (8 falhas em 15 minutos bloqueiam temporariamente o login daquele e-mail).
- Links de e-mail **de uso único**, com validade (48 h para confirmação, 1 h para redefinição) e consumo atômico.
- Trocar ou redefinir a senha **encerra as outras sessões**, e o dono da conta é avisado por e-mail.
- Cabeçalhos de segurança (CSP restritiva, HSTS em produção, `frame-ancestors 'none'`).
- **LGPD:** a pessoa pode excluir a conta e os dados pessoais. A trilha de auditoria fica anonimizada.
- Cookies e cabeçalhos de autenticação nunca aparecem nos logs.
- Arquivos enviados: o tipo é checado pelo conteúdo, o nome nunca vira caminho no disco, e o download sai com `X-Content-Type-Options: nosniff` e uma CSP própria (imagens em sandbox).
- Excluir a conta exige transferir ou excluir antes os imóveis de que a pessoa é dona; os que estão na lixeira são apagados de vez, com todas as fotos e documentos.
- **Matriz de autorização automática:** um teste percorre todas as rotas da API e confirma que nenhuma responde sem login (exceto as públicas) e que ninguém alcança recursos de um imóvel de que não participa. Uma rota nova sem checagem de acesso quebra o teste.
- Tokens em URLs (convite, redefinição de senha, código do dossiê) aparecem como `[oculto]` nos logs. Em produção, os e-mails nunca são gravados em log.
- **Exclusão de arquivos segura:** a ordem de apagar um arquivo é gravada na mesma transação que remove o dado do banco e cumprida depois do commit. Se o armazenamento falhar, a ordem fica na fila (`storage_deletions`) e um job tenta de novo. Só são aceitas chaves geradas pelo servidor e o prefixo de um imóvel inteiro.
- Auditoria com prazos: tentativas de login falhas somem em 30 dias, e IP e navegador em 180 dias. Na exclusão da conta, os eventos ficam sem vínculo com a pessoa.
- Convites limitados a 30 por dia por pessoa.
- Convites e transferências: o banco guarda só o hash do token, o aceite é atômico e exige login com o e-mail convidado. Quem não é membro recebe 404 em qualquer rota do imóvel. A página pública do dossiê tem limite de requisições, código de 12 caracteres (cerca de 59 bits) e `noindex`.

## Próximos passos

O estudo de utilidade, com foco em engenheiros (o que melhorar, adicionar e simplificar), está em [`docs/ESTUDO_UTILIDADE.md`](docs/ESTUDO_UTILIDADE.md).

## Rodando localmente

Requisitos: Node.js 22.12 ou mais recente, pnpm 10 e PostgreSQL 16.

1. Instale as dependências:

   ```bash
   pnpm install
   ```

2. Crie os bancos de desenvolvimento e de teste:

   ```bash
   psql -U postgres -c "CREATE USER zelo WITH PASSWORD 'zelo' CREATEDB;" -c "CREATE DATABASE zelo OWNER zelo;" -c "CREATE DATABASE zelo_test OWNER zelo;"
   ```

3. Configure a API:

   ```bash
   cp apps/api/.env.example apps/api/.env
   ```

4. Aplique as migrações:

   ```bash
   pnpm db:migrate
   ```

5. (Opcional) Crie a conta de demonstração, com um imóvel já preenchido:

   ```bash
   pnpm demo
   ```

6. Suba a API (porta 3333) e o frontend (porta 5173):

   ```bash
   pnpm dev
   ```

Abra http://localhost:5173. Se rodou o passo 5, entre com `demo@zelo.local` e a senha `casa-azul-2026!`. Sem SMTP configurado, os e-mails (confirmação e redefinição de senha) aparecem no terminal da API, com o link clicável.

### Com Docker

```bash
docker compose up --build
```

O app abre em http://localhost:3333, e os e-mails de teste podem ser vistos no Mailpit, em http://localhost:8025. Para a conta de demonstração, rode `docker compose exec app node dist/tools/demo.js`. Para apagar tudo e recomeçar, use `docker compose down -v`.

## Scripts

| Comando | O que faz |
|---|---|
| `pnpm dev` | Sobe a API e o frontend com recarga automática |
| `pnpm test` | Roda os testes (a API usa o banco `zelo_test`) |
| `pnpm typecheck` | Checa os tipos em todo o monorepo |
| `pnpm build` | Compila o frontend e a API para produção |
| `pnpm start` | Sobe a API compilada (serve também o frontend se `WEB_DIST_DIR` estiver definido) |
| `pnpm db:generate` | Gera uma migração a partir de mudanças em `apps/api/src/db/schema.ts` |
| `pnpm db:migrate` | Aplica as migrações pendentes |
| `pnpm demo` | Cria (ou recria) a conta de demonstração `demo@zelo.local` com um imóvel preenchido. Não roda em produção |
| `pnpm e2e` | Testes de ponta a ponta no navegador (veja abaixo) |

### Testes de ponta a ponta

Os testes em `apps/e2e` sobem a aplicação compilada, como em produção, num banco próprio, e usam um Chromium de verdade, no desktop e num celular emulado. Os e-mails não saem: são gravados como arquivos em `apps/e2e/.outbox` (`MAIL_OUTBOX_DIR`), e o teste abre os links de dentro deles.

```bash
psql -U postgres -c "CREATE DATABASE zelo_e2e OWNER zelo;"
pnpm build
pnpm --filter @zelo/e2e exec playwright install chromium
pnpm e2e
```

Cobrem o cadastro com os primeiros passos, a conclusão de uma manutenção com valor, o selo e o comprovante complementar, documentos, equipamentos, solicitações com orçamentos, a identificação do imóvel, o convite, a transferência, o dossiê com a verificação pública e o layout no celular. Rodam também no CI, a cada push.

## Produção

O guia completo está em [`docs/DEPLOY.md`](docs/DEPLOY.md). Ele cobre variáveis, proxy com HTTPS, armazenamento S3, backups ([`docs/BACKUP.md`](docs/BACKUP.md)), escala e um checklist antes de abrir ao público. O modelo de ameaças e como relatar falhas estão em [`SECURITY.md`](SECURITY.md).

Variáveis essenciais (veja `apps/api/.env.example`):

- `NODE_ENV=production`, que ativa cookies `Secure`, HSTS e logs em JSON
- `APP_URL`: o endereço público com HTTPS, usado nos links de e-mail e na checagem de origem
- `DATABASE_URL`
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` e `MAIL_FROM`
- `TRUST_PROXY=true` quando houver um proxy reverso ou balanceador na frente
- `STORAGE_DIR`: pasta das fotos e documentos, num disco persistente. Na imagem Docker, `/data/uploads` (monte um volume em `/data`)
- `JOBS_ENABLED` (padrão `true`): com várias réplicas, pode ficar ligado em todas, porque a fila evita execuções duplicadas. Use `false` para desligar os lembretes em uma instância

A imagem Docker aplica as migrações pendentes ao iniciar. Com várias réplicas, um lock no Postgres faz só uma delas aplicar.

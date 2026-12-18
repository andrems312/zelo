# Zelo · O histórico digital do seu imóvel

O Zelo é a caderneta de revisões que a casa nunca teve. Ele monta o plano de manutenção do imóvel, avisa na hora certa, guarda garantias e notas fiscais e registra cada serviço com provas. Com isso, o proprietário evita gastos com manutenção esquecida, preserva garantias e tem um histórico que valoriza o imóvel na venda ou no aluguel.

## Status

| Fase | Conteúdo | Situação |
|---|---|---|
| 1. Fundação | Monorepo, banco, autenticação completa, design system, layout responsivo, CI, Docker | ✅ Concluída |
| 2. Núcleo | Imóveis, catálogo e geração do plano de manutenção, calendário, lembretes (fila de jobs) | ✅ Concluída |
| 3. Provas | Registro de serviços, anexos, selo de integridade, equipamentos e garantias, prestadores | ✅ Concluída |
| 4. Valor | Finanças, dossiê em PDF, compartilhamento por papéis, transferência do imóvel | ✅ Concluída |
| 5. Acabamento | Onboarding guiado, testes de ponta a ponta, revisão de segurança, documentação de deploy | ✅ Concluída |

## Arquitetura

```
zelo/
├── apps/
│   ├── api/        API REST · Node.js + Fastify + Drizzle ORM (PostgreSQL)
│   │   ├── src/modules/   Um módulo por domínio (auth, properties, records, equipment...): cada um tem suas rotas
│   │   ├── src/plugins/   Segurança (headers, CSRF) e sessão
│   │   ├── src/db/        Esquema e migrações
│   │   └── test/          Testes de integração contra um banco real
│   ├── web/        Frontend · React + Vite + TanStack Router/Query + Tailwind (PWA)
│   └── e2e/        Testes de ponta a ponta no navegador (Playwright)
└── packages/
    └── shared/     Esquemas de validação (Zod) e tipos usados pelos dois lados
```

**Monólito modular:** uma única aplicação com módulos bem separados por domínio. É simples de operar no começo, e cada módulo pode virar um serviço próprio se crescer. Em produção, a API também serve o frontend compilado, então tudo roda na mesma origem, com um contêiner só.

**Plano de manutenção:** o catálogo em `packages/shared/src/catalog.ts` reúne cerca de 36 manutenções recorrentes, inspiradas nas recomendações das normas ABNT NBR 5674 e NBR 14037. O plano de cada imóvel é montado a partir do que existe nele (caixa d'água, piscina, gás...). Quando o imóvel acabou de ser entregue, as datas seguem a entrega. Para um imóvel antigo, as primeiras datas são espalhadas pelas próximas semanas para não acumular tudo de uma vez.

**Lembretes:** uma fila de jobs no próprio PostgreSQL ([pg-boss](https://github.com/timgit/pg-boss)) roda todo dia às 7h55 (horário de Brasília). Ela gera avisos no app 7 dias antes do vencimento e quando a tarefa atrasa, e manda um único e-mail-resumo por pessoa. Cada aviso é criado uma vez só, mesmo que o job rode duas vezes. O e-mail só vai para contas confirmadas e pode ser desligado nas configurações.

**Histórico com provas:** cada manutenção concluída vira um registro de serviço, e também dá para registrar consertos avulsos. Cada registro guarda prestador, valor, garantia, fotos e documentos (nota fiscal, laudo). Os equipamentos do imóvel guardam marca, modelo, nota, manual e o prazo de garantia. O job diário avisa 30 dias antes de uma garantia acabar.

**Selo de integridade:** funciona como o livro de um cartório, com páginas numeradas em que cada página carrega a impressão digital da anterior. Durante 48 horas o registro fica aberto para correções. Depois disso (ou antes, se a pessoa pedir), ele é selado com o SHA-256 de uma versão canônica do conteúdo, dos hashes dos arquivos e do selo do registro anterior do mesmo imóvel. Alterar, trocar um arquivo ou apagar um registro antigo quebra a corrente, e o botão "Verificar integridade" refaz todas as contas e aponta onde. Um registro selado não pode ser editado nem apagado, só anulado, com o motivo, sem sair da corrente. Quem esqueceu a nota pode juntá-la depois, como comprovante complementar: ele fica marcado e datado, fora da conta do selo (como um envelope grampeado do lado de fora do lacre), e só pode ser removido nas primeiras 48 horas. Limite conhecido: quem controla o servidor e o banco poderia recalcular a corrente inteira. Para fechar essa porta, um próximo passo é ancorar a impressão digital do histórico num serviço externo de carimbo de tempo.

**Arquivos:** as fotos são reduzidas no próprio aparelho (lado maior de 2048 px, JPEG), o que deixa o envio de 10 a 20 vezes menor e remove os metadados EXIF, inclusive a localização GPS. O servidor identifica o tipo pelo conteúdo do arquivo (só aceita JPEG, PNG, WebP e PDF), limita a 15 MB por arquivo, 20 por item e 1 GB por imóvel, e serve cada arquivo apenas para quem tem acesso ao imóvel, com `nosniff` e CSP restritiva. O armazenamento fica atrás de uma interface pequena (`apps/api/src/lib/storage.ts`): hoje grava em disco (`STORAGE_DIR`) e pode passar a usar um armazenamento de objetos (S3, R2) sem mudar o resto.

**Compartilhamento:** o proprietário convida outras pessoas por e-mail como *editor* (registra serviços e fotos) ou *leitor* (só acompanha). O convite vale 7 dias, é de uso único e só pode ser aceito por uma conta com aquele mesmo e-mail. Há limites de 10 pessoas por imóvel e 20 convites pendentes. Quem sai ou é removido deixa de ver o imóvel e os avisos dele.

**Transferência:** funciona como a passagem de escritura do histórico. O vendedor envia um pedido ao comprador, que aceita com a própria conta e vira proprietário, com o plano, o histórico, as fotos e as garantias. A corrente de selos continua a mesma, então o histórico segue comprovável. As demais pessoas perdem o acesso, e o vendedor pode continuar como leitor se escolher. O banco garante um único proprietário por imóvel.

**Gastos:** totais por ano e por mês, por tipo de serviço e por prestador. Também mostra a parte preventiva (o que estava no plano) e a corretiva (reparos avulsos). A planilha CSV sai no formato do Excel em português, e células que começam com `=`, `+`, `-` ou `@` são neutralizadas para evitar injeção de fórmulas.

**Dossiê em PDF:** é o "laudo" do imóvel para vender, alugar ou mostrar ao seguro. Traz o plano, os serviços selados com o número e o selo de cada um, os equipamentos, as garantias e até 12 fotos. O PDF é gerado no servidor (pdfkit) e guardado como foi emitido. Ele leva um código e um QR que abrem `/verificar/<código>`, uma página pública que refaz a verificação da corrente e confirma se o que está no PDF continua igual. Essa página nunca mostra valores. O proprietário pode revogar um dossiê, e a geração é limitada a 10 por hora por imóvel.

**Primeiros passos:** uma conta nova encontra, no início, um roteiro de seis etapas com barra de progresso: cadastrar o imóvel, confirmar o e-mail, registrar uma manutenção, cadastrar um equipamento, convidar alguém e gerar o dossiê. Cada etapa se marca sozinha, a partir do que a pessoa já fez (o servidor calcula, então vale em qualquer aparelho), e cada uma leva direto à tela certa. O roteiro pode ser ocultado.

**Excluir a conta:** antes de confirmar, o Zelo lista os imóveis que serão apagados junto e destaca os compartilhados com outras pessoas, com um atalho para transferi-los primeiro.

**Validação única:** as regras (e-mail válido, força da senha...) estão em `packages/shared` e são as mesmas no formulário e no servidor.

## Segurança

- Senhas com **Argon2id** (parâmetros da OWASP). O login leva o mesmo tempo exista ou não a conta, para que não dê para descobrir quais e-mails estão cadastrados.
- **Sessão em cookie** `HttpOnly`, `SameSite=Lax`, `Secure` e com prefixo `__Host-` em produção. O banco guarda só o hash SHA-256 do token. A sessão dura 30 dias e é renovada com o uso.
- **CSRF:** requisições que alteram dados exigem origem permitida e um cabeçalho customizado.
- **Limites de tentativas** por IP e por conta (8 falhas em 15 minutos bloqueiam temporariamente o login daquele e-mail).
- Links de e-mail **de uso único**, com validade (48 h para confirmação, 1 h para redefinição) e consumo atômico.
- Trocar ou redefinir a senha **encerra as outras sessões**, e o dono da conta é avisado por e-mail.
- Cabeçalhos de segurança (CSP restritiva, HSTS em produção, `frame-ancestors 'none'`).
- **LGPD:** a pessoa pode excluir a conta com todos os dados. A trilha de auditoria fica anonimizada.
- Cookies e cabeçalhos de autenticação nunca aparecem nos logs.
- Arquivos enviados: o tipo é checado pelo conteúdo, o nome nunca vira caminho no disco, e o download sai com `X-Content-Type-Options: nosniff` e uma CSP própria (imagens em sandbox).
- Excluir a conta apaga também os imóveis de que a pessoa é dona, com todas as fotos e documentos.
- **Matriz de autorização automática:** um teste percorre todas as rotas da API e confirma que nenhuma responde sem login (exceto as públicas) e que ninguém alcança recursos de um imóvel de que não participa. Uma rota nova sem checagem de acesso quebra o teste.
- Tokens em URLs (convite, redefinição de senha, código do dossiê) aparecem como `[oculto]` nos logs. Em produção, os e-mails nunca são gravados em log.
- Auditoria com prazos: tentativas de login falhas somem em 30 dias, e IP e navegador em 180 dias. Na exclusão da conta, os eventos ficam sem vínculo com a pessoa.
- Convites limitados a 30 por dia por pessoa.
- Convites e transferências: o banco guarda só o hash do token, o aceite é atômico e exige login com o e-mail convidado. Quem não é membro recebe 404 em qualquer rota do imóvel. A página pública do dossiê tem limite de requisições, código de 12 caracteres (cerca de 59 bits) e `noindex`.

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

5. Suba a API (porta 3333) e o frontend (porta 5173):

   ```bash
   pnpm dev
   ```

Abra http://localhost:5173. Sem SMTP configurado, os e-mails (confirmação e redefinição de senha) aparecem no terminal da API, com o link clicável.

### Com Docker

```bash
docker compose up --build
```

O app abre em http://localhost:3333, e os e-mails de teste podem ser vistos no Mailpit, em http://localhost:8025.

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
| `pnpm e2e` | Testes de ponta a ponta no navegador (veja abaixo) |

### Testes de ponta a ponta

Os testes em `apps/e2e` sobem a aplicação compilada, como em produção, num banco próprio, e usam um Chromium de verdade, no desktop e num celular emulado. Os e-mails não saem: são gravados como arquivos em `apps/e2e/.outbox` (`MAIL_OUTBOX_DIR`), e o teste abre os links de dentro deles.

```bash
psql -U postgres -c "CREATE DATABASE zelo_e2e OWNER zelo;"
pnpm build
pnpm --filter @zelo/e2e exec playwright install chromium
pnpm e2e
```

Cobrem o cadastro com os primeiros passos, a conclusão de uma manutenção com valor, o convite, a transferência, o dossiê com a verificação pública e o layout no celular. Rodam também no CI, a cada push.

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

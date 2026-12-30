# Checklist: entidade nova no Zelo

O Zelo guarda a história de um imóvel que troca de dono, vai para a lixeira e sobrevive à
exclusão de contas. Toda tabela nova precisa responder às perguntas abaixo **antes** de ir
para a `main`. Os itens marcados com 🔒 são conferidos automaticamente pelo CI.

## Banco

- 🔒 **De quem é?** Declare a tabela em `TABLE_SCOPE` (`apps/api/test/schema-invariants.test.ts`):
  `property` (some com o imóvel), `user` (some com a conta), `organization` (some com a
  administradora, ver ADMINISTRADORAS.md) ou `system`.
- 🔒 **Apagar o imóvel apaga a linha?** Toda tabela `property` chega a `properties` por
  chaves estrangeiras `on delete cascade`.
- 🔒 **Nada trava exclusão.** Chaves para `users` são `cascade` (dado da pessoa) ou
  `set null` (autoria em dado do imóvel, coluna anulável). Nunca `restrict`.
- 🔒 **Arquivos.** Coluna `storage_key` nova entra em `FILE_COLUMNS`, e o arquivo sai do
  armazenamento por `enqueueStorageDeletion` / `deleteWithFiles` na lixeira, na exclusão de
  conta e na exclusão do item.
- **Uma migration por fase**, gerada pelo drizzle-kit, sem editar migrations já publicadas.
- **Origem do dado.** Se o dado pode vir de importação ou de sugestão da IA, guarde de onde
  veio (`manual | import | ai_confirmed`).

## Acesso

- 🔒 **Matriz de segurança.** Rota com `:id` de recurso novo precisa de um exemplar em
  `ids` (`apps/api/test/security.test.ts`); o teste falha avisando quando falta.
- **Permissão por ação.** Use `requirePermission` / `requireItemPermission` com uma
  permissão de `packages/shared/src/permissions.ts`; crie uma nova se a ação não couber nas
  existentes, e use o mesmo `can()` na interface.
- **Quem não é membro recebe 404**, nunca 403 (não revela que o imóvel existe).

## Troca de dono

- **Período do dono anterior.** O que foi criado antes da venda aparece para o novo dono
  como do proprietário anterior (`fromPreviousOwnerSql`, `periodName`)? E quem vendeu
  continua vendo só o que é até a venda (`historyUntil`)?
- **Dossiê e passaporte.** A entidade entra no dossiê de venda ou no passaporte do imóvel?
  Se entrar, respeite as opções de privacidade (fotos, valores).

## Produto

- **Demonstração.** Inclua exemplos no `pnpm demo` (`apps/api/src/tools/demo.ts`) para a
  tela não nascer vazia.
- **Papel de leitura.** Confira a tela com um convidado só-leitura: nada de botão que dá
  erro ao clicar.
- **Backup** cobre o banco inteiro com `pg_dump`; arquivos novos no armazenamento entram na
  cópia incremental se usarem o mesmo `Storage`.

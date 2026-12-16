# Segurança do Zelo

## Como relatar uma falha

Encontrou uma vulnerabilidade? **Não abra uma issue pública.** Escreva para o contato de segurança indicado na página do serviço. Quando o repositório for público, use também a aba *Security → Report a vulnerability*, que abre um canal privado com os mantenedores. Descreva o problema, os passos para reproduzir e o impacto que você enxerga.

> Antes do lançamento: definir o endereço de contato de segurança, publicá-lo em `/.well-known/security.txt` e combinar o prazo de resposta.

Pedimos que você não acesse dados de outras pessoas além do mínimo necessário para demonstrar o problema, e que não faça testes de negação de serviço.

## O que protegemos

O Zelo guarda informações sensíveis sobre a casa das pessoas: endereço, rotina de manutenção, fotos internas, notas fiscais e valores pagos. As ameaças que consideramos:

| Ameaça | Exemplo | Defesa principal |
|---|---|---|
| Acesso a imóvel alheio | Trocar o ID na URL para ver a casa de outra pessoa | Toda rota de imóvel passa por `property_members`. Quem não é membro recebe **404**, não 403, para nem confirmar que o imóvel existe. |
| Escalada de papel | Quem só visualiza tenta editar ou convidar | Papéis `owner`, `editor` e `viewer` checados no servidor em cada rota (`lib/access.ts`). |
| Roubo de sessão | XSS lê o cookie, ou a sessão vaza em log | Cookie `HttpOnly`, `Secure`, `SameSite=Lax`, prefixo `__Host-`. O banco guarda só o hash. CSP restritiva. Os logs ocultam cookies. |
| CSRF | Site malicioso dispara uma ação logada | Checagem de origem mais o cabeçalho customizado `X-Requested-With` em toda requisição que altera dados. |
| Força bruta e descoberta de contas | Testar senhas, ou listar e-mails cadastrados | Argon2id, limite por IP e por conta, e tempo de resposta igual exista ou não a conta. |
| Abuso de envio de e-mail | Usar convites para mandar spam | Até 20 convites pendentes por imóvel, 30 por dia por pessoa, e limites por IP. |
| Arquivo malicioso | HTML disfarçado de foto, *path traversal* | Tipo checado pelo conteúdo (*magic bytes*), nome do arquivo nunca vira caminho, download com `nosniff` e CSP em *sandbox*. |
| Adulteração do histórico | Apagar um conserto mal feito antes de vender a casa | Cadeia de selos SHA-256. A página pública de verificação mostra se a cadeia está íntegra. |
| Vazamento por link | Token de convite ou de redefinição parando em log | Tokens de uso único, com validade e guardados só como hash. URLs com token aparecem como `[oculto]` nos logs. |
| Perda da conta de hospedagem | Conta invadida ou apagada leva banco e snapshots | Backup diário num bucket de outra conta, com o dump cifrado por chave pública (a privada não fica no servidor) e credencial que só grava. Veja `docs/BACKUP.md`. |
| Fórmula em CSV | `=HYPERLINK(...)` executado ao abrir a planilha | Células que começam com `= + - @` ganham um apóstrofo na exportação. |

### Fora do escopo, por ora

- **Prova de data contra o próprio servidor.** O selo prova que o histórico não mudou depois de selado, mas quem controla o banco poderia recriar a cadeia inteira. Ancorar o hash da cadeia num serviço externo de carimbo de tempo, como o OpenTimestamps, fecharia essa brecha. Isso depende de autorização para usar um serviço externo.
- **Criptografia dos arquivos em repouso** fica a cargo do disco ou do provedor de armazenamento (no S3, ligada por padrão). Os dumps do banco no backup são cifrados pelo próprio Zelo.
- **Autenticação em dois fatores** ainda não existe.

## Como a revisão é feita

- **Matriz de autorização automática** (`apps/api/test/security.test.ts`): o teste descobre **todas** as rotas registradas na API e checa que:
  - sem login, toda rota não pública responde 401;
  - uma pessoa logada mas sem vínculo com o imóvel recebe 400 ou 404 em toda rota com ID, usando IDs reais de imóveis, tarefas, registros, anexos, equipamentos, prestadores, dossiês e convites.

  Uma rota nova que esqueça a checagem de acesso quebra o teste.
- **Testes de ponta a ponta** (`apps/e2e`) passam pelo navegador nos fluxos críticos: cadastro, convite, transferência, dossiê e verificação pública.
- **Dependências:** `pnpm audit` antes de cada versão.
- A checagem de login roda no gancho `onRequest`, antes da leitura do corpo. Assim, quem não está logado nem chega a ter o *payload* validado ou o arquivo recebido.

## Dados pessoais (LGPD)

- A pessoa exclui a própria conta em *Configurações*, e tudo é apagado: imóveis de que é dona, fotos, documentos e sessões. Antes de confirmar, o Zelo avisa quais imóveis compartilhados serão apagados e sugere transferi-los.
- A trilha de auditoria (logins, trocas de senha, convites) guarda IP e navegador para investigar incidentes, com prazos:
  - tentativas de login falhas somem em 30 dias;
  - IP e navegador são apagados depois de 180 dias;
  - na exclusão da conta, os eventos perdem o vínculo com a pessoa, além do IP, do navegador e do e-mail.
- Com armazenamento S3, excluir um arquivo apaga também as versões antigas dele (`S3_PURGE_VERSIONS`).
- Dados excluídos ainda existem no backup pelo prazo das regras de expiração (até 180 dias para o banco, 35 para os arquivos). A política de privacidade precisa dizer isso.
- A página pública do dossiê nunca mostra valores pagos, e pode ser revogada a qualquer momento.
- Em produção, os e-mails não são gravados em log.

# Colocando o Zelo no ar

Este guia descreve como publicar o Zelo num servidor próprio ou numa plataforma de contêineres. Ele não depende de nenhum provedor específico: os nomes citados são exemplos. O plano escolhido para o beta é a AWS em São Paulo (Lightsail para servidor, banco e bucket; SES para e-mail).

## Visão geral

O Zelo roda como **um único contêiner**. A API serve o frontend compilado na mesma origem, então não há CORS nem um segundo serviço para publicar. Ele precisa de:

| Peça | Para quê | Obrigatório |
|---|---|---|
| Contêiner `zelo` (Node.js 22) | API, frontend e fila de jobs | Sim |
| PostgreSQL 16 | Dados, sessões e a fila de jobs (pg-boss) | Sim |
| Armazenamento de arquivos | Fotos, documentos e PDFs de dossiê: um bucket S3 (`STORAGE_DRIVER=s3`) ou um disco persistente em `/data/uploads` | Sim |
| Bucket de backup em outra conta | Backup diário cifrado do banco e cópia dos arquivos ([BACKUP.md](BACKUP.md)) | Sim, em produção |
| Servidor SMTP | Confirmação de e-mail, senha, lembretes, convites | Sim, em produção |
| Proxy reverso com HTTPS | TLS, HTTP/2, compressão | Sim, em produção |

Não há Redis nem outro serviço de fila: os jobs agendados ficam numa tabela do próprio PostgreSQL.

## 1. Gerar a imagem

```bash
docker build -t zelo:latest .
```

A imagem final roda como o usuário `node`, sem privilégios, e inclui um `HEALTHCHECK` que consulta `/api/health`. Ao iniciar, ela aplica as migrações pendentes e só então sobe o servidor.

## 2. Banco de dados

Crie um banco e um usuário exclusivos para o Zelo:

```sql
CREATE USER zelo WITH PASSWORD 'troque-esta-senha';
CREATE DATABASE zelo OWNER zelo;
```

Para provedores gerenciados, exija TLS na conexão:

```
DATABASE_URL=postgres://zelo:SENHA@host:5432/zelo?sslmode=require
```

As migrações rodam a cada início do contêiner. Com várias réplicas subindo ao mesmo tempo, um lock consultivo do Postgres garante que só uma aplique as mudanças; as outras esperam e seguem.

## 3. Variáveis de ambiente

| Variável | Exemplo | Observação |
|---|---|---|
| `NODE_ENV` | `production` | Ativa cookies `Secure` com prefixo `__Host-`, HSTS e logs em JSON. **Obrigatório.** |
| `APP_URL` | `https://zelo.exemplo.com.br` | Endereço público, com HTTPS. Usado nos links de e-mail, no QR do dossiê e na checagem de origem (CSRF). |
| `DATABASE_URL` | `postgres://…` | |
| `PORT` | `3333` | Porta interna do contêiner. |
| `TRUST_PROXY` | `true` | Ligue **somente** se houver um proxy reverso na frente. Sem ele, o limite de tentativas usa o IP do proxy. |
| `SMTP_HOST`, `SMTP_PORT` | `smtp.exemplo.com`, `587` | Porta 465 usa TLS direto; as demais usam STARTTLS. |
| `SMTP_USER`, `SMTP_PASSWORD` | | Guarde como segredo da plataforma, nunca no repositório. |
| `MAIL_FROM` | `Zelo <nao-responda@exemplo.com.br>` | Configure SPF, DKIM e DMARC no domínio do remetente. |
| `STORAGE_DRIVER` | `s3` | `local` (padrão) guarda em `STORAGE_DIR`; `s3` guarda num bucket. |
| `STORAGE_DIR` | `/data/uploads` | Só com `local`. Já vem definido na imagem. Monte um volume em `/data`. |
| `S3_BUCKET`, `S3_REGION` | `zelo-anexos`, `sa-east-1` | Obrigatórios com `s3`. |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | | Segredos. Sem eles, vale a credencial da própria máquina. |
| `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE` | | Só para serviços compatíveis com S3 fora da AWS. |
| `S3_PURGE_VERSIONS` | `true` | Excluir apaga todas as versões do arquivo (LGPD). Deixe ligado. |
| `FILE_CHECK_CACHE_HOURS` | `24` | Prazo em que a verificação do histórico reaproveita o hash de cada arquivo. Padrão 24 com `s3`, 0 com `local`. |
| `BACKUP_ENABLED` e `BACKUP_*` | | Backup independente. Veja [BACKUP.md](BACKUP.md). |
| `JOBS_ENABLED` | `true` | Lembretes diários, selagem de registros e limpeza de sessões. |
| `LOG_LEVEL` | `info` | |

`MAIL_OUTBOX_DIR` e `RATE_LIMIT_DISABLED` servem só para os testes de ponta a ponta. Com `NODE_ENV=production`, o servidor se recusa a iniciar se alguma delas estiver definida.

Sem SMTP em produção, o servidor sobe, mas avisa no log a cada e-mail que deixou de enviar. Os textos dos e-mails nunca são gravados no log em produção, porque contêm links de acesso.

## 4. Rodar o contêiner

```bash
docker run -d --name zelo --restart unless-stopped \
  --env-file /etc/zelo/zelo.env \
  -v zelo-data:/data \
  -p 127.0.0.1:3333:3333 \
  zelo:latest
```

A porta fica presa ao `127.0.0.1`: só o proxy reverso da mesma máquina a alcança.

## 5. Proxy reverso e HTTPS

Qualquer proxy serve (Caddy, Nginx, o balanceador da plataforma). Exemplo com Caddy, que emite e renova o certificado sozinho:

```
zelo.exemplo.com.br {
    encode zstd gzip
    request_body {
        max_size 20MB
    }
    reverse_proxy 127.0.0.1:3333
}
```

Pontos de atenção:

- O limite de corpo precisa comportar o maior anexo (15 MB) mais a margem do multipart.
- Repasse o cabeçalho `X-Forwarded-For` e ligue `TRUST_PROXY=true`.
- Não sobrescreva os cabeçalhos de segurança que a aplicação envia: CSP, HSTS e `X-Frame-Options`.
- Redirecione HTTP para HTTPS. O cookie de sessão só trafega em HTTPS.

## 6. Saúde e monitoramento

- `GET /api/health` consulta o banco (até 3 s) e responde `{"status":"ok"}`, ou **503** `{"status":"unavailable","checks":{"database":"down"}}` se o banco não responder. Use como verificação de prontidão e no monitor externo (UptimeRobot ou similar).
- Os logs saem em JSON, um por linha, na saída padrão. Cookies, o cabeçalho `Authorization` e tokens em URLs de convite, de redefinição e de verificação do dossiê aparecem como `[oculto]`.
- Vale alertar sobre: respostas 5xx, `Erro na fila de jobs`, `E-mail não enviado`, `Backup com falhas` e `BACKUP_ENABLED desligado`.

## 7. Backups

Há **duas** coisas para guardar, e uma não serve sem a outra: **o banco** e **os arquivos**.

Com `BACKUP_ENABLED=true`, o próprio Zelo faz isso todo dia às 3h41 (horário de Brasília): um `pg_dump` cifrado com a sua chave pública e a cópia dos arquivos novos para um bucket **em outra conta**. O passo a passo, a geração da chave e a restauração estão em [BACKUP.md](BACKUP.md).

O backup do provedor do banco (snapshots do Lightsail ou similar) continua valendo como primeira linha; o do Zelo cobre o caso de perder a conta principal.

O selo de integridade guarda o hash de cada anexo. Se o banco e os arquivos forem restaurados de momentos diferentes, a verificação do histórico vai apontar os anexos que faltam. Isso é proposital: a corrupção não passa em silêncio.

## 8. Escalando

- **Várias réplicas:** funcionam para a API e para os jobs, porque a fila do pg-boss evita execuções duplicadas. Duas limitações hoje:
  - **Arquivos:** use `STORAGE_DRIVER=s3`. Com `local`, todas as réplicas precisariam do mesmo volume.
  - **Limites de tentativas:** ficam na memória de cada réplica. Com N réplicas, o limite efetivo por IP fica até N vezes maior. Os bloqueios de login por conta ficam no banco e continuam valendo entre réplicas.
- **Jobs em processo separado:** suba as réplicas da API com `JOBS_ENABLED=false` e uma instância extra com `JOBS_ENABLED=true`.
- **Banco:** o pool usa até 10 conexões por réplica. Ajuste o `max_connections` do Postgres, ou use um PgBouncer em modo *session*.

## 9. Atualizando

1. Gere a nova imagem.
2. Faça um backup (seção 7): `node dist/tools/backup.js run` dentro do contêiner.
3. Troque o contêiner. As migrações rodam sozinhas no início.

As migrações são aditivas sempre que possível. Se uma versão exigir uma etapa manual, as notas da versão vão avisar.

## 10. Checklist antes de abrir para o público

- [ ] `NODE_ENV=production` e `APP_URL` com HTTPS
- [ ] HTTPS ativo e HTTP redirecionado
- [ ] `TRUST_PROXY=true` atrás do proxy
- [ ] SMTP configurado e testado (crie uma conta e confirme o e-mail)
- [ ] SPF, DKIM e DMARC no domínio do remetente
- [ ] Anexos num bucket S3 (`STORAGE_DRIVER=s3`), ou volume persistente em `/data`
- [ ] `BACKUP_ENABLED=true` com bucket em outra conta, regras de expiração e uma restauração testada ([BACKUP.md](BACKUP.md))
- [ ] Monitor externo em `/api/health`
- [ ] Alertas para 5xx e falhas de e-mail
- [ ] Termos de uso e política de privacidade revisados por um advogado, incluindo os pontos que a política já assume:
  - a base legal para guardar o registro mínimo dos dossiês por 5 anos depois da emissão (e se código, datas e impressões digitais contam como dado pessoal);
  - o direito de eliminação frente aos serviços selados, que não são alterados depois da selagem (a exclusão da conta tira o vínculo com a pessoa, não o texto);
  - a redação de que a conferência do SHA-256 do PDF não é assinatura digital nem certificação;
  - a passagem de dados do vendedor ao comprador na transferência (nome na entrega, histórico e contatos de prestadores);
  - avisar ou não por e-mail os membros quando um imóvel vai para a lixeira (hoje não são avisados);
  - os prazos em que um dado excluído ainda existe nos backups (180 dias para o banco, 35 dias para os arquivos).
- [ ] Um canal de contato para relatos de segurança (veja `SECURITY.md`)

# Backup independente

O provedor do banco já guarda snapshots, mas eles ficam **na mesma conta**. Se a conta for perdida, invadida ou apagada por engano, os snapshots vão junto. Por isso o Zelo faz, todo dia, uma cópia própria num bucket **de outra conta**.

Pense num cofre com uma fenda: o servidor consegue depositar (cifrar e enviar), mas não tem a chave para abrir. Quem invadir o servidor não lê os backups nem consegue apagá-los de vez.

## O que é feito

Todo dia às 3h41 (horário de Brasília), se `BACKUP_ENABLED=true` e os jobs estiverem ligados:

1. **Banco:** `pg_dump --format=custom` (sem a fila de jobs `pgboss`), cifrado durante a gravação e enviado para `db/daily/zelo-<data>.dump.enc`. No dia 1º de cada mês, também para `db/monthly/`.
2. **Arquivos:** fotos, documentos e PDFs de dossiê ainda não copiados vão para `files/<chave>`. A tabela `backup_copies` lembra o que já foi copiado: cada arquivo sobe uma vez só.
   - O SHA-256 registrado no banco vai junto, e o bucket **recusa** a cópia se o conteúdo não bater. Um anexo corrompido ou adulterado aparece no log como `Backup com falhas` (motivo `checksum`), em vez de contaminar o backup.
3. **Exclusões:** arquivos que saíram do Zelo (exclusão de conta, exclusão definitiva de imóvel após os 30 dias de lixeira, ou de anexo) são removidos do backup. No armazenamento principal, a ordem de apagar é gravada na mesma transação que remove os dados (tabela `storage_deletions`) e cumprida logo depois do commit; se o armazenamento falhar, o job `storage-cleanup` tenta de novo a cada 15 minutos, com espera de 1h, 6h e depois 24h, e registra um alerta no log depois de 5 tentativas. Com o versionamento do bucket, a versão anterior ainda fica pelo prazo da regra de expiração: um erro tem volta por esse tempo.

Para rodar na hora, dentro do contêiner:

```bash
node dist/tools/backup.js run
```

## Cifra

Cada arquivo de dump ganha uma chave AES-256-GCM aleatória, que vai junto, cifrada com a chave **pública** RSA (OAEP-SHA256). O GCM detecta qualquer alteração ou corte no arquivo. O formato é `ZELOBAK1`, descrito em `apps/api/src/lib/backup-crypto.ts`.

Os arquivos (fotos e documentos) são copiados como estão. O bucket de backup deve ter a criptografia em repouso do provedor ligada (no S3 ela já vem ligada por padrão).

### Gerar as chaves (uma vez, fora do servidor)

```bash
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:4096 -aes-256-cbc -out zelo-backup-privada.pem
openssl pkey -in zelo-backup-privada.pem -pubout -out zelo-backup-publica.pem
base64 -w0 zelo-backup-publica.pem   # este valor vai em BACKUP_PUBLIC_KEY
```

- A **privada** e a senha dela ficam num gerenciador de senhas ou cofre, com uma segunda cópia em local separado. **Sem ela, nenhum backup pode ser lido.** Ela nunca vai para o servidor.
- O Zelo recusa chaves RSA com menos de 3072 bits.

## Configuração

| Variável | Observação |
|---|---|
| `BACKUP_ENABLED` | `true` liga o job diário. |
| `BACKUP_S3_BUCKET`, `BACKUP_S3_REGION` | Bucket na conta de backup. Precisa ser diferente de `S3_BUCKET`. |
| `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` | Credencial da conta de backup, com a política abaixo. Segredo. |
| `BACKUP_S3_ENDPOINT`, `BACKUP_S3_FORCE_PATH_STYLE` | Só para serviços compatíveis com S3 fora da AWS. |
| `BACKUP_PUBLIC_KEY` | Chave pública, em PEM ou em base64 do PEM. |
| `PG_DUMP_PATH` | Padrão `pg_dump`. A imagem já traz o cliente do PostgreSQL 16. |

### Bucket de backup (na outra conta)

1. Crie o bucket em `sa-east-1`, **privado**, com o bloqueio de acesso público ligado.
2. Ligue o **versionamento**.
3. Regras de ciclo de vida (*lifecycle*):
   - `db/daily/`: expirar em 35 dias;
   - `db/monthly/`: expirar em 180 dias;
   - todo o bucket: apagar versões antigas 35 dias depois de deixarem de ser atuais, e limpar marcadores de exclusão órfãos.
4. Crie um usuário IAM só para o servidor do Zelo, com permissão **apenas de gravar e marcar exclusão**. Ele não lê os backups nem apaga versões:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::NOME-DO-BUCKET/*"
    }
  ]
}
```

A leitura, para restaurar, usa outra credencial, guardada junto da chave privada.

**LGPD:** os prazos acima são quanto tempo um dado excluído ainda pode existir no backup. A política de privacidade precisa informar esse prazo (hoje: até 180 dias para o banco e 35 dias para os arquivos).

## Restaurar

Numa máquina separada, com a chave privada e a credencial de leitura:

```bash
aws s3 cp s3://NOME-DO-BUCKET/db/daily/zelo-AAAA-MM-DDT03-41-00-000Z.dump.enc .
```

```bash
BACKUP_KEY_PASSPHRASE='senha-da-chave' node dist/tools/backup.js decrypt zelo-AAAA-MM-DDT03-41-00-000Z.dump.enc zelo.dump zelo-backup-privada.pem
```

```bash
pg_restore --clean --if-exists --no-owner -d "$RESTORE_DATABASE_URL" zelo.dump
```

```bash
aws s3 sync s3://NOME-DO-BUCKET/files/ s3://BUCKET-DE-ANEXOS-NOVO/
```

Se o arquivo cifrado tiver sido alterado ou cortado, ou a chave for a errada, o `decrypt` para com erro e não deixa o arquivo de saída para trás.

Depois de restaurar, abra a verificação do histórico de alguns imóveis: anexos ausentes aparecem ali. O banco de um dia e os arquivos de outro podem não bater; isso aparece como anexo faltando, nunca em silêncio.

## Teste mensal

Uma vez por mês, restaure o dump mais recente num banco descartável e confira:

- `pg_restore` termina sem erro;
- a contagem de `users`, `properties` e `attachments` é parecida com a de produção;
- um anexo escolhido ao acaso existe em `files/` e o SHA-256 bate com o do banco.

Anote a data do teste. Backup que nunca foi restaurado é só uma esperança.

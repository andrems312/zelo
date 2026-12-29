# Importação e leitura por IA

Como o Zelo traz para dentro o que a pessoa já tem (planilhas, notas fiscais, recibos) sem
sujar o histórico do imóvel. Fase 6 do plano de expansão.

## Princípio: nada entra sem revisão

Toda fonte (planilha CSV, XML de NF-e, foto ou PDF lido por IA) gera um **lote de
importação** (`import_batches` + `import_rows`). O lote é um rascunho pessoal de quem enviou:
ninguém mais vê, e ele some na troca de dono e na exclusão da conta. A pessoa confere linha
por linha, corrige, desmarca e só então confirma. Uma sugestão da IA nunca vai direto para o
imóvel.

Cada gasto, serviço ou equipamento criado guarda de onde veio (`origin`: `manual`, `import`
ou `ai_confirmed`) e o lote (`import_batch_id`). A origem fica fora do selo de integridade:
é informação de procedência, não do serviço.

Desfazer: até 48 horas depois de confirmar (o mesmo prazo do selo). Sai o que ainda não ganhou
vida própria: o serviço já selado ou com arquivos fica, o equipamento com serviço ou arquivo
ligado fica, e a tela diz o porquê.

## Regras que valem para todas as fontes

- **Sem contar duas vezes.** Manutenção e reforma são serviços do Histórico; o financeiro
  soma o custo deles. Linha de planilha que parece serviço vai para o Histórico com aviso;
  compra de material de obra na nota também. Gasto avulso nas categorias Manutenção ou
  Reforma é erro.
- **Duplicados entram desmarcados**, com aviso: a mesma nota (chave de acesso) já importada;
  gasto com o mesmo valor e data; serviço do mesmo dia com o mesmo valor ou título;
  equipamento com o mesmo nome; linha repetida na própria planilha.
- **Permissão por destino**: lançar gasto pede `finance.edit`, serviço `records.edit`,
  equipamento `equipment.edit`. O profissional importa uma nota como serviço, nunca como gasto.
- **Limites**: 2 MB e 500 linhas por planilha; os limites de itens por imóvel valem na
  confirmação.

## Planilha (CSV)

- Lê UTF-8 (com ou sem BOM) e Windows-1252 (Excel). Separador `;`, `,` ou tabulação.
- Reconhece os cabeçalhos mais comuns e a planilha exportada pelo próprio Zelo (que volta com
  destino, área do serviço, situação e garantia). Sem cabeçalho, adivinha as colunas pelo
  conteúdo. A pessoa pode trocar o mapeamento; as linhas que ela já editou ficam.
- Valores: `R$ 1.234,56`, `1234.56`, `(50,00)`; recebimentos (negativos) não entram.
- Datas: `dd/mm/aaaa`, `d/m/aa`, ISO.

## Nota fiscal eletrônica (XML)

- Só NF-e e NFC-e (modelos 55 e 65). NFS-e (serviço, cada prefeitura com seu formato) é
  reconhecida e recusada com explicação. XML com `DOCTYPE`/entidades é recusado (proteção
  contra XML malicioso).
- Uma linha para a compra (serviço, se a maior parte for material de obra; gasto em Móveis e
  eletrodomésticos, senão) e uma linha de equipamento para cada aparelho (NCM de aparelho e
  preço unitário a partir de R$ 150), com marca reconhecida.
- Não guarda nada de quem comprou (CPF, nome, endereço).

## Leitura por IA

### Camada de provedores

`apps/api/src/lib/ai/`: o Zelo pede **tarefas**, não chamadas de modelo. A interface
(`AiProvider.run(AiTaskRequest)`) recebe o documento, as instruções e o esquema da resposta,
e devolve a saída estruturada com os tokens usados. Cada fornecedor é um arquivo que usa o
melhor recurso dele (saída estruturada, leitura nativa de PDF), sem vazar isso para o resto
do código.

- `fake` (simulador): sem rede e sem custo. Respostas gravadas por SHA-256 (testes) ou
  heurística pelo nome do arquivo (desenvolvimento). "falha" no nome simula o provedor fora
  do ar; "invalido", uma resposta fora do formato. Proibido em produção.
- `none`: IA desligada (padrão em produção). A opção some da tela.
- Fornecedores pagos: **nenhum ligado**. Entram um arquivo cada, depois de aprovados custo e
  contrato.

### Proteções, em ordem

1. IA ligada (`AI_PROVIDER`).
2. Consentimento da pessoa (`users.ai_consent_at`), que ela retira em Configurações.
3. Cota por pessoa por mês (`AI_MONTHLY_DOCS_PER_USER`, padrão 30).
4. Teto de gasto do mês somando todas as contas (`AI_MONTHLY_BUDGET_USD`, padrão **0**:
   qualquer provedor pago fica bloqueado até alguém definir um valor).
5. Tempo máximo (`AI_TIMEOUT_MS`, 60 s).
6. Toda chamada fica em `ai_usage` (tokens, custo, duração, resultado), inclusive as que
   falham.
7. A resposta passa por um esquema (Zod). Fora do formato é descartada, sem criar nada.
8. Cada campo vem com confiança e trecho do documento. Confiança abaixo de 0,6, trecho
   ausente ou trecho que não está no texto do documento viram aviso na revisão.

O arquivo vai para o provedor e **não fica guardado no Zelo**. A leitura roda dentro da
requisição, com tempo máximo; uma fila durável (pg-boss) fica para quando o volume pedir.

### Avaliação

`pnpm --filter @zelo/api ai:eval` roda documentos de referência sintéticos
(`src/tools/ai-eval-cases.ts`: recibo, cupom de material, contas, boleto, nota de aparelho,
orçamento, laudo sem valor, data por extenso) e mede campo a campo o que o provedor acertou,
deixou em branco ou **inventou**, além de custo e tempo. Serve para comparar fornecedores
antes de escolher e para conferir cada troca de modelo ou de instruções. O simulador acerta
pouco de propósito: ele só confere a avaliação.

## Escolha do fornecedor (pendente de decisão)

Recomendação técnica: **manter a camada e usar um fornecedor principal**, sem gateway de
terceiros (seria mais uma empresa recebendo os documentos). A troca custa um arquivo novo e
uma rodada da avaliação. Requisitos para qualquer fornecedor: contrato que não use os dados
para treino, retenção mínima, tratamento compatível com a LGPD (transferência
internacional) e saída estruturada confiável.

# Dossiê e passaporte do imóvel

## Passaporte

O passaporte mostra quanto da história e da papelada do imóvel já está guardado no Zelo. Ele não diz se o imóvel está em dia; isso é papel do "em dia", que olha só o plano de manutenção. O cabeçalho do imóvel mostra os dois numa frase só: "Passaporte 84% completo, faltam 3 itens · plano 100% em dia."

A conta é a média dos itens. Cada item vale de 0 a 1, e meio ponto quando existe mas está incompleto. Ela fica em `packages/shared/src/passport.ts`.

| Bloco | Itens |
|---|---|
| Identificação | Endereço, CEP e área · Matrícula e cartório · Dados conferidos pelo proprietário (valem 1 ano) · Ambientes cadastrados |
| Documentos | Os essenciais do tipo de imóvel, com arquivo |
| História do imóvel | Equipamentos com nota ou manual · Serviços com comprovante · Reformas técnicas com ART ou RRT |
| Cuidados em dia | Seguro vigente · Vistoria nos últimos 2 anos |

Regras:

- **Reformas técnicas.** Contam só as reformas de estrutura, elétrica, hidráulica ou gás em obra ou concluídas, que pela NBR 16280 pedem responsável técnico. Se não houver nenhuma, o item não aparece.
- **Cada papel conta só o que vê.** O profissional não vê seguros, então o item de seguro fica fora da conta dele.
- **Dados conferidos.** É o dono quem confirma: `POST /properties/:id/confirm-data`, com a permissão `dossiers.manage`. A data volta a vazio quando o imóvel é vendido. Conferir não altera `updatedAt`, que o dossiê usa para saber se a identificação mudou.

## Dossiê: o que entra (manifesto versão 7)

O manifesto é a fotografia do imóvel no dia da emissão. A impressão digital dele é o SHA-256 do JSON canônico.

| Versão | O que acrescentou |
|---|---|
| 1 | Documentos, equipamentos, fotos e passagens de dono |
| 2 | Perfil do imóvel, solicitações e plano |
| 3 | Nome, cidade e estado da emissão |
| 4 | Ambientes, reformas, seguros, vistorias e a data da conferência dos dados |
| 5 | Garantias da construção, com a manutenção exigida e os serviços registrados para ela |
| 6 | O edifício a que a unidade está ligada (resumo, ver docs/EDIFICIOS.md) |
| 7 | No dossiê do próprio edifício: a saúde na emissão e, se a gestão marcar, as assembleias liberadas aos moradores |

Cada campo novo é opcional. Um dossiê antigo continua conferindo, e a página pública mostra só as seções que ele tinha.

| Parte | Entra | Fica de fora |
|---|---|---|
| Ambientes | Nome, tipo e andar | — |
| Reformas | Em obra ou concluídas: título, área, período, ambientes, responsável técnico e ART/RRT, aprovação do condomínio e o selo do serviço gerado | Planejadas e canceladas, escopo, orçamento e pagamentos |
| Seguros | As apólices que valiam no dia: seguradora, tipo, vigência e nomes das coberturas | Número da apólice, prêmio, franquia, limites, corretor e telefone |
| Garantias da construção | Sistema, o que cobre, início, prazo, fim, fonte (termo ou manual) e, para cada manutenção exigida, quantos serviços foram registrados na garantia e o último | As condições escritas do termo (ficam no Zelo) |
| Edifício (unidade ligada) | Data da ligação, quantas manutenções das áreas comuns há e quantas estavam atrasadas, a última vistoria finalizada (tipo e data), as garantias vigentes (título, sistema e fim) e os documentos liberados aos moradores (tipo, título e datas). O nome do edifício e da unidade só com a identificação | Síndico e gestão, outras unidades, solicitações (inclusive as do próprio morador), valores, arquivos e assembleias. O dono pode deixar o edifício fora |
| Saúde do edifício (dossiê do edifício) | Data, versão das regras e, para cada área, a situação, o motivo e as contagens (unidades, manutenções atrasadas, solicitações abertas e urgentes, garantias, documentos vencidos ou faltando) | A lista de solicitações e de que unidade veio cada uma, nomes e valores. A gestão pode tirar a saúde |
| Assembleias (dossiê do edifício) | Só se a gestão marcar, e só as liberadas aos moradores: data, tipo, título, deliberações e se a ata está entre os documentos | As não liberadas, a pauta e quem registrou |
| Vistorias | Finalizadas, de rotina ou técnicas: data, número de itens e de problemas, riscos e a impressão digital. Na inspeção técnica, também quem assina, o registro e a ART | As de entrada e saída do inquilino, que são da locação, e as observações |

O PDF mostra o orçamento e o total pago de cada reforma só quando o dono escolhe "Incluir valores". A página pública nunca mostra valores.

Na página pública, cada parte aparece como estava na emissão e com o que mudou depois:

- **Reformas:** situação de hoje.
- **Apólices:** alterada ou removida.
- **Vistorias:** removida, ou reaberta e alterada.

Depois de uma venda, essa comparação para na data da transferência.

## Formulário do dossiê

O padrão vale para quem só quer o PDF: com fotos e com as solicitações em andamento; sem valores, sem endereço e sem arquivos na página; código válido por 90 dias. As outras escolhas ficam em "Mais opções", e a tela resume o que entra e o que fica de fora.

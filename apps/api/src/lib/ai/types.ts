/**
 * Camada de provedores de IA. O Zelo pede uma TAREFA ("tire os campos deste documento, com o
 * trecho de origem"), não um "chat": cada adaptador usa o melhor que o fornecedor dele oferece
 * (leitura nativa de PDF, saída estruturada) e devolve o mesmo formato. Assim, trocar de
 * fornecedor é trocar um arquivo, e a mesma bateria de documentos de referência mede todos.
 *
 * Regras que valem para qualquer adaptador:
 * - nada sai sem consentimento da pessoa e dentro da cota e do teto do mês (ver modules/ai);
 * - a resposta é validada pelo schema da tarefa; o que não passa é descartado, não "consertado";
 * - o provedor não pode guardar nem treinar com os documentos (condição de contrato).
 */

export interface AiDocument {
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
  sha256: string;
  /** Título e tipo dados pela pessoa ao guardar o documento (ajudam a IA e o simulador). */
  title: string;
  type: string;
  /** Texto do documento, quando o Zelo tiver (para conferir as citações). */
  text: string | null;
}

export interface AiTaskRequest {
  /** Nome da tarefa e versão das instruções: entram no registro de uso e na avaliação. */
  task: string;
  promptVersion: string;
  instructions: string;
  /** JSON Schema da saída esperada (gerado do schema Zod da tarefa). */
  outputSchema: Record<string, unknown>;
  document: AiDocument;
  maxOutputTokens: number;
  signal: AbortSignal;
}

export interface AiUsageInfo {
  inputTokens: number;
  outputTokens: number;
}

export interface AiTaskResult {
  /** Saída crua do provedor, ainda não validada. */
  output: unknown;
  model: string;
  usage: AiUsageInfo;
}

export interface AiProvider {
  readonly id: string;
  readonly model: string;
  /** Custo em milionésimos de dólar para este uso (o adaptador conhece a tabela do fornecedor). */
  costMicrosUsd(usage: AiUsageInfo): number;
  run(request: AiTaskRequest): Promise<AiTaskResult>;
}

/** Falha do provedor (fora do ar, tempo esgotado, recusa). A mensagem é para a pessoa. */
export class AiProviderError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

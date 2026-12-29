import { and, count, gte, eq, sum } from 'drizzle-orm';
import type { Config } from '../../config';
import type { Db } from '../../db/client';
import { aiUsage } from '../../db/schema';
import { AiProviderError, type AiDocument, type AiProvider } from '../../lib/ai';
import { AppError } from '../../lib/errors';
import { DOCUMENT_INSTRUCTIONS, DOCUMENT_PROMPT_VERSION, DOCUMENT_TASK, documentOutputJsonSchema, documentOutputSchema, rowsFromDocumentOutput } from './document-task';
import type { ProposedRow } from '../imports/nfe';

export interface AiStatus {
  enabled: boolean;
  provider: string | null;
  /** Simulador local: sem custo e sem leitura de verdade. */
  simulated: boolean;
  consented: boolean;
  usedThisMonth: number;
  monthlyLimit: number;
}

const monthStart = (now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
const isFree = (ai: AiProvider) => ai.costMicrosUsd({ inputTokens: 1_000_000, outputTokens: 1_000_000 }) === 0;

export async function aiStatus(db: Db, config: Config, ai: AiProvider | null, user: { id: string; aiConsentAt: Date | null }): Promise<AiStatus> {
  const [row] = await db
    .select({ n: count() })
    .from(aiUsage)
    .where(and(eq(aiUsage.userId, user.id), eq(aiUsage.task, DOCUMENT_TASK), gte(aiUsage.createdAt, monthStart())));
  return {
    enabled: ai !== null,
    provider: ai?.id ?? null,
    simulated: ai?.id === 'fake',
    consented: user.aiConsentAt !== null,
    usedThisMonth: row?.n ?? 0,
    monthlyLimit: config.AI_MONTHLY_DOCS_PER_USER,
  };
}

/**
 * Lê um documento com a IA e devolve as linhas para revisão. Antes de qualquer envio:
 * IA ligada, consentimento da pessoa, cota do mês dela e teto de gasto do mês (somando todas
 * as contas). Cada chamada fica registrada, com tokens e custo, mesmo quando falha.
 */
export async function readDocumentWithAi(deps: {
  db: Db;
  config: Config;
  ai: AiProvider | null;
  user: { id: string; aiConsentAt: Date | null };
  propertyId: string;
  batchId: string;
  document: AiDocument;
}): Promise<{ rows: ProposedRow[]; model: string }> {
  const { db, config, ai, user } = deps;
  if (!ai) throw new AppError('FORBIDDEN', 'A leitura por IA não está ligada neste Zelo.');
  if (!user.aiConsentAt) throw new AppError('FORBIDDEN', 'Para usar a leitura por IA, autorize o envio de documentos em Configurações.');
  const status = await aiStatus(db, config, ai, user);
  if (status.usedThisMonth >= status.monthlyLimit) {
    throw new AppError('RATE_LIMITED', `Você já usou as ${status.monthlyLimit} leituras por IA deste mês. Use a importação de planilha ou de XML, ou cadastre à mão.`);
  }
  if (!isFree(ai)) {
    const [spent] = await db.select({ micros: sum(aiUsage.costMicrosUsd) }).from(aiUsage).where(gte(aiUsage.createdAt, monthStart()));
    if (Number(spent?.micros ?? 0) >= config.AI_MONTHLY_BUDGET_USD * 1_000_000) {
      throw new AppError('RATE_LIMITED', 'A leitura por IA atingiu o limite de gasto do mês. Volta no mês que vem.');
    }
  }

  const started = Date.now();
  const log = (outcome: 'ok' | 'error' | 'invalid', usage: { inputTokens: number; outputTokens: number }, model: string) =>
    db.insert(aiUsage).values({
      userId: user.id,
      propertyId: deps.propertyId,
      batchId: deps.batchId,
      provider: ai.id,
      model,
      task: DOCUMENT_TASK,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      costMicrosUsd: ai.costMicrosUsd(usage),
      durationMs: Date.now() - started,
      outcome,
    });

  let result;
  try {
    result = await ai.run({
      task: DOCUMENT_TASK,
      promptVersion: DOCUMENT_PROMPT_VERSION,
      instructions: DOCUMENT_INSTRUCTIONS,
      outputSchema: documentOutputJsonSchema,
      document: deps.document,
      maxOutputTokens: 2000,
      signal: AbortSignal.timeout(config.AI_TIMEOUT_MS),
    });
  } catch (err) {
    await log('error', { inputTokens: 0, outputTokens: 0 }, ai.model);
    if (err instanceof AiProviderError) throw new AppError('INTERNAL_ERROR', err.message);
    throw err;
  }
  const parsed = documentOutputSchema.safeParse(result.output);
  if (!parsed.success) {
    await log('invalid', result.usage, result.model);
    throw new AppError('VALIDATION_ERROR', 'A leitura voltou num formato que o Zelo não aceita. Nada foi guardado; tente de novo ou cadastre à mão.');
  }
  await log('ok', result.usage, result.model);
  const rows = rowsFromDocumentOutput(parsed.data, deps.document.text, deps.document.filename);
  if (!rows.length) throw new AppError('VALIDATION_ERROR', 'A IA não encontrou nada para cadastrar neste documento.');
  return { rows, model: result.model };
}

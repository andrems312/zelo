import { looksLikeService, parseBrMoney } from '@zelo/shared';
import { AiProviderError, type AiProvider, type AiTaskRequest, type AiTaskResult } from './types';

/**
 * Simulador local: responde sem rede e sem custo, para desenvolver e testar a importação por
 * IA de ponta a ponta. Não mede qualidade (isso é a avaliação com um provedor de verdade).
 *
 * - Respostas gravadas por SHA-256 do arquivo (`register`) servem aos testes e à avaliação.
 * - Sem resposta gravada, monta uma sugestão pelo nome do arquivo: "nota-chuveiro-389,90.jpg"
 *   vira um serviço de R$ 389,90, com confiança baixa e o nome do arquivo como trecho.
 * - "falha" no nome do arquivo simula o provedor fora do ar; "invalido", uma resposta fora do
 *   formato (para ver o Zelo descartá-la).
 */
export class FakeAiProvider implements AiProvider {
  readonly id = 'fake';
  readonly model = 'simulador-1';
  private readonly recorded = new Map<string, unknown>();

  register(sha256: string, output: unknown) {
    this.recorded.set(sha256, output);
  }

  costMicrosUsd() {
    return 0;
  }

  async run(req: AiTaskRequest): Promise<AiTaskResult> {
    if (req.signal.aborted) throw new AiProviderError('A leitura demorou demais.', true);
    const usage = { inputTokens: Math.ceil(req.document.bytes.length / 4) + Math.ceil(req.instructions.length / 4), outputTokens: 120 };
    const name = req.document.filename.toLowerCase();
    if (name.includes('falha')) throw new AiProviderError('O serviço de leitura não respondeu. Tente de novo em alguns minutos.', true);
    if (name.includes('invalido')) return { output: { suggestions: [{ target: 'nave espacial' }] }, model: this.model, usage };
    const recorded = this.recorded.get(req.document.sha256);
    if (recorded !== undefined) return { output: recorded, model: this.model, usage };

    const base = req.document.filename.replace(/\.[a-z0-9]+$/i, '');
    const words = base.replace(/[-_]+/g, ' ').trim();
    const amountText = words.match(/\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2}|\d+\.\d{2}/)?.[0] ?? null;
    const amount = parseBrMoney(amountText);
    const title = words.replace(amountText ?? '', '').replace(/\b(nota|recibo|nf|cupom|foto|img)\b/gi, '').replace(/\s+/g, ' ').trim();
    const pretty = title ? title.charAt(0).toUpperCase() + title.slice(1) : 'Compra';
    const equipment = /ar condicionado|split|geladeira|aquecedor|bomba|purificador|lavadora|motor|camera|câmera/i.test(title);
    const target = equipment ? 'equipment' : looksLikeService(title) || /chuveiro|torneira|pintura|eletric|encanad/i.test(title) ? 'record' : 'expense';
    return {
      model: this.model,
      usage,
      output: {
        documentKind: 'receipt',
        suggestions: [
          {
            target,
            fields: {
              title: pretty.slice(0, 80),
              date: new Date().toISOString().slice(0, 10),
              amountCents: target === 'equipment' ? null : amount,
              category: null,
              providerName: null,
              notes: null,
            },
            confidence: { title: 0.4, date: 0.2, amountCents: amount ? 0.5 : 0 },
            evidence: [{ field: 'title', quote: req.document.filename, page: null }],
          },
        ],
      },
    };
  }
}

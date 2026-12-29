import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import PDFDocument from 'pdfkit';
import { FakeAiProvider, type AiDocument, type AiProvider } from '../lib/ai';
import { DOCUMENT_INSTRUCTIONS, DOCUMENT_PROMPT_VERSION, DOCUMENT_TASK, documentOutputJsonSchema, documentOutputSchema, rowsFromDocumentOutput } from '../modules/ai/document-task';
import { EVAL_CASES, type EvalCase } from './ai-eval-cases';

/**
 * Avaliação da leitura por IA: roda os documentos de referência num provedor e mede, campo a
 * campo, o que ele acertou, o que deixou em branco e o que inventou, além de custo e tempo.
 * Serve para comparar fornecedores e para conferir uma troca de modelo ou de instruções.
 *
 *   pnpm --filter @zelo/api ai:eval                  # simulador (só confere a avaliação)
 *   pnpm --filter @zelo/api ai:eval -- --json saida.json
 *
 * Provedores pagos entram em PROVIDERS só depois de aprovados; cada execução custa centavos.
 */
const PROVIDERS: Record<string, () => AiProvider> = {
  fake: () => new FakeAiProvider(),
};

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/** Documento de texto vira PDF, como um recibo escaneado com camada de texto. */
function pdfOf(lines: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A5', margin: 36, info: { Title: 'Documento de referência', CreationDate: new Date(0) } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.font('Courier').fontSize(9);
    for (const l of lines) doc.text(l);
    doc.end();
  });
}

type Field = 'target' | 'title' | 'date' | 'amountCents' | 'category' | 'providerName' | 'warrantyUntil' | 'brand';
type Verdict = 'ok' | 'wrong' | 'missing' | 'invented';

function judge(c: EvalCase, got: Record<string, unknown> | null, target: string | null): Partial<Record<Field, Verdict>> {
  const e = c.expected;
  const out: Partial<Record<Field, Verdict>> = {};
  out.target = target === e.target ? 'ok' : target ? 'wrong' : 'missing';
  const title = typeof got?.title === 'string' ? fold(got.title) : '';
  out.title = !title ? 'missing' : e.titleHas.every((w) => title.includes(fold(w))) ? 'ok' : 'wrong';
  const compare = (field: Field, expected: unknown, norm: (v: unknown) => unknown = (v) => v) => {
    if (expected === undefined) return;
    const value = got?.[field] ?? null;
    if (expected === null) out[field] = value === null ? 'ok' : 'invented';
    else if (value === null) out[field] = 'missing';
    else out[field] = norm(value) === norm(expected) ? 'ok' : 'wrong';
  };
  const text = (v: unknown) => (typeof v === 'string' ? fold(v).replace(/\b(ltda|me|s\.?a\.?|eireli)\b\.?/g, '').trim() : v);
  compare('date', e.date);
  compare('amountCents', e.amountCents);
  compare('category', e.category);
  compare('providerName', e.providerName, (v) => (typeof v === 'string' ? text(v)!.toString().slice(0, 14) : v));
  compare('warrantyUntil', e.warrantyUntil);
  compare('brand', e.brand, text);
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const name = args[args.indexOf('--provider') + 1] && args.includes('--provider') ? args[args.indexOf('--provider') + 1]! : 'fake';
  const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : null;
  const make = PROVIDERS[name];
  if (!make) throw new Error(`Provedor desconhecido: ${name}. Disponíveis: ${Object.keys(PROVIDERS).join(', ')}`);
  const ai = make();

  const results = [];
  const totals: Record<Verdict, number> = { ok: 0, wrong: 0, missing: 0, invented: 0 };
  let invalid = 0;
  let failed = 0;
  let cost = 0;
  let ms = 0;
  for (const c of EVAL_CASES) {
    const bytes = await pdfOf(c.lines);
    const document: AiDocument = {
      filename: `${c.id}.pdf`,
      mimeType: 'application/pdf',
      bytes,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      title: c.id,
      type: 'receipt',
      text: c.lines.join('\n'),
    };
    const started = Date.now();
    let verdicts: Partial<Record<Field, Verdict>> = {};
    let note = '';
    try {
      const res = await ai.run({
        task: DOCUMENT_TASK,
        promptVersion: DOCUMENT_PROMPT_VERSION,
        instructions: DOCUMENT_INSTRUCTIONS,
        outputSchema: documentOutputJsonSchema,
        document,
        maxOutputTokens: 2000,
        signal: AbortSignal.timeout(60_000),
      });
      cost += ai.costMicrosUsd(res.usage);
      const parsed = documentOutputSchema.safeParse(res.output);
      if (!parsed.success) {
        invalid++;
        note = 'resposta fora do formato';
      } else {
        const rows = rowsFromDocumentOutput(parsed.data, document.text, document.filename);
        const first = rows[0];
        verdicts = judge(c, first ? { ...first.data, title: first.data.title } : null, first?.target ?? null);
        const unverified = rows.flatMap((r) => (r.source.quoteVerified === false ? [r.source.quote] : []));
        if (unverified.length) note = `trecho que não está no documento: ${unverified.join(' | ')}`;
      }
    } catch (err) {
      failed++;
      note = `falhou: ${(err as Error).message}`;
    }
    const took = Date.now() - started;
    ms += took;
    for (const v of Object.values(verdicts)) totals[v!]++;
    results.push({ id: c.id, about: c.about, ms: took, verdicts, note });
  }

  const judged = totals.ok + totals.wrong + totals.missing + totals.invented;
  const pct = (n: number) => `${judged ? Math.round((100 * n) / judged) : 0}%`;
  console.log(`\nAvaliação da leitura por IA — provedor ${ai.id} (${ai.model}), instruções ${DOCUMENT_PROMPT_VERSION}\n`);
  for (const r of results) {
    const marks = Object.entries(r.verdicts)
      .map(([f, v]) => `${f}:${v === 'ok' ? '✓' : v === 'invented' ? 'inventou' : v === 'missing' ? 'vazio' : '✗'}`)
      .join('  ');
    console.log(`• ${r.id} (${r.ms} ms)  ${marks}${r.note ? `\n    ${r.note}` : ''}`);
  }
  console.log(
    `\nCampos certos ${pct(totals.ok)} · errados ${pct(totals.wrong)} · em branco ${pct(totals.missing)} · inventados ${pct(totals.invented)}`,
  );
  console.log(
    `Documentos ${EVAL_CASES.length} · fora do formato ${invalid} · falhas ${failed} · custo US$ ${(cost / 1e6).toFixed(4)} · tempo médio ${Math.round(ms / EVAL_CASES.length)} ms\n`,
  );
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ provider: ai.id, model: ai.model, prompt: DOCUMENT_PROMPT_VERSION, totals, invalid, failed, costMicrosUsd: cost, results }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

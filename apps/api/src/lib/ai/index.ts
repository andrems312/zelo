import type { Config } from '../../config';
import { FakeAiProvider } from './fake';
import type { AiProvider } from './types';

export * from './types';
export { FakeAiProvider } from './fake';

/**
 * O provedor configurado, ou null quando a IA está desligada (AI_PROVIDER=none). Adaptadores de
 * fornecedores pagos entram aqui, um arquivo cada, só depois de aprovados (custo e contrato).
 */
export function createAiProvider(config: Config): AiProvider | null {
  switch (config.AI_PROVIDER) {
    case 'fake':
      return new FakeAiProvider();
    case 'none':
      return null;
  }
}

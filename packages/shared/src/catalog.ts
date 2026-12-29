import type { IntervalUnit } from './dates';

/**
 * Catálogo de manutenção do Zelo.
 *
 * As periodicidades são referências usuais de manuais de uso, operação e manutenção
 * (elaborados conforme a ABNT NBR 14037 e a NBR 5674) e de fabricantes. São um ponto
 * de partida: o usuário pode ajustar cada tarefa ao manual do próprio imóvel.
 *
 * Ao criar um plano, cada tarefa guarda uma CÓPIA do título, descrição e intervalo.
 * Mudar este arquivo não altera planos já criados.
 */

export const PROPERTY_KINDS = ['apartment', 'house', 'building'] as const;
export type PropertyKind = (typeof PROPERTY_KINDS)[number];

export const PROPERTY_KIND_LABEL: Record<PropertyKind, string> = {
  apartment: 'Apartamento',
  house: 'Casa',
  building: 'Edifício',
};

/** Os tipos de unidade: o imóvel de uma pessoa (o edifício é das áreas comuns, ver docs/EDIFICIOS.md). */
export const UNIT_KINDS = ['apartment', 'house'] as const satisfies readonly PropertyKind[];

export const isBuilding = (kind: PropertyKind | string) => kind === 'building';

export const CATEGORIES = {
  hydraulic: 'Hidráulica',
  electrical: 'Elétrica',
  structure: 'Estrutura, cobertura e fachada',
  finishes: 'Acabamentos e esquadrias',
  climate: 'Climatização e aquecimento',
  gas: 'Gás',
  pests: 'Limpeza e controle de pragas',
  leisure: 'Lazer e área externa',
  security: 'Acesso e segurança',
  other: 'Outros',
} as const;
export type Category = keyof typeof CATEGORIES;

export interface Feature {
  key: string;
  label: string;
  hint?: string;
  /** Marcado por padrão para estes tipos de imóvel. */
  defaultFor: PropertyKind[];
  /** Onde a característica pode ser escolhida; sem isso, só nas unidades (apartamento e casa). */
  kinds?: PropertyKind[];
  /** Dica no edifício, quando a da unidade não serve. */
  buildingHint?: string;
}

/** O que pode existir no imóvel. As tarefas dependem dessas respostas. */
export const FEATURES = [
  { key: 'water_tank', label: 'Caixa d’água própria', hint: 'Reservatório do imóvel, não o do condomínio', defaultFor: ['house'] },
  { key: 'roof', label: 'Telhado e calhas', defaultFor: ['house', 'building'], kinds: ['apartment', 'house', 'building'], buildingHint: 'Cobertura, calhas e rufos do prédio' },
  {
    key: 'facade',
    label: 'Fachada e muros externos',
    hint: 'De responsabilidade sua, não do condomínio',
    buildingHint: 'Revestimentos, juntas e muros do condomínio',
    defaultFor: ['house', 'building'],
    kinds: ['apartment', 'house', 'building'],
  },
  { key: 'grease_trap', label: 'Caixa de gordura', defaultFor: ['house'], kinds: ['apartment', 'house', 'building'], buildingHint: 'As caixas coletivas do prédio' },
  { key: 'sewer_box', label: 'Caixas de inspeção de esgoto', defaultFor: ['house'], kinds: ['apartment', 'house', 'building'] },
  { key: 'air_conditioning', label: 'Ar-condicionado', defaultFor: [] },
  { key: 'gas_heater', label: 'Aquecedor a gás', defaultFor: [] },
  { key: 'gas', label: 'Gás encanado ou botijão', defaultFor: ['apartment', 'house'] },
  { key: 'solar_heater', label: 'Aquecimento solar', defaultFor: [] },
  { key: 'electric_heater', label: 'Boiler ou aquecedor elétrico de acumulação', defaultFor: [] },
  { key: 'water_filter', label: 'Filtro ou purificador de água', defaultFor: [] },
  { key: 'pressure_pump', label: 'Pressurizador ou bomba d’água', defaultFor: [] },
  { key: 'pool', label: 'Piscina', defaultFor: [], kinds: ['apartment', 'house', 'building'] },
  { key: 'jacuzzi', label: 'Banheira de hidromassagem', defaultFor: [] },
  { key: 'electric_gate', label: 'Portão eletrônico', defaultFor: [], kinds: ['apartment', 'house', 'building'] },
  { key: 'wood_floor', label: 'Piso de madeira (taco, assoalho)', defaultFor: [] },
  { key: 'wood_frames', label: 'Portas ou janelas de madeira externas', defaultFor: [] },
  { key: 'fireplace', label: 'Lareira ou churrasqueira com chaminé', defaultFor: [] },
  { key: 'septic_tank', label: 'Fossa séptica', hint: 'Imóvel sem ligação à rede de esgoto', defaultFor: [], kinds: ['apartment', 'house', 'building'] },
  { key: 'well', label: 'Poço artesiano ou cisterna', defaultFor: [], kinds: ['apartment', 'house', 'building'] },
  { key: 'garden', label: 'Jardim com irrigação', defaultFor: [], kinds: ['apartment', 'house', 'building'] },
  // --- Só no edifício (áreas comuns) ---
  { key: 'elevator', label: 'Elevadores', defaultFor: ['building'], kinds: ['building'] },
  { key: 'water_reservoirs', label: 'Reservatórios de água (superior e inferior)', defaultFor: ['building'], kinds: ['building'] },
  { key: 'booster_pumps', label: 'Bombas de recalque', defaultFor: ['building'], kinds: ['building'] },
  { key: 'spda', label: 'Para-raios (SPDA)', defaultFor: ['building'], kinds: ['building'] },
  { key: 'fire_system', label: 'Extintores, hidrantes e alarme de incêndio', defaultFor: ['building'], kinds: ['building'] },
  { key: 'generator', label: 'Gerador', defaultFor: [], kinds: ['building'] },
  { key: 'gas_central', label: 'Central de gás', hint: 'Botijões ou tanque coletivos do prédio', defaultFor: [], kinds: ['building'] },
] as const satisfies readonly Feature[];

export type FeatureKey = (typeof FEATURES)[number]['key'];
export const FEATURE_KEYS = FEATURES.map((f) => f.key) as [FeatureKey, ...FeatureKey[]];

export type Responsible = 'owner' | 'professional';

export interface TaskTemplate {
  key: string;
  title: string;
  description: string;
  category: Category;
  interval: { value: number; unit: IntervalUnit };
  responsible: Responsible;
  /** Sem `feature`, vale para todo imóvel destes tipos (padrão: as unidades, apartamento e casa). */
  feature?: FeatureKey;
  kinds?: PropertyKind[];
  /**
   * A periodicidade depende de lei municipal ou estadual, do Corpo de Bombeiros, da vigilância
   * sanitária ou de norma com intervalo variável: o Zelo sugere um ponto de partida e pede para
   * confirmar. Nunca é apresentada como prazo legal.
   */
  checkRules?: boolean;
}

export const TEMPLATES: readonly TaskTemplate[] = [
  // --- Para todo imóvel ---
  {
    key: 'drains_cleaning',
    title: 'Limpar ralos, sifões e caixas sifonadas',
    description:
      'Retire cabelos, sabão e resíduos dos ralos do banheiro, da área de serviço e dos sifões das pias. Evita entupimentos, mau cheiro e retorno de água.',
    category: 'hydraulic',
    interval: { value: 3, unit: 'month' },
    responsible: 'owner',
  },
  {
    key: 'faucets_check',
    title: 'Verificar torneiras, registros e válvulas de descarga',
    description:
      'Procure gotejamentos e vazamentos, e limpe os arejadores (a "telinha" da torneira). Um vazamento pequeno desperdiça milhares de litros por mês.',
    category: 'hydraulic',
    interval: { value: 6, unit: 'month' },
    responsible: 'owner',
  },
  {
    key: 'hidden_leak_test',
    title: 'Teste de vazamento pelo hidrômetro',
    description:
      'Feche todas as torneiras, anote o número do hidrômetro e confira de novo depois de 1 hora sem uso. Se o número mudou, há vazamento oculto.',
    category: 'hydraulic',
    interval: { value: 1, unit: 'year' },
    responsible: 'owner',
  },
  {
    key: 'grout_sealing',
    title: 'Inspecionar rejuntes e silicone das áreas molhadas',
    description:
      'Confira o rejunte de pisos e paredes do box, da cozinha e da área de serviço, e o silicone em volta de pias e bancadas. Falhas deixam a água infiltrar e causam manchas e mofo.',
    category: 'finishes',
    interval: { value: 1, unit: 'year' },
    responsible: 'owner',
  },
  {
    key: 'window_tracks',
    title: 'Limpar trilhos e drenos das janelas',
    description:
      'Remova poeira e detritos dos trilhos e desobstrua os furinhos de drenagem das esquadrias. Drenos entupidos fazem a água da chuva entrar pela janela.',
    category: 'finishes',
    interval: { value: 3, unit: 'month' },
    responsible: 'owner',
  },
  {
    key: 'window_sealing',
    title: 'Verificar vedação e fixação de portas e janelas',
    description:
      'Confira borrachas de vedação, silicone externo, fechaduras, roldanas e dobradiças. Lubrifique as partes móveis com produto adequado (nunca graxa ou óleo comum).',
    category: 'finishes',
    interval: { value: 1, unit: 'year' },
    responsible: 'owner',
  },
  {
    key: 'interior_paint',
    title: 'Repintar paredes e tetos internos',
    description:
      'A pintura protege o reboco e evita o surgimento de fungos. Em áreas úmidas, como banheiros, pode ser preciso repintar antes.',
    category: 'finishes',
    interval: { value: 3, unit: 'year' },
    responsible: 'professional',
  },
  {
    key: 'dr_test',
    title: 'Testar o dispositivo DR do quadro de luz',
    description:
      'Aperte o botão de teste do DR (o disjuntor com botão "T"). Ele deve desarmar na hora. Esse dispositivo protege contra choques elétricos.',
    category: 'electrical',
    interval: { value: 6, unit: 'month' },
    responsible: 'owner',
  },
  {
    key: 'electrical_panel',
    title: 'Revisão do quadro de distribuição elétrica',
    description:
      'Um eletricista reaperta as conexões, verifica aquecimento de disjuntores e o estado da fiação. Conexões frouxas são uma causa comum de curto-circuito.',
    category: 'electrical',
    interval: { value: 2, unit: 'year' },
    responsible: 'professional',
  },
  {
    key: 'pest_control',
    title: 'Dedetização e controle de pragas',
    description:
      'Contrate empresa licenciada pela vigilância sanitária e guarde o certificado. Inclui baratas, formigas, cupins e roedores.',
    category: 'pests',
    interval: { value: 1, unit: 'year' },
    responsible: 'professional',
  },
  {
    key: 'cracks_inspection',
    title: 'Inspecionar trincas, fissuras e manchas de umidade',
    description:
      'Percorra o imóvel procurando trincas novas, bolhas na pintura e manchas no teto. Fotografe e compare com o ano anterior. Trincas que aumentam precisam de avaliação de engenheiro.',
    category: 'structure',
    interval: { value: 1, unit: 'year' },
    responsible: 'owner',
  },

  // --- Dependem do que existe no imóvel ---
  {
    key: 'water_tank_cleaning',
    title: 'Limpar e desinfetar a caixa d’água',
    description:
      'Esvazie, escove as paredes, desinfete e enxágue o reservatório. Confira se a tampa fecha bem. A recomendação sanitária usual é a cada 6 meses.',
    category: 'hydraulic',
    interval: { value: 6, unit: 'month' },
    responsible: 'professional',
    feature: 'water_tank',
  },
  {
    key: 'gutters_cleaning',
    title: 'Limpar calhas, rufos e condutores',
    description:
      'Remova folhas e sujeira antes da época de chuvas. Calhas entupidas transbordam e causam infiltração nas paredes e no forro.',
    category: 'structure',
    interval: { value: 6, unit: 'month' },
    responsible: 'professional',
    feature: 'roof',
  },
  {
    key: 'roof_inspection',
    title: 'Inspecionar telhas e estrutura do telhado',
    description: 'Verifique telhas quebradas ou deslocadas, cumeeiras e a madeira ou estrutura metálica do telhado.',
    category: 'structure',
    interval: { value: 1, unit: 'year' },
    responsible: 'professional',
    feature: 'roof',
  },
  {
    key: 'facade_paint',
    title: 'Repintar fachada e muros externos',
    description:
      'A pintura externa é a primeira barreira contra a chuva. Antes de pintar, trate trincas e pontos de umidade.',
    category: 'structure',
    interval: { value: 5, unit: 'year' },
    responsible: 'professional',
    feature: 'facade',
  },
  {
    key: 'facade_inspection',
    title: 'Inspecionar fachada, muros e revestimentos externos',
    description: 'Procure trincas, desplacamento de revestimento cerâmico e falhas no rejunte externo.',
    category: 'structure',
    interval: { value: 1, unit: 'year' },
    responsible: 'owner',
    feature: 'facade',
  },
  {
    key: 'grease_trap_cleaning',
    title: 'Limpar a caixa de gordura',
    description: 'Retire a gordura acumulada e descarte em saco fechado no lixo comum. Evita entupimento e mau cheiro.',
    category: 'hydraulic',
    interval: { value: 6, unit: 'month' },
    responsible: 'owner',
    feature: 'grease_trap',
  },
  {
    key: 'sewer_box_cleaning',
    title: 'Limpar caixas de inspeção de esgoto',
    description: 'Abra as caixas, remova resíduos acumulados e confira se o fluxo está livre.',
    category: 'hydraulic',
    interval: { value: 1, unit: 'year' },
    responsible: 'professional',
    feature: 'sewer_box',
  },
  {
    key: 'ac_filters',
    title: 'Limpar os filtros do ar-condicionado',
    description:
      'Retire os filtros da unidade interna e lave com água e sabão neutro. Filtros sujos pioram a qualidade do ar e aumentam o consumo de energia.',
    category: 'climate',
    interval: { value: 1, unit: 'month' },
    responsible: 'owner',
    feature: 'air_conditioning',
  },
  {
    key: 'ac_service',
    title: 'Higienização completa do ar-condicionado',
    description:
      'Limpeza da serpentina, bandeja e dreno, e verificação do gás por técnico. Para residências, a referência usual é semestral.',
    category: 'climate',
    interval: { value: 6, unit: 'month' },
    responsible: 'professional',
    feature: 'air_conditioning',
  },
  {
    key: 'gas_heater_service',
    title: 'Revisão do aquecedor a gás',
    description:
      'Técnico credenciado verifica queimador, exaustão dos gases e dispositivos de segurança. Exaustão com defeito pode causar intoxicação por monóxido de carbono.',
    category: 'gas',
    interval: { value: 1, unit: 'year' },
    responsible: 'professional',
    feature: 'gas_heater',
  },
  {
    key: 'gas_hose',
    title: 'Verificar mangueira e registro de gás',
    description:
      'Confira a data de validade impressa na mangueira, rachaduras e o registro. Teste vazamentos com espuma de sabão, nunca com chama.',
    category: 'gas',
    interval: { value: 1, unit: 'year' },
    responsible: 'owner',
    feature: 'gas',
  },
  {
    key: 'solar_heater_service',
    title: 'Revisão do aquecimento solar',
    description: 'Limpeza das placas coletoras, verificação de vazamentos, do reservatório térmico e da válvula de segurança.',
    category: 'climate',
    interval: { value: 1, unit: 'year' },
    responsible: 'professional',
    feature: 'solar_heater',
  },
  {
    key: 'electric_heater_service',
    title: 'Revisão do boiler (aquecedor de acumulação)',
    description: 'Verificação do ânodo de sacrifício, da válvula de segurança e drenagem de sedimentos, conforme o fabricante.',
    category: 'climate',
    interval: { value: 1, unit: 'year' },
    responsible: 'professional',
    feature: 'electric_heater',
  },
  {
    key: 'water_filter_refill',
    title: 'Trocar o refil do filtro de água',
    description: 'O prazo varia por modelo e pelo volume filtrado. Confira o indicado pelo fabricante e ajuste se precisar.',
    category: 'hydraulic',
    interval: { value: 6, unit: 'month' },
    responsible: 'owner',
    feature: 'water_filter',
  },
  {
    key: 'pressure_pump_service',
    title: 'Revisão do pressurizador ou bomba d’água',
    description: 'Verifique ruídos, vazamentos e o funcionamento do pressostato. Um técnico pode revisar rolamentos e selo mecânico.',
    category: 'hydraulic',
    interval: { value: 1, unit: 'year' },
    responsible: 'professional',
    feature: 'pressure_pump',
  },
  {
    key: 'pool_weekly',
    title: 'Tratamento e limpeza da piscina',
    description: 'Aspiração, escovação e ajuste do pH e do cloro.',
    category: 'leisure',
    interval: { value: 1, unit: 'week' },
    responsible: 'owner',
    feature: 'pool',
  },
  {
    key: 'pool_equipment',
    title: 'Revisão do filtro e da bomba da piscina',
    description: 'Troca ou lavagem da areia do filtro, verificação da motobomba e das vedações.',
    category: 'leisure',
    interval: { value: 1, unit: 'year' },
    responsible: 'professional',
    feature: 'pool',
  },
  {
    key: 'jacuzzi_cleaning',
    title: 'Limpar a tubulação da hidromassagem',
    description: 'Faça circular produto de limpeza próprio pela tubulação, conforme o fabricante, para evitar acúmulo de resíduos e bactérias.',
    category: 'hydraulic',
    interval: { value: 3, unit: 'month' },
    responsible: 'owner',
    feature: 'jacuzzi',
  },
  {
    key: 'gate_service',
    title: 'Manutenção do portão eletrônico',
    description: 'Lubrificação, ajuste de fim de curso, verificação de cremalheira, roldanas e dispositivos de segurança.',
    category: 'security',
    interval: { value: 6, unit: 'month' },
    responsible: 'professional',
    feature: 'electric_gate',
  },
  {
    key: 'wood_floor_treatment',
    title: 'Tratamento do piso de madeira',
    description: 'Raspagem e aplicação de verniz ou cera, conforme o acabamento. Use apenas pano levemente úmido na limpeza do dia a dia.',
    category: 'finishes',
    interval: { value: 3, unit: 'year' },
    responsible: 'professional',
    feature: 'wood_floor',
  },
  {
    key: 'wood_frames_treatment',
    title: 'Envernizar ou pintar portas e janelas de madeira externas',
    description: 'Madeira exposta ao sol e à chuva precisa de proteção periódica para não empenar nem apodrecer.',
    category: 'finishes',
    interval: { value: 2, unit: 'year' },
    responsible: 'professional',
    feature: 'wood_frames',
  },
  {
    key: 'chimney_cleaning',
    title: 'Limpar a chaminé',
    description: 'A fuligem acumulada reduz a tiragem e pode pegar fogo.',
    category: 'leisure',
    interval: { value: 1, unit: 'year' },
    responsible: 'professional',
    feature: 'fireplace',
  },
  {
    key: 'septic_tank_cleaning',
    title: 'Limpeza da fossa séptica',
    description: 'Contrate empresa licenciada para esgotar a fossa. A frequência depende do tamanho da fossa e do número de moradores.',
    category: 'hydraulic',
    interval: { value: 2, unit: 'year' },
    responsible: 'professional',
    feature: 'septic_tank',
  },
  {
    key: 'well_water_test',
    title: 'Análise da qualidade da água do poço',
    description: 'Exame em laboratório para verificar se a água é própria para consumo.',
    category: 'hydraulic',
    interval: { value: 1, unit: 'year' },
    responsible: 'professional',
    feature: 'well',
  },
  {
    key: 'irrigation_check',
    title: 'Revisar o sistema de irrigação',
    description: 'Limpe bicos e filtros, procure vazamentos e ajuste a programação para a estação do ano.',
    category: 'leisure',
    interval: { value: 6, unit: 'month' },
    responsible: 'owner',
    feature: 'garden',
  },

  // --- Edifício: áreas comuns (ver docs/EDIFICIOS.md, seção 3) ---
  {
    key: 'building_maintenance_program',
    title: 'Revisar o programa de manutenção das áreas comuns',
    description:
      'Revise o plano, os contratos de manutenção e a previsão de gastos para a assembleia. A ABNT NBR 5674 trata da gestão da manutenção de edificações e dos registros que a comprovam.',
    category: 'other',
    interval: { value: 1, unit: 'year' },
    responsible: 'professional',
    kinds: ['building'],
  },
  {
    key: 'building_inspection',
    title: 'Inspeção predial',
    description:
      'Vistoria técnica do edifício por engenheiro ou arquiteto, conforme a ABNT NBR 16747. A obrigação e a periodicidade dependem da lei do município: confirme antes de seguir este intervalo.',
    category: 'structure',
    interval: { value: 5, unit: 'year' },
    responsible: 'professional',
    kinds: ['building'],
    checkRules: true,
  },
  {
    key: 'common_pest_control',
    title: 'Controle de pragas das áreas comuns',
    description: 'Dedetização e desratização das garagens, casas de lixo, poços e áreas técnicas, por empresa licenciada.',
    category: 'pests',
    interval: { value: 6, unit: 'month' },
    responsible: 'professional',
    kinds: ['building'],
    checkRules: true,
  },
  {
    key: 'common_electrical_panels',
    title: 'Revisar quadros elétricos das áreas comuns',
    description: 'Reaperto de conexões, conferência de disjuntores e DR, e busca de aquecimento nos quadros do prédio.',
    category: 'electrical',
    interval: { value: 1, unit: 'year' },
    responsible: 'professional',
    kinds: ['building'],
  },
  {
    key: 'common_lighting',
    title: 'Conferir a iluminação das áreas comuns',
    description: 'Lâmpadas queimadas, sensores de presença e temporizadores do hall, das escadas e da garagem.',
    category: 'electrical',
    interval: { value: 1, unit: 'month' },
    responsible: 'owner',
    kinds: ['building'],
  },
  {
    key: 'elevator_service',
    title: 'Manutenção preventiva dos elevadores',
    description:
      'Visita da empresa conservadora, com o registro no livro ou no relatório. Muitas cidades exigem contrato de conservação e fixam a frequência: confirme a regra local e a do fabricante.',
    category: 'security',
    interval: { value: 1, unit: 'month' },
    responsible: 'professional',
    feature: 'elevator',
    checkRules: true,
  },
  {
    key: 'reservoir_cleaning',
    title: 'Limpeza e desinfecção dos reservatórios',
    description: 'Esvaziar, limpar e desinfetar as caixas d’água superior e inferior, por empresa especializada, com comprovante. Avise os moradores da falta d’água.',
    category: 'hydraulic',
    interval: { value: 6, unit: 'month' },
    responsible: 'professional',
    feature: 'water_reservoirs',
    checkRules: true,
  },
  {
    key: 'water_potability',
    title: 'Análise de potabilidade da água',
    description: 'Coleta e exame em laboratório da água dos reservatórios, de preferência depois da limpeza.',
    category: 'hydraulic',
    interval: { value: 6, unit: 'month' },
    responsible: 'professional',
    feature: 'water_reservoirs',
    checkRules: true,
  },
  {
    key: 'booster_pumps_check',
    title: 'Revisar e alternar as bombas de recalque',
    description: 'Alterne a bomba principal e a reserva, confira ruídos, vazamentos e a boia automática.',
    category: 'hydraulic',
    interval: { value: 1, unit: 'month' },
    responsible: 'professional',
    feature: 'booster_pumps',
  },
  {
    key: 'spda_inspection',
    title: 'Inspeção do para-raios (SPDA) com laudo',
    description:
      'Inspeção e medição do sistema de proteção contra descargas atmosféricas, com laudo e ART. A ABNT NBR 5419 define intervalos conforme o tipo de estrutura: confirme com o responsável técnico.',
    category: 'electrical',
    interval: { value: 1, unit: 'year' },
    responsible: 'professional',
    feature: 'spda',
    checkRules: true,
  },
  {
    key: 'fire_equipment_inspection',
    title: 'Inspeção de extintores, hidrantes e mangueiras',
    description:
      'Validade e recarga dos extintores, teste das mangueiras e conferência dos hidrantes, por empresa certificada. As exigências são do Corpo de Bombeiros do estado e das normas aplicáveis.',
    category: 'security',
    interval: { value: 1, unit: 'year' },
    responsible: 'professional',
    feature: 'fire_system',
    checkRules: true,
  },
  {
    key: 'emergency_lights_test',
    title: 'Testar iluminação de emergência e alarme de incêndio',
    description: 'Acione o teste das luminárias de emergência e da central de alarme, e anote o que falhou.',
    category: 'security',
    interval: { value: 1, unit: 'month' },
    responsible: 'owner',
    feature: 'fire_system',
    checkRules: true,
  },
  {
    key: 'generator_test',
    title: 'Testar o gerador em carga',
    description: 'Partida e funcionamento com carga por alguns minutos, nível de combustível, óleo e bateria.',
    category: 'electrical',
    interval: { value: 1, unit: 'month' },
    responsible: 'professional',
    feature: 'generator',
  },
  {
    key: 'gas_central_inspection',
    title: 'Inspeção da central de gás e teste de estanqueidade',
    description: 'Por empresa habilitada ou pela distribuidora: válvulas, reguladores, tubulação e ventilação do abrigo.',
    category: 'gas',
    interval: { value: 1, unit: 'year' },
    responsible: 'professional',
    feature: 'gas_central',
    checkRules: true,
  },
];

const TEMPLATES_BY_KEY = new Map(TEMPLATES.map((t) => [t.key, t]));

export function getTemplate(key: string): TaskTemplate | undefined {
  return TEMPLATES_BY_KEY.get(key);
}

export function defaultFeatures(kind: PropertyKind): FeatureKey[] {
  return FEATURES.filter((f) => (f.defaultFor as readonly PropertyKind[]).includes(kind)).map((f) => f.key);
}

/** As características que se escolhem neste tipo de imóvel. */
export function featuresFor(kind: PropertyKind): readonly Feature[] {
  return FEATURES.filter((f) => ((f as Feature).kinds ?? UNIT_KINDS).includes(kind as never));
}

export function featureHint(f: Feature, kind: PropertyKind): string | undefined {
  return kind === 'building' ? (f.buildingHint ?? (f.kinds ? f.hint : undefined)) : f.hint;
}

/**
 * Tarefas do catálogo que se aplicam a um imóvel deste tipo com estas características. Uma
 * característica que não existe no tipo (ex.: "elevadores" numa casa) não conta.
 */
export function templatesFor(kind: PropertyKind, features: readonly string[]): TaskTemplate[] {
  const allowed = new Set(featuresFor(kind).map((f) => f.key as string));
  const set = new Set(features.filter((f) => allowed.has(f)));
  return TEMPLATES.filter((t) => (t.feature ? set.has(t.feature) : (t.kinds ?? UNIT_KINDS).includes(kind as never)));
}

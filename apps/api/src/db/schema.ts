import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import type { BuildingDraftData, CsvMapping, DossierManifest, ImportIssue, ImportRowData, ImportRowSource, RentStep, TransferHandover } from '@zelo/shared';

const timestamps = {
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

export const users = pgTable(
  'users',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    name: text().notNull(),
    /** Sempre normalizado em minúsculas pela camada de validação. */
    email: text().notNull(),
    passwordHash: text().notNull(),
    emailVerifiedAt: timestamp({ withTimezone: true }),
    termsAcceptedAt: timestamp({ withTimezone: true }).notNull(),
    /** Fuso usado para decidir o que é "hoje" nos lembretes. */
    timezone: text().notNull().default('America/Sao_Paulo'),
    emailReminders: boolean().notNull().default(true),
    /** Avisos do edifício ligado (documentos e assembleias liberados aos moradores). */
    buildingNotices: boolean().notNull().default(true),
    /** Quando a pessoa fechou a lista de primeiros passos. */
    onboardingDismissedAt: timestamp({ withTimezone: true }),
    /**
     * Consentimento para enviar documentos a um provedor de IA. Sem ele, nada sai do Zelo.
     * Revogar volta a null.
     */
    aiConsentAt: timestamp({ withTimezone: true }),
    /**
     * Link privado da agenda para Google Agenda, Apple e Outlook. Guardamos só o SHA-256: o
     * link aparece uma vez, ao ser criado. Gerar outro invalida o anterior.
     */
    calendarTokenHash: text(),
    calendarTokenCreatedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('users_email_unique').on(t.email),
    uniqueIndex('users_calendar_token_unique').on(t.calendarTokenHash).where(sql`${t.calendarTokenHash} is not null`),
  ],
);

/**
 * Perfil profissional (autocadastro): profissão, conselho e registro. O código de conexão é o
 * que o profissional passa ao cliente para pedir acesso; quem decide é sempre o proprietário.
 */
export const professionalProfiles = pgTable(
  'professional_profiles',
  {
    userId: uuid()
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    profession: text().notNull(),
    council: text().notNull().default('none'),
    registryNumber: text(),
    registryState: text(),
    company: text(),
    phone: text(),
    specialties: text(),
    connectCode: text().notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex('professional_profiles_code_unique').on(t.connectCode)],
);

export const sessions = pgTable(
  'sessions',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** SHA-256 do token do cookie. O token em si nunca é guardado. */
    tokenHash: text().notNull(),
    ip: text(),
    userAgent: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex('sessions_token_hash_unique').on(t.tokenHash), index('sessions_user_id_idx').on(t.userId)],
);

export const authTokenPurpose = pgEnum('auth_token_purpose', ['verify_email', 'reset_password']);

export const authTokens = pgTable(
  'auth_tokens',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    purpose: authTokenPurpose().notNull(),
    tokenHash: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    usedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('auth_tokens_token_hash_unique').on(t.tokenHash), index('auth_tokens_user_id_idx').on(t.userId)],
);

/**
 * Trilha de auditoria de eventos sensíveis (login, troca de senha...).
 * Mantida mesmo após a exclusão da conta, sem vínculo com o usuário, para fins de segurança.
 */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    action: text().notNull(),
    /** Identificador auxiliar (ex.: e-mail tentado num login falho), para limitar tentativas. */
    subject: text(),
    ip: text(),
    userAgent: text(),
    metadata: jsonb().$type<Record<string, unknown>>(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('audit_events_user_id_idx').on(t.userId),
    index('audit_events_action_subject_idx').on(t.action, t.subject, t.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// Imóveis e plano de manutenção
// ---------------------------------------------------------------------------

export const propertyKind = pgEnum('property_kind', ['apartment', 'house', 'building']);
export const memberRole = pgEnum('member_role', ['owner', 'editor', 'viewer', 'tenant', 'professional']);
export const intervalUnit = pgEnum('interval_unit', ['week', 'month', 'year']);
export const responsible = pgEnum('task_responsible', ['owner', 'professional']);

export const properties = pgTable('properties', {
  id: uuid().primaryKey().default(sql`gen_random_uuid()`),
  name: text().notNull(),
  kind: propertyKind().notNull(),
  city: text(),
  state: text(),
  builtYear: integer(),
  /** Data de entrega das chaves / habite-se: base das garantias e do plano inicial. */
  handoverDate: date({ mode: 'string' }),
  features: text().array().notNull().default(sql`'{}'::text[]`),
  // Identificação (ver propertyIdentityShape): endereço, registro, características, origem.
  street: text(),
  streetNumber: text(),
  complement: text(),
  neighborhood: text(),
  postalCode: text(),
  registryNumber: text(),
  registryOffice: text(),
  municipalTaxId: text(),
  privateAreaM2: numeric('private_area_m2', { precision: 12, scale: 2, mode: 'number' }),
  landAreaM2: numeric('land_area_m2', { precision: 12, scale: 2, mode: 'number' }),
  bedrooms: smallint(),
  bathrooms: smallint(),
  parkingSpaces: smallint(),
  builderName: text(),
  developmentName: text(),
  createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
  /**
   * O proprietário conferiu que a identificação, as características e os ambientes estão certos.
   * Vale um ano no passaporte e volta a vazio quando o imóvel muda de dono.
   */
  dataConfirmedAt: timestamp({ withTimezone: true }),
  dataConfirmedById: uuid().references(() => users.id, { onDelete: 'set null' }),
  /**
   * Lixeira: o imóvel some para todos, mas pode ser restaurado pelo proprietário até `purgeAfter`.
   * Depois disso, a exclusão definitiva apaga o conteúdo e deixa só o registro mínimo dos dossiês.
   */
  deletedAt: timestamp({ withTimezone: true }),
  deletedById: uuid().references(() => users.id, { onDelete: 'set null' }),
  purgeAfter: timestamp({ withTimezone: true }),
  ...timestamps,
}, (t) => [
  index('properties_purge_after_idx').on(t.purgeAfter).where(sql`${t.deletedAt} is not null`),
  check('properties_trash_complete', sql`(${t.deletedAt} is null) = (${t.purgeAfter} is null)`),
]);

/**
 * Quem acessa cada imóvel e com que papel. Todo acesso a dados de um imóvel
 * passa por esta tabela: é a base do compartilhamento (Fase 4) e do isolamento entre contas.
 */
export const propertyMembers = pgTable(
  'property_members',
  {
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: memberRole().notNull(),
    /**
     * Acesso que vem da administradora (docs/ADMINISTRADORAS.md): a linha é mantida pela
     * sincronização do vínculo, não pela lista de pessoas. Null = acesso direto.
     */
    organizationId: uuid().references((): AnyPgColumn => organizations.id, { onDelete: 'cascade' }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.propertyId, t.userId] }),
    index('property_members_user_id_idx').on(t.userId),
    // Todo imóvel tem exatamente um proprietário; a transferência troca um pelo outro.
    uniqueIndex('property_members_one_owner').on(t.propertyId).where(sql`${t.role} = 'owner'`),
  ],
);

export const maintenanceTasks = pgTable(
  'maintenance_tasks',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    /** Chave do catálogo de origem; null para tarefas criadas pelo usuário. */
    templateKey: text(),
    title: text().notNull(),
    description: text(),
    category: text().notNull(),
    responsible: responsible().notNull().default('owner'),
    intervalValue: integer().notNull(),
    intervalUnit: intervalUnit().notNull(),
    nextDueDate: date({ mode: 'string' }).notNull(),
    lastDoneOn: date({ mode: 'string' }),
    /** Quanto costuma custar cada vez (previsão de gastos). Sem valor, usa a média dos últimos serviços. */
    estimatedCostCents: integer(),
    /** Durante a locação, a tarefa é do inquilino (decisão do proprietário, conforme o contrato). */
    tenantDuty: boolean().notNull().default(false),
    active: boolean().notNull().default(true),
    ...timestamps,
  },
  (t) => [
    index('maintenance_tasks_property_id_idx').on(t.propertyId),
    index('maintenance_tasks_due_idx').on(t.nextDueDate).where(sql`${t.active}`),
    uniqueIndex('maintenance_tasks_property_template_unique')
      .on(t.propertyId, t.templateKey)
      .where(sql`${t.templateKey} is not null`),
  ],
);

export const taskCompletions = pgTable(
  'task_completions',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    taskId: uuid()
      .notNull()
      .references(() => maintenanceTasks.id, { onDelete: 'cascade' }),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    doneOn: date({ mode: 'string' }).notNull(),
    notes: text(),
    /** A próxima data da tarefa antes desta conclusão: desfazer a única conclusão volta para ela. */
    previousDueDate: date({ mode: 'string' }),
    /**
     * Conclusão que veio de um serviço registrado à parte ("isso foi a manutenção do plano").
     * Desfazer só desliga o serviço da tarefa: ele é da pessoa e continua no histórico.
     */
    fromRecord: boolean().notNull().default(false),
    createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('task_completions_task_id_idx').on(t.taskId, t.doneOn)],
);

// ---------------------------------------------------------------------------
// Provas: prestadores, equipamentos, registros de serviço e anexos
// ---------------------------------------------------------------------------

/**
 * Ambientes do imóvel. Organizam equipamentos, serviços e solicitações por lugar; apagar um
 * ambiente só solta os itens (ficam sem ambiente), nada da história some.
 */
export const rooms = pgTable(
  'rooms',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    kind: text().notNull().default('other'),
    floor: text(),
    notes: text(),
    position: integer().notNull().default(0),
    ...timestamps,
  },
  (t) => [index('rooms_property_id_idx').on(t.propertyId, t.position)],
);

export const providers = pgTable(
  'providers',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    phone: text(),
    email: text(),
    specialty: text(),
    notes: text(),
    rating: integer(),
    ...timestamps,
  },
  (t) => [index('providers_property_id_idx').on(t.propertyId)],
);

export const equipment = pgTable(
  'equipment',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    category: text().notNull(),
    brand: text(),
    model: text(),
    serialNumber: text(),
    roomId: uuid().references(() => rooms.id, { onDelete: 'set null' }),
    location: text(),
    installedOn: date({ mode: 'string' }),
    warrantyUntil: date({ mode: 'string' }),
    providerId: uuid().references(() => providers.id, { onDelete: 'set null' }),
    notes: text(),
    /**
     * Fora de uso: o equipamento sai da lista ativa, mas a história dele (serviços,
     * arquivos, alterações) continua no imóvel. Depois de 48h, é o único jeito de tirá-lo.
     */
    retiredOn: date({ mode: 'string' }),
    retiredReason: text(),
    retiredNote: text(),
    /** O equipamento que entrou no lugar deste, quando foi uma substituição. */
    replacedById: uuid().references((): AnyPgColumn => equipment.id, { onDelete: 'set null' }),
    /** De onde veio: manual, import ou ai_confirmed (DataOrigin). */
    origin: text().notNull().default('manual'),
    importBatchId: uuid().references((): AnyPgColumn => importBatches.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    index('equipment_property_id_idx').on(t.propertyId),
    index('equipment_warranty_idx').on(t.warrantyUntil),
    index('equipment_room_idx').on(t.roomId),
  ],
);

/**
 * Registro de alterações de cada equipamento: quem criou, editou (com o antes e o depois
 * de cada campo), anexou ou removeu arquivos e tirou de uso. Só se acrescenta: nunca é
 * editado nem apagado pela aplicação (some apenas junto com o equipamento ou o imóvel).
 */
export const equipmentEvents = pgTable(
  'equipment_events',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    equipmentId: uuid()
      .notNull()
      .references(() => equipment.id, { onDelete: 'cascade' }),
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    action: text().notNull(),
    /** Campo → { from, to }, para "updated"; nome do arquivo etc. para as outras ações. */
    changes: jsonb().$type<Record<string, unknown>>(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('equipment_events_equipment_idx').on(t.equipmentId, t.createdAt)],
);

/**
 * Documentos do próprio imóvel (escritura, habite-se, manual, plantas, laudos...).
 * Os arquivos ficam em `attachments`, como os de serviços e equipamentos: o mesmo envio,
 * a mesma checagem de tipo, a mesma exclusão e o mesmo backup.
 * Passado o prazo de correção, o documento não é apagado, só arquivado.
 */
export const propertyDocuments = pgTable(
  'property_documents',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    type: text().notNull(),
    title: text().notNull(),
    issuedOn: date({ mode: 'string' }),
    expiresOn: date({ mode: 'string' }),
    notes: text(),
    /** Só no edifício: aparece no painel dos moradores das unidades ligadas. */
    residentsVisible: boolean().notNull().default(false),
    createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
    archivedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index('property_documents_property_idx').on(t.propertyId),
    index('property_documents_expires_idx').on(t.expiresOn).where(sql`${t.archivedAt} is null`),
  ],
);

/**
 * Registro de alterações de cada documento, como o dos equipamentos: quem cadastrou, editou
 * (com o antes e o depois de cada campo), arquivou, desarquivou, anexou ou removeu arquivos.
 * Só se acrescenta: nunca é editado nem apagado pela aplicação (some junto com o documento).
 */
export const documentEvents = pgTable(
  'document_events',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    documentId: uuid()
      .notNull()
      .references(() => propertyDocuments.id, { onDelete: 'cascade' }),
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    action: text().notNull(),
    /** Campo → { from, to }, para "updated"; nome do arquivo para as ações de arquivo. */
    changes: jsonb().$type<Record<string, unknown>>(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('document_events_document_idx').on(t.documentId, t.createdAt)],
);

/**
 * O histórico do imóvel: cada serviço feito, com provas.
 *
 * Depois de selado, o conteúdo não muda mais. O selo (`sealHash`) é o SHA-256 do conteúdo,
 * dos hashes dos anexos e do selo do registro anterior do mesmo imóvel (`prevHash`),
 * formando uma corrente: alterar qualquer registro antigo quebra todos os seguintes.
 * Por isso o nome do prestador é copiado (`providerName`): apagar o prestador não altera a prova.
 */
export const serviceRecords = pgTable(
  'service_records',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    taskId: uuid().references(() => maintenanceTasks.id, { onDelete: 'set null' }),
    /**
     * Conclusão de tarefa que originou o registro. "Desfazer" apaga os dois (se não selado);
     * já excluir a tarefa mantém o registro no histórico, só desfaz o vínculo.
     */
    completionId: uuid().references(() => taskCompletions.id, { onDelete: 'set null' }),
    /**
     * Veio do plano de manutenção (preventivo). Fica gravado no registro: excluir a tarefa
     * depois não transforma o gasto em corretivo.
     */
    planned: boolean().notNull().default(false),
    title: text().notNull(),
    description: text(),
    category: text().notNull(),
    performedOn: date({ mode: 'string' }).notNull(),
    providerId: uuid().references(() => providers.id, { onDelete: 'set null' }),
    providerName: text(),
    costCents: bigint({ mode: 'number' }),
    warrantyUntil: date({ mode: 'string' }),
    /**
     * Tipo de serviço e equipamento atendido: classificação, fora do selo (ver
     * CLASSIFICATION_FIELDS). Podem mudar depois do selo sem invalidá-lo.
     */
    kind: text(),
    equipmentId: uuid().references(() => equipment.id, { onDelete: 'set null' }),
    roomId: uuid().references(() => rooms.id, { onDelete: 'set null' }),
    /** Serviço gerado ao concluir uma reforma: os pagamentos dela já estão no financeiro. */
    renovationId: uuid().references((): AnyPgColumn => renovations.id, { onDelete: 'set null' }),
    /** Responsável técnico (ART/RRT). Entram no selo quando preenchidos. */
    technicalName: text(),
    technicalRegistry: text(),
    artNumber: text(),
    /** De onde veio: manual, import ou ai_confirmed (DataOrigin). Fora do selo. */
    origin: text().notNull().default('manual'),
    importBatchId: uuid().references((): AnyPgColumn => importBatches.id, { onDelete: 'set null' }),
    createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
    sealSeq: integer(),
    sealPrevHash: text(),
    sealHash: text(),
    sealedAt: timestamp({ withTimezone: true }),
    voidedAt: timestamp({ withTimezone: true }),
    voidReason: text(),
    voidedById: uuid().references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    index('service_records_property_idx').on(t.propertyId, t.performedOn),
    uniqueIndex('service_records_completion_unique').on(t.completionId),
    uniqueIndex('service_records_seal_seq_unique').on(t.propertyId, t.sealSeq),
    index('service_records_unsealed_idx').on(t.createdAt).where(sql`${t.sealedAt} is null`),
    index('service_records_warranty_idx').on(t.warrantyUntil),
    index('service_records_equipment_idx').on(t.equipmentId),
    index('service_records_room_idx').on(t.roomId),
    index('service_records_renovation_idx').on(t.renovationId),
  ],
);

export const attachments = pgTable(
  'attachments',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    recordId: uuid().references(() => serviceRecords.id, { onDelete: 'cascade' }),
    equipmentId: uuid().references(() => equipment.id, { onDelete: 'cascade' }),
    documentId: uuid().references(() => propertyDocuments.id, { onDelete: 'cascade' }),
    /** Fotos e orçamentos em papel de uma solicitação (material de trabalho, fora do selo). */
    issueId: uuid().references((): AnyPgColumn => issues.id, { onDelete: 'cascade' }),
    /** Fotos e papéis de uma reforma em andamento; ao concluir, antes e depois vão para o serviço. */
    renovationId: uuid().references((): AnyPgColumn => renovations.id, { onDelete: 'cascade' }),
    /** Etapa da foto de reforma: before | during | after. */
    stage: text(),
    /** Foto de um item de vistoria. */
    inspectionItemId: uuid().references((): AnyPgColumn => inspectionItems.id, { onDelete: 'cascade' }),
    /** Comprovante de uma despesa (boleto pago, nota, recibo). Fica com o dinheiro: some na venda. */
    expenseId: uuid().references((): AnyPgColumn => expenses.id, { onDelete: 'cascade' }),
    filename: text().notNull(),
    mimeType: text().notNull(),
    sizeBytes: integer().notNull(),
    sha256: text().notNull(),
    /** Caminho no armazenamento, gerado pelo servidor (nunca vem do usuário). */
    storageKey: text().notNull(),
    uploadedById: uuid().references(() => users.id, { onDelete: 'set null' }),
    /**
     * Comprovante juntado a um registro já selado. Fica fora da conta do selo, como um
     * envelope grampeado do lado de fora do lacre: visível e datado, sem mexer no que foi selado.
     */
    addedAfterSeal: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('attachments_record_idx').on(t.recordId),
    index('attachments_equipment_idx').on(t.equipmentId),
    index('attachments_document_idx').on(t.documentId),
    index('attachments_property_idx').on(t.propertyId),
    index('attachments_issue_idx').on(t.issueId),
    index('attachments_renovation_idx').on(t.renovationId),
    index('attachments_inspection_item_idx').on(t.inspectionItemId),
    index('attachments_expense_idx').on(t.expenseId),
    check(
      'attachments_single_owner',
      sql`num_nonnulls(${t.recordId}, ${t.equipmentId}, ${t.documentId}, ${t.issueId}, ${t.renovationId}, ${t.inspectionItemId}, ${t.expenseId}) = 1`,
    ),
  ],
);

/**
 * Solicitações de serviço (antes chamadas de pendências): um problema do imóvel acompanhado
 * da abertura até a conclusão, com orçamentos (`issueQuotes`) e linha do tempo (`issueEvents`).
 * `resolvedAt` marca o encerramento: concluída ou cancelada. Enquanto vazio, a solicitação
 * está ativa (é o que o Início e a Agenda mostram). Ao concluir, a pessoa pode registrar o
 * serviço no histórico (`recordId`); se esse registro for excluído ou anulado, a solicitação
 * continua concluída e só perde o vínculo.
 */
export const issues = pgTable(
  'issues',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    description: text(),
    category: text().notNull(),
    status: text().notNull().default('open'),
    priority: text().notNull().default('normal'),
    /** Quando o problema foi notado ou o pedido foi feito. */
    requestedOn: date({ mode: 'string' }).notNull(),
    providerId: uuid().references(() => providers.id, { onDelete: 'set null' }),
    equipmentId: uuid().references(() => equipment.id, { onDelete: 'set null' }),
    roomId: uuid().references(() => rooms.id, { onDelete: 'set null' }),
    /** Data marcada para o serviço (aparece na Agenda). */
    scheduledOn: date({ mode: 'string' }),
    /** request (pedido de serviço) | incident (ocorrência: aconteceu algo, com hora, causa e danos). */
    kind: text().notNull().default('request'),
    occurredAt: timestamp({ withTimezone: true }),
    incidentCause: text(),
    damages: text(),
    recordId: uuid().references(() => serviceRecords.id, { onDelete: 'set null' }),
    resolvedAt: timestamp({ withTimezone: true }),
    createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** Aberta por um morador, pelo painel do edifício na unidade dele: a gestão vê a unidade. */
    buildingUnitId: uuid().references((): AnyPgColumn => buildingUnits.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    index('issues_property_idx').on(t.propertyId, t.status),
    index('issues_scheduled_idx').on(t.scheduledOn).where(sql`${t.resolvedAt} is null`),
    index('issues_room_idx').on(t.roomId),
    uniqueIndex('issues_record_unique').on(t.recordId),
  ],
);

/**
 * Orçamentos de uma solicitação. Opcionais: uma solicitação simples vai até o fim sem nenhum.
 * Orçamento não é gasto: o gasto só existe no registro de serviço, que a pessoa confirma.
 */
export const issueQuotes = pgTable(
  'issue_quotes',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    issueId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    providerId: uuid().references(() => providers.id, { onDelete: 'set null' }),
    /**
     * Cópia do nome do prestador no momento do orçamento, como nos serviços: excluir ou renomear
     * o prestador não muda o que foi orçado.
     */
    providerName: text(),
    amountCents: bigint({ mode: 'number' }).notNull(),
    description: text(),
    /** Prazo estimado para executar, em dias. */
    estimatedDays: integer(),
    quotedOn: date({ mode: 'string' }).notNull(),
    /** pending | approved | rejected */
    status: text().notNull().default('pending'),
    decidedAt: timestamp({ withTimezone: true }),
    createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('issue_quotes_issue_idx').on(t.issueId),
    // No máximo um aprovado por solicitação.
    uniqueIndex('issue_quotes_one_approved').on(t.issueId).where(sql`${t.status} = 'approved'`),
  ],
);

/** Linha do tempo da solicitação: mudanças, orçamentos, arquivos e observações. */
export const issueEvents = pgTable(
  'issue_events',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    issueId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    action: text().notNull(),
    data: jsonb().$type<Record<string, unknown>>(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('issue_events_issue_idx').on(t.issueId, t.createdAt)],
);

export const notificationKind = pgEnum('notification_kind', [
  'due_soon',
  'overdue',
  'warranty_expiring',
  'document_expiring',
  'document_expired',
  'issue_awaiting_approval',
  'issue_scheduled',
  'issue_update',
  'bill_due_soon',
  'bill_overdue',
  'policy_expiring',
  'rent_overdue',
  'building_document_shared',
  'building_meeting_shared',
  'building_request_update',
]);

// ---------------------------------------------------------------------------
// Financeiro: contas e despesas, recorrências e orçamento
// ---------------------------------------------------------------------------

/**
 * Contas recorrentes (condomínio, IPTU parcelado, seguro). Geram contas a pagar com até 45 dias
 * de antecedência; `materializedUntil` marca até onde já geraram, para que uma conta excluída
 * pela pessoa não volte. As datas seguintes só aparecem na previsão.
 */
export const recurringExpenses = pgTable(
  'recurring_expenses',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    category: text().notNull(),
    amountCents: integer().notNull(),
    intervalMonths: integer().notNull(),
    firstDueOn: date({ mode: 'string' }).notNull(),
    endsOn: date({ mode: 'string' }),
    remindDays: integer().notNull().default(3),
    notes: text(),
    materializedUntil: date({ mode: 'string' }),
    createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [index('recurring_expenses_property_idx').on(t.propertyId)],
);

/**
 * Despesas e contas que não são serviços (esses ficam no histórico, com o valor pago). Sem
 * `paidOn`, é uma conta a pagar; com, é um gasto. Valores em centavos.
 */
export const expenses = pgTable(
  'expenses',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    recurringId: uuid().references(() => recurringExpenses.id, { onDelete: 'set null' }),
    /** Parcela do prêmio de uma apólice, gerada ao cadastrá-la. */
    policyId: uuid().references((): AnyPgColumn => insurancePolicies.id, { onDelete: 'set null' }),
    /** Pagamento de uma reforma (categoria renovation). */
    renovationId: uuid().references((): AnyPgColumn => renovations.id, { onDelete: 'set null' }),
    title: text().notNull(),
    category: text().notNull(),
    amountCents: integer().notNull(),
    dueOn: date({ mode: 'string' }).notNull(),
    paidOn: date({ mode: 'string' }),
    notes: text(),
    /** De onde veio: manual, import ou ai_confirmed (DataOrigin). */
    origin: text().notNull().default('manual'),
    importBatchId: uuid().references((): AnyPgColumn => importBatches.id, { onDelete: 'set null' }),
    createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    index('expenses_property_due_idx').on(t.propertyId, t.dueOn),
    index('expenses_unpaid_idx').on(t.dueOn).where(sql`${t.paidOn} is null`),
    uniqueIndex('expenses_recurring_due_unique').on(t.recurringId, t.dueOn),
  ],
);

// ---------------------------------------------------------------------------
// Seguros: apólices, sinistros e recebimentos
// ---------------------------------------------------------------------------

/**
 * Apólices de seguro do imóvel (residencial, incêndio do financiamento...). O PDF da apólice
 * fica em Documentos (`documentId`); o aviso de vencimento sai da apólice, e o documento ligado
 * a ela não avisa de novo.
 */
export const insurancePolicies = pgTable(
  'insurance_policies',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    kind: text().notNull().default('home'),
    insurer: text().notNull(),
    policyNumber: text(),
    startsOn: date({ mode: 'string' }).notNull(),
    endsOn: date({ mode: 'string' }).notNull(),
    premiumCents: integer(),
    /** Franquia padrão; cada cobertura pode ter a sua nas observações. */
    deductibleCents: integer(),
    /** [{ name, limitCents }] */
    coverages: jsonb().$type<{ name: string; limitCents: number | null }[]>().notNull().default([]),
    /** Telefone da assistência 24 horas: o que se procura na hora do aperto. */
    assistancePhone: text(),
    broker: text(),
    documentId: uuid().references(() => propertyDocuments.id, { onDelete: 'set null' }),
    notes: text(),
    createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    index('insurance_policies_property_idx').on(t.propertyId),
    index('insurance_policies_ends_idx').on(t.endsOn),
    index('insurance_policies_document_idx').on(t.documentId),
  ],
);

/**
 * Sinistros: o pedido de indenização à seguradora por uma ocorrência. Uma ocorrência tem no
 * máximo um sinistro. Quando a indenização é paga, ela entra no financeiro como recebimento.
 */
export const insuranceClaims = pgTable(
  'insurance_claims',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    policyId: uuid()
      .notNull()
      .references(() => insurancePolicies.id, { onDelete: 'cascade' }),
    issueId: uuid().references((): AnyPgColumn => issues.id, { onDelete: 'set null' }),
    claimNumber: text(),
    status: text().notNull().default('opened'),
    openedOn: date({ mode: 'string' }).notNull(),
    claimedCents: integer(),
    approvedCents: integer(),
    paidCents: integer(),
    paidOn: date({ mode: 'string' }),
    notes: text(),
    createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    index('insurance_claims_property_idx').on(t.propertyId),
    index('insurance_claims_policy_idx').on(t.policyId),
    uniqueIndex('insurance_claims_issue_unique').on(t.issueId),
  ],
);

/** Linha do tempo do sinistro: mudanças de situação, valores e observações. Só se acrescenta. */
export const claimEvents = pgTable(
  'claim_events',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    claimId: uuid()
      .notNull()
      .references(() => insuranceClaims.id, { onDelete: 'cascade' }),
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    action: text().notNull(),
    data: jsonb().$type<Record<string, unknown>>(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('claim_events_claim_idx').on(t.claimId, t.createdAt)],
);

/**
 * Dinheiro que entrou por causa do imóvel: por ora, indenizações de seguro (geradas pelo
 * sinistro, nunca digitadas à parte). Fica separado das despesas: o financeiro mostra o gasto,
 * o recebido e o líquido, sem misturar os dois.
 */
export const incomes = pgTable(
  'incomes',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    category: text().notNull(),
    amountCents: integer().notNull(),
    receivedOn: date({ mode: 'string' }).notNull(),
    claimId: uuid().references(() => insuranceClaims.id, { onDelete: 'cascade' }),
    /** Aluguel recebido: o contrato e o mês de referência (AAAA-MM). */
    leaseId: uuid().references((): AnyPgColumn => leases.id, { onDelete: 'cascade' }),
    refMonth: text(),
    createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    index('incomes_property_received_idx').on(t.propertyId, t.receivedOn),
    uniqueIndex('incomes_claim_unique').on(t.claimId),
    uniqueIndex('incomes_lease_month_unique').on(t.leaseId, t.refMonth).where(sql`${t.leaseId} is not null`),
  ],
);

// ---------------------------------------------------------------------------
// Reformas
// ---------------------------------------------------------------------------

/**
 * Uma reforma ou melhoria: escopo, prazos, orçamento, responsável técnico (ART/RRT) e a
 * aprovação do condomínio. Os pagamentos são despesas (`expenses.renovation_id`); concluir
 * gera um serviço no Histórico (`record_id`), selado com as fotos de antes e depois.
 */
export const renovations = pgTable(
  'renovations',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    scope: text(),
    category: text().notNull().default('finishes'),
    status: text().notNull().default('planning'),
    plannedStartOn: date({ mode: 'string' }),
    plannedEndOn: date({ mode: 'string' }),
    startedOn: date({ mode: 'string' }),
    finishedOn: date({ mode: 'string' }),
    budgetCents: bigint({ mode: 'number' }),
    providerId: uuid().references(() => providers.id, { onDelete: 'set null' }),
    technicalName: text(),
    technicalRegistry: text(),
    artNumber: text(),
    artDocumentId: uuid().references(() => propertyDocuments.id, { onDelete: 'set null' }),
    condoApproval: text().notNull().default('not_needed'),
    condoDocumentId: uuid().references(() => propertyDocuments.id, { onDelete: 'set null' }),
    condoDecidedOn: date({ mode: 'string' }),
    recordId: uuid().references((): AnyPgColumn => serviceRecords.id, { onDelete: 'set null' }),
    notes: text(),
    createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [index('renovations_property_idx').on(t.propertyId), uniqueIndex('renovations_record_unique').on(t.recordId)],
);

/** Ambientes que a reforma atinge. */
export const renovationRooms = pgTable(
  'renovation_rooms',
  {
    renovationId: uuid()
      .notNull()
      .references(() => renovations.id, { onDelete: 'cascade' }),
    roomId: uuid()
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.renovationId, t.roomId] }), index('renovation_rooms_room_idx').on(t.roomId)],
);

/** Orçamento do ano por categoria. */
export const budgets = pgTable(
  'budgets',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    year: integer().notNull(),
    category: text().notNull(),
    amountCents: integer().notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex('budgets_property_year_category_unique').on(t.propertyId, t.year, t.category)],
);

/**
 * Avisos gerados pelo job diário. A chave única (usuário, assunto, tipo, data)
 * garante que ninguém recebe o mesmo aviso duas vezes, mesmo se o job rodar de novo.
 * O assunto é uma tarefa, um equipamento, um registro de serviço (garantia) ou um documento.
 */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Imóvel do aviso: é por ele que a central filtra o acesso de cada pessoa. */
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    /**
     * O acontecimento avisado. Com `kind` e `dueDate`, forma a chave que impede avisos
     * repetidos: a tarefa, o documento, a solicitação ou, numa atualização, o evento dela.
     */
    subjectId: uuid().notNull(),
    taskId: uuid().references(() => maintenanceTasks.id, { onDelete: 'cascade' }),
    equipmentId: uuid().references(() => equipment.id, { onDelete: 'cascade' }),
    recordId: uuid().references(() => serviceRecords.id, { onDelete: 'cascade' }),
    documentId: uuid().references(() => propertyDocuments.id, { onDelete: 'cascade' }),
    issueId: uuid().references((): AnyPgColumn => issues.id, { onDelete: 'cascade' }),
    expenseId: uuid().references((): AnyPgColumn => expenses.id, { onDelete: 'cascade' }),
    policyId: uuid().references((): AnyPgColumn => insurancePolicies.id, { onDelete: 'cascade' }),
    leaseId: uuid().references((): AnyPgColumn => leases.id, { onDelete: 'cascade' }),
    /** Garantia da construção que está acabando. */
    warrantyId: uuid().references((): AnyPgColumn => constructionWarranties.id, { onDelete: 'cascade' }),
    /** Assembleia liberada aos moradores do edifício. */
    meetingId: uuid().references((): AnyPgColumn => buildingMeetings.id, { onDelete: 'cascade' }),
    kind: notificationKind().notNull(),
    /** Data a que o aviso se refere (vencimento, visita marcada, dia do acontecimento). */
    dueDate: date({ mode: 'string' }).notNull(),
    /** Detalhes que não cabem nas colunas (quem fez, o que mudou, a prioridade...). */
    data: jsonb().$type<Record<string, unknown>>(),
    readAt: timestamp({ withTimezone: true }),
    emailedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('notifications_dedupe_unique').on(t.userId, t.subjectId, t.kind, t.dueDate),
    index('notifications_user_idx').on(t.userId, t.createdAt),
    index('notifications_unread_idx').on(t.userId).where(sql`${t.readAt} is null`),
    index('notifications_property_idx').on(t.propertyId),
    index('notifications_issue_idx').on(t.issueId),
    index('notifications_expense_idx').on(t.expenseId),
    index('notifications_policy_idx').on(t.policyId),
  ],
);

// ---------------------------------------------------------------------------
// Locação e vistoria
// ---------------------------------------------------------------------------

/**
 * Contrato de locação. O aluguel recebido é uma entrada (incomes, com o mês); os meses em aberto
 * são calculados a partir do primeiro vencimento e dos degraus de valor (`rentSteps`).
 */
export const leases = pgTable(
  'leases',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    status: text().notNull().default('active'),
    tenantName: text().notNull(),
    tenantEmail: text(),
    tenantPhone: text(),
    /** A conta do inquilino no Zelo, depois que ele aceita o convite. */
    tenantUserId: uuid().references(() => users.id, { onDelete: 'set null' }),
    startsOn: date({ mode: 'string' }).notNull(),
    endsOn: date({ mode: 'string' }),
    firstDueOn: date({ mode: 'string' }).notNull(),
    rentSteps: jsonb().$type<RentStep[]>().notNull(),
    adjustmentIndex: text().notNull().default('igpm'),
    adjustmentNotes: text(),
    guaranteeKind: text().notNull().default('none'),
    guaranteeCents: bigint({ mode: 'number' }),
    guaranteeNotes: text(),
    contractDocumentId: uuid().references(() => propertyDocuments.id, { onDelete: 'set null' }),
    notes: text(),
    endedOn: date({ mode: 'string' }),
    endReason: text(),
    createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    index('leases_property_idx').on(t.propertyId),
    // Um contrato em vigor por imóvel.
    uniqueIndex('leases_one_active').on(t.propertyId).where(sql`${t.status} = 'active'`),
  ],
);

export const inspections = pgTable(
  'inspections',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    leaseId: uuid().references(() => leases.id, { onDelete: 'set null' }),
    kind: text().notNull(),
    status: text().notNull().default('draft'),
    performedOn: date({ mode: 'string' }).notNull(),
    inspectorName: text(),
    /** Inspeção técnica: registro no conselho e ART do laudo. */
    technicalRegistry: text(),
    artNumber: text(),
    notes: text(),
    /** SHA-256 do conteúdo e das fotos, gravado ao finalizar. */
    fingerprint: text(),
    finalizedAt: timestamp({ withTimezone: true }),
    finalizedById: uuid().references(() => users.id, { onDelete: 'set null' }),
    tenantAckAt: timestamp({ withTimezone: true }),
    tenantAckById: uuid().references(() => users.id, { onDelete: 'set null' }),
    tenantAckNote: text(),
    createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [index('inspections_property_idx').on(t.propertyId, t.performedOn), index('inspections_lease_idx').on(t.leaseId)],
);

export const inspectionItems = pgTable(
  'inspection_items',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    inspectionId: uuid()
      .notNull()
      .references(() => inspections.id, { onDelete: 'cascade' }),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    roomId: uuid().references(() => rooms.id, { onDelete: 'set null' }),
    /** O nome do ambiente na época (o ambiente pode ser renomeado ou excluído depois). */
    roomName: text().notNull(),
    label: text().notNull(),
    condition: text(),
    notes: text(),
    /** Inspeção técnica: risco do problema (crítico, médio, mínimo). */
    risk: text(),
    /** Solicitação aberta a partir do problema. */
    issueId: uuid().references((): AnyPgColumn => issues.id, { onDelete: 'set null' }),
    position: integer().notNull().default(0),
    ...timestamps,
  },
  (t) => [index('inspection_items_inspection_idx').on(t.inspectionId, t.position)],
);

export type User = typeof users.$inferSelect;
export type Property = typeof properties.$inferSelect;
export type MaintenanceTaskRow = typeof maintenanceTasks.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type ProviderRow = typeof providers.$inferSelect;
export type RoomRow = typeof rooms.$inferSelect;
export type ExpenseRow = typeof expenses.$inferSelect;
export type RecurringExpenseRow = typeof recurringExpenses.$inferSelect;
export type PolicyRow = typeof insurancePolicies.$inferSelect;
export type RenovationRow = typeof renovations.$inferSelect;
export type LeaseRow = typeof leases.$inferSelect;
export type InspectionRow = typeof inspections.$inferSelect;
export type InspectionItemRow = typeof inspectionItems.$inferSelect;
export type ClaimRow = typeof insuranceClaims.$inferSelect;
export type EquipmentRow = typeof equipment.$inferSelect;
export type ServiceRecordRow = typeof serviceRecords.$inferSelect;
export type AttachmentRow = typeof attachments.$inferSelect;
export type PropertyDocumentRow = typeof propertyDocuments.$inferSelect;

// ---------------------------------------------------------------------------
// Compartilhamento, transferência e dossiês
// ---------------------------------------------------------------------------

export const inviteKind = pgEnum('invite_kind', ['member', 'transfer']);

/**
 * Convites por e-mail. `member` dá acesso de editor ou leitor; `transfer` passa a propriedade
 * do imóvel (com todo o histórico) para outra conta, como uma passagem de escritura.
 * Só o hash do token fica no banco; o link vale por 7 dias e uma única vez.
 */
export const propertyInvites = pgTable(
  'property_invites',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    kind: inviteKind().notNull(),
    /** Null depois que a conta de quem recebeu foi excluída (o convite fica, sem o e-mail). */
    email: text(),
    role: memberRole().notNull(),
    /** Transferência: o vendedor continua com acesso de leitura. */
    keepAccess: boolean().notNull().default(false),
    tokenHash: text().notNull(),
    invitedById: uuid().references(() => users.id, { onDelete: 'set null' }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    acceptedAt: timestamp({ withTimezone: true }),
    acceptedById: uuid().references(() => users.id, { onDelete: 'set null' }),
    revokedAt: timestamp({ withTimezone: true }),
    /** Recusado por quem recebeu o link. */
    declinedAt: timestamp({ withTimezone: true }),
    /** Transferência: dossiê anexado à entrega (continua do imóvel, como qualquer dossiê). */
    dossierId: uuid().references((): AnyPgColumn => dossiers.id, { onDelete: 'set null' }),
    /** Transferência aceita: o que foi entregue e quem participou, gravado no aceite e nunca mais alterado. */
    handover: jsonb().$type<TransferHandover>(),
    /** Convite de inquilino: o contrato a que ele fica ligado. */
    leaseId: uuid().references((): AnyPgColumn => leases.id, { onDelete: 'set null' }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('property_invites_token_hash_unique').on(t.tokenHash),
    index('property_invites_property_idx').on(t.propertyId, t.createdAt),
    // No máximo uma transferência pendente por imóvel.
    uniqueIndex('property_invites_one_transfer')
      .on(t.propertyId)
      .where(
        sql`${t.kind} = 'transfer' and ${t.acceptedAt} is null and ${t.revokedAt} is null and ${t.declinedAt} is null`,
      ),
  ],
);

/**
 * Dossiês emitidos. O PDF fica guardado como foi gerado; o código impresso nele leva à página
 * pública de verificação, que confere se o histórico ainda bate com o selo da emissão (`headHash`).
 */
export const dossiers = pgTable(
  'dossiers',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    code: text().notNull(),
    /** Selo do último registro incluído; null se ainda não havia registros selados. */
    headHash: text(),
    recordsCount: integer().notNull(),
    includeCosts: boolean().notNull(),
    includePhotos: boolean().notNull(),
    includeIdentity: boolean().notNull().default(false),
    storageKey: text().notNull(),
    sizeBytes: integer().notNull(),
    /**
     * Fotografia do conteúdo na emissão (documentos, equipamentos, fotos e passagens de dono,
     * com o SHA-256 de cada arquivo) e a impressão digital dela. Null nos dossiês anteriores.
     */
    manifest: jsonb().$type<DossierManifest>(),
    manifestHash: text(),
    /** Até quando o código e o link funcionam: no máximo 5 anos depois da emissão. */
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    /** Quem tem o link pode abrir os arquivos fotografados na emissão. */
    allowFiles: boolean().notNull().default(false),
    /** Aberturas da página pública por quem não tem acesso ao imóvel. */
    viewCount: integer().notNull().default(0),
    lastViewedAt: timestamp({ withTimezone: true }),
    fileDownloads: integer().notNull().default(0),
    createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp({ withTimezone: true }),
  },
  (t) => [uniqueIndex('dossiers_code_unique').on(t.code), index('dossiers_property_idx').on(t.propertyId, t.createdAt)],
);

/**
 * Registro mínimo de autenticidade de cada dossiê, criado na emissão. É o que a página pública
 * consulta primeiro: confirma que o código foi emitido pelo Zelo, quando, com quais impressões
 * digitais (selo do último serviço, fotografia do conteúdo e o PDF), e em que estado está.
 * Não guarda imóvel, nomes, endereço nem caminho de arquivo, para continuar existindo (por até
 * 5 anos depois da emissão) mesmo quando o imóvel e o PDF já foram apagados.
 */
export const dossierReceipts = pgTable('dossier_receipts', {
  code: text().primaryKey(),
  dossierId: uuid()
    .unique()
    .references(() => dossiers.id, { onDelete: 'set null' }),
  issuedAt: timestamp({ withTimezone: true }).notNull(),
  headHash: text(),
  manifestHash: text(),
  recordsCount: integer().notNull(),
  /** SHA-256 do PDF. `emission`: calculado na emissão; `backfill`: depois, a partir do arquivo guardado. */
  pdfSha256: text(),
  pdfSha256Source: text({ enum: ['emission', 'backfill'] }),
  pdfSha256RecordedAt: timestamp({ withTimezone: true }),
  /** Quando o dossiê deixou de existir (imóvel excluído definitivamente). */
  closedAt: timestamp({ withTimezone: true }),
  /** Estado congelado no fechamento: a revogação e o prazo que valiam. */
  finalRevokedAt: timestamp({ withTimezone: true }),
  finalExpiresAt: timestamp({ withTimezone: true }),
  /** Depois desta data o registro pode ser apagado (5 anos após a emissão). */
  retainUntil: timestamp({ withTimezone: true }).notNull(),
}, (t) => [
  check('dossier_receipts_pdf_source', sql`${t.pdfSha256Source} in ('emission', 'backfill')`),
  check('dossier_receipts_pdf_complete', sql`(${t.pdfSha256} is null) = (${t.pdfSha256Source} is null)`),
]);

export type DossierReceiptRow = typeof dossierReceipts.$inferSelect;
export type PropertyInviteRow = typeof propertyInvites.$inferSelect;
export type DossierRow = typeof dossiers.$inferSelect;
export type IssueRow = typeof issues.$inferSelect;
export type IssueQuoteRow = typeof issueQuotes.$inferSelect;

// ---------------------------------------------------------------------------
// Backup independente
// ---------------------------------------------------------------------------

/**
 * Arquivos (anexos e PDFs de dossiê) já copiados para o bucket de backup.
 * Sem chave estrangeira de propósito: quando o arquivo some do Zelo, a linha fica até o
 * job de backup tirar a cópia do bucket de backup também (exclusão de dados, LGPD).
 */
/**
 * Fila de exclusão de arquivos. A ordem é gravada na mesma transação que remove os dados do
 * banco, e o arquivo só é apagado depois do commit: ou as duas coisas acontecem, ou nenhuma.
 * Se o armazenamento falhar, o job tenta de novo, com espera crescente. Apagar o que já não
 * existe não é erro, então repetir é seguro.
 */
export const storageDeletions = pgTable(
  'storage_deletions',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    /** Chave de um arquivo, ou prefixo de um imóvel inteiro (`isPrefix`). Sempre gerada pelo servidor. */
    key: text().notNull(),
    isPrefix: boolean().notNull().default(false),
    reason: text().notNull(),
    attempts: integer().notNull().default(0),
    nextAttemptAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    lastError: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('storage_deletions_key_unique').on(t.key), index('storage_deletions_due_idx').on(t.nextAttemptAt)],
);

export const backupCopies = pgTable('backup_copies', {
  storageKey: text().primaryKey(),
  sizeBytes: bigint({ mode: 'number' }).notNull(),
  copiedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
export type ProfessionalProfileRow = typeof professionalProfiles.$inferSelect;

// ---------------------------------------------------------------------------
// Importação e IA
// ---------------------------------------------------------------------------

/**
 * Lote de importação: a planilha, a nota fiscal ou o documento lido pela IA, à espera da
 * revisão de quem enviou. É um rascunho pessoal (some com a conta) e sai na venda do imóvel.
 * Os itens criados guardam `importBatchId` e `origin`; o lote serve para revisar e desfazer.
 */
export const importBatches = pgTable(
  'import_batches',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    createdById: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** csv, nfe ou ai (ImportSource). */
    source: text().notNull(),
    /** processing, review, done, failed ou undone (ImportStatus). */
    status: text().notNull().default('review'),
    filename: text().notNull(),
    fileSha256: text(),
    defaultTarget: text().notNull(),
    csvHeaders: jsonb().$type<string[]>(),
    csvMapping: jsonb().$type<CsvMapping>(),
    /** Nota fiscal: número, emitente, chave de acesso (44 dígitos), total e emissão. */
    invoiceNumber: text(),
    invoiceIssuer: text(),
    invoiceKey: text(),
    invoiceTotalCents: bigint({ mode: 'number' }),
    invoiceIssuedOn: date({ mode: 'string' }),
    /** Leitura por IA: o documento lido e quem leu. */
    documentId: uuid().references(() => propertyDocuments.id, { onDelete: 'set null' }),
    aiProvider: text(),
    aiModel: text(),
    error: text(),
    finishedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index('import_batches_property_idx').on(t.propertyId, t.createdAt),
    index('import_batches_invoice_key_idx').on(t.propertyId, t.invoiceKey),
  ],
);

export const importRows = pgTable(
  'import_rows',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    batchId: uuid()
      .notNull()
      .references(() => importBatches.id, { onDelete: 'cascade' }),
    position: integer().notNull(),
    /** expense, record ou equipment (ImportTarget). */
    target: text().notNull(),
    include: boolean().notNull().default(true),
    data: jsonb().$type<ImportRowData>().notNull(),
    source: jsonb().$type<ImportRowSource>().notNull(),
    confidence: jsonb().$type<Partial<Record<keyof ImportRowData, number>>>().notNull().default({}),
    /** Avisos calculados na leitura (duplicado, categoria adivinhada); os de validação são recalculados. */
    notices: jsonb().$type<ImportIssue[]>().notNull().default([]),
    /** pending, created, failed ou undone. */
    status: text().notNull().default('pending'),
    createdId: uuid(),
    error: text(),
    /** A pessoa mexeu nesta linha: trocar o mapeamento das colunas não a sobrescreve. */
    edited: boolean().notNull().default(false),
  },
  (t) => [uniqueIndex('import_rows_batch_position_unique').on(t.batchId, t.position)],
);

/**
 * Uso da IA, uma linha por chamada ao provedor: tokens, custo estimado (em milionésimos de
 * dólar) e resultado. Serve para a cota por pessoa, o teto mensal e a conta do fornecedor.
 */
export const aiUsage = pgTable(
  'ai_usage',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    propertyId: uuid().references(() => properties.id, { onDelete: 'set null' }),
    batchId: uuid().references(() => importBatches.id, { onDelete: 'set null' }),
    provider: text().notNull(),
    model: text().notNull(),
    task: text().notNull(),
    inputTokens: integer().notNull().default(0),
    outputTokens: integer().notNull().default(0),
    costMicrosUsd: bigint({ mode: 'number' }).notNull().default(0),
    durationMs: integer().notNull().default(0),
    /** ok, error ou invalid (a resposta não passou na validação). */
    outcome: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('ai_usage_user_month_idx').on(t.userId, t.createdAt), index('ai_usage_created_idx').on(t.createdAt)],
);

export type ImportBatchRow = typeof importBatches.$inferSelect;
export type ImportRowRow = typeof importRows.$inferSelect;

// ---------------------------------------------------------------------------
// Garantias da construção, por sistema (ver shared/warranties.ts)
// ---------------------------------------------------------------------------

/**
 * Prazo e fonte vêm do termo de garantia ou do manual do imóvel, informados por quem cadastra:
 * o Zelo não presume prazos normativos. Fica com o imóvel na venda, como os documentos.
 */
export const constructionWarranties = pgTable(
  'construction_warranties',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    system: text().notNull(),
    title: text().notNull(),
    startsOn: date({ mode: 'string' }).notNull(),
    months: integer().notNull(),
    /** startsOn + months, guardado para consultar o que vence. */
    endsOn: date({ mode: 'string' }).notNull(),
    source: text(),
    documentId: uuid().references(() => propertyDocuments.id, { onDelete: 'set null' }),
    conditions: text(),
    createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    index('construction_warranties_property_idx').on(t.propertyId),
    index('construction_warranties_ends_idx').on(t.endsOn),
    check('construction_warranties_months_check', sql`${t.months} between 1 and 600`),
  ],
);

/** Manutenções do plano que o termo exige para manter a garantia. */
export const constructionWarrantyTasks = pgTable(
  'construction_warranty_tasks',
  {
    warrantyId: uuid()
      .notNull()
      .references(() => constructionWarranties.id, { onDelete: 'cascade' }),
    taskId: uuid()
      .notNull()
      .references(() => maintenanceTasks.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.warrantyId, t.taskId] }), index('construction_warranty_tasks_task_idx').on(t.taskId)],
);

/**
 * Unidades de um edifício (docs/EDIFICIOS.md). A gestão vê só rótulo, bloco, andar e se está
 * ligada; nada do imóvel ligado. O vínculo é da unidade, não da pessoa: na venda, quem compra
 * passa a ver o painel do edifício e quem vendeu deixa de ver.
 */
export const buildingUnits = pgTable(
  'building_units',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    buildingId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    label: text().notNull(),
    block: text(),
    floor: text(),
    /** O imóvel da unidade no Zelo, quando o dono ligou. Apagado de vez, o vínculo se desfaz. */
    unitPropertyId: uuid().references(() => properties.id, { onDelete: 'set null' }),
    linkedAt: timestamp({ withTimezone: true }),
    linkedById: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** SHA-256 do código de ligação de uso único; o código em si nunca é guardado. */
    linkCodeHash: text(),
    linkCodeCreatedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index('building_units_building_idx').on(t.buildingId),
    uniqueIndex('building_units_name_uq').on(t.buildingId, sql`coalesce(lower(${t.block}), '')`, sql`lower(${t.label})`),
    // Um imóvel fica ligado a um único edifício.
    uniqueIndex('building_units_unit_property_uq').on(t.unitPropertyId).where(sql`${t.unitPropertyId} is not null`),
    uniqueIndex('building_units_code_uq').on(t.linkCodeHash).where(sql`${t.linkCodeHash} is not null`),
  ],
);

/**
 * Assembleias do edifício: data, tipo, pauta e deliberações, ligadas à ata (um documento).
 * É o registro do que foi decidido; convocação, quórum e votação ficam fora do Zelo.
 */
export const buildingMeetings = pgTable(
  'building_meetings',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    kind: text().notNull().default('ordinary'),
    heldOn: date({ mode: 'string' }).notNull(),
    title: text().notNull(),
    agenda: text(),
    decisions: jsonb().$type<string[]>().notNull().default([]),
    /** A ata. Excluída, a assembleia continua, sem o documento. */
    documentId: uuid().references(() => propertyDocuments.id, { onDelete: 'set null' }),
    residentsVisible: boolean().notNull().default(false),
    createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [index('building_meetings_property_idx').on(t.propertyId, t.heldOn)],
);
export type BuildingMeetingRow = typeof buildingMeetings.$inferSelect;

/**
 * Retrato semanal da saúde do edifício, tirado pelo job diário (o primeiro da semana fica) e
 * nunca editado. Guarda as situações com a versão das regras e só contagens, sem títulos.
 */
export const buildingHealthSnapshots = pgTable(
  'building_health_snapshots',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    periodStart: date({ mode: 'string' }).notNull(),
    takenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    rulesVersion: integer().notNull(),
    levels: jsonb().$type<Record<string, string>>().notNull(),
    metrics: jsonb().$type<Record<string, number | null>>().notNull(),
  },
  (t) => [uniqueIndex('building_health_snapshots_week_uq').on(t.propertyId, t.periodStart)],
);

// ---------------------------------------------------------------------------
// Administradoras (docs/ADMINISTRADORAS.md): uma empresa com equipe própria que recebe, do
// síndico, acesso a edifícios. O acesso vira linhas em property_members marcadas com a
// administradora; as unidades nunca entram.
// ---------------------------------------------------------------------------

export const organizationRole = pgEnum('organization_role', ['admin', 'manager', 'assistant']);

export const organizations = pgTable('organizations', {
  id: uuid().primaryKey().default(sql`gen_random_uuid()`),
  name: text().notNull(),
  /** CNPJ, só para identificação (não é conferido em cadastro externo). */
  taxId: text(),
  /** O código que a administradora passa ao síndico para receber acesso. */
  connectCode: text().notNull().unique(),
  createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
export type OrganizationRow = typeof organizations.$inferSelect;

export const organizationMembers = pgTable(
  'organization_members',
  {
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: organizationRole().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.userId] }), index('organization_members_user_idx').on(t.userId)],
);

export const organizationInvites = pgTable(
  'organization_invites',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    email: text().notNull(),
    role: organizationRole().notNull(),
    tokenHash: text().notNull().unique(),
    invitedById: uuid().references(() => users.id, { onDelete: 'set null' }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    acceptedAt: timestamp({ withTimezone: true }),
    acceptedById: uuid().references(() => users.id, { onDelete: 'set null' }),
    revokedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('organization_invites_org_idx').on(t.organizationId)],
);

/**
 * O vínculo de um edifício com uma administradora, do início ao fim. Fica com o edifício: trocar
 * de administradora encerra uma linha e abre outra, e o histórico guarda o nome de cada uma.
 */
export const buildingManagements = pgTable(
  'building_managements',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    buildingId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    organizationId: uuid().references(() => organizations.id, { onDelete: 'set null' }),
    /** O nome na data do vínculo: o histórico continua legível se a administradora sumir. */
    organizationName: text().notNull(),
    /** O teto do acesso da equipe: editor (gestão) ou viewer (consulta). */
    access: memberRole().notNull(),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    grantedById: uuid().references(() => users.id, { onDelete: 'set null' }),
    endedAt: timestamp({ withTimezone: true }),
    endedById: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** revoked (o síndico encerrou), replaced (veio outra), left (a administradora saiu). */
    endReason: text(),
    /** O vínculo nasceu de um pré-cadastro aceito pelo síndico. */
    draftId: uuid().references((): AnyPgColumn => buildingDrafts.id, { onDelete: 'set null' }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('building_managements_one_active').on(t.buildingId).where(sql`${t.endedAt} is null`),
    index('building_managements_org_idx').on(t.organizationId),
  ],
);
export type BuildingManagementRow = typeof buildingManagements.$inferSelect;

/** Quem da equipe (além dos administradores, que veem todos) cuida de cada edifício. */
export const managementAssignments = pgTable(
  'management_assignments',
  {
    managementId: uuid()
      .notNull()
      .references(() => buildingManagements.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.managementId, t.userId] })],
);

/**
 * Pré-cadastro de edifício pela administradora (docs/ADMINISTRADORAS.md §8). Não é um imóvel:
 * guarda só o que a administradora informou e o convite ao síndico. O edifício só nasce quando
 * o síndico aceita, com ele como dono; até lá a administradora não tem acesso a nada do condomínio.
 */
export const buildingDrafts = pgTable(
  'building_drafts',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    organizationId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    /** Dados básicos informados pela administradora (não confirmados). */
    data: jsonb().$type<BuildingDraftData>().notNull(),
    /** Para achar duplicidade na própria carteira: nome e endereço normalizados. */
    dedupeKey: text().notNull(),
    /** Contato do síndico: some quando o convite termina sem aceite. */
    managerName: text(),
    managerEmail: text(),
    /** Nível que a administradora pede; o síndico decide no aceite. */
    proposedAccess: memberRole().notNull().default('editor'),
    message: text(),
    tokenHash: text().unique(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    sentCount: integer().notNull().default(1),
    /** pending | accepted | declined | canceled (expirado = pending com prazo vencido). */
    status: text().notNull().default('pending'),
    declineReason: text(),
    endedAt: timestamp({ withTimezone: true }),
    acceptedById: uuid().references(() => users.id, { onDelete: 'set null' }),
    canceledById: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** O edifício que o aceite criou ou ligou. */
    buildingId: uuid().references(() => properties.id, { onDelete: 'set null' }),
    /** Se o síndico usou um edifício que já existia no Zelo (o histórico dele foi preservado). */
    linkedExisting: boolean().notNull().default(false),
    createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    index('building_drafts_org_idx').on(t.organizationId, t.status),
    uniqueIndex('building_drafts_pending_dedupe').on(t.organizationId, t.dedupeKey).where(sql`${t.status} = 'pending'`),
  ],
);
export type BuildingDraftRow = typeof buildingDrafts.$inferSelect;

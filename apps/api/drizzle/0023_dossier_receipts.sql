CREATE TABLE "dossier_receipts" (
	"code" text PRIMARY KEY NOT NULL,
	"dossier_id" uuid,
	"issued_at" timestamp with time zone NOT NULL,
	"head_hash" text,
	"manifest_hash" text,
	"records_count" integer NOT NULL,
	"pdf_sha256" text,
	"pdf_sha256_source" text,
	"pdf_sha256_recorded_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"final_revoked_at" timestamp with time zone,
	"final_expires_at" timestamp with time zone,
	"retain_until" timestamp with time zone NOT NULL,
	CONSTRAINT "dossier_receipts_dossierId_unique" UNIQUE("dossier_id"),
	CONSTRAINT "dossier_receipts_pdf_source" CHECK ("dossier_receipts"."pdf_sha256_source" in ('emission', 'backfill')),
	CONSTRAINT "dossier_receipts_pdf_complete" CHECK (("dossier_receipts"."pdf_sha256" is null) = ("dossier_receipts"."pdf_sha256_source" is null))
);
--> statement-breakpoint
-- Validade máxima de 5 anos contados da emissão original, também nos dossiês antigos
-- (os sem prazo e os que já tinham prazo maior). O prazo não é reiniciado.
UPDATE "dossiers" SET "expires_at" = LEAST(COALESCE("expires_at", "created_at" + interval '5 years'), "created_at" + interval '5 years');--> statement-breakpoint
ALTER TABLE "dossiers" ALTER COLUMN "expires_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "dossier_receipts" ADD CONSTRAINT "dossier_receipts_dossier_id_dossiers_id_fk" FOREIGN KEY ("dossier_id") REFERENCES "public"."dossiers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Todo código já emitido ganha o registro de autenticidade: nenhum link antigo deixa de responder.
-- O SHA-256 do PDF dos dossiês antigos é calculado depois, a partir do arquivo guardado.
INSERT INTO "dossier_receipts" ("code", "dossier_id", "issued_at", "head_hash", "manifest_hash", "records_count", "retain_until")
SELECT "code", "id", "created_at", "head_hash", "manifest_hash", "records_count", "created_at" + interval '5 years' FROM "dossiers";

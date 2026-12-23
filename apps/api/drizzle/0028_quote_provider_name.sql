ALTER TABLE "issue_quotes" ADD COLUMN "provider_name" text;--> statement-breakpoint
-- Orçamentos que já existiam guardam o nome atual do prestador (os de prestadores já excluídos ficam sem nome).
UPDATE "issue_quotes" q SET "provider_name" = p."name" FROM "providers" p WHERE p."id" = q."provider_id";

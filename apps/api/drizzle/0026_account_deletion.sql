ALTER TABLE "property_invites" ALTER COLUMN "email" DROP NOT NULL;--> statement-breakpoint
-- Guarda de dono único: todo imóvel ativo (fora da lixeira) tem exatamente um proprietário.
-- O índice property_members_one_owner já impede dois; este gatilho impede nenhum. Diferido para o
-- fim da transação, ele aceita as trocas feitas em várias etapas (criação, transferência) e cobre
-- também a restauração, que é um UPDATE em properties.
CREATE OR REPLACE FUNCTION zelo_check_property_owner() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  pid uuid;
BEGIN
  IF TG_TABLE_NAME = 'properties' THEN
    pid := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    pid := OLD.property_id;
  ELSE
    pid := NEW.property_id;
  END IF;
  IF EXISTS (SELECT 1 FROM properties p WHERE p.id = pid AND p.deleted_at IS NULL)
     AND (SELECT count(*) FROM property_members m WHERE m.property_id = pid AND m.role = 'owner') <> 1 THEN
    RAISE EXCEPTION 'O imóvel % precisa ter exatamente um proprietário', pid USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER property_members_owner_guard
  AFTER INSERT OR UPDATE OR DELETE ON property_members
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION zelo_check_property_owner();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER properties_owner_guard
  AFTER INSERT OR UPDATE OF deleted_at ON properties
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION zelo_check_property_owner();
--> statement-breakpoint
-- Dados existentes não são revalidados pelo gatilho: só avisa se houver imóvel ativo fora da regra.
DO $$
DECLARE
  bad integer;
BEGIN
  SELECT count(*) INTO bad FROM properties p
  WHERE p.deleted_at IS NULL
    AND (SELECT count(*) FROM property_members m WHERE m.property_id = p.id AND m.role = 'owner') <> 1;
  IF bad > 0 THEN
    RAISE WARNING 'Há % imóvel(is) ativo(s) sem exatamente um proprietário', bad;
  END IF;
END;
$$;

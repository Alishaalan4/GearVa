-- Step 7.23 (flow.md 2.4): a customer has a phone, an email, or both, and signs in to the
-- owner app with either. They create their own password the first time; no invite.

-- AlterTable
ALTER TABLE "owners" ALTER COLUMN "phone" DROP NOT NULL;

-- AlterTable
ALTER TABLE "garage_customers" ADD COLUMN     "phone_known" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "customer_branches" ADD COLUMN     "phone_known" BOOLEAN NOT NULL DEFAULT true;


-- Hand-written.
GRANT UPDATE ("phone_known") ON "customer_branches" TO gearva_app, gearva_platform;

-- The email garages already have for a person becomes their login, when it is clear whose it
-- is: one email for the person, one person for the email, and no login yet.
ALTER TABLE "garage_customers" NO FORCE ROW LEVEL SECURITY;
WITH contact AS (
  SELECT gc."owner_id", MIN(lower(btrim(gc."email"))) AS email
  FROM "garage_customers" gc
  WHERE gc."deleted_at" IS NULL AND NULLIF(btrim(gc."email"), '') IS NOT NULL
  GROUP BY gc."owner_id"
  HAVING COUNT(DISTINCT lower(btrim(gc."email"))) = 1
), clear AS (
  SELECT email, MIN("owner_id"::text)::uuid AS owner_id
  FROM contact GROUP BY email HAVING COUNT(*) = 1
)
UPDATE "owners" o SET "email" = c.email, "updated_at" = now()
FROM clear c
WHERE o."id" = c.owner_id AND o."email" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "owners" other WHERE other."email" = c.email);
ALTER TABLE "garage_customers" FORCE ROW LEVEL SECURITY;

-- The invite is gone, and finding a person now takes a phone, an email, or both.
DROP FUNCTION invite_owner(uuid, text, text, timestamptz);
DROP FUNCTION find_or_create_owner(text, text, text);

-- Finds a person by phone, else by login email, else creates them. Returns only the id, so
-- the owners table cannot be browsed (database.md 6.6). A login email is set only for
-- someone who has none and no password, and only when nobody else uses it.
CREATE FUNCTION find_or_create_owner(
  p_phone text, p_email text, p_name text, p_locale text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id uuid;
BEGIN
  IF NULLIF(current_setting('app.garage_id', true), '') IS NULL THEN
    RAISE EXCEPTION 'find_or_create_owner needs a tenant context';
  END IF;
  IF p_phone IS NULL AND p_email IS NULL THEN
    RAISE EXCEPTION 'a phone or an email is required' USING ERRCODE = '22023';
  END IF;
  IF p_phone IS NOT NULL AND p_phone !~ '^\+[1-9][0-9]{6,14}$' THEN
    RAISE EXCEPTION 'phone must be E.164' USING ERRCODE = '22023';
  END IF;
  IF p_email IS NOT NULL AND (p_email <> lower(btrim(p_email)) OR p_email !~ '^[^@\s]+@[^@\s]+$') THEN
    RAISE EXCEPTION 'email must be lower case' USING ERRCODE = '22023';
  END IF;
  IF p_locale IS NULL OR p_locale NOT IN ('ar', 'en') THEN
    RAISE EXCEPTION 'locale must be ar or en' USING ERRCODE = '22023';
  END IF;

  IF p_phone IS NOT NULL THEN
    SELECT id INTO v_id FROM owners WHERE phone = p_phone;
    IF v_id IS NULL AND p_email IS NOT NULL THEN
      -- Someone known only by this email: now with their phone.
      UPDATE owners SET phone = p_phone, updated_at = now()
      WHERE email = p_email AND phone IS NULL
      RETURNING id INTO v_id;
    END IF;
  ELSE
    SELECT id INTO v_id FROM owners WHERE email = p_email;
  END IF;

  IF v_id IS NULL THEN
    INSERT INTO owners (id, phone, email, name, locale, updated_at)
    VALUES (
      gearva_uuid_v7(), p_phone,
      CASE WHEN EXISTS (SELECT 1 FROM owners WHERE email = p_email) THEN NULL ELSE p_email END,
      btrim(p_name), p_locale, now()
    )
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      -- Another garage added the same person at the same moment.
      SELECT id INTO v_id FROM owners
      WHERE (p_phone IS NOT NULL AND phone = p_phone) OR (p_phone IS NULL AND email = p_email);
    END IF;
    IF v_id IS NULL THEN
      RAISE EXCEPTION 'the person could not be added, try again' USING ERRCODE = '40001';
    END IF;
  ELSIF p_email IS NOT NULL THEN
    UPDATE owners SET email = p_email, updated_at = now()
    WHERE id = v_id AND email IS NULL AND password_hash IS NULL
      AND NOT EXISTS (SELECT 1 FROM owners other WHERE other.email = p_email);
  END IF;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION find_or_create_owner(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION find_or_create_owner(text, text, text, text) TO gearva_app, gearva_platform;

-- A garage completes its own customer: a phone for someone without one, and the login email
-- while there is no password. The login is replaced only when it is the email this garage
-- had itself (p_old_email), never one another garage or the person set.
-- Returns OK, or PHONE_USED when the phone is another person's.
CREATE FUNCTION set_owner_contact(
  p_owner_id uuid, p_phone text, p_email text, p_old_email text
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_garage uuid := NULLIF(current_setting('app.garage_id', true), '')::uuid;
BEGIN
  IF v_garage IS NULL THEN
    RAISE EXCEPTION 'set_owner_contact needs a tenant context';
  END IF;
  IF p_phone IS NOT NULL AND p_phone !~ '^\+[1-9][0-9]{6,14}$' THEN
    RAISE EXCEPTION 'phone must be E.164' USING ERRCODE = '22023';
  END IF;
  IF p_email IS NOT NULL AND (p_email <> lower(btrim(p_email)) OR p_email !~ '^[^@\s]+@[^@\s]+$') THEN
    RAISE EXCEPTION 'email must be lower case' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM garage_customers
    WHERE garage_id = v_garage AND owner_id = p_owner_id AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'owner is not a customer of this garage' USING ERRCODE = '42501';
  END IF;

  BEGIN
    IF p_phone IS NOT NULL THEN
      UPDATE owners SET phone = p_phone, updated_at = now() WHERE id = p_owner_id AND phone IS NULL;
      IF NOT FOUND AND NOT EXISTS (SELECT 1 FROM owners WHERE id = p_owner_id AND phone = p_phone) THEN
        RETURN 'PHONE_USED';
      END IF;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RETURN 'PHONE_USED';
  END;

  IF p_email IS NOT NULL THEN
    BEGIN
      UPDATE owners SET email = p_email, invite_token_hash = NULL, invite_expires_at = NULL,
                        updated_at = now()
      WHERE id = p_owner_id AND password_hash IS NULL
        AND (email IS NULL OR email = p_old_email)
        AND NOT EXISTS (
          SELECT 1 FROM owners other WHERE other.email = p_email AND other.id <> p_owner_id
        );
    EXCEPTION WHEN unique_violation THEN
      -- Someone else took it at the same moment: it stays a contact email only.
      NULL;
    END;
  END IF;
  RETURN 'OK';
END;
$$;
REVOKE ALL ON FUNCTION set_owner_contact(uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION set_owner_contact(uuid, text, text, text) TO gearva_app;

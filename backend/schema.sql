CREATE TABLE IF NOT EXISTS organizations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL,
 revision bigint NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS accounts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org uuid NOT NULL REFERENCES organizations,
 name text NOT NULL, email text UNIQUE NOT NULL, password_hash text NOT NULL,
 role text NOT NULL CHECK(role IN ('admin','farm_manager','inventory_manager','worker')),
 status text DEFAULT 'active' NOT NULL CHECK(status IN ('active','inactive')),
 version integer DEFAULT 0 NOT NULL, created_at timestamptz DEFAULT now(),
 updated_at timestamptz DEFAULT now(), last_login timestamptz
);
CREATE INDEX IF NOT EXISTS accounts_org ON accounts(org);
CREATE TABLE IF NOT EXISTS records (
 org uuid NOT NULL REFERENCES organizations, kind text NOT NULL,
 id text NOT NULL, body jsonb NOT NULL, PRIMARY KEY(org,kind,id)
);
CREATE SEQUENCE IF NOT EXISTS record_id;
CREATE TABLE IF NOT EXISTS links (
 org uuid NOT NULL REFERENCES organizations, label text NOT NULL, member text NOT NULL,
 PRIMARY KEY(org,label,member)
);
CREATE TABLE IF NOT EXISTS events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, org uuid NOT NULL REFERENCES organizations,
 stamp timestamptz DEFAULT now(), body jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS events_org ON events(org,id DESC);

-- Keep parent references in the same workspace, including optional relationships.
CREATE TABLE IF NOT EXISTS record_parents (
 org uuid NOT NULL, kind text NOT NULL, id text NOT NULL,
 parent_kind text NOT NULL, parent_id text NOT NULL,
 PRIMARY KEY(org,kind,id,parent_kind,parent_id),
 FOREIGN KEY(org,kind,id) REFERENCES records ON DELETE CASCADE,
 FOREIGN KEY(org,parent_kind,parent_id) REFERENCES records ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS parent_lookup ON record_parents(org,parent_kind,parent_id);
CREATE OR REPLACE FUNCTION index_parents() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 DELETE FROM record_parents WHERE org=NEW.org AND kind=NEW.kind AND id=NEW.id;
 INSERT INTO record_parents
 SELECT NEW.org,NEW.kind,NEW.id,p.kind,NEW.body->>(p.kind || '_id')
 FROM unnest(ARRAY['farmer','farm','field','water_source','crop','season','crop_season',
  'inventory_item','supplier','worker','equipment','harvest','customer','sale']) p(kind)
 WHERE p.kind<>NEW.kind AND nullif(NEW.body->>(p.kind || '_id'),'') IS NOT NULL;
 IF NEW.kind='seed' AND nullif(NEW.body->>'variety_id','') IS NOT NULL THEN
   INSERT INTO record_parents VALUES(NEW.org,NEW.kind,NEW.id,'crop_variety',NEW.body->>'variety_id');
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER enforce_parents AFTER INSERT OR UPDATE OF body ON records
FOR EACH ROW EXECUTE FUNCTION index_parents();

-- Runtime data access is restricted even when local setup uses an owner login.
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='agrifarm_workspace') THEN
  CREATE ROLE agrifarm_workspace NOLOGIN NOBYPASSRLS;
 END IF;
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='agrifarm_api') THEN
  CREATE ROLE agrifarm_api NOLOGIN NOINHERIT NOBYPASSRLS;
 END IF;
END $$;
GRANT agrifarm_workspace TO agrifarm_api;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS verified_at timestamptz;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS link_digest text;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS expires timestamptz;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS mail_due timestamptz;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS attempts int NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS mail_queue ON accounts(mail_due) WHERE mail_due IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS account_link ON accounts(link_digest) WHERE link_digest IS NOT NULL;
CREATE TABLE IF NOT EXISTS movements(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, org uuid NOT NULL REFERENCES organizations,
 item text NOT NULL, delta numeric NOT NULL, balance numeric NOT NULL CHECK(balance>=0),
 reason text NOT NULL, actor uuid, stamp timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stock_history ON movements(org,item,id DESC);
GRANT USAGE ON SCHEMA public TO agrifarm_workspace,agrifarm_api;
GRANT SELECT,INSERT,UPDATE ON accounts,organizations TO agrifarm_api;
GRANT SELECT,INSERT,UPDATE,DELETE ON accounts,records,links,record_parents TO agrifarm_workspace;
GRANT SELECT,INSERT ON events,movements TO agrifarm_workspace;
GRANT SELECT,UPDATE ON organizations TO agrifarm_workspace;
GRANT USAGE ON SEQUENCE record_id TO agrifarm_workspace;
DO $$ DECLARE t text; col text; BEGIN
 FOREACH t IN ARRAY ARRAY['accounts','organizations','records','links','events','record_parents','movements'] LOOP
  col:=CASE WHEN t='organizations' THEN 'id' ELSE 'org' END;
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('DROP POLICY IF EXISTS scoped ON %I',t);
  EXECUTE format('CREATE POLICY scoped ON %I TO agrifarm_workspace USING (%I=nullif(current_setting(''agri.org'',true),'''')::uuid)',t,col);
 END LOOP;
END $$;
DROP POLICY IF EXISTS identity_access ON accounts;
CREATE POLICY identity_access ON accounts TO agrifarm_api USING(true);
DROP POLICY IF EXISTS identity_access ON organizations;
CREATE POLICY identity_access ON organizations TO agrifarm_api USING(true);

CREATE OR REPLACE FUNCTION validate_ledger() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE lot jsonb; invoice jsonb; used numeric; paid numeric; balance numeric;
BEGIN
 IF NEW.kind IN ('sale','harvest') THEN
  IF NEW.kind='sale' THEN
   SELECT body INTO lot FROM records WHERE org=NEW.org AND kind='harvest' AND id=NEW.body->>'harvest_id';
   IF (NEW.body->>'quantity')::numeric<=0 OR (NEW.body->>'unit_price')::numeric<0 OR
      (NEW.body->>'total_amount')::numeric<>round((NEW.body->>'quantity')::numeric*(NEW.body->>'unit_price')::numeric,2)
   THEN RAISE EXCEPTION 'Invoice total must equal quantity times unit price rounded to two decimals'; END IF;
  ELSE lot:=NEW.body; END IF;
  SELECT coalesce(sum((body->>'quantity')::numeric),0) INTO used FROM records
   WHERE org=NEW.org AND kind='sale' AND body->>'harvest_id'=lot->>'id' AND lower(body->>'status')<>'cancelled';
  IF used>(lot->>'quantity')::numeric THEN RAISE EXCEPTION 'Insufficient unsold harvest'; END IF;
  IF EXISTS(SELECT FROM records WHERE org=NEW.org AND kind='sale' AND body->>'harvest_id'=lot->>'id'
     AND lower(body->>'unit')<>lower(lot->>'unit') AND lower(body->>'status')<>'cancelled')
   THEN RAISE EXCEPTION 'Sale and harvest units must match'; END IF;
 END IF;
 IF NEW.kind IN ('sale','payment') THEN
  IF NEW.kind='payment' THEN
   SELECT body INTO invoice FROM records WHERE org=NEW.org AND kind='sale' AND id=NEW.body->>'sale_id';
   IF (NEW.body->>'amount')::numeric<=0 THEN RAISE EXCEPTION 'Enter a positive payment'; END IF;
  ELSE invoice:=NEW.body; END IF;
  SELECT coalesce(sum((body->>'amount')::numeric),0) INTO paid FROM records
   WHERE org=NEW.org AND kind='payment' AND body->>'sale_id'=invoice->>'id'
    AND lower(body->>'payment_status') IN ('completed','paid');
  IF paid>(CASE WHEN lower(invoice->>'status')='cancelled' THEN 0 ELSE (invoice->>'total_amount')::numeric END)
   THEN RAISE EXCEPTION 'Payment exceeds invoice balance or invoice was cancelled'; END IF;
 END IF;
 IF NEW.kind='inventory_item' THEN
  balance:=(NEW.body->>'quantity')::numeric;
  IF TG_OP='UPDATE' AND NEW.body->>'unit'<>OLD.body->>'unit' THEN RAISE EXCEPTION 'Inventory units cannot change'; END IF;
  IF TG_OP='INSERT' OR NEW.body->>'quantity'<>OLD.body->>'quantity' THEN
   INSERT INTO movements(org,item,delta,balance,reason,actor) VALUES(NEW.org,NEW.id,
    balance-coalesce((OLD.body->>'quantity')::numeric,0),balance,
    coalesce(nullif(current_setting('agri.reason',true),''),CASE WHEN TG_OP='INSERT' THEN 'Opening balance' ELSE 'Stock count' END),
    nullif(current_setting('agri.actor',true),'')::uuid);
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER ledger AFTER INSERT OR UPDATE OF body ON records FOR EACH ROW EXECUTE FUNCTION validate_ledger();
CREATE UNIQUE INDEX IF NOT EXISTS one_payment_reference ON records(org,lower(trim(body->>'transaction_reference')))
 WHERE kind='payment' AND trim(body->>'transaction_reference')<>'';
CREATE INDEX IF NOT EXISTS sale_lot ON records(org,(body->>'harvest_id')) WHERE kind='sale';
CREATE INDEX IF NOT EXISTS payment_invoice ON records(org,(body->>'sale_id')) WHERE kind='payment';

-- Retry receipts live in the same transaction as the business change.
CREATE TABLE IF NOT EXISTS write_receipts (
 org uuid NOT NULL REFERENCES organizations, actor uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,
 request_id uuid NOT NULL, operation text NOT NULL, input jsonb NOT NULL,
 status integer NOT NULL, response jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(org,actor,request_id)
);
CREATE INDEX IF NOT EXISTS receipt_expiry ON write_receipts(org,created_at);
ALTER TABLE write_receipts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS scoped ON write_receipts;
CREATE POLICY scoped ON write_receipts TO agrifarm_workspace
 USING(org=nullif(current_setting('agri.org',true),'')::uuid);
GRANT SELECT,INSERT,DELETE ON write_receipts TO agrifarm_workspace;

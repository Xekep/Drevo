-- Defaults preserve existing memberships and readers during rolling upgrades.
ALTER TABLE archive_memberships ADD COLUMN IF NOT EXISTS branch_root_ids jsonb
  NOT NULL DEFAULT '[]'::jsonb CHECK (
    jsonb_typeof(branch_root_ids)='array' AND jsonb_array_length(branch_root_ids)<=100
  );

-- Removing a person revokes the corresponding grant even if an import later
-- reuses their ID. The membership and the graph change commit together.
CREATE OR REPLACE FUNCTION revoke_deleted_branch_root() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE archive_memberships SET branch_root_ids=branch_root_ids - OLD.id
    WHERE archive_id=OLD.archive_id AND branch_root_ids ? OLD.id;
  RETURN OLD;
END
$$;
CREATE OR REPLACE TRIGGER revoke_deleted_branch_root AFTER DELETE ON people
  FOR EACH ROW EXECUTE FUNCTION revoke_deleted_branch_root();

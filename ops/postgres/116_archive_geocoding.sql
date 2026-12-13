ALTER TABLE archive_tree_settings ADD COLUMN IF NOT EXISTS external_geocoding boolean NOT NULL DEFAULT true;

CREATE OR REPLACE VIEW runtime_tree_settings WITH (security_invoker=true) AS
  SELECT 1 AS id, reverse_timeline::integer AS reverse_timeline,
    external_geocoding::integer AS external_geocoding
  FROM archive_tree_settings;

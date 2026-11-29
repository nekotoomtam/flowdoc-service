-- Run after independent-review.sql. Old company releases committed to the
-- JSON tuple [draft revision, draft fingerprint, prior published version].
-- A fingerprint by itself cannot distinguish repeated saves of identical text.
WITH saves AS (
  SELECT DISTINCT result->>'templateId' AS template_id,
    result->>'revision' AS revision, result->>'fingerprint' AS fingerprint
  FROM authoring_receipts
  WHERE operation IN ('create-initial','save')
    AND result->>'revision' ~ '^[1-9][0-9]{0,9}$'
    AND result->>'fingerprint' ~ '^[0-9a-f]{64}$'
), confirmed AS (
  SELECT DISTINCT v.id,v.template_id,s.revision::numeric AS revision
  FROM publication_receipts p
  JOIN template_versions v ON v.id=p.version_id AND v.template_id=p.template_id
  JOIN perm_owners o ON o.template_id=v.template_id
  JOIN saves s ON s.template_id=v.template_id
  WHERE p.request_id ~ '^company-release:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{64}$'
    AND split_part(p.request_id,':',3)=encode(sha256(convert_to(
      format('[%s,"%s",%s]',s.revision,s.fingerprint,v.version-1),'UTF8')),'hex')
)
INSERT INTO perm_publication_boundaries(template_id,revision)
SELECT template_id,min(revision)::integer FROM confirmed
GROUP BY id,template_id HAVING count(*)=1 AND min(revision)<=2147483647
ON CONFLICT DO NOTHING;

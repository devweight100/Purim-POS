-- Data repair (no schema change): the product form used to store a supplier row typed as
-- "6956373121337, 6956373213322" as ONE barcode "6956373121337,6956373213322" (docs/product-supplier-excel.md,
-- "One barcode per row"). Split every stored code that holds a , ; or newline into its separate codes.

-- 1) supplier barcode arrays: split each element, drop blanks and whitespace, keep the first position of each code
UPDATE "product_suppliers" ps
SET "barcodes" = fixed.codes
FROM (
  SELECT s."id",
    ARRAY(
      SELECT c.code FROM (
        SELECT regexp_replace(p.part, '\s', '', 'g') AS code, min(e.ord * 1000 + p.ord) AS pos
        FROM unnest(s."barcodes") WITH ORDINALITY AS e(val, ord)
        CROSS JOIN LATERAL regexp_split_to_table(e.val, '[,;\n]+') WITH ORDINALITY AS p(part, ord)
        WHERE regexp_replace(p.part, '\s', '', 'g') <> ''
        GROUP BY 1
      ) c
      ORDER BY c.pos
    ) AS codes
  FROM "product_suppliers" s
  WHERE EXISTS (SELECT 1 FROM unnest(s."barcodes") b WHERE b ~ '[,;\n]')
) fixed
WHERE ps."id" = fixed."id";

-- 2) product barcodes: add each part as its own scannable code (a part another row already owns is skipped),
--    then drop the joined text, which no scanner can ever match
INSERT INTO "product_barcodes" ("id", "product_id", "barcode", "label", "created_at")
SELECT gen_random_uuid()::text, b."product_id", x.code, b."label", b."created_at" + (x.ord * interval '1 millisecond')
FROM "product_barcodes" b
CROSS JOIN LATERAL (
  SELECT regexp_replace(t.part, '\s', '', 'g') AS code, t.ord
  FROM regexp_split_to_table(b."barcode", '[,;\n]+') WITH ORDINALITY AS t(part, ord)
) x
WHERE b."barcode" ~ '[,;\n]' AND x.code <> ''
ORDER BY b."created_at", b."id", x.ord
ON CONFLICT ("barcode") DO NOTHING;

DELETE FROM "product_barcodes" WHERE "barcode" ~ '[,;\n]';

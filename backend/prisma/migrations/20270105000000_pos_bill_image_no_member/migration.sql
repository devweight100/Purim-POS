-- Bill pictures sent to the shop's own LINE group (docs/pos-bill-image.md): the bill may have no member.
-- Only loosens the column; existing rows are unchanged.
ALTER TABLE "pos_bill_images" ALTER COLUMN "customer_id" DROP NOT NULL;

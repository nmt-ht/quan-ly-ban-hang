-- Số dư đầu năm theo đối tượng (131 khách hàng, 331 nhà cung cấp).
CREATE TABLE "PartnerOpeningBalance" (
    "accountCode" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "debit" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "credit" DECIMAL(65,30) NOT NULL DEFAULT 0,

    CONSTRAINT "PartnerOpeningBalance_pkey" PRIMARY KEY ("accountCode","period","partnerId")
);

-- Các năm đã đóng sổ trước bản này: các năm đóng liền nhau từ năm bắt đầu ghi sổ, và trước đó chưa có số dư theo đối tượng, nên số dư
-- cuối năm của một đối tượng là tổng mọi bút toán của đối tượng đó đến hết 31/12.
INSERT INTO "PartnerOpeningBalance" ("accountCode", "period", "partnerId", "debit", "credit")
SELECT x."accountCode", x."period", x."partnerId", GREATEST(x.net, 0), GREATEST(-x.net, 0)
FROM (
  SELECT l."accountCode", (y."year" + 1)::text AS "period",
         CASE WHEN l."accountCode" = '131' THEN l."customerId" ELSE l."supplierId" END AS "partnerId",
         ROUND(SUM(l."debit" - l."credit")) AS net
  FROM "FiscalYearClose" y
  JOIN "JournalEntry" e ON e."date" <= make_date(y."year", 12, 31)
  JOIN "JournalLine" l ON l."entryId" = e."id" AND l."accountCode" IN ('131', '331')
  GROUP BY 1, 2, 3
) x
WHERE x."partnerId" IS NOT NULL AND x.net <> 0;

-- Các lần kết chuyển ghi bằng bản trước 20261122100000 (refType ClosePeriod, refId = năm) chưa có dòng PeriodClosing nên không huỷ được
-- ở màn Kết chuyển cuối kỳ. Năm nào còn hiệu lực (chưa bị đảo tay) thì lập dòng đó và gắn lại bút toán.
WITH legacy AS (
  SELECT e."refId", MAX(e."date") AS "date", MIN(e."createdById") AS "createdById", MIN(e."createdAt") AS "createdAt",
         COALESCE((SELECT SUM(l."credit" - l."debit") FROM "JournalLine" l JOIN "JournalEntry" x ON x."id" = l."entryId"
                   WHERE x."refType" = 'ClosePeriod' AND x."refId" = e."refId" AND l."accountCode" = '421'), 0) AS profit
  FROM "JournalEntry" e
  WHERE e."refType" = 'ClosePeriod' AND e."source" = 'CLOSING' AND e."refId" ~ '^[0-9]{4}$'
    AND NOT EXISTS (SELECT 1 FROM "JournalEntry" r WHERE r."refType" = 'ClosePeriod' AND r."refId" = e."refId" AND r."isReversal")
  GROUP BY e."refId"
), made AS (
  INSERT INTO "PeriodClosing" ("id", "date", "year", "profit", "createdById", "createdByName", "createdAt")
  SELECT 'legacy-closing-' || g."refId", g."date", g."refId"::int, g.profit, g."createdById", COALESCE(u."name", ''), g."createdAt"
  FROM legacy g LEFT JOIN "User" u ON u."id" = g."createdById"
  RETURNING "id", "year"
)
UPDATE "JournalEntry" e SET "refType" = 'PeriodClosing', "refId" = made."id"
FROM made WHERE e."refType" = 'ClosePeriod' AND e."refId" = made."year"::text;

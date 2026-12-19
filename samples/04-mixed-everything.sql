-- ============================================================
-- Sample 4: Mixed everything (SSMS view-style)
-- Exercises: joins + CROSS APPLY + OUTER APPLY + subqueries in
-- one statement, plus a CREATE VIEW whose columns get registered.
-- ============================================================

CREATE TABLE dbo.Suppliers (
    SupplierId      INT           NOT NULL,
    SupplierName    NVARCHAR(100) NOT NULL,
    Country         NVARCHAR(50)  NULL,
    Rating          DECIMAL(3,2)  NULL
);
GO

CREATE TABLE dbo.Parts (
    PartId          INT           NOT NULL,
    SupplierId      INT           NOT NULL,
    PartName        NVARCHAR(100) NOT NULL,
    UnitCost        DECIMAL(18,2) NOT NULL,
    Tags            NVARCHAR(300) NULL    -- comma-separated tags
);
GO

CREATE TABLE dbo.PurchaseOrders (
    POId            INT           NOT NULL,
    PartId          INT           NOT NULL,
    Quantity        INT           NOT NULL,
    OrderDate       DATETIME2     NOT NULL,
    Vendor          NVARCHAR(100) NULL
);
GO

CREATE VIEW dbo.vActiveParts
AS
SELECT  p.PartId,
        p.PartName,
        s.SupplierName
FROM    dbo.Parts AS p
        INNER JOIN dbo.Suppliers AS s
            ON s.SupplierId = p.SupplierId
WHERE   s.Country <> 'Unknown';
GO

-- Supplier spend report: joins + both apply kinds + scalar subquery
SELECT  s.SupplierId,
        s.SupplierName,
        tag.Value                       AS PartTag,
        po.Vendor,
        SUM(po.Quantity * p.UnitCost)   AS Spend,
        (SELECT MAX(po2.OrderDate)
         FROM dbo.PurchaseOrders AS po2
         WHERE po2.PartId = p.PartId)   AS LastPurchase
FROM    dbo.Suppliers AS s
        INNER JOIN dbo.Parts AS p
            ON p.SupplierId = s.SupplierId
        CROSS APPLY dbo.SplitString(p.Tags, ',') AS tag
        OUTER APPLY (
            SELECT TOP (1) po.Vendor, po.OrderDate, po.Quantity
            FROM   dbo.PurchaseOrders AS po
            WHERE  po.PartId = p.PartId
            ORDER BY po.OrderDate DESC
        ) AS lastPo
        INNER JOIN dbo.vActiveParts AS v
            ON v.PartId = p.PartId
WHERE   s.Country IN ('US', 'CA', 'MX')
        AND EXISTS (
            SELECT 1
            FROM   dbo.PurchaseOrders AS po3
            WHERE  po3.PartId = p.PartId
        )
GROUP BY s.SupplierId, s.SupplierName, tag.Value, po.Vendor
ORDER BY Spend DESC;
GO
-- ============================================================
-- Sample 2: CROSS APPLY / OUTER APPLY (never dropped!)
-- Exercises: TVF applies (split function, top-N per group),
--             OUTER APPLY with a correlated subquery expression,
--             apply chained onto a joined result set.
-- ============================================================

CREATE TABLE dbo.Customers (
    CustomerId      INT           NOT NULL,
    CompanyName     NVARCHAR(100) NOT NULL,
    EmailList       NVARCHAR(500) NULL,   -- comma-separated emails
    Region          NVARCHAR(50)  NULL
);
GO

CREATE TABLE dbo.Orders (
    OrderId         INT           NOT NULL,
    CustomerId      INT           NOT NULL,
    OrderDate       DATETIME2     NOT NULL,
    TotalAmount     DECIMAL(18,2) NOT NULL
);
GO

-- 1) CROSS APPLY with a table-valued function: split an email list
SELECT  c.CustomerId,
        c.CompanyName,
        e.Value AS SingleEmail
FROM    dbo.Customers AS c
        CROSS APPLY dbo.SplitString(c.EmailList, ',') AS e;
GO

-- 2) OUTER APPLY: keep customers even when they have no orders,
--    and pull their most recent order via a correlated subquery
SELECT  c.CustomerId,
        c.CompanyName,
        lo.OrderId       AS LastOrderId,
        lo.OrderDate     AS LastOrderDate,
        lo.TotalAmount   AS LastOrderTotal
FROM    dbo.Customers AS c
        OUTER APPLY (
            SELECT TOP (1) o.OrderId, o.OrderDate, o.TotalAmount
            FROM   dbo.Orders AS o
            WHERE  o.CustomerId = c.CustomerId
            ORDER BY o.OrderDate DESC
        ) AS lo;
GO

-- 3) CROSS APPLY chained after joins: top 3 orders per customer
SELECT  c.CompanyName,
        o.OrderId,
        o.OrderDate,
        o.TotalAmount
FROM    dbo.Customers AS c
        INNER JOIN dbo.Orders AS o
            ON o.CustomerId = c.CustomerId
        CROSS APPLY (
            SELECT TOP (3) oo.OrderId, oo.OrderDate, oo.TotalAmount
            FROM   dbo.Orders AS oo
            WHERE  oo.CustomerId = c.CustomerId
            ORDER BY oo.TotalAmount DESC
        ) AS top3
WHERE   c.Region = 'Central'
ORDER BY c.CompanyName, top3.OrderDate DESC;
GO

-- 4) OUTER APPLY with a TVF alongside regular joins
SELECT  c.CustomerId,
        c.CompanyName,
        region.Name AS RegionName
FROM    dbo.Customers AS c
        LEFT JOIN dbo.Regions AS region
            ON region.RegionCode = c.Region
        OUTER APPLY dbo.GetRegionInfo(c.Region) AS ri;
GO
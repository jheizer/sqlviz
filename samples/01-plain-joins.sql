-- ============================================================
-- Sample 1: Plain joins (INNER + LEFT), CREATE TABLE column info
-- Exercises: multiple joined tables, WHERE predicates, GROUP BY,
--             qualified column references (alias.col).
-- ============================================================

CREATE TABLE dbo.Customers (
    CustomerId      INT           NOT NULL,
    CompanyName     NVARCHAR(100) NOT NULL,
    ContactName     NVARCHAR(100) NULL,
    City            NVARCHAR(50)  NULL,
    Country         NVARCHAR(50)  NULL,
    CreatedDate     DATETIME2     NOT NULL
);
GO

CREATE TABLE dbo.Orders (
    OrderId         INT           NOT NULL,
    CustomerId      INT           NOT NULL,
    OrderDate       DATETIME2     NOT NULL,
    ShipCity        NVARCHAR(50)  NULL,
    Freight         DECIMAL(18,2) NOT NULL,
    Status          NVARCHAR(20)  NOT NULL
);
GO

CREATE TABLE dbo.OrderItems (
    OrderItemId     INT           NOT NULL,
    OrderId         INT           NOT NULL,
    ProductId       INT           NOT NULL,
    Quantity        INT           NOT NULL,
    UnitPrice       DECIMAL(18,2) NOT NULL
);
GO

CREATE TABLE dbo.Products (
    ProductId       INT           NOT NULL,
    ProductName     NVARCHAR(100) NOT NULL,
    Category        NVARCHAR(50)  NULL,
    ListPrice       DECIMAL(18,2) NOT NULL
);
GO

-- Top customers by revenue in 2026
SELECT  c.CustomerId,
        c.CompanyName,
        c.City,
        COUNT(o.OrderId)                AS OrderCount,
        SUM(oi.Quantity * oi.UnitPrice) AS TotalRevenue,
        AVG(o.Freight)                  AS AvgFreight
FROM    dbo.Customers AS c
        INNER JOIN dbo.Orders AS o
            ON o.CustomerId = c.CustomerId
        LEFT JOIN dbo.OrderItems AS oi
            ON oi.OrderId = o.OrderId
        LEFT JOIN dbo.Products AS p
            ON p.ProductId = oi.ProductId
WHERE   o.OrderDate >= '2026-01-01'
        AND o.Status <> 'Cancelled'
GROUP BY c.CustomerId, c.CompanyName, c.City
HAVING  SUM(oi.Quantity * oi.UnitPrice) > 1000
ORDER BY TotalRevenue DESC;
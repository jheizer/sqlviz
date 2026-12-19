-- ============================================================
-- Sample 3: Nested subqueries
-- Exercises: IN (SELECT ...) in WHERE, EXISTS (SELECT ...),
--             scalar subquery in the SELECT list, derived table
--             in FROM, subquery inside a subquery (2 levels deep).
-- ============================================================

CREATE TABLE dbo.Employees (
    EmployeeId      INT           NOT NULL,
    Name            NVARCHAR(100) NOT NULL,
    DepartmentId    INT           NULL,
    Salary          DECIMAL(18,2) NOT NULL,
    ManagerId       INT           NULL
);
GO

CREATE TABLE dbo.Departments (
    DepartmentId    INT           NOT NULL,
    DepartmentName  NVARCHAR(100) NOT NULL,
    Budget          DECIMAL(18,2) NULL
);
GO

-- Employees above department average salary, in departments that
-- have at least one open requisition, with a scalar subquery badge.
SELECT  e.EmployeeId,
        e.Name,
        e.Salary,
        (SELECT COUNT(*) AS Reqs
         FROM dbo.Requisitions AS r
         WHERE r.DepartmentId = e.DepartmentId) AS OpenReqs,
        d.DepartmentName
FROM    dbo.Employees AS e
        INNER JOIN dbo.Departments AS d
            ON d.DepartmentId = e.DepartmentId
WHERE   e.Salary > (
            SELECT AVG(e2.Salary)
            FROM   dbo.Employees AS e2
            WHERE  e2.DepartmentId = e.DepartmentId
        )
        AND EXISTS (
            SELECT 1
            FROM   dbo.Requisitions AS r
            WHERE  r.DepartmentId = e.DepartmentId
                   AND r.Status = 'Open'
        );
GO

-- Derived table in FROM: monthly revenue per department
SELECT  dept.DepartmentName,
        dept.MonthlyRevenue
FROM    (
            SELECT  d.DepartmentId,
                    d.DepartmentName,
                    SUM(o.TotalAmount) AS MonthlyRevenue
            FROM    dbo.Departments AS d
                    INNER JOIN dbo.Orders AS o
                        ON o.DepartmentId = d.DepartmentId
            WHERE   o.OrderDate >= '2026-01-01'
            GROUP BY d.DepartmentId, d.DepartmentName
        ) AS dept
WHERE   dept.MonthlyRevenue > (
            SELECT AVG(x.TotalAmount) * 10
            FROM   dbo.Orders AS x
        )
ORDER BY dept.MonthlyRevenue DESC;
GO

-- IN (SELECT ...) with a nested subquery two levels deep
SELECT  e.EmployeeId,
        e.Name
FROM    dbo.Employees AS e
WHERE   e.DepartmentId IN (
            SELECT  r.DepartmentId
            FROM    dbo.Requisitions AS r
            WHERE   r.ApprovedBy IN (
                        SELECT m.EmployeeId
                        FROM   dbo.Employees AS m
                        WHERE  m.ManagerId IS NULL
                    )
        );
GO
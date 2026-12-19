/* SQL Viz — the one hardcoded sample script, embedded so the app works
 * from file:// with no fetch. It is the default text loaded on page open. */
(function (root) {
  "use strict";
  root.SQVIZ = root.SQVIZ || {};
  root.SQVIZ.SAMPLES = {
    "default": "-- Supplier spend report: joins + both apply kinds + scalar subquery\nSELECT  s.SupplierId,\n        s.SupplierName,\n        tag.Value                       AS PartTag,\n        po.Vendor,\n        SUM(po.Quantity * p.UnitCost)   AS Spend,\n        (SELECT MAX(po2.OrderDate)\n         FROM dbo.PurchaseOrders AS po2\n         WHERE po2.PartId = p.PartId)   AS LastPurchase\nFROM    dbo.Suppliers AS s\n        INNER JOIN dbo.Parts AS p\n            ON p.SupplierId = s.SupplierId\n        CROSS APPLY dbo.SplitString(p.Tags, ',') AS tag\n        OUTER APPLY (\n            SELECT TOP (1) po.Vendor, po.OrderDate, po.Quantity\n            FROM   dbo.PurchaseOrders AS po\n            WHERE  po.PartId = p.PartId\n            ORDER BY po.OrderDate DESC\n        ) AS lastPo\n        INNER JOIN dbo.vActiveParts AS v\n            ON v.PartId = p.PartId\nWHERE   s.Country IN ('US', 'CA', 'MX')\n        AND EXISTS (\n            SELECT 1\n            FROM   dbo.PurchaseOrders AS po3\n            WHERE  po3.PartId = p.PartId\n        )\nGROUP BY s.SupplierId, s.SupplierName, tag.Value, po.Vendor\nORDER BY Spend DESC;\nGO",
  };
})(typeof globalThis !== "undefined" ? globalThis : window);

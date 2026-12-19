-- ============================================================
-- Test fixture (tools/fixtures/): anonymized. Structure preserved from a
-- complex view query; every table/column name replaced with fictitious
-- warehouse/inventory terminology. Used only by tools/test.js; not a
-- user-facing sample.
-- Exercises: schema-qualified names (dbo.Table.column), space-before-dot
-- (t .item_id), chained INNER JOINs, OUTER APPLY with correlated subquery,
-- UNION branch, string-concat expressions.
-- ============================================================

SELECT        dbo.WarehouseSite.item_TopId, dbo.WarehouseSite.item_Id, dbo.InventoryItem.item_Maker, dbo.InventoryItem.item_Number, dbo.InventoryItem.supp_FullName + '/' + dbo.SupplierNameLookup.supp_FullName AS supp_FullName, 
                         dbo.InventoryItem.supp_FullNameWithAlias + '/' + dbo.SupplierNameLookup.supp_FullNameWithAlias AS supp_FullNameWithAlias, dbo.InventoryItem.item_Status, dbo.InventoryItem.item_CertCode, 
                         dbo.InventoryItem.item_SupervisorNumber, dbo.InventoryItem.item_SupervisorFullName, dbo.InventoryItem.item_SupervisorFullNameWithAlias, dbo.InventoryItem.item_AddedDate, dbo.InventoryItem.item_RemovedDate, 
                         dbo.InventoryItem.item_SupervisorNameSearch, dbo.InventoryItem.supp_NameSearch + '/' + dbo.SupplierNameLookup.supp_NameSearch AS supp_NameSearch, dbo.SystemUser.usr_Id, Test.qc_Status
FROM            dbo.WarehouseSite INNER JOIN
                         dbo.InventoryItem ON dbo.WarehouseSite.item_Id = dbo.InventoryItem.item_Id INNER JOIN
                         dbo.SystemUser ON dbo.WarehouseSite.item_TopId = dbo.SystemUser.usr_AccountId INNER JOIN
                         dbo.ItemLink ON dbo.InventoryItem.supp_Id = dbo.ItemLink.link_RelatedId INNER JOIN
                         dbo.SupplierId ON dbo.ItemLink.supp_Id = dbo.SupplierId.supp_Id INNER JOIN
                         dbo.SupplierNameLookup ON dbo.ItemLink.supp_Id = dbo.SupplierNameLookup.supp_Id OUTER APPLY
                             (SELECT        TOP 1 t .qc_Status
                               FROM            QualityCheck t
                               WHERE        t .item_Id = InventoryItem.item_Id AND t .qc_Type = 1
                               ORDER BY t .qc_DueDate DESC) test
WHERE        (dbo.SystemUser.usr_Type IN (2, 5)) AND (dbo.InventoryItem.item_Status IN (1, 4)) AND (dbo.InventoryItem.supp_NameType = 5) AND (dbo.ItemLink.link_LinkType IN (10, 15))
UNION
SELECT        dbo.WarehouseSite.item_TopId, dbo.WarehouseSite.item_Id, dbo.InventoryItem.item_Maker, dbo.InventoryItem.item_Number, dbo.InventoryItem.supp_FullName, dbo.InventoryItem.supp_FullNameWithAlias, 
                         dbo.InventoryItem.item_Status, dbo.InventoryItem.item_CertCode, dbo.InventoryItem.item_SupervisorNumber, dbo.InventoryItem.item_SupervisorFullName, dbo.InventoryItem.item_SupervisorFullNameWithAlias, dbo.InventoryItem.item_AddedDate, 
                         dbo.InventoryItem.item_RemovedDate, dbo.InventoryItem.item_SupervisorNameSearch, dbo.InventoryItem.supp_NameSearch, dbo.SystemUser.usr_Id, Test.qc_Status
FROM            dbo.WarehouseSite INNER JOIN
                         dbo.InventoryItem ON dbo.WarehouseSite.item_Id = dbo.InventoryItem.item_Id INNER JOIN
                         dbo.SystemUser ON dbo.WarehouseSite.item_TopId = dbo.SystemUser.usr_AccountId INNER JOIN
                         dbo.SupplierId ON dbo.InventoryItem.supp_Id = dbo.SupplierId.supp_Id OUTER APPLY
                             (SELECT        TOP 1 t .qc_Status
                               FROM            QualityCheck t
                               WHERE        t .item_Id = InventoryItem.item_Id AND t .qc_Type = 1
                               ORDER BY t .qc_DueDate DESC) test
WHERE        (dbo.SystemUser.usr_Type IN (2, 5)) AND (dbo.InventoryItem.item_Status IN (1, 4)) AND (dbo.InventoryItem.supp_NameType = 1)
ALTER TABLE `stocks`
  ADD COLUMN `product_type` ENUM('simple', 'composite') NOT NULL DEFAULT 'simple',
  ADD COLUMN `stock_mode` ENUM('stocked', 'derived') NOT NULL DEFAULT 'stocked',
  ADD COLUMN `is_sellable` TINYINT(1) NOT NULL DEFAULT 1,
  ADD COLUMN `is_purchasable` TINYINT(1) NOT NULL DEFAULT 1,
  ADD COLUMN `extra_cost` DECIMAL(12, 2) NOT NULL DEFAULT 0.00;

CREATE TABLE IF NOT EXISTS `product_components` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `parent_stock_id` INT NOT NULL,
  `component_stock_id` INT NOT NULL,
  `quantity` DECIMAL(10, 3) NOT NULL,
  `waste_percent` DECIMAL(5, 2) NOT NULL DEFAULT 0.00,
  `createdAt` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updatedAt` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `product_components_parent_component_unique` (`parent_stock_id`, `component_stock_id`),
  KEY `product_components_component_stock_id_idx` (`component_stock_id`),
  CONSTRAINT `fk_product_components_parent` FOREIGN KEY (`parent_stock_id`) REFERENCES `stocks` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_product_components_component` FOREIGN KEY (`component_stock_id`) REFERENCES `stocks` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `production_orders` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `parent_stock_id` INT NOT NULL,
  `quantity` DECIMAL(10, 3) NOT NULL,
  `stock_before` DECIMAL(10, 3) NOT NULL DEFAULT 0.000,
  `stock_after` DECIMAL(10, 3) NOT NULL DEFAULT 0.000,
  `total_cost` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  `unit_cost` DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
  `status` VARCHAR(20) NOT NULL DEFAULT 'completada',
  `notes` TEXT NULL,
  `created_by_id` INT NULL,
  `createdAt` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updatedAt` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `production_orders_parent_stock_id_idx` (`parent_stock_id`),
  KEY `production_orders_created_at_idx` (`createdAt`),
  CONSTRAINT `fk_production_orders_parent` FOREIGN KEY (`parent_stock_id`) REFERENCES `stocks` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_production_orders_user` FOREIGN KEY (`created_by_id`) REFERENCES `usuarios` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `production_order_components` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `production_order_id` BIGINT NOT NULL,
  `component_stock_id` INT NOT NULL,
  `component_name` VARCHAR(255) NOT NULL,
  `unit_name` VARCHAR(30) NULL,
  `quantity` DECIMAL(10, 3) NOT NULL,
  `waste_percent` DECIMAL(5, 2) NOT NULL DEFAULT 0.00,
  `unit_cost` DECIMAL(12, 4) NOT NULL DEFAULT 0.0000,
  `total_cost` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  `createdAt` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updatedAt` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `production_order_components_order_id_idx` (`production_order_id`),
  KEY `production_order_components_component_id_idx` (`component_stock_id`),
  CONSTRAINT `fk_production_order_components_order` FOREIGN KEY (`production_order_id`) REFERENCES `production_orders` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_production_order_components_component` FOREIGN KEY (`component_stock_id`) REFERENCES `stocks` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO `permisos` (`nombre`, `descripcion`, `modulo`)
VALUES
  ('accion_producir_producto', 'Registrar producción de productos compuestos', 'Stock')
ON DUPLICATE KEY UPDATE
  `descripcion` = VALUES(`descripcion`),
  `modulo` = VALUES(`modulo`),
  `updatedAt` = CURRENT_TIMESTAMP;

INSERT IGNORE INTO `roles_permisos` (`rol_id`, `permiso_id`)
SELECT r.`id`, p.`id`
FROM `roles` r
JOIN `permisos` p ON p.`nombre` = 'accion_producir_producto'
WHERE r.`id` IN (1, 2);

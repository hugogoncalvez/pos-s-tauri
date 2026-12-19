ALTER TABLE `stocks`
  ADD COLUMN `refill_component_id` INT NULL AFTER `extra_cost`,
  ADD COLUMN `refill_price` DECIMAL(10, 2) NULL AFTER `refill_component_id`,
  ADD KEY `stocks_refill_component_id_idx` (`refill_component_id`),
  ADD CONSTRAINT `fk_stocks_refill_component` FOREIGN KEY (`refill_component_id`) REFERENCES `stocks` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `sales_details`
  ADD COLUMN `is_refill` TINYINT(1) NOT NULL DEFAULT 0 AFTER `line_total`,
  ADD COLUMN `refill_component_id` INT NULL AFTER `is_refill`,
  ADD COLUMN `refill_component_name` VARCHAR(255) NULL AFTER `refill_component_id`,
  ADD COLUMN `refill_quantity` DECIMAL(10, 3) NULL AFTER `refill_component_name`,
  ADD COLUMN `refill_unit_cost` DECIMAL(12, 4) NULL AFTER `refill_quantity`,
  ADD KEY `sales_details_refill_component_id_idx` (`refill_component_id`),
  ADD CONSTRAINT `fk_sales_details_refill_component` FOREIGN KEY (`refill_component_id`) REFERENCES `stocks` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `credit_note_details`
  ADD COLUMN `is_refill` TINYINT(1) NOT NULL DEFAULT 0 AFTER `reingresa_stock`,
  ADD COLUMN `refill_component_id` INT NULL AFTER `is_refill`,
  ADD COLUMN `refill_component_name` VARCHAR(255) NULL AFTER `refill_component_id`,
  ADD COLUMN `refill_quantity` DECIMAL(10, 3) NULL AFTER `refill_component_name`,
  ADD KEY `credit_note_details_refill_component_id_idx` (`refill_component_id`),
  ADD CONSTRAINT `fk_credit_note_details_refill_component` FOREIGN KEY (`refill_component_id`) REFERENCES `stocks` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;

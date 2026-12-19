ALTER TABLE `quote_details`
  ADD COLUMN `is_refill` TINYINT(1) NOT NULL DEFAULT 0 AFTER `cost`;

ALTER TABLE `quote_details`
  ADD COLUMN `base_price` DECIMAL(12, 2) NULL AFTER `is_refill`;

ALTER TABLE `quote_details`
  ADD COLUMN `refill_component_id` INT NULL AFTER `base_price`;

ALTER TABLE `quote_details`
  ADD COLUMN `refill_component_name` VARCHAR(255) NULL AFTER `refill_component_id`;

ALTER TABLE `quote_details`
  ADD COLUMN `refill_quantity` DECIMAL(12, 3) NULL AFTER `refill_component_name`;

ALTER TABLE `quote_details`
  ADD COLUMN `refill_unit_cost` DECIMAL(12, 4) NULL AFTER `refill_quantity`;

ALTER TABLE `quote_details`
  ADD INDEX `quote_details_refill_component_id_idx` (`refill_component_id`);

UPDATE `quote_details`
SET `base_price` = `unit_price`
WHERE `base_price` IS NULL;

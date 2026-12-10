-- Agrega el método de pago a los movimientos de caja.
-- Cambio aditivo: no modifica ni elimina columnas existentes.

ALTER TABLE cash_session_movements
    ADD COLUMN payment_method_id BIGINT NULL AFTER user_id;

ALTER TABLE cash_session_movements
    ADD INDEX idx_cash_session_movements_payment_method (payment_method_id);

-- Los movimientos históricos se registraban asumiendo efectivo.
UPDATE cash_session_movements
SET payment_method_id = (
    SELECT id
    FROM payments
    WHERE LOWER(method) LIKE '%efectivo%'
    ORDER BY id ASC
    LIMIT 1
)
WHERE payment_method_id IS NULL;

-- Control de abono mensual del cliente (uso exclusivo del super administrador).
-- Tablas nuevas y aditivas: no modifican tablas existentes.
-- El bloqueo queda desactivado por defecto para no afectar el uso actual.

CREATE TABLE IF NOT EXISTS abono_config (
    id INT NOT NULL AUTO_INCREMENT,
    cliente_nombre VARCHAR(255) NOT NULL DEFAULT 'Poli24',
    dia_vencimiento TINYINT NOT NULL DEFAULT 10,
    monto_mensual DECIMAL(12, 2) NOT NULL DEFAULT 0,
    bloqueo_activo BOOLEAN NOT NULL DEFAULT FALSE,
    dias_aviso TINYINT NOT NULL DEFAULT 2,
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS abono_pagos (
    id INT NOT NULL AUTO_INCREMENT,
    periodo VARCHAR(7) NOT NULL,
    fecha_vencimiento DATE NOT NULL,
    monto DECIMAL(12, 2) NOT NULL DEFAULT 0,
    pagado BOOLEAN NOT NULL DEFAULT FALSE,
    fecha_pago DATE NULL,
    metodo_pago VARCHAR(100) NULL,
    notas TEXT NULL,
    registrado_por INT NULL,
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_abono_periodo (periodo),
    KEY idx_abono_pendientes (pagado, periodo),
    CONSTRAINT fk_abono_registrado_por
        FOREIGN KEY (registrado_por) REFERENCES usuarios (id)
        ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT INTO abono_config (id, cliente_nombre, dia_vencimiento, monto_mensual, bloqueo_activo, dias_aviso)
VALUES (1, 'Poli24', 10, 0, FALSE, 2)
ON DUPLICATE KEY UPDATE id = id;

import db from "../database/db.js";
import { DataTypes } from "sequelize";

const AbonoPagoModel = db.define('abono_pagos', {
    id: {
        type: DataTypes.INTEGER,
        primaryKey: true,
        autoIncrement: true
    },
    periodo: {
        type: DataTypes.STRING(7),
        allowNull: false,
        unique: true,
        comment: 'Período mensual en formato YYYY-MM'
    },
    fecha_vencimiento: {
        type: DataTypes.DATEONLY,
        allowNull: false
    },
    monto: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false,
        defaultValue: 0
    },
    pagado: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false
    },
    fecha_pago: {
        type: DataTypes.DATEONLY,
        allowNull: true
    },
    metodo_pago: {
        type: DataTypes.STRING(100),
        allowNull: true
    },
    notas: {
        type: DataTypes.TEXT,
        allowNull: true
    },
    registrado_por: {
        type: DataTypes.INTEGER,
        allowNull: true,
        references: {
            model: 'usuarios',
            key: 'id'
        }
    }
}, {
    tableName: 'abono_pagos',
    freezeTableName: true,
    timestamps: true
});

export default AbonoPagoModel;

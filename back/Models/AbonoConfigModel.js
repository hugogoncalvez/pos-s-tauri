import db from "../database/db.js";
import { DataTypes } from "sequelize";

const AbonoConfigModel = db.define('abono_config', {
    id: {
        type: DataTypes.INTEGER,
        primaryKey: true,
        autoIncrement: true
    },
    cliente_nombre: {
        type: DataTypes.STRING,
        allowNull: false,
        defaultValue: 'Poli24'
    },
    dia_vencimiento: {
        type: DataTypes.TINYINT,
        allowNull: false,
        defaultValue: 10
    },
    monto_mensual: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false,
        defaultValue: 0
    },
    bloqueo_activo: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false
    },
    dias_aviso: {
        type: DataTypes.TINYINT,
        allowNull: false,
        defaultValue: 2
    }
}, {
    tableName: 'abono_config',
    freezeTableName: true,
    timestamps: true
});

export default AbonoConfigModel;

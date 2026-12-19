import db from "../database/db.js";
import { DataTypes } from "sequelize";

const StocksModel = db.define('stock', {
    id: {
        type: DataTypes.INTEGER,
        primaryKey: true,
        autoIncrement: true,
    },
    barcode: { type: DataTypes.STRING },
    name: { type: DataTypes.STRING },
    description: { type: DataTypes.STRING },
    price: { type: DataTypes.DECIMAL(10, 2) },
    tipo_venta: {
        type: DataTypes.ENUM('unitario', 'pesable'),
        allowNull: false,
        defaultValue: 'unitario'
    },
    permite_decimales: {
        type: DataTypes.BOOLEAN,
        allowNull: true,
        defaultValue: null,
        comment: 'Permite vender fracciones de la unidad base. NULL usa el fallback por unidad.'
    },
    cost: { type: DataTypes.DECIMAL(10, 2) },
    stock: { type: DataTypes.DECIMAL(10, 3) },
    min_stock: { type: DataTypes.DECIMAL(10, 2) },
    supplier_id: { type: DataTypes.INTEGER },
    visible: { type: DataTypes.INTEGER },
    product_type: {
        type: DataTypes.ENUM('simple', 'composite'),
        allowNull: false,
        defaultValue: 'simple'
    },
    stock_mode: {
        type: DataTypes.ENUM('stocked', 'derived'),
        allowNull: false,
        defaultValue: 'stocked'
    },
    is_sellable: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: true
    },
    is_purchasable: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: true
    },
    extra_cost: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false,
        defaultValue: 0
    },
    refill_component_id: {
        type: DataTypes.INTEGER,
        allowNull: true,
        references: {
            model: 'stocks',
            key: 'id'
        }
    },
    refill_price: {
        type: DataTypes.DECIMAL(10, 2),
        allowNull: true
    },
}, {
    timestamps: true,
    tableName: 'stocks',
    freezeTableName: true
});

export default StocksModel;
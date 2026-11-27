import { DataTypes } from 'sequelize';
import db from '../database/db.js';

const ProductionOrderModel = db.define('production_order', {
    id: {
        type: DataTypes.BIGINT,
        primaryKey: true,
        autoIncrement: true
    },
    parent_stock_id: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: {
            model: 'stocks',
            key: 'id'
        }
    },
    quantity: {
        type: DataTypes.DECIMAL(10, 3),
        allowNull: false
    },
    stock_before: {
        type: DataTypes.DECIMAL(10, 3),
        allowNull: false,
        defaultValue: 0
    },
    stock_after: {
        type: DataTypes.DECIMAL(10, 3),
        allowNull: false,
        defaultValue: 0
    },
    total_cost: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false,
        defaultValue: 0
    },
    unit_cost: {
        type: DataTypes.DECIMAL(12, 4),
        allowNull: false,
        defaultValue: 0
    },
    status: {
        type: DataTypes.STRING(20),
        allowNull: false,
        defaultValue: 'completada'
    },
    notes: {
        type: DataTypes.TEXT,
        allowNull: true
    },
    created_by_id: {
        type: DataTypes.INTEGER,
        allowNull: true,
        references: {
            model: 'usuarios',
            key: 'id'
        }
    }
}, {
    timestamps: true,
    tableName: 'production_orders',
    freezeTableName: true,
    indexes: [
        { fields: ['parent_stock_id'] },
        { fields: ['createdAt'] }
    ]
});

export default ProductionOrderModel;

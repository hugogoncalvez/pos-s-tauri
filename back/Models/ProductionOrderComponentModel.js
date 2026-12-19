import { DataTypes } from 'sequelize';
import db from '../database/db.js';

const ProductionOrderComponentModel = db.define('production_order_component', {
    id: {
        type: DataTypes.BIGINT,
        primaryKey: true,
        autoIncrement: true
    },
    production_order_id: {
        type: DataTypes.BIGINT,
        allowNull: false,
        references: {
            model: 'production_orders',
            key: 'id'
        }
    },
    component_stock_id: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: {
            model: 'stocks',
            key: 'id'
        }
    },
    component_name: {
        type: DataTypes.STRING(255),
        allowNull: false
    },
    unit_name: {
        type: DataTypes.STRING(30),
        allowNull: true
    },
    quantity: {
        type: DataTypes.DECIMAL(10, 3),
        allowNull: false
    },
    waste_percent: {
        type: DataTypes.DECIMAL(5, 2),
        allowNull: false,
        defaultValue: 0
    },
    unit_cost: {
        type: DataTypes.DECIMAL(12, 4),
        allowNull: false,
        defaultValue: 0
    },
    total_cost: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false,
        defaultValue: 0
    }
}, {
    timestamps: true,
    tableName: 'production_order_components',
    freezeTableName: true,
    indexes: [
        { fields: ['production_order_id'] },
        { fields: ['component_stock_id'] }
    ]
});

export default ProductionOrderComponentModel;

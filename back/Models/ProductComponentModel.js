import { DataTypes } from 'sequelize';
import db from '../database/db.js';

const ProductComponentModel = db.define('product_component', {
    id: {
        type: DataTypes.INTEGER,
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
    component_stock_id: {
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
    waste_percent: {
        type: DataTypes.DECIMAL(5, 2),
        allowNull: false,
        defaultValue: 0
    }
}, {
    timestamps: true,
    tableName: 'product_components',
    freezeTableName: true,
    indexes: [
        { unique: true, fields: ['parent_stock_id', 'component_stock_id'] },
        { fields: ['component_stock_id'] }
    ]
});

export default ProductComponentModel;

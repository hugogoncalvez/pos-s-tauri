import { Op } from 'sequelize';
import db from '../database/db.js';
import {
    ProductionOrderComponentModel,
    ProductionOrderModel,
    StockModel,
    UnitModel,
    UsuarioModel
} from '../database/associations.js';
import { logAudit } from '../middleware/auditMiddleware.js';
import {
    RecipeValidationError,
    calculateRequirements,
    getRecipeForStock,
    roundMoney,
    roundQuantity,
    stockAllowsDecimalQuantity,
    validateProductionAvailability
} from '../services/productComponentService.js';

export const produceComposite = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const parentStockId = Number(req.params.id);
        const quantity = Number(req.body.quantity);
        const notes = req.body.notes ? String(req.body.notes).trim() : null;

        if (!Number.isInteger(parentStockId) || parentStockId <= 0) {
            throw new RecipeValidationError('Producto inválido.');
        }
        if (!Number.isFinite(quantity) || quantity <= 0) {
            throw new RecipeValidationError('La cantidad a producir debe ser mayor a cero.');
        }

        const parent = await StockModel.findByPk(parentStockId, {
            include: [{ model: UnitModel, as: 'unit', attributes: ['id', 'name', 'abreviatura'], required: false }],
            transaction,
            lock: transaction.LOCK.UPDATE
        });
        if (!parent) {
            throw new RecipeValidationError('Producto no encontrado.', 404);
        }
        if (parent.product_type !== 'composite') {
            throw new RecipeValidationError('El producto no es compuesto.');
        }
        if (parent.stock_mode !== 'stocked') {
            throw new RecipeValidationError('La producción de compuestos derivados estará disponible en la fase 2.');
        }
        if (!stockAllowsDecimalQuantity(parent) && !Number.isInteger(quantity)) {
            throw new RecipeValidationError(`${parent.name} requiere una cantidad entera.`);
        }

        const recipe = await getRecipeForStock(parentStockId, transaction, true);
        if (recipe.length === 0) {
            throw new RecipeValidationError('El producto compuesto no tiene una receta cargada.');
        }

        const componentIds = [...new Set(recipe.map(item => Number(item.component_stock_id)))];
        const componentStocks = await StockModel.findAll({
            where: { id: { [Op.in]: componentIds } },
            include: [{ model: UnitModel, as: 'unit', attributes: ['id', 'name', 'abreviatura'], required: false }],
            order: [['id', 'ASC']],
            transaction,
            lock: transaction.LOCK.UPDATE
        });
        const componentById = new Map(componentStocks.map(stock => [Number(stock.id), stock]));
        const missingIds = componentIds.filter(id => !componentById.has(id));
        if (missingIds.length > 0) {
            throw new RecipeValidationError(`No se encontraron los insumos: ${missingIds.join(', ')}.`);
        }

        const lockedRecipe = recipe.map(item => {
            const plain = item.get({ plain: true });
            const component = componentById.get(Number(plain.component_stock_id));
            plain.component = component ? component.get({ plain: true }) : null;
            return plain;
        });

        const requirements = calculateRequirements(lockedRecipe, quantity);
        validateProductionAvailability(requirements);

        const totalCost = roundMoney(
            requirements.reduce((sum, requirement) => sum + requirement.total_cost, 0)
            + (Number(parent.extra_cost) || 0) * quantity
        );
        const unitCost = Number((totalCost / quantity).toFixed(4));
        const stockBefore = Number(parent.stock) || 0;
        const stockAfter = roundQuantity(stockBefore + quantity);
        const costBase = Math.max(stockBefore, 0);
        const newCost = roundMoney(
            costBase + quantity > 0
                ? ((costBase * (Number(parent.cost) || 0)) + totalCost) / (costBase + quantity)
                : totalCost / quantity
        );

        for (const requirement of requirements) {
            await StockModel.decrement('stock', {
                by: requirement.quantity,
                where: { id: requirement.component.id },
                transaction
            });
        }

        await parent.update({
            stock: stockAfter,
            cost: newCost
        }, { transaction });

        const productionOrder = await ProductionOrderModel.create({
            parent_stock_id: parent.id,
            quantity,
            stock_before: stockBefore,
            stock_after: stockAfter,
            total_cost: totalCost,
            unit_cost: unitCost,
            status: 'completada',
            notes,
            created_by_id: req.usuario?.id || null
        }, { transaction });

        await ProductionOrderComponentModel.bulkCreate(requirements.map(requirement => ({
            production_order_id: productionOrder.id,
            component_stock_id: requirement.component.id,
            component_name: requirement.component.name,
            unit_name: requirement.component.unit?.abreviatura || requirement.component.unit?.name || null,
            quantity: requirement.quantity,
            waste_percent: requirement.waste_percent,
            unit_cost: requirement.unit_cost,
            total_cost: requirement.total_cost
        })), { transaction });

        await transaction.commit();

        void logAudit({
            user_id: req.usuario?.id || null,
            action: 'PRODUCIR_PRODUCTO_COMPUESTO',
            entity_type: 'stock',
            entity_id: parent.id,
            new_values: {
                production_order_id: productionOrder.id,
                quantity,
                stock_before: stockBefore,
                stock_after: stockAfter,
                total_cost: totalCost,
                unit_cost: unitCost,
                components: requirements.map(requirement => ({
                    stock_id: requirement.component.id,
                    name: requirement.component.name,
                    quantity: requirement.quantity
                }))
            },
            details: `Se produjeron ${quantity} ${parent.name} (orden #${productionOrder.id}).`
        }, req);

        res.status(201).json({
            message: 'Producción registrada correctamente',
            production_order: productionOrder.toJSON(),
            stock: stockAfter,
            cost: newCost,
            total_cost: totalCost,
            unit_cost: unitCost
        });
    } catch (error) {
        await transaction.rollback();
        console.error('Error en produceComposite:', error);
        res.status(error.statusCode || 500).json({
            message: error.statusCode ? error.message : `Error al registrar la producción: ${error.message}`
        });
    }
};

export const getProductionOrders = async (req, res) => {
    try {
        const { page = 1, limit = 20, stock_id } = req.query;
        const parsedPage = Math.max(parseInt(page, 10) || 1, 1);
        const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
        const where = stock_id ? { parent_stock_id: Number(stock_id) } : {};

        const { count, rows } = await ProductionOrderModel.findAndCountAll({
            where,
            include: [
                {
                    model: StockModel,
                    as: 'parent',
                    attributes: ['id', 'name', 'stock', 'cost', 'tipo_venta', 'permite_decimales']
                },
                {
                    model: ProductionOrderComponentModel,
                    as: 'components'
                },
                {
                    model: UsuarioModel,
                    as: 'created_by_user',
                    attributes: ['id', 'username'],
                    required: false
                }
            ],
            order: [['createdAt', 'DESC']],
            limit: parsedLimit,
            offset: (parsedPage - 1) * parsedLimit,
            distinct: true
        });

        res.json({
            orders: rows,
            pagination: {
                total: count,
                page: parsedPage,
                limit: parsedLimit,
                totalPages: Math.ceil(count / parsedLimit)
            }
        });
    } catch (error) {
        console.error('Error en getProductionOrders:', error);
        res.status(500).json({ message: error.message });
    }
};

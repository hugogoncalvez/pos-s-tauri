import { Op } from 'sequelize';
import { ProductComponentModel, StockModel, UnitModel } from '../database/associations.js';

const DECIMAL_UNIT_NAMES = new Set([
    'kilogramo',
    'litro',
    'metro cúbico',
    'metro cubico',
    'metro lineal',
    'metro'
]);

export class RecipeValidationError extends Error {
    constructor(message, statusCode = 400) {
        super(message);
        this.name = 'RecipeValidationError';
        this.statusCode = statusCode;
    }
}

export const roundQuantity = (value) => Math.round((Number(value) + Number.EPSILON) * 1000) / 1000;
export const roundMoney = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

export const stockAllowsDecimalQuantity = (stockItem) => {
    const flag = stockItem?.permite_decimales;
    if (flag !== null && flag !== undefined) {
        return flag === true || Number(flag) === 1;
    }
    const unitName = String(stockItem?.unit?.name || stockItem?.unitName || '')
        .trim()
        .toLowerCase();
    return stockItem?.tipo_venta === 'pesable' || DECIMAL_UNIT_NAMES.has(unitName);
};

export const normalizeRecipeComponents = (rawComponents) => {
    if (rawComponents === undefined || rawComponents === null) return [];
    if (!Array.isArray(rawComponents)) {
        throw new RecipeValidationError('La receta debe ser una lista de insumos.');
    }

    const seen = new Set();
    return rawComponents.map((raw, index) => {
        const componentStockId = Number(raw?.component_stock_id ?? raw?.stock_id ?? raw?.id);
        const quantity = Number(raw?.quantity);
        const rawWaste = raw?.waste_percent;
        const wastePercent = rawWaste === undefined || rawWaste === null || rawWaste === ''
            ? 0
            : Number(rawWaste);

        if (!Number.isInteger(componentStockId) || componentStockId <= 0) {
            throw new RecipeValidationError(`El insumo ${index + 1} no tiene un producto válido.`);
        }
        if (!Number.isFinite(quantity) || quantity <= 0) {
            throw new RecipeValidationError(`La cantidad del insumo ${index + 1} debe ser mayor a cero.`);
        }
        if (!Number.isFinite(wastePercent) || wastePercent < 0 || wastePercent > 100) {
            throw new RecipeValidationError(`La merma del insumo ${index + 1} debe estar entre 0 y 100.`);
        }
        if (seen.has(componentStockId)) {
            throw new RecipeValidationError('No se puede repetir un insumo en la receta.');
        }
        seen.add(componentStockId);

        return {
            component_stock_id: componentStockId,
            quantity: roundQuantity(quantity),
            waste_percent: Number(wastePercent.toFixed(2))
        };
    });
};

export const validateRecipeComponents = async ({
    parentStockId = null,
    components,
    transaction = null,
    lock = false,
    requireAtLeastOne = true
}) => {
    const normalized = normalizeRecipeComponents(components);
    if (requireAtLeastOne && normalized.length === 0) {
        throw new RecipeValidationError('Un producto compuesto debe tener al menos un insumo en su receta.');
    }
    if (normalized.length === 0) {
        return { components: normalized, stockById: new Map() };
    }

    const ids = [...new Set(normalized.map(component => component.component_stock_id))];
    const componentStocks = await StockModel.findAll({
        where: { id: { [Op.in]: ids } },
        include: [{ model: UnitModel, as: 'unit', attributes: ['id', 'name', 'abreviatura'], required: false }],
        transaction,
        ...(lock && transaction ? { lock: transaction.LOCK.UPDATE } : {})
    });

    const stockById = new Map(componentStocks.map(stock => [Number(stock.id), stock]));
    const missingIds = ids.filter(id => !stockById.has(Number(id)));
    if (missingIds.length > 0) {
        throw new RecipeValidationError(`No se encontraron los insumos: ${missingIds.join(', ')}.`);
    }

    for (const component of normalized) {
        const stock = stockById.get(Number(component.component_stock_id));
        if (parentStockId !== null && Number(parentStockId) === Number(stock.id)) {
            throw new RecipeValidationError('Un producto compuesto no puede incluirse a sí mismo como insumo.');
        }
        if (stock.product_type === 'composite') {
            throw new RecipeValidationError(`El insumo ${stock.name} es compuesto. En esta etapa la receta solo admite productos simples.`);
        }
    }

    return { components: normalized, stockById };
};

export const normalizeRefillConfiguration = ({
    productType,
    refillComponentId,
    refillPrice,
    components
}) => {
    if (productType !== 'composite') {
        return { refill_component_id: null, refill_price: null };
    }

    const rawComponentId = refillComponentId;
    const hasComponent = rawComponentId !== undefined
        && rawComponentId !== null
        && String(rawComponentId).trim() !== '';

    if (!hasComponent) {
        return { refill_component_id: null, refill_price: null };
    }

    const componentId = Number(rawComponentId);
    if (!Number.isInteger(componentId) || componentId <= 0) {
        throw new RecipeValidationError('El insumo refill seleccionado no es válido.');
    }

    const componentIds = new Set(
        (components || []).map(component => Number(component.component_stock_id))
    );
    if (!componentIds.has(componentId)) {
        throw new RecipeValidationError('El insumo refill debe pertenecer a la receta del producto.');
    }

    if (refillPrice === undefined || refillPrice === null || String(refillPrice).trim() === '') {
        throw new RecipeValidationError('El precio refill es obligatorio cuando se selecciona un insumo refill.');
    }

    const normalizedPrice = Number(refillPrice);
    if (!Number.isFinite(normalizedPrice) || normalizedPrice < 0) {
        throw new RecipeValidationError('El precio refill debe ser un número mayor o igual a cero.');
    }

    return {
        refill_component_id: componentId,
        refill_price: roundMoney(normalizedPrice)
    };
};

export const replaceRecipe = async ({ parentStockId, components, transaction }) => {
    await ProductComponentModel.destroy({
        where: { parent_stock_id: parentStockId },
        transaction
    });

    if (Array.isArray(components) && components.length > 0) {
        await ProductComponentModel.bulkCreate(
            components.map(component => ({
                parent_stock_id: parentStockId,
                component_stock_id: component.component_stock_id,
                quantity: component.quantity,
                waste_percent: component.waste_percent
            })),
            { transaction }
        );
    }
};

export const getRecipeForStock = async (stockId, transaction = null, lock = false) => {
    return ProductComponentModel.findAll({
        where: { parent_stock_id: stockId },
        include: [{
            model: StockModel,
            as: 'component',
            include: [{ model: UnitModel, as: 'unit', attributes: ['id', 'name', 'abreviatura'], required: false }]
        }],
        order: [['id', 'ASC']],
        transaction,
        ...(lock && transaction ? { lock: transaction.LOCK.UPDATE } : {})
    });
};

export const calculateRequirements = (recipe, quantity) => {
    return recipe.map(item => {
        const component = item.component;
        const baseQuantity = Number(item.quantity) * Number(quantity);
        const wastePercent = Number(item.waste_percent) || 0;
        const required = roundQuantity(baseQuantity * (1 + (wastePercent / 100)));
        const unitCost = Number(component?.cost ?? 0);
        return {
            component,
            base_quantity: roundQuantity(baseQuantity),
            quantity: required,
            waste_percent: wastePercent,
            unit_cost: unitCost,
            total_cost: roundMoney(required * unitCost)
        };
    });
};

export const validateProductionAvailability = (requirements) => {
    const errors = [];
    for (const requirement of requirements) {
        const component = requirement.component;
        if (!component) continue;
        const available = Number(component.stock) || 0;
        const unit = component.unit?.abreviatura || component.unit?.name || '';
        const unitSuffix = unit ? ` ${unit}` : '';
        if (available < requirement.quantity) {
            errors.push(`${component.name}: disponible ${available}${unitSuffix}, necesario ${requirement.quantity}${unitSuffix}`);
            continue;
        }
        if (!stockAllowsDecimalQuantity(component) && !Number.isInteger(requirement.quantity)) {
            errors.push(`${component.name} requiere una cantidad entera para producir`);
        }
    }
    if (errors.length > 0) {
        throw new RecipeValidationError(`No hay stock suficiente de insumos: ${errors.join('; ')}`);
    }
};

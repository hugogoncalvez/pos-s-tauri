const DECIMAL_UNIT_NAMES = new Set([
    'kilogramo',
    'litro',
    'metro cúbico',
    'metro cubico',
    'metro lineal',
    'metro'
]);

export const roundProductionQuantity = (value) => {
    const number = Number(value);
    return Number.isFinite(number) ? Number(number.toFixed(3)) : 0;
};

export const isStockedComposite = (product) => (
    product?.product_type === 'composite' && product?.stock_mode !== 'derived'
);

export const allowsDecimalProductionQuantity = (product) => {
    const flag = product?.permite_decimales;
    if (flag !== null && flag !== undefined) {
        return flag === true || Number(flag) === 1;
    }
    const unitName = String(product?.unitName || product?.unit?.name || '').trim().toLowerCase();
    return product?.tipo_venta === 'pesable' || DECIMAL_UNIT_NAMES.has(unitName);
};

export const getProductionQuantityNeeded = (requested, available) => {
    const requestedQuantity = Number(requested);
    if (!Number.isFinite(requestedQuantity) || requestedQuantity <= 0) return 0;
    const availableQuantity = Number(available);
    if (!Number.isFinite(availableQuantity)) return roundProductionQuantity(requestedQuantity);
    return Math.max(0, roundProductionQuantity(requestedQuantity - availableQuantity));
};

export const buildProductionRequirements = (components, quantity) => {
    const productionQuantity = Number(quantity);
    if (!Number.isFinite(productionQuantity) || productionQuantity <= 0) return [];

    return (components || []).map((component) => {
        const componentData = component?.component || {};
        const perUnit = Number(component?.quantity) || 0;
        const wastePercent = Number(component?.waste_percent) || 0;
        const required = roundProductionQuantity(
            perUnit * productionQuantity * (1 + (wastePercent / 100))
        );
        const rawAvailable = componentData.stock;
        const available = rawAvailable === null || rawAvailable === undefined || rawAvailable === ''
            ? null
            : Number(rawAvailable);
        const hasAvailable = available !== null && Number.isFinite(available);
        const missing = hasAvailable ? Math.max(0, roundProductionQuantity(required - available)) : 0;

        return {
            id: Number(component?.component_stock_id ?? componentData.id),
            name: componentData.name || `Producto #${component?.component_stock_id}`,
            required,
            available: hasAvailable ? available : null,
            missing,
            unit: componentData.unit?.abreviatura || componentData.unit?.name || ''
        };
    });
};

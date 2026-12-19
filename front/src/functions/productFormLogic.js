const normalizeText = (value) => (
    value === null || value === undefined ? '' : String(value).trim()
);

const normalizeNumber = (value) => {
    if (value === null || value === undefined || String(value).trim() === '') return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
};

const normalizeBool = (value) => (
    value === true || value === 1 || value === '1' || value === 'true'
);

const normalizeNullableBool = (value) => (
    value === null || value === undefined || value === '' ? null : normalizeBool(value)
);

const normalizePresentation = (presentation) => ({
    name: normalizeText(presentation?.name),
    quantity: normalizeNumber(presentation?.quantity_in_base_units),
    price: normalizeNumber(presentation?.price),
    barcode: normalizeText(presentation?.barcode)
});

const normalizeComponent = (component) => ({
    component_stock_id: normalizeNumber(component?.component_stock_id),
    quantity: normalizeNumber(component?.quantity) ?? 0,
    waste_percent: normalizeNumber(component?.waste_percent) ?? 0
});

const compareJson = (left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right));

export const normalizePresentations = (presentations) => (
    (Array.isArray(presentations) ? presentations : [])
        .map(normalizePresentation)
        .sort(compareJson)
);

export const normalizeComponents = (components) => (
    (Array.isArray(components) ? components : [])
        .map(normalizeComponent)
        .sort((left, right) => (
            (left.component_stock_id ?? 0) - (right.component_stock_id ?? 0)
            || compareJson(left, right)
        ))
);

const TEXT_FIELDS = ['name', 'description', 'barcode', 'tipo_venta', 'product_type', 'stock_mode'];
const NUMBER_FIELDS = ['price', 'cost', 'stock', 'min_stock', 'supplier_id', 'category_id', 'units_id', 'refill_component_id', 'refill_price'];
const BOOL_FIELDS = ['is_sellable', 'is_purchasable'];

export const isProductFormDirty = ({ values, product, presentations, components }) => {
    if (!product?.id || !values) return false;

    for (const field of TEXT_FIELDS) {
        if (normalizeText(values[field]) !== normalizeText(product[field])) return true;
    }

    for (const field of NUMBER_FIELDS) {
        if (normalizeNumber(values[field]) !== normalizeNumber(product[field])) return true;
    }

    if ((normalizeNumber(values.extra_cost) ?? 0) !== (normalizeNumber(product.extra_cost) ?? 0)) return true;

    for (const field of BOOL_FIELDS) {
        if (normalizeBool(values[field]) !== normalizeBool(product[field])) return true;
    }

    if (normalizeNullableBool(values.permite_decimales) !== normalizeNullableBool(product.permite_decimales)) return true;

    const currentPresentations = normalizePresentations(presentations);
    const originalPresentations = normalizePresentations(product.presentations);
    if (JSON.stringify(currentPresentations) !== JSON.stringify(originalPresentations)) return true;

    const currentComponents = normalizeComponents(components);
    const originalComponents = normalizeComponents(product.components);
    if (JSON.stringify(currentComponents) !== JSON.stringify(originalComponents)) return true;

    return false;
};

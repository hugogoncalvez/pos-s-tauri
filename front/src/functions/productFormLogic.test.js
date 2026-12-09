import test from 'node:test';
import assert from 'node:assert/strict';
import { isProductFormDirty } from './productFormLogic.js';

const baseProduct = {
    id: 150109,
    name: 'Arena Mediana BOLSON',
    description: null,
    barcode: null,
    price: '35000.00',
    cost: '11700.00',
    stock: '-49.000',
    min_stock: '0.00',
    supplier_id: 90001,
    category_id: 28,
    units_id: 1,
    is_sellable: true,
    is_purchasable: true,
    tipo_venta: 'unitario',
    permite_decimales: null,
    extra_cost: '0.00',
    product_type: 'simple',
    stock_mode: 'stocked',
    refill_component_id: null,
    refill_price: null,
    presentations: [],
    components: []
};

const baseValues = { ...baseProduct };

test('no marca cambios cuando el formulario no fue modificado', () => {
    assert.equal(isProductFormDirty({
        values: baseValues,
        product: baseProduct,
        presentations: [],
        components: []
    }), false);
});

test('ignora diferencias de formato numerico y null versus vacio', () => {
    assert.equal(isProductFormDirty({
        values: {
            ...baseValues,
            name: '  Arena Mediana BOLSON  ',
            price: '35000',
            cost: '11700',
            stock: '-49',
            description: '',
            barcode: ''
        },
        product: baseProduct,
        presentations: [],
        components: []
    }), false);
});

test('trata null y vacio como equivalentes en campos opcionales', () => {
    const product = { ...baseProduct, description: null, barcode: null, supplier_id: null };
    assert.equal(isProductFormDirty({
        values: { ...baseValues, description: '', barcode: '', supplier_id: '' },
        product,
        presentations: [],
        components: []
    }), false);
});

test('detecta cambios en campos del producto', () => {
    assert.equal(isProductFormDirty({
        values: { ...baseValues, name: 'Arena Mediana BOLSON editada' },
        product: baseProduct,
        presentations: [],
        components: []
    }), true);
});

test('detecta el cambio a producto compuesto', () => {
    assert.equal(isProductFormDirty({
        values: { ...baseValues, product_type: 'composite' },
        product: baseProduct,
        presentations: [],
        components: []
    }), true);
});

test('detecta cambios en presentaciones sin importar el orden', () => {
    const presentations = [
        { id: 1, name: 'Bolsa 1 m3', quantity_in_base_units: '1.000', price: '100.00', barcode: null },
        { id: 2, name: 'Bolsa 2 m3', quantity_in_base_units: '2.000', price: '200.00', barcode: null }
    ];
    const product = { ...baseProduct, presentations };

    assert.equal(isProductFormDirty({
        values: baseValues,
        product,
        presentations: [...presentations].reverse(),
        components: []
    }), false);

    assert.equal(isProductFormDirty({
        values: baseValues,
        product,
        presentations: [{ ...presentations[0], price: '150.00' }, presentations[1]],
        components: []
    }), true);
});

test('detecta cambios en la receta sin importar el orden', () => {
    const components = [
        { component_stock_id: 1020106, quantity: '1.000', waste_percent: '0.00', component: { name: 'Bolzon de lona' } },
        { component_stock_id: 1020107, quantity: '2.000', waste_percent: '5.00', component: { name: 'Otro' } }
    ];
    const product = { ...baseProduct, product_type: 'composite', components };

    assert.equal(isProductFormDirty({
        values: { ...baseValues, product_type: 'composite' },
        product,
        presentations: [],
        components: [...components].reverse()
    }), false);

    assert.equal(isProductFormDirty({
        values: { ...baseValues, product_type: 'composite' },
        product,
        presentations: [],
        components: [{ ...components[0], quantity: 3 }, components[1]]
    }), true);
});

test('detecta cambios de refill y permite_decimales', () => {
    assert.equal(isProductFormDirty({
        values: { ...baseValues, refill_component_id: 1020106, refill_price: '500' },
        product: baseProduct,
        presentations: [],
        components: []
    }), true);

    assert.equal(isProductFormDirty({
        values: { ...baseValues, permite_decimales: false },
        product: baseProduct,
        presentations: [],
        components: []
    }), true);
});

test('un producto nuevo no se considera modificado contra una base inexistente', () => {
    assert.equal(isProductFormDirty({
        values: { name: 'Nuevo' },
        product: null,
        presentations: [],
        components: []
    }), false);
});

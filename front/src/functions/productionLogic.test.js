import test from 'node:test';
import assert from 'node:assert/strict';
import {
    allowsDecimalProductionQuantity,
    buildProductionRequirements,
    getProductionQuantityNeeded,
    isStockedComposite
} from './productionLogic.js';

test('identifica compuestos almacenados y descarta derivados y simples', () => {
    assert.equal(isStockedComposite({ product_type: 'composite', stock_mode: 'stocked' }), true);
    assert.equal(isStockedComposite({ product_type: 'composite' }), true);
    assert.equal(isStockedComposite({ product_type: 'composite', stock_mode: 'derived' }), false);
    assert.equal(isStockedComposite({ product_type: 'simple', stock_mode: 'stocked' }), false);
    assert.equal(isStockedComposite(null), false);
});

test('sugiere producir solo lo que falta según el stock disponible', () => {
    assert.equal(getProductionQuantityNeeded(5, 0), 5);
    assert.equal(getProductionQuantityNeeded(5, 2), 3);
    assert.equal(getProductionQuantityNeeded(5, 5), 0);
    assert.equal(getProductionQuantityNeeded(5, 7), 0);
    assert.equal(getProductionQuantityNeeded(5, -1), 6);
    assert.equal(getProductionQuantityNeeded(5, null), 5);
    assert.equal(getProductionQuantityNeeded(0, 3), 0);
});

test('calcula requerimientos de insumos con merma y faltantes', () => {
    const requirements = buildProductionRequirements([
        {
            component_stock_id: 4,
            quantity: 2,
            waste_percent: 10,
            component: { id: 4, name: 'Arena', stock: 10, unit: { abreviatura: 'm3' } }
        },
        {
            component_stock_id: 7,
            quantity: 1,
            waste_percent: 0,
            component: { id: 7, name: 'Bolsa', stock: 1, unit: { name: 'Unidad' } }
        }
    ], 3);

    assert.deepEqual(requirements, [
        { id: 4, name: 'Arena', required: 6.6, available: 10, missing: 0, unit: 'm3' },
        { id: 7, name: 'Bolsa', required: 3, available: 1, missing: 2, unit: 'Unidad' }
    ]);
});

test('marca disponibilidad desconocida sin inventar faltantes', () => {
    const [requirement] = buildProductionRequirements([
        { component_stock_id: 9, quantity: 1, component: { id: 9, name: 'Insumo', stock: null } }
    ], 1);

    assert.equal(requirement.available, null);
    assert.equal(requirement.missing, 0);
});

test('determina si el producto admite cantidades decimales', () => {
    assert.equal(allowsDecimalProductionQuantity({ permite_decimales: true }), true);
    assert.equal(allowsDecimalProductionQuantity({ permite_decimales: 1 }), true);
    assert.equal(allowsDecimalProductionQuantity({ permite_decimales: false }), false);
    assert.equal(allowsDecimalProductionQuantity({ tipo_venta: 'pesable' }), true);
    assert.equal(allowsDecimalProductionQuantity({ unitName: 'kilogramo' }), true);
    assert.equal(allowsDecimalProductionQuantity({ unitName: 'Unidad' }), false);
});

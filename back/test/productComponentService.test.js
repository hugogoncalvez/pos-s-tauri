import test, { after } from 'node:test';
import assert from 'node:assert/strict';

process.env.DOTENV_CONFIG_QUIET = 'true';

const {
    RecipeValidationError,
    calculateRequirements,
    normalizeRecipeComponents,
    normalizeRefillConfiguration,
    roundMoney,
    roundQuantity,
    stockAllowsDecimalQuantity,
    validateProductionAvailability
} = await import('../services/productComponentService.js');
const { default: db } = await import('../database/db.js');

after(async () => {
    await db.close();
});

test('normaliza cantidades y mermas de una receta', () => {
    assert.deepEqual(normalizeRecipeComponents([
        { stock_id: '4', quantity: '2.3456', waste_percent: '10.556' },
        { component_stock_id: 7, quantity: 1, waste_percent: null }
    ]), [
        { component_stock_id: 4, quantity: 2.346, waste_percent: 10.56 },
        { component_stock_id: 7, quantity: 1, waste_percent: 0 }
    ]);
});

test('rechaza recetas inválidas y componentes repetidos', () => {
    assert.throws(
        () => normalizeRecipeComponents({ component_stock_id: 1, quantity: 1 }),
        RecipeValidationError
    );
    assert.throws(
        () => normalizeRecipeComponents([{ component_stock_id: 0, quantity: 1 }]),
        /no tiene un producto válido/
    );
    assert.throws(
        () => normalizeRecipeComponents([{ component_stock_id: 1, quantity: 0 }]),
        /debe ser mayor a cero/
    );
    assert.throws(
        () => normalizeRecipeComponents([{ component_stock_id: 1, quantity: 1, waste_percent: 101 }]),
        /debe estar entre 0 y 100/
    );
    assert.throws(
        () => normalizeRecipeComponents([
            { component_stock_id: 1, quantity: 1 },
            { component_stock_id: 1, quantity: 2 }
        ]),
        /No se puede repetir un insumo/
    );
});

test('normaliza la configuración refill solo para productos compuestos', () => {
    assert.deepEqual(normalizeRefillConfiguration({
        productType: 'simple',
        refillComponentId: 9,
        refillPrice: 500,
        components: [{ component_stock_id: 9 }]
    }), { refill_component_id: null, refill_price: null });

    assert.deepEqual(normalizeRefillConfiguration({
        productType: 'composite',
        refillComponentId: null,
        refillPrice: null,
        components: []
    }), { refill_component_id: null, refill_price: null });

    assert.deepEqual(normalizeRefillConfiguration({
        productType: 'composite',
        refillComponentId: '9',
        refillPrice: '1250.555',
        components: [{ component_stock_id: 9 }]
    }), { refill_component_id: 9, refill_price: 1250.56 });
});

test('rechaza configuraciones refill incompletas o inválidas', () => {
    assert.throws(() => normalizeRefillConfiguration({
        productType: 'composite',
        refillComponentId: 9,
        refillPrice: 100,
        components: [{ component_stock_id: 3 }]
    }), /debe pertenecer a la receta/);

    assert.throws(() => normalizeRefillConfiguration({
        productType: 'composite',
        refillComponentId: 9,
        refillPrice: '',
        components: [{ component_stock_id: 9 }]
    }), /precio refill es obligatorio/);

    assert.throws(() => normalizeRefillConfiguration({
        productType: 'composite',
        refillComponentId: 9,
        refillPrice: -1,
        components: [{ component_stock_id: 9 }]
    }), /mayor o igual a cero/);
});

test('determina si un insumo admite cantidades decimales', () => {
    assert.equal(stockAllowsDecimalQuantity({ permite_decimales: true }), true);
    assert.equal(stockAllowsDecimalQuantity({ permite_decimales: 1 }), true);
    assert.equal(stockAllowsDecimalQuantity({ permite_decimales: false, tipo_venta: 'pesable' }), false);
    assert.equal(stockAllowsDecimalQuantity({ permite_decimales: null, tipo_venta: 'pesable' }), true);
    assert.equal(stockAllowsDecimalQuantity({ unit: { name: 'kilogramo' } }), true);
    assert.equal(stockAllowsDecimalQuantity({ unit: { name: 'Unidad' } }), false);
});

test('calcula requerimientos y costos con merma', () => {
    const [requirement] = calculateRequirements([
        {
            component: { name: 'Envase', cost: 1000, stock: 10 },
            quantity: 2,
            waste_percent: 10
        }
    ], 3);

    assert.equal(requirement.base_quantity, 6);
    assert.equal(requirement.quantity, 6.6);
    assert.equal(requirement.total_cost, 6600);
    assert.equal(roundQuantity(requirement.quantity), 6.6);
    assert.equal(roundMoney(requirement.total_cost), 6600);
});

test('valida disponibilidad y cantidades enteras para producción', () => {
    assert.doesNotThrow(() => validateProductionAvailability([
        { component: { name: 'Envase', stock: 10, permite_decimales: false }, quantity: 2 }
    ]));

    assert.throws(() => validateProductionAvailability([
        { component: { name: 'Envase', stock: 1, permite_decimales: false }, quantity: 2 }
    ]), /No hay stock suficiente de insumos/);

    assert.throws(() => validateProductionAvailability([
        { component: { name: 'Envase', stock: 10, permite_decimales: false }, quantity: 1.5 }
    ]), /requiere una cantidad entera/);
});

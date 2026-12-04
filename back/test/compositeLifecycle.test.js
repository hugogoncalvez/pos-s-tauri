import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { setupTestDatabase } from '../test-support/dbHarness.js';

let harness;
let setupError;

try {
    harness = await setupTestDatabase();
} catch (error) {
    setupError = error;
}

after(async () => {
    if (!harness) return;
    const { default: db } = await import('../database/db.js');
    await db.close();
    await harness.teardown();
});

const createResponse = () => {
    const response = {
        statusCode: 200,
        body: undefined,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        }
    };
    return response;
};

const createRequest = ({ body = {}, params = {}, usuario } = {}) => ({
    body,
    params,
    usuario,
    ip: '127.0.0.1',
    sessionID: 'test-session',
    get: () => 'node-test'
});

const withoutErrorLogs = async (callback) => {
    const originalError = console.error;
    console.error = () => {};
    try {
        return await callback();
    } finally {
        console.error = originalError;
    }
};

test('alta de producto compuesto, receta y producción', {
    skip: setupError ? `MySQL no disponible: ${setupError.message}` : false
}, async () => {
    const { UsuarioModel, StockModel, ProductComponentModel, ProductionOrderModel, ProductionOrderComponentModel } =
        await import('../database/associations.js');
    const { createStocks } = await import('../controllers/Controller.js');
    const { produceComposite } = await import('../controllers/productionController.js');

    const user = await UsuarioModel.create({
        nombre: 'Producción Test',
        username: 'produccion_test',
        password: 'test',
        activo: true
    });
    const component = await StockModel.create({
        name: 'Insumo Producción Test',
        price: 0,
        cost: 1000,
        stock: 10,
        tipo_venta: 'pesable',
        permite_decimales: true,
        product_type: 'simple',
        stock_mode: 'stocked',
        is_sellable: false,
        is_purchasable: true,
        extra_cost: 0,
        visible: 1
    });

    const createResponseResult = createResponse();
    await createStocks(createRequest({
        body: {
            name: 'Producto Compuesto Test',
            barcode: 'TEST-COMPOSITE-1',
            price: 5000,
            cost: 500,
            stock: 1,
            tipo_venta: 'unitario',
            permite_decimales: false,
            product_type: 'composite',
            stock_mode: 'stocked',
            is_sellable: true,
            is_purchasable: true,
            extra_cost: 0,
            components: [{ component_stock_id: component.id, quantity: 2, waste_percent: 10 }],
            refill_component_id: component.id,
            refill_price: 1500
        }
    }), createResponseResult);

    assert.equal(createResponseResult.statusCode, 201);
    assert.ok(createResponseResult.body.product.id);

    const productId = createResponseResult.body.product.id;
    const product = await StockModel.findByPk(productId);
    const recipe = await ProductComponentModel.findOne({
        where: { parent_stock_id: productId }
    });

    assert.equal(product.product_type, 'composite');
    assert.equal(Number(product.refill_component_id), component.id);
    assert.equal(Number(product.refill_price), 1500);
    assert.ok(recipe);
    assert.equal(Number(recipe.component_stock_id), component.id);
    assert.equal(Number(recipe.quantity), 2);
    assert.equal(Number(recipe.waste_percent), 10);

    const productionResponse = createResponse();
    await produceComposite(createRequest({
        params: { id: productId },
        body: { quantity: 3, notes: 'Producción de prueba' },
        usuario: { id: user.id }
    }), productionResponse);

    assert.equal(productionResponse.statusCode, 201);
    assert.equal(Number(productionResponse.body.stock), 4);
    assert.equal(Number(productionResponse.body.total_cost), 6600);
    assert.equal(Number(productionResponse.body.unit_cost), 2200);
    assert.equal(Number(productionResponse.body.cost), 1775);
    assert.equal(Number((await StockModel.findByPk(component.id)).stock), 3.4);

    const order = await ProductionOrderModel.findByPk(productionResponse.body.production_order.id);
    const orderComponent = await ProductionOrderComponentModel.findOne({
        where: { production_order_id: order.id }
    });

    assert.ok(order);
    assert.equal(Number(order.quantity), 3);
    assert.equal(Number(order.stock_before), 1);
    assert.equal(Number(order.stock_after), 4);
    assert.equal(order.status, 'completada');
    assert.ok(orderComponent);
    assert.equal(Number(orderComponent.component_stock_id), component.id);
    assert.equal(Number(orderComponent.quantity), 6.6);

    const ordersBeforeFailure = await ProductionOrderModel.count();
    const insufficientStock = createResponse();
    await withoutErrorLogs(() => produceComposite(createRequest({
        params: { id: productId },
        body: { quantity: 10 },
        usuario: { id: user.id }
    }), insufficientStock));

    assert.equal(insufficientStock.statusCode, 400);
    assert.match(insufficientStock.body.message, /No hay stock suficiente de insumos/);
    assert.equal(await ProductionOrderModel.count(), ordersBeforeFailure);
    assert.equal(Number((await StockModel.findByPk(productId)).stock), 4);

    const nonComposite = createResponse();
    await withoutErrorLogs(() => produceComposite(createRequest({
        params: { id: component.id },
        body: { quantity: 1 },
        usuario: { id: user.id }
    }), nonComposite));

    assert.equal(nonComposite.statusCode, 400);
    assert.match(nonComposite.body.message, /no es compuesto/);

    const invalidConfig = createResponse();
    await withoutErrorLogs(() => createStocks(createRequest({
        body: {
            name: 'Producto Compuesto Inválido',
            product_type: 'composite',
            components: [{ component_stock_id: component.id, quantity: 1 }],
            refill_component_id: component.id + 9999,
            refill_price: 100
        }
    }), invalidConfig));

    assert.equal(invalidConfig.statusCode, 400);
    assert.match(invalidConfig.body.message, /debe pertenecer a la receta/);
    assert.equal(await StockModel.count({ where: { name: 'Producto Compuesto Inválido' } }), 0);

    await delay(75);
});

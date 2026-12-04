import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { setupTestDatabase } from '../test-support/dbHarness.js';

const originalConsoleTime = console.time;
const originalConsoleTimeEnd = console.timeEnd;
console.time = () => {};
console.timeEnd = () => {};

let harness;
let setupError;

try {
    harness = await setupTestDatabase();
} catch (error) {
    setupError = error;
}

after(async () => {
    console.time = originalConsoleTime;
    console.timeEnd = originalConsoleTimeEnd;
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

test('venta refill, devolución proporcional y control de stock', {
    skip: setupError ? `MySQL no disponible: ${setupError.message}` : false
}, async () => {
    const { UsuarioModel, CashSessionsModel, CustomerModel, PaymentModel, StockModel, ProductComponentModel, SaleModel, SaleDetailModel } =
        await import('../database/associations.js');
    const { createSale } = await import('../controllers/Controller.js');
    const { createCreditNote, getSaleReturnableItems } = await import('../controllers/creditNoteController.js');

    const user = await UsuarioModel.create({
        nombre: 'Cajero Test',
        username: 'cajero_test',
        password: 'test',
        activo: true
    });
    const session = await CashSessionsModel.create({
        user_id: user.id,
        opening_amount: 0,
        opened_at: new Date(),
        status: 'abierta'
    });
    const customer = await CustomerModel.create({ name: 'Cliente Test' });
    const paymentMethod = await PaymentModel.create({
        method: 'Efectivo Test',
        active: true
    });
    const container = await StockModel.create({
        name: 'Envase Test',
        price: 1000,
        cost: 5000,
        stock: 10,
        tipo_venta: 'unitario',
        permite_decimales: false,
        product_type: 'simple',
        stock_mode: 'stocked',
        is_sellable: true,
        is_purchasable: true,
        extra_cost: 0,
        visible: 1
    });
    const composite = await StockModel.create({
        name: 'Producto Refill Test',
        barcode: 'TEST-REFILL-1',
        price: 30000,
        cost: 20000,
        stock: 5,
        tipo_venta: 'unitario',
        permite_decimales: false,
        product_type: 'composite',
        stock_mode: 'stocked',
        is_sellable: true,
        is_purchasable: true,
        extra_cost: 0,
        refill_component_id: container.id,
        refill_price: 25000,
        visible: 1
    });
    await ProductComponentModel.create({
        parent_stock_id: composite.id,
        component_stock_id: container.id,
        quantity: 1,
        waste_percent: 0
    });

    const saleUser = {
        id: user.id,
        nombre: 'Cajero Test',
        username: 'cajero_test',
        permisos: []
    };

    const buildSaleBody = (quantity, isRefill = true) => {
        const unitPrice = isRefill ? 25000 : 30000;
        return {
            total_amount: quantity * unitPrice,
            promotion_discount: 0,
            surcharge_amount: 0,
            total_neto: quantity * unitPrice,
            customer_id: customer.id,
            user_id: user.id,
            payments: [{ payment_method_id: paymentMethod.id, amount: quantity * unitPrice }],
            tempValues: [{
                stock_id: composite.id,
                quantity,
                final_price: quantity * unitPrice,
                price: unitPrice,
                is_refill: isRefill
            }]
        };
    };

    const saleResponse = createResponse();
    await createSale(createRequest({
        body: buildSaleBody(2),
        usuario: saleUser
    }), saleResponse);

    assert.equal(saleResponse.statusCode, 200);
    assert.match(saleResponse.body.message, /Venta registrada correctamente/);
    assert.ok(saleResponse.body.id);

    const saleId = saleResponse.body.id;
    const detail = await SaleDetailModel.findOne({
        where: { sales_Id: saleId }
    });

    assert.ok(detail);
    assert.equal(Boolean(detail.is_refill), true);
    assert.equal(Number(detail.refill_component_id), container.id);
    assert.equal(detail.refill_component_name, 'Envase Test');
    assert.equal(Number(detail.refill_quantity), 2);
    assert.equal(Number(detail.refill_unit_cost), 5000);
    assert.equal(Number(detail.quantity), 2);
    assert.equal(Number(detail.price), 25000);
    assert.equal(Number(detail.cost), 15000);
    assert.equal(Number(detail.line_total), 50000);

    assert.equal(Number((await StockModel.findByPk(composite.id)).stock), 3);
    assert.equal(Number((await StockModel.findByPk(container.id)).stock), 12);

    await delay(75);

    const returnableResponse = createResponse();
    await getSaleReturnableItems(createRequest({
        params: { sale_id: saleId }
    }), returnableResponse);

    assert.equal(returnableResponse.statusCode, 200);
    assert.equal(returnableResponse.body.items.length, 1);
    assert.equal(returnableResponse.body.items[0].available_quantity, 2);
    assert.equal(returnableResponse.body.items[0].is_refill, true);
    assert.equal(returnableResponse.body.items[0].refill_quantity, 2);

    const partialCreditNote = createResponse();
    await createCreditNote(createRequest({
        body: {
            sale_id: saleId,
            items: [{ sale_detail_id: detail.id, quantity: 1 }],
            notas: 'Devolución parcial'
        },
        usuario: saleUser
    }), partialCreditNote);

    assert.equal(partialCreditNote.statusCode, 201);
    assert.equal(Number(partialCreditNote.body.total), 25000);
    assert.equal(partialCreditNote.body.details.length, 1);
    assert.equal(Boolean(partialCreditNote.body.details[0].is_refill), true);
    assert.equal(Number(partialCreditNote.body.details[0].quantity), 1);
    assert.equal(Number(partialCreditNote.body.details[0].refill_quantity), 1);

    assert.equal(Number((await StockModel.findByPk(composite.id)).stock), 4);
    assert.equal(Number((await StockModel.findByPk(container.id)).stock), 11);
    assert.equal(Number((await CustomerModel.findByPk(customer.id)).credit_balance), 25000);

    const partialReturnable = createResponse();
    await getSaleReturnableItems(createRequest({
        params: { sale_id: saleId }
    }), partialReturnable);

    assert.equal(partialReturnable.body.items[0].available_quantity, 1);
    assert.equal(partialReturnable.body.items[0].already_returned_quantity, 1);

    const finalCreditNote = createResponse();
    await createCreditNote(createRequest({
        body: {
            sale_id: saleId,
            items: [{ sale_detail_id: detail.id, quantity: 1 }],
            notas: 'Devolución final'
        },
        usuario: saleUser
    }), finalCreditNote);

    assert.equal(finalCreditNote.statusCode, 201);
    assert.equal(Number(finalCreditNote.body.total), 25000);
    assert.equal(Number(finalCreditNote.body.details[0].refill_quantity), 1);

    assert.equal(Number((await StockModel.findByPk(composite.id)).stock), 5);
    assert.equal(Number((await StockModel.findByPk(container.id)).stock), 10);
    assert.equal(Number((await CustomerModel.findByPk(customer.id)).credit_balance), 50000);

    const finalReturnable = createResponse();
    await getSaleReturnableItems(createRequest({
        params: { sale_id: saleId }
    }), finalReturnable);

    assert.equal(finalReturnable.body.items[0].available_quantity, 0);
    assert.equal(finalReturnable.body.items[0].already_returned_quantity, 2);
    assert.equal(finalReturnable.body.items[0].refill_quantity, 2);

    const overReturn = createResponse();
    await withoutErrorLogs(() => createCreditNote(createRequest({
        body: {
            sale_id: saleId,
            items: [{ sale_detail_id: detail.id, quantity: 1 }]
        },
        usuario: saleUser
    }), overReturn));

    assert.equal(overReturn.statusCode, 400);
    assert.match(overReturn.body.message, /Máximo disponible: 0/);

    const salesBeforeInvalidRefill = await SaleModel.count();
    const invalidRefill = createResponse();
    await withoutErrorLogs(() => createSale(createRequest({
        body: buildSaleBody(1.5),
        usuario: saleUser
    }), invalidRefill));

    assert.equal(invalidRefill.statusCode, 400);
    assert.match(invalidRefill.body.error, /debe ser entera/);
    assert.equal(await SaleModel.count(), salesBeforeInvalidRefill);
    assert.equal(Number((await StockModel.findByPk(composite.id)).stock), 5);
    assert.equal(Number((await StockModel.findByPk(container.id)).stock), 10);

    const normalSaleResponse = createResponse();
    await createSale(createRequest({
        body: buildSaleBody(2, false),
        usuario: saleUser
    }), normalSaleResponse);

    assert.equal(normalSaleResponse.statusCode, 200);
    const normalDetail = await SaleDetailModel.findOne({
        where: { sales_Id: normalSaleResponse.body.id }
    });

    assert.ok(normalDetail);
    assert.equal(Boolean(normalDetail.is_refill), false);
    assert.equal(normalDetail.refill_component_id, null);
    assert.equal(normalDetail.refill_quantity, null);
    assert.equal(Number(normalDetail.cost), 20000);
    assert.equal(Number((await StockModel.findByPk(composite.id)).stock), 3);
    assert.equal(Number((await StockModel.findByPk(container.id)).stock), 10);

    await delay(75);
});

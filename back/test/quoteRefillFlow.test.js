import test, { after } from 'node:test';
import assert from 'node:assert/strict';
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

const createResponse = () => ({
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
});

const createRequest = ({ body = {}, params = {}, usuario } = {}) => ({
    body,
    params,
    usuario,
    ip: '127.0.0.1',
    sessionID: 'test-session',
    get: () => 'node-test'
});

test('presupuesto refill se persiste y se convierte en venta', {
    skip: setupError ? `MySQL no disponible: ${setupError.message}` : false
}, async () => {
    const {
        UsuarioModel,
        CashSessionsModel,
        CustomerModel,
        PaymentModel,
        StockModel,
        ProductComponentModel,
        QuoteModel,
        QuoteDetailModel,
        SaleModel,
    } = await import('../database/associations.js');
    const { createQuote } = await import('../controllers/quoteController.js');
    const { createSale } = await import('../controllers/Controller.js');

    const user = await UsuarioModel.create({
        nombre: 'Vendedor Presupuesto Test',
        username: 'vendedor_quote_refill_test',
        password: 'test',
        activo: true
    });
    await CashSessionsModel.create({
        user_id: user.id,
        opening_amount: 0,
        opened_at: new Date(),
        status: 'abierta'
    });
    const customer = await CustomerModel.create({ name: 'Cliente Presupuesto Test' });
    const paymentMethod = await PaymentModel.create({
        method: 'Efectivo Presupuesto Test',
        active: true
    });
    const container = await StockModel.create({
        name: 'Envase Presupuesto Test',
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
        name: 'Producto Presupuesto Refill Test',
        barcode: 'TEST-QUOTE-REFILL-1',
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
    const normalProduct = await StockModel.create({
        name: 'Producto Normal Presupuesto Test',
        barcode: 'TEST-QUOTE-NORMAL-1',
        price: 1000,
        cost: 500,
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

    const usuario = {
        id: user.id,
        nombre: user.nombre,
        username: user.username,
        permisos: ['accion_convertir_presupuesto']
    };

    const quoteResponse = createResponse();
    await createQuote(createRequest({
        body: {
            customer_id: customer.id,
            quote_date: '2026-12-09',
            valid_until: '2026-12-24',
            status: 'emitido',
            details: [{
                stock_id: composite.id,
                quantity: 2,
                unit_price: 25000,
                cost: 20000,
                base_price: 30000,
                is_refill: true,
                refill_quantity: 99
            }, {
                stock_id: normalProduct.id,
                quantity: 1,
                unit_price: 1000,
                cost: 500
            }]
        },
        usuario
    }), quoteResponse);

    assert.equal(quoteResponse.statusCode, 201);
    const quote = quoteResponse.body.quote;
    assert.equal(Number(quote.total), 51000);

    const quoteDetail = await QuoteDetailModel.findOne({
        where: { quote_id: quote.id, stock_id: composite.id }
    });
    assert.ok(quoteDetail);
    assert.equal(Boolean(quoteDetail.is_refill), true);
    assert.equal(Number(quoteDetail.base_price), 30000);
    assert.equal(Number(quoteDetail.refill_component_id), container.id);
    assert.equal(quoteDetail.refill_component_name, 'Envase Presupuesto Test');
    assert.equal(Number(quoteDetail.refill_quantity), 2);
    assert.equal(Number(quoteDetail.refill_unit_cost), 5000);
    assert.equal(Number(quoteDetail.cost), 15000);
    assert.equal(Number(quoteDetail.unit_price), 25000);

    const normalQuoteDetail = await QuoteDetailModel.findOne({
        where: { quote_id: quote.id, stock_id: normalProduct.id }
    });
    assert.ok(normalQuoteDetail);
    assert.equal(Boolean(normalQuoteDetail.is_refill), false);
    assert.equal(Number(normalQuoteDetail.refill_quantity), 0);
    assert.equal(Number(normalQuoteDetail.cost), 500);

    const buildSaleBody = (quoteId, items) => {
        const total = items.reduce(
            (sum, item) => sum + item.quantity * item.unitPrice,
            0
        );
        return {
            quote_id: quoteId,
            total_amount: total,
            promotion_discount: 0,
            surcharge_amount: 0,
            total_neto: total,
            customer_id: customer.id,
            user_id: user.id,
            payments: [{ payment_method_id: paymentMethod.id, amount: total }],
            tempValues: items.map(item => ({
                stock_id: item.stock_id,
                quantity: item.quantity,
                final_price: item.quantity * item.unitPrice,
                price: item.unitPrice,
                is_refill: item.is_refill,
                force_sale: item.force_sale || false
            }))
        };
    };

    const saleResponse = createResponse();
    await createSale(createRequest({
        body: buildSaleBody(quote.id, [
            { stock_id: composite.id, quantity: 2, unitPrice: 25000, is_refill: true },
            { stock_id: normalProduct.id, quantity: 1, unitPrice: 1000, is_refill: false }
        ]),
        usuario
    }), saleResponse);

    assert.equal(saleResponse.statusCode, 200);
    const convertedQuote = await QuoteModel.findByPk(quote.id);
    assert.equal(convertedQuote.status, 'convertido');
    assert.equal(Number(convertedQuote.converted_sale_id), Number(saleResponse.body.id));
    assert.equal(Number((await StockModel.findByPk(composite.id)).stock), 3);
    assert.equal(Number((await StockModel.findByPk(container.id)).stock), 12);
    assert.equal(Number((await StockModel.findByPk(normalProduct.id)).stock), 9);

    const { SaleDetailModel } = await import('../database/associations.js');
    const saleDetail = await SaleDetailModel.findOne({
        where: { sales_Id: saleResponse.body.id, stock_id: composite.id }
    });
    assert.equal(Boolean(saleDetail.is_refill), true);
    assert.equal(Number(saleDetail.refill_unit_cost), 5000);
    assert.equal(Number(saleDetail.cost), 15000);

    const normalSaleDetail = await SaleDetailModel.findOne({
        where: { sales_Id: saleResponse.body.id, stock_id: normalProduct.id }
    });
    assert.equal(Boolean(normalSaleDetail.is_refill), false);
    assert.equal(Number(normalSaleDetail.cost), 500);

    const blockedQuoteResponse = createResponse();
    await createQuote(createRequest({
        body: {
            customer_id: customer.id,
            quote_date: '2026-12-09',
            valid_until: '2026-12-24',
            status: 'emitido',
            details: [{
                stock_id: composite.id,
                quantity: 5,
                unit_price: 25000,
                cost: 20000,
                base_price: 30000,
                is_refill: true
            }]
        },
        usuario
    }), blockedQuoteResponse);

    assert.equal(blockedQuoteResponse.statusCode, 201);
    const blockedQuote = blockedQuoteResponse.body.quote;
    const salesBeforeBlock = await SaleModel.count();

    const blockedSaleResponse = createResponse();
    const originalError = console.error;
    console.error = () => {};
    try {
        await createSale(createRequest({
            body: buildSaleBody(blockedQuote.id, [
                {
                    stock_id: composite.id,
                    quantity: 5,
                    unitPrice: 25000,
                    is_refill: true,
                    force_sale: true
                }
            ]),
            usuario
        }), blockedSaleResponse);
    } finally {
        console.error = originalError;
    }

    assert.equal(blockedSaleResponse.statusCode, 400);
    assert.match(blockedSaleResponse.body.message, /No se puede convertir el presupuesto/);
    assert.equal(await SaleModel.count(), salesBeforeBlock);
    assert.equal((await QuoteModel.findByPk(blockedQuote.id)).status, 'emitido');
    assert.equal(Number((await StockModel.findByPk(composite.id)).stock), 3);
    assert.equal(Number((await StockModel.findByPk(container.id)).stock), 12);

    const simpleProduct = await StockModel.create({
        name: 'Producto Simple Sin Stock Test',
        barcode: 'TEST-QUOTE-SIMPLE-1',
        price: 1000,
        cost: 500,
        stock: 0,
        tipo_venta: 'unitario',
        permite_decimales: false,
        product_type: 'simple',
        stock_mode: 'stocked',
        is_sellable: true,
        is_purchasable: true,
        extra_cost: 0,
        visible: 1
    });

    const simpleQuoteResponse = createResponse();
    await createQuote(createRequest({
        body: {
            customer_id: customer.id,
            quote_date: '2026-12-09',
            valid_until: '2026-12-24',
            status: 'emitido',
            details: [{
                stock_id: simpleProduct.id,
                quantity: 1,
                unit_price: 1000,
                cost: 500
            }]
        },
        usuario
    }), simpleQuoteResponse);

    assert.equal(simpleQuoteResponse.statusCode, 201);
    const simpleQuote = simpleQuoteResponse.body.quote;

    const forcedSaleResponse = createResponse();
    await createSale(createRequest({
        body: {
            quote_id: simpleQuote.id,
            total_amount: 1000,
            promotion_discount: 0,
            surcharge_amount: 0,
            total_neto: 1000,
            customer_id: customer.id,
            user_id: user.id,
            payments: [{ payment_method_id: paymentMethod.id, amount: 1000 }],
            tempValues: [{
                stock_id: simpleProduct.id,
                quantity: 1,
                final_price: 1000,
                price: 1000,
                is_refill: false,
                force_sale: true
            }]
        },
        usuario
    }), forcedSaleResponse);

    assert.equal(forcedSaleResponse.statusCode, 200);
    assert.equal((await QuoteModel.findByPk(simpleQuote.id)).status, 'convertido');
    assert.equal(Number((await StockModel.findByPk(simpleProduct.id)).stock), -1);
});

test('presupuesto refill 1:1 ignora envases extra y limpia refill al editar', {
    skip: setupError ? `MySQL no disponible: ${setupError.message}` : false
}, async () => {
    const {
        UsuarioModel,
        CustomerModel,
        StockModel,
        QuoteDetailModel,
    } = await import('../database/associations.js');
    const { createQuote, updateQuote } = await import('../controllers/quoteController.js');

    const user = await UsuarioModel.create({
        nombre: 'Vendedor Edición Refill Test',
        username: 'vendedor_quote_refill_edit_test',
        password: 'test',
        activo: true
    });
    const customer = await CustomerModel.create({ name: 'Cliente Edición Refill Test' });
    const container = await StockModel.create({
        name: 'Envase Edición Refill Test',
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
        name: 'Producto Edición Refill Test',
        barcode: 'TEST-QUOTE-REFILL-EDIT-1',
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

    const usuario = {
        id: user.id,
        nombre: user.nombre,
        username: user.username,
        permisos: ['accion_editar_presupuesto']
    };

    const createResponseBody = createResponse();
    await createQuote(createRequest({
        body: {
            customer_id: customer.id,
            quote_date: '2026-12-09',
            valid_until: '2026-12-24',
            status: 'borrador',
            details: [{
                stock_id: composite.id,
                quantity: 2,
                unit_price: 25000,
                cost: 20000,
                base_price: 30000,
                is_refill: true,
                refill_quantity: 8
            }]
        },
        usuario
    }), createResponseBody);

    assert.equal(createResponseBody.statusCode, 201);
    const quote = createResponseBody.body.quote;
    assert.equal(Number(quote.total), 50000);

    const createdDetail = await QuoteDetailModel.findOne({ where: { quote_id: quote.id } });
    assert.ok(createdDetail);
    assert.equal(Boolean(createdDetail.is_refill), true);
    assert.equal(Number(createdDetail.refill_quantity), 2);
    assert.equal(Number((await StockModel.findByPk(composite.id)).stock), 5);
    assert.equal(Number((await StockModel.findByPk(container.id)).stock), 10);

    const updateResponseBody = createResponse();
    await updateQuote(createRequest({
        params: { id: quote.id },
        body: {
            customer_id: customer.id,
            quote_date: '2026-12-09',
            valid_until: '2026-12-24',
            status: 'borrador',
            details: [{
                stock_id: composite.id,
                quantity: 2,
                unit_price: 30000,
                cost: 20000,
                is_refill: false,
                refill_quantity: 8
            }]
        },
        usuario
    }), updateResponseBody);

    assert.equal(updateResponseBody.statusCode, 200);
    assert.equal(Number(updateResponseBody.body.quote.total), 60000);

    const updatedDetails = await QuoteDetailModel.findAll({ where: { quote_id: quote.id } });
    assert.equal(updatedDetails.length, 1);
    const updatedDetail = updatedDetails[0];
    assert.equal(Boolean(updatedDetail.is_refill), false);
    assert.equal(Number(updatedDetail.base_price), 30000);
    assert.equal(updatedDetail.refill_component_id, null);
    assert.equal(updatedDetail.refill_component_name, null);
    assert.equal(updatedDetail.refill_quantity, null);
    assert.equal(updatedDetail.refill_unit_cost, null);
    assert.equal(Number(updatedDetail.cost), 20000);
    assert.equal(Number(updatedDetail.unit_price), 30000);
    assert.equal(Number((await StockModel.findByPk(composite.id)).stock), 5);
    assert.equal(Number((await StockModel.findByPk(container.id)).stock), 10);
});

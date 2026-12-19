import ElementLandingModel from "../Models/ElementLandigModel.js";
import * as XLSX from 'xlsx';
import {
    UnitModel, StockCategoryModel, StockModel, PurchaseModel, PurchasesDetailsModel,
    SaleModel, SaleDetailModel, CustomerModel, PaymentModel, PromotionModel, UsuarioModel,
    CashSessionsModel, AuditLogModel, RoleModel, SalePaymentModel, CashSessionMovementModel,
    ThemeSettingModel, PendingTicketModel, ProductPresentationsModel, ProductPromotionsModel,
    ComboModel, ComboItem, PermissionModel, UserPermissionModel, BusinessConfigModel,
    QuoteModel, SupplierPaymentsModel, SupplierPaymentAllocationModel, PurchaseConditionChangeModel,
    SupplierOrderModel, SupplierOrderDetailModel, CreditNoteModel, CreditNoteDetailModel,
    ProductComponentModel, ProductionOrderModel
} from '../database/associations.js';
import SupplierOrderCounterModel from '../Models/SupplierOrderCounterModel.js';
import CustomerPaymentsModel from '../Models/CustomerPaymentsModel.js';
import db from '../database/db.js';
import { Op, QueryTypes } from "sequelize";
import bcrypt from 'bcryptjs';
import { logAudit } from '../middleware/auditMiddleware.js';
import { buildSessionAggregateMap } from '../services/cashAggregates.js';
import {
    normalizeRefillConfiguration,
    replaceRecipe,
    validateRecipeComponents
} from '../services/productComponentService.js';
import modulePermissions from '../config/modulePermissions.js';
import { getPaymentAmountError } from '../utils/paymentValidation.js';


import SupplierModel from "../Models/SuppliersModel.js";

class ValidationError extends Error {
    constructor(message, statusCode = 400) {
        super(message);
        this.name = 'ValidationError';
        this.statusCode = statusCode;
    }
}

const DECIMAL_UNIT_NAMES = new Set([
    'kilogramo',
    'litro',
    'metro cúbico',
    'metro cubico',
    'metro lineal',
    'metro'
]);

const stockAllowsDecimalQuantity = (stockItem) => {
    const flag = stockItem?.permite_decimales;
    if (flag !== null && flag !== undefined) {
        return flag === true || Number(flag) === 1;
    }
    const unitName = String(stockItem?.unit?.name || stockItem?.unitName || '')
        .trim()
        .toLowerCase();
    return stockItem?.tipo_venta === 'pesable' || DECIMAL_UNIT_NAMES.has(unitName);
};

const toPositiveNumber = (value) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
};

const formatStockQuantity = (value) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? String(Number(parsed.toFixed(3))) : '0';
};

const buildStockComponentsInclude = () => ({
    model: ProductComponentModel,
    as: 'components',
    required: false,
    include: [{
        model: StockModel,
        as: 'component',
        attributes: [
            'id', 'name', 'stock', 'cost', 'tipo_venta', 'permite_decimales',
            'units_id', 'product_type', 'stock_mode', 'is_sellable', 'is_purchasable'
        ],
        include: [{
            model: UnitModel,
            as: 'unit',
            attributes: ['id', 'name', 'abreviatura'],
            required: false
        }]
    }]
});

const roundMoney = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

const normalizePurchaseItems = (items) => {
    if (!Array.isArray(items) || items.length === 0) {
        throw new ValidationError('La compra debe tener al menos un producto.');
    }

    return items.map((item) => {
        const quantity = Number(item.totalPerUnits);
        const unitCost = Number(item.costPerUnits);
        const rawLineTotal = item.lineTotal ?? item.line_total;
        const providedLineTotal = rawLineTotal === null || rawLineTotal === undefined || rawLineTotal === ''
            ? null
            : Number(rawLineTotal);
        const lineTotal = providedLineTotal !== null && Number.isFinite(providedLineTotal) && providedLineTotal > 0
            ? roundMoney(providedLineTotal)
            : roundMoney(quantity * unitCost);

        if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(unitCost) || unitCost < 0 || !Number.isFinite(lineTotal) || lineTotal <= 0) {
            throw new ValidationError('Hay un ítem con cantidad o costo inválido.');
        }

        return { ...item, quantity, unitCost, lineTotal };
    });
};

const normalizePaymentMethod = (value = 'efectivo') => {
    const normalized = String(value)
        .trim()
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
    if (normalized.includes('cheque')) return 'cheque';
    if (normalized.includes('transfer')) return 'transferencia';
    if (normalized.includes('tarjeta')) {
        if (normalized.includes('credito')) return 'tarjeta_credito';
        if (normalized.includes('debito')) return 'tarjeta_debito';
        return 'tarjeta';
    }
    if (normalized.includes('efect')) return 'efectivo';
    return 'otro';
};

const normalizeBooleanFlag = (value, defaultValue = true) => {
    if (value === undefined || value === null) return defaultValue;
    if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase();
        if (['false', '0', 'no', 'off'].includes(normalized)) return false;
        if (['true', '1', 'si', 'sí', 'on'].includes(normalized)) return true;
    }
    return Boolean(value);
};

const findOpenCashSessionForUser = async (userId, transaction = null) => {
    if (!userId) return null;
    return CashSessionsModel.findOne({
        where: { user_id: userId, status: 'abierta' },
        order: [['opened_at', 'DESC']],
        transaction
    });
};

const normalizePurchaseCondition = (value = 'cuenta corriente') => {
    const normalized = String(value).trim().toLowerCase().replace(/_/g, ' ');
    if (normalized === 'contado') return 'contado';
    if (normalized === 'cheque') return 'cheque';
    if (normalized === 'cuenta corriente' || normalized === 'cc') return 'cuenta corriente';
    return 'cuenta corriente';
};

const getSupplierBalance = async (supplierId, transaction = null) => {
    const supplier = await SupplierModel.findByPk(supplierId, { transaction });
    if (!supplier) throw new ValidationError('Proveedor no encontrado', 404);

    const purchasesTotal = Number(await PurchaseModel.sum('cost', {
        where: { supplier_id: supplierId },
        transaction
    }) || 0);
    const paymentsTotal = Number(await SupplierPaymentsModel.sum('amount', {
        where: { supplier_id: supplierId, voided_at: null },
        transaction
    }) || 0);
    const initialDebt = Number(supplier.initial_debt || 0);

    return {
        supplier,
        initial_debt: roundMoney(initialDebt),
        purchases_total: roundMoney(purchasesTotal),
        payments_total: roundMoney(paymentsTotal),
        balance: roundMoney(initialDebt + purchasesTotal - paymentsTotal)
    };
};

const getSupplierAllocationState = async (supplierId, transaction = null) => {
    const supplier = await SupplierModel.findByPk(supplierId, { transaction });
    if (!supplier) throw new ValidationError('Proveedor no encontrado', 404);

    const purchases = await PurchaseModel.findAll({
        where: { supplier_id: supplierId },
        order: [['createdAt', 'ASC'], ['id', 'ASC']],
        transaction
    });

    const allocations = await SupplierPaymentAllocationModel.findAll({
        attributes: ['purchase_id', 'target_type', 'amount'],
        include: [{
            model: SupplierPaymentsModel,
            as: 'payment',
            attributes: [],
            where: { supplier_id: supplierId, voided_at: null },
            required: true
        }],
        raw: true,
        transaction
    });

    const paidByPurchase = new Map();
    let initialPaid = 0;

    for (const allocation of allocations) {
        const allocationAmount = Number(allocation.amount || 0);
        if (allocation.target_type === 'initial_debt') {
            initialPaid = roundMoney(initialPaid + allocationAmount);
            continue;
        }
        if (!allocation.purchase_id) continue;
        const purchaseId = Number(allocation.purchase_id);
        paidByPurchase.set(
            purchaseId,
            roundMoney((paidByPurchase.get(purchaseId) || 0) + allocationAmount)
        );
    }

    const purchasesWithBalance = purchases.map((purchase) => {
        const paid = roundMoney(paidByPurchase.get(Number(purchase.id)) || 0);
        const cost = roundMoney(purchase.cost || 0);
        return {
            purchase,
            paid,
            balance: roundMoney(cost - paid)
        };
    });

    const initialOutstanding = roundMoney(
        Math.max(0, Number(supplier.initial_debt || 0) - initialPaid)
    );
    const outstandingPurchases = purchasesWithBalance.filter(row => row.balance > 0.01);

    return {
        supplier,
        purchases: purchasesWithBalance,
        paidByPurchase,
        initialPaid,
        initialOutstanding,
        outstandingPurchases,
        totalOutstanding: roundMoney(
            initialOutstanding + outstandingPurchases.reduce((sum, row) => sum + row.balance, 0)
        )
    };
};

const buildFifoAllocations = ({ state, amount }) => {
    const normalizedAmount = roundMoney(amount);
    if (!Number.isFinite(normalizedAmount) || normalizedAmount <= 0) {
        throw new ValidationError('El monto del pago debe ser un número positivo.');
    }
    if (normalizedAmount > state.totalOutstanding + 0.01) {
        throw new ValidationError('El pago no puede superar el saldo pendiente del proveedor.');
    }

    const allocations = [];
    let remaining = normalizedAmount;

    const allocate = (purchaseId, targetType, available) => {
        if (remaining <= 0.001) return;
        const availableAmount = roundMoney(available);
        if (availableAmount <= 0.001) return;

        const allocationAmount = roundMoney(Math.min(remaining, availableAmount));
        if (allocationAmount <= 0.001) return;

        allocations.push({
            purchase_id: targetType === 'purchase' ? purchaseId : null,
            target_type: targetType,
            amount: allocationAmount
        });
        remaining = roundMoney(remaining - allocationAmount);
    };

    allocate(null, 'initial_debt', state.initialOutstanding);
    for (const row of state.outstandingPurchases) {
        allocate(row.purchase.id, 'purchase', row.balance);
    }

    if (remaining > 0.001) {
        if (allocations.length === 0) {
            throw new ValidationError('El pago no tiene deuda para imputar.');
        }
        const lastAllocation = allocations[allocations.length - 1];
        lastAllocation.amount = roundMoney(lastAllocation.amount + remaining);
    }

    return allocations;
};

const getPurchaseActivePaymentSummary = async (purchaseId, transaction) => {
    const allocations = await SupplierPaymentAllocationModel.findAll({
        attributes: ['supplier_payment_id', 'amount'],
        where: { purchase_id: purchaseId },
        include: [{
            model: SupplierPaymentsModel,
            as: 'payment',
            attributes: [],
            where: { voided_at: null },
            required: true
        }],
        raw: true,
        transaction
    });

    const directPayments = await SupplierPaymentsModel.findAll({
        attributes: ['id', 'amount'],
        where: { purchase_id: purchaseId, voided_at: null },
        raw: true,
        transaction
    });

    const allocationByPayment = new Map();
    for (const allocation of allocations) {
        const paymentId = Number(allocation.supplier_payment_id);
        allocationByPayment.set(
            paymentId,
            roundMoney((allocationByPayment.get(paymentId) || 0) + Number(allocation.amount || 0))
        );
    }

    const processedPayments = new Set();
    let paidTotal = 0;

    for (const payment of directPayments) {
        const paymentId = Number(payment.id);
        paidTotal = roundMoney(
            paidTotal + (allocationByPayment.get(paymentId) ?? Number(payment.amount || 0))
        );
        processedPayments.add(paymentId);
    }

    for (const [paymentId, amount] of allocationByPayment.entries()) {
        if (processedPayments.has(paymentId)) continue;
        paidTotal = roundMoney(paidTotal + amount);
    }

    return {
        paidTotal,
        activePaymentCount: allocationByPayment.size + directPayments.filter(
            payment => !allocationByPayment.has(Number(payment.id))
        ).length
    };
};

const normalizePurchaseInvoice = (value) => String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();

const purchaseHasNoInvoice = (normalizedInvoice) => !normalizedInvoice || normalizedInvoice === 'S/N';

const getPurchaseDateKey = (value) => {
    if (!value) return '';
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
};

const buildPurchaseItemsSignature = (items = []) => {
    const quantities = new Map();
    for (const item of items) {
        const stockId = Number(item.stock_id);
        const quantity = Number(item.quantity ?? item.totalPerUnits ?? 0);
        if (!Number.isFinite(stockId) || !Number.isFinite(quantity) || quantity <= 0) continue;
        quantities.set(stockId, Number(((quantities.get(stockId) || 0) + quantity).toFixed(3)));
    }
    return [...quantities.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([stockId, quantity]) => `${stockId}:${quantity}`)
        .join('|');
};

const serializeDuplicatePurchase = (purchase) => ({
    id: purchase.id,
    createdAt: purchase.createdAt,
    factura: purchase.factura || 'S/N',
    supplier: purchase.supplier_name_snapshot || purchase.supplier || purchase.supplierMaster?.nombre || '',
    cost: roundMoney(Number(purchase.cost || 0)),
    payment_condition: purchase.payment_condition,
    items: (purchase.details || []).map(detail => ({
        stock_id: detail.stock_id,
        name: detail.stock?.name || 'Producto eliminado',
        quantity: Number(detail.quantity || 0),
        cost: Number(detail.cost || 0),
        line_total: detail.line_total === null || detail.line_total === undefined
            ? roundMoney(Number(detail.quantity || 0) * Number(detail.cost || 0))
            : roundMoney(Number(detail.line_total))
    }))
});

const findDuplicatePurchasesForRequest = async ({
    supplierId,
    invoice,
    dateValue,
    total,
    items,
    excludePurchaseId = null,
    transaction
}) => {
    const normalizedInvoice = normalizePurchaseInvoice(invoice);
    const noInvoice = purchaseHasNoInvoice(normalizedInvoice);
    const dateKey = getPurchaseDateKey(dateValue);
    const itemsSignature = buildPurchaseItemsSignature(items);
    const roundedTotal = roundMoney(Number(total || 0));

    const where = { supplier_id: supplierId };
    if (excludePurchaseId !== null && excludePurchaseId !== undefined) {
        where.id = { [Op.ne]: excludePurchaseId };
    }

    if (!noInvoice) {
        const compactInvoice = normalizedInvoice.replace(/\s+/g, '');
        where[Op.and] = [
            db.where(
                db.fn('UPPER', db.fn('REPLACE', db.col('factura'), ' ', '')),
                compactInvoice
            )
        ];
    } else if (dateKey) {
        const rangeStart = new Date(`${dateKey}T00:00:00.000Z`);
        const rangeEnd = new Date(`${dateKey}T23:59:59.999Z`);
        rangeStart.setUTCDate(rangeStart.getUTCDate() - 1);
        rangeEnd.setUTCDate(rangeEnd.getUTCDate() + 1);
        where.createdAt = { [Op.between]: [rangeStart, rangeEnd] };
    }

    const candidates = await PurchaseModel.findAll({
        where,
        attributes: ['id', 'createdAt', 'factura', 'supplier', 'supplier_id', 'supplier_name_snapshot', 'cost', 'payment_condition'],
        include: [{
            model: PurchasesDetailsModel,
            as: 'details',
            required: false,
            include: [{
                model: StockModel,
                as: 'stock',
                attributes: ['id', 'name']
            }]
        }],
        order: [['createdAt', 'DESC'], ['id', 'DESC']],
        transaction
    });

    const duplicates = candidates.filter(candidate => {
        const candidateInvoice = normalizePurchaseInvoice(candidate.factura);
        if (!noInvoice) {
            return candidateInvoice === normalizedInvoice;
        }

        if (!purchaseHasNoInvoice(candidateInvoice)) return false;
        if (getPurchaseDateKey(candidate.createdAt) !== dateKey) return false;
        if (Math.abs(roundMoney(Number(candidate.cost || 0)) - roundedTotal) > 0.01) return false;
        return buildPurchaseItemsSignature(candidate.details || []) === itemsSignature;
    });

    return duplicates.map(serializeDuplicatePurchase);
};

const recalculateStockCostsFromLatestPurchase = async (stockIds, transaction) => {
    const uniqueIds = [...new Set((stockIds || []).map(id => Number(id)).filter(id => Number.isFinite(id)))];
    for (const stockId of uniqueIds) {
        const stockItem = await StockModel.findByPk(stockId, { transaction });
        if (!stockItem) continue;

        const latestDetail = await PurchasesDetailsModel.findOne({
            where: { stock_id: stockId },
            include: [{
                model: PurchaseModel,
                as: 'purchase',
                attributes: [],
                required: true
            }],
            order: [
                [{ model: PurchaseModel, as: 'purchase' }, 'createdAt', 'DESC'],
                [{ model: PurchaseModel, as: 'purchase' }, 'id', 'DESC'],
                ['id', 'DESC']
            ],
            transaction
        });

        const rawCost = latestDetail?.cost;
        const nextCost = rawCost !== null && rawCost !== undefined && Number.isFinite(Number(rawCost))
            ? Number(rawCost)
            : null;
        await stockItem.update({ cost: nextCost }, { transaction });
    }
};

const getPurchaseActivePaymentsForDeletion = async (purchaseId, transaction) => {
    const allocationsForPurchase = await SupplierPaymentAllocationModel.findAll({
        attributes: ['supplier_payment_id'],
        where: { purchase_id: purchaseId },
        transaction
    });
    const directPayments = await SupplierPaymentsModel.findAll({
        attributes: ['id'],
        where: { purchase_id: purchaseId, voided_at: null },
        raw: true,
        transaction
    });

    const paymentIds = [...new Set([
        ...allocationsForPurchase.map(allocation => Number(allocation.supplier_payment_id)),
        ...directPayments.map(payment => Number(payment.id))
    ].filter(Number.isFinite))];

    if (paymentIds.length === 0) return [];

    const payments = await SupplierPaymentsModel.findAll({
        where: { id: { [Op.in]: paymentIds }, voided_at: null },
        order: [['id', 'ASC']],
        lock: transaction.LOCK.UPDATE,
        transaction
    });
    if (payments.length === 0) return [];

    const activePaymentIds = payments.map(payment => Number(payment.id));
    const allAllocations = await SupplierPaymentAllocationModel.findAll({
        where: { supplier_payment_id: { [Op.in]: activePaymentIds } },
        transaction
    });
    const allocationsByPayment = new Map(activePaymentIds.map(id => [id, []]));
    allAllocations.forEach(allocation => {
        const paymentId = Number(allocation.supplier_payment_id);
        if (allocationsByPayment.has(paymentId)) {
            allocationsByPayment.get(paymentId).push(allocation);
        }
    });

    return payments.map(payment => {
        const paymentId = Number(payment.id);
        const paymentAllocations = allocationsByPayment.get(paymentId) || [];
        const paymentAmount = roundMoney(Number(payment.amount || 0));
        const allocationTotal = roundMoney(paymentAllocations.reduce(
            (sum, allocation) => sum + Number(allocation.amount || 0),
            0
        ));
        const directMatchesPurchase = payment.purchase_id === null
            || payment.purchase_id === undefined
            || Number(payment.purchase_id) === Number(purchaseId);
        const allAllocationsToPurchase = paymentAllocations.length > 0 && paymentAllocations.every(allocation => (
            allocation.target_type === 'purchase'
            && Number(allocation.purchase_id) === Number(purchaseId)
        ));
        const allocationsMatchAmount = Math.abs(allocationTotal - paymentAmount) <= 0.01;
        const isExclusive = directMatchesPurchase && (
            paymentAllocations.length === 0
                ? Number(payment.purchase_id) === Number(purchaseId)
                : allAllocationsToPurchase && allocationsMatchAmount
        );

        return {
            payment,
            isExclusive
        };
    });
};

const serializePurchasePaymentForDeletion = ({ payment, isExclusive }) => ({
    id: Number(payment.id),
    amount: roundMoney(Number(payment.amount || 0)),
    payment_method: payment.payment_method,
    payment_date: payment.payment_date,
    is_exclusive: isExclusive,
    shared: !isExclusive
});

const getUserPermissionsFromRequest = (req) => {
    const permissions = req.session?.usuario?.permisos ?? req.usuario?.permisos ?? [];
    return Array.isArray(permissions) ? permissions : [];
};

const voidSupplierPaymentInTransaction = async ({ req, transaction, supplier, payment, reason }) => {
    if (!payment) {
        throw new ValidationError('Pago no encontrado', 404);
    }
    if (payment.voided_at) {
        throw new ValidationError('El pago ya está anulado.');
    }

    let voidCashMovementId = null;
    if (payment.cash_movement_id) {
        const movement = await CashSessionMovementModel.findByPk(payment.cash_movement_id, { transaction });
        const session = movement
            ? await CashSessionsModel.findByPk(movement.cash_session_id, { transaction })
            : null;

        if (!movement || !session || session.status !== 'abierta') {
            throw new ValidationError('No se puede anular el pago porque la caja asociada está cerrada.');
        }

        const reverseMovement = await CashSessionMovementModel.create({
            cash_session_id: movement.cash_session_id,
            user_id: req.usuario.id,
            type: 'ingreso',
            amount: payment.amount,
            description: `Anulación pago proveedor ${supplier.nombre} - Pago #${payment.id}`
        }, { transaction });
        voidCashMovementId = reverseMovement.id;

        await logAudit({
            user_id: req.usuario.id,
            action: 'CASH_INCOME',
            entity_type: 'cash_session',
            entity_id: movement.cash_session_id,
            session_id: movement.cash_session_id,
            new_values: { amount: payment.amount, description: `Anulación pago proveedor ${supplier.nombre}` },
            details: `Ingreso de efectivo por anulación de pago a proveedor ${supplier.nombre}.`
        }, req, transaction);
    }

    await payment.update({
        voided_at: new Date(),
        voided_by: req.usuario?.nombre || req.usuario?.username || 'Sistema',
        voided_by_id: req.usuario?.id || null,
        void_reason: String(reason || '').trim() || null,
        void_cash_movement_id: voidCashMovementId
    }, { transaction });

    const affectedPurchases = await markChequeVoidedPurchasesAsCurrentAccount(
        payment,
        req,
        transaction
    );

    await logAudit({
        user_id: req.usuario.id,
        action: 'ANULAR_PAGO_PROVEEDOR',
        entity_type: 'supplier_payment',
        entity_id: payment.id,
        session_id: payment.cash_session_id || null,
        old_values: { amount: payment.amount, payment_method: payment.payment_method },
        new_values: {
            voided_at: payment.voided_at,
            reason: payment.void_reason,
            affected_purchases: affectedPurchases
        },
        details: `Se anuló el pago #${payment.id} del proveedor ${supplier.nombre}.`
    }, req, transaction);

    return { payment, affectedPurchases };
};

const markChequeVoidedPurchasesAsCurrentAccount = async (payment, req, transaction) => {
    if (normalizePaymentMethod(payment.payment_method) !== 'cheque') return [];

    const allocations = await SupplierPaymentAllocationModel.findAll({
        attributes: ['purchase_id'],
        where: {
            supplier_payment_id: payment.id,
            target_type: 'purchase',
            purchase_id: { [Op.ne]: null }
        },
        transaction
    });

    const purchaseIds = new Set(allocations.map(allocation => Number(allocation.purchase_id)));
    if (payment.purchase_id) purchaseIds.add(Number(payment.purchase_id));
    if (purchaseIds.size === 0) return [];

    const state = await getSupplierAllocationState(payment.supplier_id, transaction);
    const changes = [];

    for (const purchaseId of purchaseIds) {
        const purchaseRow = state.purchases.find(row => Number(row.purchase.id) === purchaseId);
        if (!purchaseRow || purchaseRow.balance <= 0.01) continue;

        const purchase = await PurchaseModel.findByPk(purchaseId, {
            transaction,
            lock: transaction.LOCK.UPDATE
        });
        if (!purchase || purchase.payment_condition === 'cuenta corriente') continue;

        const previousCondition = purchase.payment_condition;
        await PurchaseConditionChangeModel.create({
            purchase_id: purchaseId,
            from_condition: previousCondition,
            to_condition: 'cuenta corriente',
            reason: 'Cheque rebotado/anulado: la deuda vuelve a cuenta corriente',
            changed_by: req.usuario?.nombre || req.usuario?.username || 'Sistema',
            changed_by_id: req.usuario?.id || null
        }, { transaction });

        await purchase.update({
            payment_condition: 'cuenta corriente',
            updated_by: req.usuario?.id || null
        }, { transaction });

        changes.push({
            purchase_id: purchaseId,
            from_condition: previousCondition,
            to_condition: 'cuenta corriente',
            balance: purchaseRow.balance
        });
    }

    return changes;
};

const createSupplierPaymentWithCash = async ({
    req,
    transaction,
    supplier,
    purchase = null,
    amount,
    payment_method = 'efectivo',
    notes = null,
    cash_session_id = null,
    affect_cash = true,
    payment_date = null
}) => {
    const method = normalizePaymentMethod(payment_method);
    const shouldAffectCash = method === 'efectivo' && normalizeBooleanFlag(affect_cash, true);
    let cashMovementId = null;
    let usedCashSessionId = null;

    if (shouldAffectCash) {
        let resolvedCashSessionId = cash_session_id;
        if (!resolvedCashSessionId) {
            const openSession = await findOpenCashSessionForUser(req.usuario?.id, transaction);
            resolvedCashSessionId = openSession?.id || null;
        }

        if (resolvedCashSessionId) {
            const session = await CashSessionsModel.findByPk(resolvedCashSessionId, { transaction });
            if (!session || session.status !== 'abierta') {
                throw new ValidationError('La sesión de caja proporcionada no está abierta o no es válida.');
            }

            const description = purchase
                ? `Pago a proveedor ${supplier.nombre} - Compra #${purchase.id}`
                : `Pago a proveedor ${supplier.nombre}`;
            const movement = await CashSessionMovementModel.create({
                cash_session_id: resolvedCashSessionId,
                user_id: req.usuario.id,
                type: 'egreso',
                amount,
                description
            }, { transaction });

            cashMovementId = movement.id;
            usedCashSessionId = resolvedCashSessionId;

            await logAudit({
                user_id: req.usuario.id,
                action: 'CASH_EXPENSE',
                entity_type: 'cash_session',
                entity_id: resolvedCashSessionId,
                session_id: resolvedCashSessionId,
                new_values: { amount, description },
                details: `Egreso de efectivo por pago a proveedor ${supplier.nombre}: ${amount}`
            }, req, transaction);
        }
    }

    const payment = await SupplierPaymentsModel.create({
        supplier_id: supplier.id,
        purchase_id: purchase ? purchase.id : null,
        amount,
        payment_date: payment_date || new Date(),
        payment_method: method,
        notes,
        created_by: req.usuario?.nombre || req.usuario?.username || 'Sistema',
        created_by_id: req.usuario?.id || null,
        cash_session_id: usedCashSessionId,
        cash_movement_id: cashMovementId
    }, { transaction });

    if (purchase) {
        await SupplierPaymentAllocationModel.create({
            supplier_payment_id: payment.id,
            purchase_id: purchase.id,
            target_type: 'purchase',
            amount: roundMoney(amount)
        }, { transaction });
    }

    return payment;
};

const enrichSupplier = async (supplier) => {
    const financials = await getSupplierBalance(supplier.id);
    return {
        ...supplier.toJSON(),
        initial_debt: financials.initial_debt,
        purchases_total: financials.purchases_total,
        payments_total: financials.payments_total,
        balance: financials.balance
    };
};

// Calcula los saldos de varios proveedores con 2 consultas agregadas en lugar de 2 por proveedor.
const enrichSuppliersBatch = async (suppliers) => {
    const list = Array.isArray(suppliers) ? suppliers : [];
    if (list.length === 0) return [];

    const ids = list.map(supplier => supplier.id);
    const [purchasesAgg, paymentsAgg] = await Promise.all([
        PurchaseModel.findAll({
            attributes: [
                'supplier_id',
                [db.fn('SUM', db.col('cost')), 'total']
            ],
            where: { supplier_id: { [Op.in]: ids } },
            group: ['supplier_id'],
            raw: true
        }),
        SupplierPaymentsModel.findAll({
            attributes: [
                'supplier_id',
                [db.fn('SUM', db.col('amount')), 'total']
            ],
            where: { supplier_id: { [Op.in]: ids }, voided_at: null },
            group: ['supplier_id'],
            raw: true
        })
    ]);

    const purchasesBySupplier = new Map(purchasesAgg.map(row => [Number(row.supplier_id), Number(row.total || 0)]));
    const paymentsBySupplier = new Map(paymentsAgg.map(row => [Number(row.supplier_id), Number(row.total || 0)]));

    return list.map((supplier) => {
        const initialDebt = roundMoney(supplier.initial_debt || 0);
        const purchasesTotal = roundMoney(purchasesBySupplier.get(Number(supplier.id)) || 0);
        const paymentsTotal = roundMoney(paymentsBySupplier.get(Number(supplier.id)) || 0);
        return {
            ...supplier.toJSON(),
            initial_debt: initialDebt,
            purchases_total: purchasesTotal,
            payments_total: paymentsTotal,
            balance: roundMoney(initialDebt + purchasesTotal - paymentsTotal)
        };
    });
};

/**
 * @description Obtiene todos los permisos disponibles en el sistema.
 */
export const getAllPermissions = async (req, res) => {
    try {
        const permissions = await PermissionModel.findAll({ order: [['modulo', 'ASC'], ['nombre', 'ASC']] });
        res.json(permissions);
    } catch (error) {
        console.error("Error al obtener todos los permisos:", error);
        res.status(500).json({ message: 'Error interno al obtener los permisos.' });
    }
};

/**
 * @description Obtiene los permisos de un usuario, combinando los de su rol y sus overrides.
 */
export const getUserPermissions = async (req, res) => {
    try {
        const { id } = req.params;
        const user = await UsuarioModel.findByPk(id, { include: [{ model: RoleModel, as: 'rol' }] });

        if (!user) {
            return res.status(404).json({ message: 'Usuario no encontrado' });
        }

        // 1. Obtener permisos del rol
        const rolePermissionsQuery = `
            SELECT p.id, p.nombre, p.modulo
            FROM roles_permisos rp
            JOIN permisos p ON rp.permiso_id = p.id
            WHERE rp.rol_id = ?
        `;
        const rolePermissions = await db.query(rolePermissionsQuery, { replacements: [user.rol_id], type: db.QueryTypes.SELECT });

        // 2. Obtener overrides del usuario
        const userOverrides = await UserPermissionModel.findAll({
            where: { user_id: id },
            include: [{ model: PermissionModel, as: 'permiso', attributes: ['id', 'nombre'] }]
        });

        res.json({
            rolePermissions, // Permisos que vienen del rol
            userOverrides    // Permisos específicos (grant/revoke)
        });

    } catch (error) {
        console.error("Error al obtener permisos del usuario:", error);
        res.status(500).json({ message: 'Error interno al obtener los permisos del usuario.' });
    }
};

/**
 * @description Añade o actualiza un permiso personalizado (grant/revoke) para un usuario.
 */
export const addUserPermission = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const { id: user_id } = req.params;
        const { permission_id, type } = req.body;

        if (!permission_id || !['grant', 'revoke'].includes(type)) {
            await transaction.rollback();
            return res.status(400).json({ message: 'permission_id y type (grant/revoke) son requeridos.' });
        }

        // Usamos upsert para crear o actualizar el override.
        // Si ya existe un override para este usuario y permiso, se actualizará el tipo.
        await UserPermissionModel.upsert({
            user_id,
            permission_id,
            type
        }, { transaction });

        await logAudit({
            user_id: req.usuario.id,
            action: 'UPDATE_USER_PERMISSION',
            entity_type: 'user_permissions',
            entity_id: user_id,
            new_values: { user_id, permission_id, type },
            details: `Se aplicó el permiso '${type}' (ID: ${permission_id}) al usuario con ID: ${user_id}.`
        }, req, transaction);

        await transaction.commit();
        res.status(200).json({ message: 'Permiso de usuario actualizado correctamente.' });

    } catch (error) {
        await transaction.rollback();
        console.error("Error al añadir permiso de usuario:", error);
        res.status(500).json({ message: 'Error al añadir el permiso.' });
    }
};

/**
 * @description Elimina un permiso personalizado de un usuario.
 */
export const removeUserPermission = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const { id: user_id, permission_id } = req.params;

        const deleted = await UserPermissionModel.destroy({
            where: {
                user_id,
                permission_id
            },
            transaction
        });

        if (deleted) {
            await logAudit({
                user_id: req.usuario.id,
                action: 'REMOVE_USER_PERMISSION',
                entity_type: 'user_permissions',
                entity_id: user_id,
                old_values: { user_id, permission_id },
                details: `Se eliminó el override de permiso (ID: ${permission_id}) para el usuario con ID: ${user_id}.`
            }, req, transaction);

            await transaction.commit();
            res.status(200).json({ message: 'Permiso personalizado eliminado.' });
        } else {
            await transaction.rollback();
            res.status(404).json({ message: 'No se encontró un permiso personalizado para eliminar.' });
        }
    } catch (error) {
        await transaction.rollback();
        console.error("Error al eliminar permiso de usuario:", error);
        res.status(500).json({ message: 'Error al eliminar el permiso.' });
    }
};

export const getReportSummary = async (req, res) => {
    try {
        const { reportType, startDate, endDate, productId, supplierId } = req.query;

        let whereClause = {};
        let relatedWhereClause = {};
        let stockIncludeWhereClause = {};
        let purchaseWhereClause = {};

        if (startDate && endDate) {
            const start = new Date(startDate);
            start.setUTCHours(0, 0, 0, 0);
            const end = new Date(endDate);
            end.setUTCHours(23, 59, 59, 999);
            relatedWhereClause.createdAt = { [Op.between]: [start, end] };
        }
        if (productId) whereClause.stock_id = productId;
        if (supplierId) {
            stockIncludeWhereClause.supplier_id = supplierId;
            purchaseWhereClause.supplier_id = supplierId;
        }

        let total = 0;
        if (reportType === 'salesSummary') {
            const result = await SaleDetailModel.findOne({
                attributes: [[db.fn('SUM', db.literal('`sale_detail`.`quantity` * `sale_detail`.`price`')), 'total']],
                where: whereClause,
                include: [
                    {
                        model: SaleModel,
                        as: 'sale',
                        where: relatedWhereClause,
                        required: true,
                        attributes: []
                    },
                    {
                        model: StockModel,
                        as: 'stock',
                        where: stockIncludeWhereClause,
                        required: Object.keys(stockIncludeWhereClause).length > 0,
                        attributes: []
                    }
                ],
                raw: true
            });
            total = result ? result.total : 0;
        } else if (reportType === 'purchasesSummary') {
            const result = await PurchasesDetailsModel.findOne({
                attributes: [[db.fn('SUM', db.literal('COALESCE(`purchases_details`.`line_total`, `purchases_details`.`quantity` * `purchases_details`.`cost`)')), 'total']],
                where: whereClause,
                include: [
                    {
                        model: PurchaseModel,
                        as: 'purchase',
                        where: { ...relatedWhereClause, ...purchaseWhereClause },
                        required: true,
                        attributes: []
                    },
                    {
                        model: StockModel,
                        as: 'stock',
                        attributes: []
                    }
                ],
                raw: true
            });
            total = result ? result.total : 0;
        }

        res.json({ total: total || 0 });

    } catch (error) {
        console.error('Error getting report summary:', error);
        res.status(500).json({ message: 'Error getting report summary: ' + error.message });
    }
};

export const getFullReport = async (req, res) => {
    try {
        const { reportType, startDate, endDate, productId, supplierId } = req.query;
        const requestedLimit = parseInt(req.query.limit, 10);
        const reportLimit = Math.min(Math.max(requestedLimit || 5000, 1), 10000);

        let whereClause = {};
        let relatedWhereClause = {};
        let stockIncludeWhereClause = {};
        let purchaseWhereClause = {};

        if (startDate && endDate) {
            const start = new Date(startDate);
            start.setUTCHours(0, 0, 0, 0);
            const end = new Date(endDate);
            end.setUTCHours(23, 59, 59, 999);
            relatedWhereClause.createdAt = { [Op.between]: [start, end] };
        }
        if (productId) whereClause.stock_id = productId;
        if (supplierId) {
            stockIncludeWhereClause.supplier_id = supplierId;
            purchaseWhereClause.supplier_id = supplierId;
        }

        let rows = [];
        if (reportType === 'salesSummary') {
            rows = await SaleDetailModel.findAll({
                where: whereClause,
                include: [
                    {
                        model: SaleModel, as: 'sale', where: relatedWhereClause, required: true,
                        include: [{ model: UsuarioModel, as: 'usuario', attributes: ['username'] }]
                    },
                    {
                        model: StockModel, as: 'stock', where: stockIncludeWhereClause,
                        required: Object.keys(stockIncludeWhereClause).length > 0,
                        include: [{ model: SupplierModel, attributes: ['nombre'] }]
                    }
                ],
                order: [[{ model: SaleModel, as: 'sale' }, 'createdAt', 'DESC']],
                limit: reportLimit + 1
            });
        } else if (reportType === 'purchasesSummary') {
            rows = await PurchasesDetailsModel.findAll({
                where: whereClause,
                include: [
                    {
                        model: PurchaseModel,
                        as: 'purchase',
                        where: { ...relatedWhereClause, ...purchaseWhereClause },
                        required: true,
                        include: [{ model: SupplierModel, as: 'supplierMaster', attributes: ['id', 'nombre'] }]
                    },
                    {
                        model: StockModel,
                        as: 'stock',
                        include: [{ model: SupplierModel, attributes: ['nombre'] }]
                    }
                ],
                order: [[{ model: PurchaseModel, as: 'purchase' }, 'createdAt', 'DESC']],
                limit: reportLimit + 1
            });
        }

        const truncated = rows.length > reportLimit;
        if (truncated) rows = rows.slice(0, reportLimit);

        res.json({ rows, truncated, limit: reportLimit });

    } catch (error) {
        console.error('Error getting full report:', error);
        res.status(500).json({ message: 'Error getting full report: ' + error.message });
    }
};


export const checkCustomerDuplicate = async (req, res) => {
    try {
        const { dni, email, phone, customerId } = req.query; // customerId para excluir al cliente actual en edición

        const whereConditions = {
            [Op.or]: []
        };

        if (dni) {
            whereConditions[Op.or].push({ dni });
        }
        if (email) {
            whereConditions[Op.or].push({ email });
        }
        if (phone) {
            whereConditions[Op.or].push({ phone });
        }

        // Si no se proporciona ningún campo para verificar, retornar error
        if (whereConditions[Op.or].length === 0) {
            return res.status(400).json({ message: 'Debe proporcionar al menos un campo (dni, email o phone) para verificar.' });
        }

        // Excluir al cliente actual si se está editando
        if (customerId) {
            whereConditions.id = { [Op.ne]: customerId };
        }

        const existingCustomer = await CustomerModel.findOne({
            where: whereConditions
        });

        if (existingCustomer) {
            let duplicatedField = '';
            if (dni && existingCustomer.dni === dni) duplicatedField = 'DNI';
            else if (phone && existingCustomer.phone === phone) duplicatedField = 'Teléfono';
            else if (email && existingCustomer.email === email) duplicatedField = 'Email';

            return res.json({ exists: true, duplicatedField, customer: existingCustomer });
        } else {
            return res.json({ exists: false });
        }
    } catch (error) {
        console.error('Error checking customer duplicate:', error);
        res.status(500).json({ message: 'Error al verificar duplicado de cliente', error: error.message });
    }
};


// no borrar
export const getPurchase = async (req, res) => {
    try {
        const purchase = await PurchaseModel.findAll({
            where: {
                id: req.params.id
            },
        })
        res.json(purchase)
    } catch (error) {
        res.json({ message: error.message })
    }
}
export const getPurchases = async (req, res) => {
    try {
        const {
            page = 1,
            limit = 5,
            factura,
            supplier,
            supplier_id,
            startDate,
            endDate,
            stock_id
        } = req.query;

        let whereClause = {};
        if (factura) whereClause.factura = { [Op.like]: `%${factura}%` };
        if (supplier) whereClause.supplier = { [Op.like]: `%${supplier}%` };
        if (supplier_id) whereClause.supplier_id = supplier_id;

        if (startDate && endDate) {
            const start = new Date(startDate);
            const end = new Date(endDate);
            end.setHours(23, 59, 59, 999);
            whereClause.createdAt = { [Op.between]: [start, end] };
        } else if (startDate) {
            whereClause.createdAt = { [Op.gte]: new Date(startDate) };
        } else if (endDate) {
            const end = new Date(endDate);
            end.setHours(23, 59, 59, 999);
            whereClause.createdAt = { [Op.lte]: end };
        }

        let includeClause = [{
            model: PurchasesDetailsModel,
            as: 'details',
            required: false,
            include: [{
                model: StockModel,
                as: 'stock',
                attributes: ['id', 'name', 'description', 'units_id', 'tipo_venta']
            }]
        }, {
            model: SupplierModel,
            as: 'supplierMaster',
            attributes: ['id', 'nombre', 'activo'],
            required: false
        }];

        if (stock_id) {
            includeClause[0].where = { stock_id: stock_id };
            includeClause[0].required = true;
        }

        const offset = (parseInt(page) - 1) * parseInt(limit);

        const { count, rows } = await PurchaseModel.findAndCountAll({
            where: whereClause,
            include: includeClause,
            distinct: true,
            order: [['id', 'DESC']],
            limit: parseInt(limit),
            offset: offset,
            subQuery: false
        });

        res.json({
            rows,
            pagination: {
                total: count,
                page: parseInt(page),
                limit: parseInt(limit),
                totalPages: Math.ceil(count / limit)
            }
        });

    } catch (error) {
        console.error("Error al obtener las compras:", error);
        res.status(500).json({ message: 'Error al obtener las compras: ' + error.message });
    }
};


export const createFullPurchase = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const {
            createdAt,
            factura,
            supplier_id,
            tempValues,
            payment_condition,
            initial_payments = [],
            cash_session_id,
            affect_cash = true
        } = req.body;

        const normalizedItems = normalizePurchaseItems(tempValues);
        const total = roundMoney(normalizedItems.reduce((sum, item) => sum + item.lineTotal, 0));
        if (!Number.isFinite(total) || total <= 0) {
            throw new ValidationError('El total de la compra debe ser mayor a cero.');
        }

        if (!supplier_id) {
            throw new ValidationError('Debes seleccionar un proveedor.');
        }

        const supplierRecord = await SupplierModel.findByPk(supplier_id, { transaction });
        if (!supplierRecord) {
            throw new ValidationError('Proveedor no encontrado', 404);
        }
        if (!supplierRecord.activo) {
            throw new ValidationError('El proveedor está inactivo.');
        }

        const supplierName = supplierRecord.nombre;
        const initialPayments = Array.isArray(initial_payments)
            ? initial_payments
                .map(payment => ({
                    amount: roundMoney(payment.amount),
                    payment_method: normalizePaymentMethod(payment.payment_method),
                    notes: payment.notes || null
                }))
                .filter(payment => payment.amount > 0)
            : [];

        const initialPaid = roundMoney(initialPayments.reduce((sum, payment) => sum + payment.amount, 0));
        if (initialPaid > total + 0.01) {
            throw new ValidationError('Los pagos iniciales no pueden superar el total de la compra.');
        }

        const requestedCondition = payment_condition
            ? normalizePurchaseCondition(payment_condition)
            : null;
        if (requestedCondition && requestedCondition !== 'cuenta corriente' && initialPaid < total - 0.01) {
            throw new ValidationError('La condición contado o cheque requiere registrar el pago total de la compra.');
        }

        const hasCheque = initialPayments.some(payment => payment.payment_method === 'cheque');
        const derivedCondition = initialPaid >= total - 0.01
            ? (hasCheque ? 'cheque' : 'contado')
            : 'cuenta corriente';

        const confirmDuplicate = normalizeBooleanFlag(req.body?.confirmDuplicate, false);
        const duplicateCandidates = await findDuplicatePurchasesForRequest({
            supplierId: supplierRecord.id,
            invoice: factura,
            dateValue: createdAt,
            total,
            items: normalizedItems,
            transaction
        });
        if (duplicateCandidates.length > 0 && !confirmDuplicate) {
            await transaction.rollback();
            return res.status(409).json({
                code: 'DUPLICATE_PURCHASE_CONFIRMATION_REQUIRED',
                message: 'Ya existe una compra con los mismos datos. Revisala o confirmá que querés guardarla igual.',
                duplicates: duplicateCandidates
            });
        }

        const newPurchase = await PurchaseModel.create({
            createdAt,
            factura,
            supplier: supplierName,
            supplier_id: supplierRecord.id,
            supplier_name_snapshot: supplierName,
            cost: total,
            payment_condition: derivedCondition,
            updated_by: req.usuario?.id || null
        }, { transaction });

        const affectedStockIds = new Set();

        for (const item of normalizedItems) {
            const { stock_id, quantity, unitCost, lineTotal } = item;

            await PurchasesDetailsModel.create({
                purchasesId: newPurchase.id,
                stock_id,
                quantity,
                cost: unitCost,
                line_total: lineTotal,
                createdAt: newPurchase.createdAt,
                updatedAt: newPurchase.createdAt
            }, { transaction });

            const stockItem = await StockModel.findByPk(stock_id, {
                transaction,
                lock: transaction.LOCK.UPDATE
            });
            if (stockItem && Number(stockItem.is_purchasable) === 0) {
                throw new ValidationError(`${stockItem.name} no está disponible para compras.`);
            }
            if (stockItem) {
                await stockItem.increment('stock', {
                    by: quantity,
                    transaction
                });
                affectedStockIds.add(stock_id);
            }
        }

        await recalculateStockCostsFromLatestPurchase([...affectedStockIds], transaction);

        for (const payment of initialPayments) {
            await createSupplierPaymentWithCash({
                req,
                transaction,
                supplier: supplierRecord,
                purchase: newPurchase,
                amount: payment.amount,
                payment_method: payment.payment_method,
                notes: payment.notes,
                cash_session_id,
                affect_cash
            });
        }

        await transaction.commit();

        void logLowStockAlerts([...affectedStockIds], req.usuario?.id || req.user?.id);
        void logAudit({
            user_id: req.usuario.id,
            action: 'CREAR_COMPRA',
            entity_type: 'purchase',
            entity_id: newPurchase.id,
            new_values: {
                factura,
                supplier: supplierName,
                supplier_id: supplierRecord?.id || null,
                cost: total,
                payment_condition: derivedCondition,
                initial_paid: initialPaid,
                duplicate_confirmed: confirmDuplicate && duplicateCandidates.length > 0,
                duplicate_candidates: duplicateCandidates.map(purchase => purchase.id)
            },
            details: `Se creó la compra con factura ${factura} del proveedor ${supplierName} por un total de ${total}. Condición: ${derivedCondition}.`
        }, req);

        const finalPurchase = await PurchaseModel.findByPk(newPurchase.id, {
            include: [{
                model: PurchasesDetailsModel,
                as: 'details',
                include: [{
                    model: StockModel,
                    as: 'stock',
                    attributes: ['name', 'description']
                }]
            }, {
                model: SupplierModel,
                as: 'supplierMaster',
                attributes: ['id', 'nombre', 'activo']
            }, {
                model: SupplierPaymentsModel,
                as: 'payments'
            }]
        });

        res.status(200).json(finalPurchase);

    } catch (error) {
        if (!transaction.finished) {
            await transaction.rollback();
        }
        console.error("Error en createFullPurchase:", error);
        res.status(error.statusCode || 500).json({ message: 'Error al registrar la compra: ' + error.message });
    }
};



export const getPurchaseDetails = async (req, res) => {
    try {
        const {
            page = 0,
            limit = 10,
            startDate,
            endDate,
            productId,
            supplierId,
        } = req.query;

        let whereClause = {};
        let purchaseWhereClause = {};
        let stockIncludeWhereClause = {};

        if (startDate && endDate) {
            const start = new Date(startDate);
            start.setUTCHours(0, 0, 0, 0);
            const end = new Date(endDate);
            end.setUTCHours(23, 59, 59, 999);
            purchaseWhereClause.createdAt = {
                [Op.between]: [start, end]
            };
        } else if (startDate) {
            const start = new Date(startDate);
            start.setUTCHours(0, 0, 0, 0);
            purchaseWhereClause.createdAt = {
                [Op.gte]: start
            };
        } else if (endDate) {
            const end = new Date(endDate);
            end.setUTCHours(23, 59, 59, 999);
            purchaseWhereClause.createdAt = {
                [Op.lte]: end
            };
        }

        if (productId) {
            whereClause.stock_id = productId;
        }

        if (supplierId) {
            purchaseWhereClause.supplier_id = supplierId;
        }

        const offset = parseInt(page) * parseInt(limit);

        const { count, rows } = await PurchasesDetailsModel.findAndCountAll({
            where: whereClause,
            attributes: [
                'id',
                'purchasesId',
                'stock_id',
                'quantity',
                'cost',
                'line_total'
            ],
            include: [
                {
                    model: PurchaseModel,
                    attributes: ['id', 'createdAt', 'factura', 'supplier_id', 'supplier_name_snapshot', 'payment_condition'],
                    as: 'purchase',
                    where: purchaseWhereClause,
                    required: Object.keys(purchaseWhereClause).length > 0,
                    include: [
                        {
                            model: SupplierModel,
                            as: 'supplierMaster',
                            attributes: ['id', 'nombre']
                        }
                    ]
                },
                {
                    model: StockModel,
                    attributes: ['id', 'name', 'description', 'category_id', 'units_id'],
                    as: 'stock',
                    include: [
                        {
                            model: SupplierModel,
                            attributes: ['nombre']
                        }
                    ]
                }
            ],
            order: [
                [{ model: PurchaseModel, as: 'purchase' }, 'createdAt', 'DESC']
            ],
            distinct: true,
            limit: parseInt(limit),
            offset: offset
        });

        res.json({ rows, count });
    } catch (error) {
        console.error('Error al obtener los detalles de compra:', error);
        res.status(500).json({ message: 'Error al obtener los detalles de compra: ' + error.message });
    }
};

// no borrar
export const deletePurchase = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const purchaseId = Number(req.params.id);
        const purchase = await PurchaseModel.findByPk(purchaseId, {
            transaction,
            lock: transaction.LOCK.UPDATE
        });
        if (!purchase) {
            throw new ValidationError('Compra no encontrada', 404);
        }

        const purchaseDetails = await PurchasesDetailsModel.findAll({
            where: { purchasesId: purchaseId },
            transaction
        });
        const activePaymentEntries = await getPurchaseActivePaymentsForDeletion(purchaseId, transaction);
        const confirmVoidPayments = normalizeBooleanFlag(req.body?.confirmVoidPayments, false);

        if (activePaymentEntries.length > 0) {
            const serializedPayments = activePaymentEntries.map(serializePurchasePaymentForDeletion);
            const sharedPayments = activePaymentEntries.filter(entry => !entry.isExclusive);

            if (sharedPayments.length > 0) {
                await transaction.rollback();
                return res.status(409).json({
                    code: 'PURCHASE_HAS_SHARED_PAYMENTS',
                    message: 'No se puede eliminar la compra porque tiene pagos compartidos con otras compras o deuda inicial. Anulá esos pagos desde Proveedores y volvé a intentar.',
                    canVoidAndDelete: false,
                    payments: serializedPayments
                });
            }

            const userPermissions = getUserPermissionsFromRequest(req);
            if (!userPermissions.includes('accion_anular_pago_proveedor')) {
                await transaction.rollback();
                return res.status(403).json({
                    code: 'VOID_PAYMENT_PERMISSION_REQUIRED',
                    message: 'No tenés permiso para anular los pagos activos de esta compra. Un usuario habilitado debe anularlos desde Proveedores antes de eliminarla.',
                    canVoidAndDelete: false,
                    payments: serializedPayments
                });
            }

            if (!confirmVoidPayments) {
                await transaction.rollback();
                return res.status(409).json({
                    code: 'PURCHASE_ACTIVE_PAYMENTS_CONFIRMATION_REQUIRED',
                    message: 'La compra tiene pagos activos. Si continuás, se anularán esos pagos y luego se eliminará la compra.',
                    canVoidAndDelete: true,
                    payments: serializedPayments
                });
            }
        }

        const voidedPayments = [];
        if (activePaymentEntries.length > 0) {
            const normalizedInvoice = normalizePurchaseInvoice(purchase.factura);
            const reason = `Eliminación de compra #${purchase.id}${!purchaseHasNoInvoice(normalizedInvoice) ? ` (Factura ${purchase.factura})` : ''}`;

            for (const entry of activePaymentEntries) {
                const supplier = await SupplierModel.findByPk(entry.payment.supplier_id, { transaction });
                if (!supplier) {
                    throw new ValidationError('Proveedor del pago no encontrado', 404);
                }
                await voidSupplierPaymentInTransaction({
                    req,
                    transaction,
                    supplier,
                    payment: entry.payment,
                    reason
                });
                voidedPayments.push(serializePurchasePaymentForDeletion(entry));
            }
        }

        await SupplierPaymentsModel.update(
            { purchase_id: null },
            { where: { purchase_id: purchaseId }, transaction }
        );
        await SupplierPaymentAllocationModel.destroy({
            where: { purchase_id: purchaseId },
            transaction
        });
        await PurchaseConditionChangeModel.destroy({
            where: { purchase_id: purchaseId },
            transaction
        });

        const affectedStockIds = new Set();
        for (const detail of purchaseDetails) {
            const stockItem = await StockModel.findByPk(detail.stock_id, { transaction });
            if (stockItem) {
                await stockItem.decrement('stock', {
                    by: detail.quantity,
                    transaction
                });
                affectedStockIds.add(stockItem.id);
            }
        }

        await PurchasesDetailsModel.destroy({
            where: { purchasesId: purchaseId },
            transaction
        });
        await PurchaseModel.destroy({
            where: { id: purchaseId },
            transaction
        });
        await recalculateStockCostsFromLatestPurchase([...affectedStockIds], transaction);

        await logAudit({
            user_id: req.usuario?.id,
            action: 'ELIMINAR_COMPRA',
            entity_type: 'purchase',
            entity_id: purchaseId,
            old_values: {
                factura: purchase.factura,
                supplier: purchase.supplier_name_snapshot || purchase.supplier,
                supplier_id: purchase.supplier_id,
                cost: roundMoney(Number(purchase.cost || 0)),
                payment_condition: purchase.payment_condition,
                stock_affected: [...affectedStockIds],
                voided_payment_ids: voidedPayments.map(payment => payment.id)
            },
            new_values: {
                stock_reverted: true,
                voided_payments: voidedPayments.map(payment => ({
                    id: payment.id,
                    amount: payment.amount,
                    payment_method: payment.payment_method
                }))
            },
            details: `Se eliminó la compra #${purchaseId}${purchase.factura ? ` (Factura ${purchase.factura})` : ''} y se actualizó el stock.`
        }, req, transaction);

        await transaction.commit();
        void logLowStockAlerts([...affectedStockIds], req.usuario?.id || req.user?.id);
        res.json({
            message: voidedPayments.length > 0
                ? `Compra eliminada correctamente, stock actualizado y ${voidedPayments.length} pago(s) anulado(s).`
                : 'Registro eliminado correctamente y stock actualizado.',
            voided_payments: voidedPayments
        });
    } catch (error) {
        if (!transaction.finished) {
            await transaction.rollback();
        }
        console.error("Error al eliminar la compra y actualizar stock:", error);
        res.status(error.statusCode || 500).json({ message: 'Error al eliminar la compra: ' + error.message });
    }
};
// no borrar

export const updatePurchase = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const purchaseId = req.params.id;
        const { createdAt, factura, supplier_id, tempValues } = req.body;
        const normalizedItems = normalizePurchaseItems(tempValues);
        const total = roundMoney(normalizedItems.reduce((sum, item) => sum + item.lineTotal, 0));

        const currentPurchase = await PurchaseModel.findByPk(purchaseId, { transaction });
        if (!currentPurchase) {
            throw new ValidationError('Compra no encontrada', 404);
        }
        if (!Number.isFinite(total) || total <= 0) {
            throw new ValidationError('El total de la compra debe ser mayor a cero.');
        }

        const activePaymentSummary = await getPurchaseActivePaymentSummary(purchaseId, transaction);
        const paidTotal = activePaymentSummary.paidTotal;
        const hasActivePayments = activePaymentSummary.activePaymentCount > 0;

        const hasSupplierField = Object.prototype.hasOwnProperty.call(req.body || {}, 'supplier_id');
        const requestedSupplierId = hasSupplierField ? supplier_id : currentPurchase.supplier_id;
        const supplierChanged = Number(requestedSupplierId || 0) !== Number(currentPurchase.supplier_id || 0);

        if (hasActivePayments && supplierChanged) {
            throw new ValidationError('No se puede cambiar el proveedor de una compra con pagos registrados.');
        }
        if (hasActivePayments && total < paidTotal - 0.01) {
            throw new ValidationError('El total de la compra no puede ser menor a los pagos ya registrados.');
        }

        if (!requestedSupplierId) {
            throw new ValidationError('Debes seleccionar un proveedor.');
        }

        const supplierRecord = await SupplierModel.findByPk(requestedSupplierId, { transaction });
        if (!supplierRecord) {
            throw new ValidationError('Proveedor no encontrado', 404);
        }
        if (!supplierRecord.activo) {
            throw new ValidationError('El proveedor está inactivo.');
        }

        // 1. Obtener detalles antiguos y crear un mapa para fácil acceso
        const oldDetails = await PurchasesDetailsModel.findAll({
            where: { purchasesId: purchaseId },
            transaction
        });
        // Sumar cantidades: una compra puede tener el mismo producto en más de una línea.
        const oldDetailsMap = new Map();
        oldDetails.forEach(item => {
            oldDetailsMap.set(item.stock_id, (oldDetailsMap.get(item.stock_id) || 0) + Number(item.quantity || 0));
        });

        // 2. Crear mapa de nuevos detalles y obtener todos los IDs de productos involucrados
        const newDetailsMap = new Map();
        normalizedItems.forEach(item => {
            newDetailsMap.set(item.stock_id, (newDetailsMap.get(item.stock_id) || 0) + item.quantity);
        });
        const allStockIds = new Set([...oldDetailsMap.keys(), ...newDetailsMap.keys()]);
        const changedStockIds = new Set();
        const stockIdsForCostRecalc = new Set();

        const normalizedCurrentInvoice = normalizePurchaseInvoice(currentPurchase.factura);
        const normalizedNextInvoice = normalizePurchaseInvoice(factura);
        const noInvoiceNext = purchaseHasNoInvoice(normalizedNextInvoice);
        const shouldCheckDuplicate = Number(currentPurchase.supplier_id || 0) !== Number(supplierRecord.id)
            || normalizedCurrentInvoice !== normalizedNextInvoice
            || (noInvoiceNext && (
                getPurchaseDateKey(currentPurchase.createdAt) !== getPurchaseDateKey(createdAt)
                || Math.abs(roundMoney(Number(currentPurchase.cost || 0)) - roundMoney(total)) > 0.01
                || buildPurchaseItemsSignature(oldDetails) !== buildPurchaseItemsSignature(normalizedItems)
            ));

        if (shouldCheckDuplicate) {
            const confirmDuplicate = normalizeBooleanFlag(req.body?.confirmDuplicate, false);
            const duplicateCandidates = await findDuplicatePurchasesForRequest({
                supplierId: supplierRecord.id,
                invoice: factura,
                dateValue: createdAt,
                total,
                items: normalizedItems,
                excludePurchaseId: purchaseId,
                transaction
            });
            if (duplicateCandidates.length > 0 && !confirmDuplicate) {
                await transaction.rollback();
                return res.status(409).json({
                    code: 'DUPLICATE_PURCHASE_CONFIRMATION_REQUIRED',
                    message: 'Ya existe otra compra con los mismos datos. Revisala o confirmá que querés guardar los cambios igual.',
                    duplicates: duplicateCandidates
                });
            }
        }

        // 3. Calcular y aplicar diferencias de stock
        for (const stockId of allStockIds) {
            const stockItem = await StockModel.findByPk(stockId, { transaction });
            if (!stockItem) continue;
            stockIdsForCostRecalc.add(stockId);

            const oldQty = oldDetailsMap.get(stockId) || 0;
            const newQty = newDetailsMap.get(stockId) || 0;
            const diff = newQty - oldQty;
            if (diff !== 0) {
                await stockItem.increment('stock', { by: diff, transaction });
                changedStockIds.add(stockId);
            }
        }

        // 4. Actualizar la cabecera de la compra
        const nextSupplierId = supplierRecord.id;
        const nextSupplierName = supplierRecord.nombre;
        await PurchaseModel.update({
            createdAt,
            factura,
            supplier: nextSupplierName,
            supplier_id: nextSupplierId,
            supplier_name_snapshot: nextSupplierName,
            cost: total,
            updated_by: req.usuario?.id || null
        }, {
            where: { id: purchaseId },
            transaction
        });

        // 5. Eliminar detalles antiguos y crear los nuevos (reemplazo completo)
        await PurchasesDetailsModel.destroy({
            where: { purchasesId: purchaseId },
            transaction
        });

        const detailsToCreate = normalizedItems.map(item => ({
            purchasesId: purchaseId,
            stock_id: item.stock_id,
            quantity: item.quantity,
            cost: item.unitCost,
            line_total: item.lineTotal
        }));

        await PurchasesDetailsModel.bulkCreate(detailsToCreate, { transaction });
        await recalculateStockCostsFromLatestPurchase([...stockIdsForCostRecalc], transaction);

        // 6. Confirmar la transacción
        await transaction.commit();
        void logLowStockAlerts([...changedStockIds], req.usuario?.id || req.user?.id);

        // 7. Devolver la compra actualizada
        const finalPurchase = await PurchaseModel.findByPk(purchaseId, {
            include: [{
                model: PurchasesDetailsModel,
                as: 'details',
                include: [{
                    model: StockModel,
                    as: 'stock',
                    attributes: ['name', 'description']
                }]
            }, {
                model: SupplierModel,
                as: 'supplierMaster',
                attributes: ['id', 'nombre', 'activo']
            }]
        });

        res.status(200).json(finalPurchase);

    } catch (error) {
        if (!transaction.finished) {
            await transaction.rollback();
        }
        console.error("Error en updatePurchase:", error);
        res.status(error.statusCode || 500).json({ message: 'Error al actualizar la compra: ' + error.message });
    }
};
// no borrar
export const createStocks = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const { presentations, components, ...productData } = req.body;
        productData.visible = 1;

        const productType = productData.product_type === 'composite' ? 'composite' : 'simple';
        productData.product_type = productType;
        let normalizedComponents = [];

        if (productType === 'composite') {
            if (Array.isArray(presentations) && presentations.length > 0) {
                throw new ValidationError('Un producto compuesto no puede tener presentaciones de venta.');
            }
            productData.stock_mode = productData.stock_mode === 'derived' ? 'derived' : 'stocked';
            const validation = await validateRecipeComponents({
                parentStockId: null,
                components,
                transaction
            });
            normalizedComponents = validation.components;
        } else {
            if (Array.isArray(components) && components.length > 0) {
                throw new ValidationError('Solo los productos compuestos pueden tener una receta.');
            }
            productData.stock_mode = 'stocked';
        }

        const refillConfiguration = normalizeRefillConfiguration({
            productType,
            refillComponentId: productData.refill_component_id,
            refillPrice: productData.refill_price,
            components: normalizedComponents
        });
        productData.refill_component_id = refillConfiguration.refill_component_id;
        productData.refill_price = refillConfiguration.refill_price;

        const newProduct = await StockModel.create(productData, { transaction });

        if (productType === 'simple' && presentations && Array.isArray(presentations) && presentations.length > 0) {
            for (const pres of presentations) {
                await ProductPresentationsModel.create({
                    ...pres,
                    stock_id: newProduct.id
                }, { transaction });
            }
        }

        if (normalizedComponents.length > 0) {
            await replaceRecipe({
                parentStockId: newProduct.id,
                components: normalizedComponents,
                transaction
            });
        }

        await transaction.commit();

        res.status(201).json({
            message: 'Producto guardado correctamente',
            product: newProduct
        });

    } catch (error) {
        await transaction.rollback();
        console.error("Error en createStocks:", error);
        res.status(error.statusCode || 500).json({ message: 'Error al crear el producto: ' + error.message });
    }
};


// no borrar
export const getStock = async (req, res) => {
    try {
        const stock = await StockModel.findAll({
            where: {
                id: req.params.id
            },
            include: [buildStockComponentsInclude()]
        })
        res.json(stock)
    } catch (error) {
        res.json({ message: error.message })
    }
}

export const getStocks = async (req, res) => {
    try {
        const {
            page = 1,
            limit = 10,
            name,
            barcode,
            category_id,
            supplier_id,
            tipo_venta,
            low_stock,
            unpaginated,
            sellable,
            purchasable
        } = req.query;

        let whereClause = {
            visible: 1
        };

        if (sellable === 'true') {
            whereClause.is_sellable = 1;
        }
        if (purchasable === 'true') {
            whereClause.is_purchasable = 1;
        }

        if (name) {
            const searchTerms = name.split(' ').filter(term => term.length > 0);
            whereClause[Op.and] = searchTerms.map(term => ({
                name: {
                    [Op.like]: `%${term}%`
                }
            }));
        }
        if (barcode) {
            whereClause.barcode = barcode;
        }
        if (category_id) {
            whereClause.category_id = category_id;
        }
        if (supplier_id) {
            whereClause.supplier_id = supplier_id;
        }
        if (tipo_venta) {
            whereClause.tipo_venta = tipo_venta;
        }

        if (low_stock === 'true') {
            whereClause.stock = {
                [Op.lte]: db.col('min_stock')
            };
        }

        const findOptions = {
            attributes: [
                'id', 'barcode', 'name', 'description', 'cost', 'stock', 'visible',
                'category_id', 'createdAt', 'updatedAt', 'units_id', 'price',
                'min_stock', 'tipo_venta', 'supplier_id', 'permite_decimales',
                'product_type', 'stock_mode', 'is_sellable', 'is_purchasable', 'extra_cost',
                'refill_component_id', 'refill_price',
                [db.col('unit.name'), 'unitName'],
                [db.col('unit.abreviatura'), 'unitAbbreviation'],
                [db.col('stockCategory.name'), 'categoryName']
            ],
            include: [
                {
                    model: UnitModel,
                    as: 'unit',
                    attributes: [],
                    required: true,
                },
                {
                    model: StockCategoryModel,
                    as: 'stockCategory',
                    attributes: [],
                    required: true,
                },
                {
                    model: SupplierModel,
                    as: 'supplier',
                    attributes: ['nombre'], // Seleccionar 'nombre' directamente desde la asociación
                    required: false,
                },
                // NEW: Include ProductPresentations
                {
                    model: ProductPresentationsModel,
                    as: 'presentations', // Alias defined in associations.js
                    attributes: ['id', 'name', 'quantity_in_base_units', 'price', 'barcode'],
                    required: false, // A product might not have presentations yet
                },
                buildStockComponentsInclude()
            ],
            where: whereClause,
            order: [
                ["id", "ASC"]
            ],
            distinct: true,
        };

        if (unpaginated !== 'true') {
            const offset = (parseInt(page) - 1) * parseInt(limit);
            findOptions.limit = parseInt(limit);
            findOptions.offset = offset;
        }

        let count;
        let rows;
        if (unpaginated === 'true') {
            rows = await StockModel.findAll(findOptions);
            count = rows.length;
        } else {
            const result = await StockModel.findAndCountAll(findOptions);
            count = result.count;
            rows = result.rows;
        }

        // Mapear los resultados para incluir supplierName en el nivel superior
        const productsWithSupplierName = rows.map(product => ({
            ...product.toJSON(),
            supplierName: product.supplier ? product.supplier.nombre : null
        }));

        res.json({
            products: productsWithSupplierName,
            pagination: unpaginated === 'true'
                ? { total: count, page: 1, limit: count, totalPages: 1 }
                : {
                    total: count,
                    page: parseInt(page),
                    limit: parseInt(limit),
                    totalPages: Math.ceil(count / limit)
                }
        });
    } catch (error) {
        console.error("Error al obtener stocks:", error);
        res.status(500).json({ message: error.message });
    }
};

export const getProductByBarcode = async (req, res) => {
    try {
        const { barcode } = req.params;
        const sellableOnly = req.query.sellable === 'true';
        const purchasableOnly = req.query.purchasable === 'true';

        // 1. Buscar si el código de barras corresponde a un combo activo
        const combo = await ComboModel.findOne({
            where: { barcode: barcode, is_active: true },
            include: [
                {
                    model: ComboItem,
                    as: 'combo_items',
                    include: [
                        {
                            model: StockModel,
                            as: 'stock',
                            attributes: ['id', 'name']
                        }
                    ]
                }
            ]
        });

        if (combo) {
            if (purchasableOnly) {
                return res.status(404).json({ message: 'Producto o combo no encontrado' });
            }
            // Si se encuentra un combo, devolverlo con un tipo específico
            return res.json({ ...combo.toJSON(), type: 'combo' });
        }

        // 2. Si no es un combo, buscar si corresponde a una presentación de producto
        const presentation = await ProductPresentationsModel.findOne({
            where: { barcode },
            include: [
                {
                    model: StockModel,
                    as: 'stock', // Asegúrate que este alias es correcto
                    include: [
                        { model: UnitModel, as: 'unit', attributes: ['name', 'abreviatura'] },
                        { model: StockCategoryModel, as: 'stockCategory', attributes: ['name'] },
                        buildStockComponentsInclude()
                    ]
                }
            ]
        });

        if (presentation) {
            const presentationJson = presentation.toJSON();
            if (sellableOnly && Number(presentationJson.stock.is_sellable) === 0) {
                return res.status(404).json({ message: 'Producto o combo no encontrado' });
            }
            if (purchasableOnly && Number(presentationJson.stock.is_purchasable) === 0) {
                return res.status(404).json({ message: 'Producto o combo no encontrado' });
            }
            // Añadir datos de la unidad base para conveniencia del frontend
            presentationJson.unitName = presentationJson.stock.unit.name;
            presentationJson.unitAbbreviation = presentationJson.stock.unit.abreviatura;
            presentationJson.permite_decimales = presentationJson.stock.permite_decimales;
            presentationJson.categoryName = presentationJson.stock.stockCategory.name;
            // Devolver con un tipo específico
            return res.json({ ...presentationJson, type: 'presentation' });
        }

        // 3. Si no es ni combo ni presentación, buscar un producto base
        const product = await StockModel.findOne({
            where: {
                barcode,
                visible: 1,
                ...(sellableOnly ? { is_sellable: 1 } : {}),
                ...(purchasableOnly ? { is_purchasable: 1 } : {})
            },
            include: [
                { model: UnitModel, as: 'unit', attributes: ['name', 'abreviatura'] },
                { model: StockCategoryModel, as: 'stockCategory', attributes: ['name'] },
                { model: SupplierModel, as: 'supplier', attributes: ['nombre'] },
                { model: ProductPresentationsModel, as: 'presentations', required: false },
                buildStockComponentsInclude()
            ]
        });

        if (product) {
            const productJson = product.toJSON();
            // Añadir nombres para conveniencia del frontend
            productJson.unitName = productJson.unit.name;
            productJson.unitAbbreviation = productJson.unit.abreviatura;
            productJson.categoryName = productJson.stockCategory.name;
            productJson.supplierName = productJson.supplier ? productJson.supplier.nombre : null;
            // Devolver con un tipo específico
            return res.json({ ...productJson, type: 'product' });
        }

        // 4. Si no se encuentra nada
        res.status(404).json({ message: 'Producto o combo no encontrado' });

    } catch (error) {
        console.error("Error en getProductByBarcode:", error);
        res.status(500).json({ message: 'Error al buscar por código de barras: ' + error.message });
    }
};

// no borrar
export const checkBarcodeGlobalUniqueness = async (req, res) => {
    try {
        const { barcode } = req.params;

        // Check in ProductPresentationsModel
        const existingInPresentations = await ProductPresentationsModel.findOne({
            where: { barcode: barcode }
        });
        if (existingInPresentations) {
            return res.json({ exists: true, source: 'presentation' });
        }

        // Check in ComboModel
        const existingInCombos = await ComboModel.findOne({
            where: { barcode: barcode }
        });
        if (existingInCombos) {
            return res.json({ exists: true, source: 'combo' });
        }

        // Check in StockModel
        const existingInStocks = await StockModel.findOne({
            where: { barcode: barcode }
        });
        if (existingInStocks) {
            return res.json({ exists: true, source: 'stock' });
        }

        return res.json({ exists: false });

    } catch (error) {
        console.error("Error al verificar unicidad global del código de barras:", error);
        res.status(500).json({ message: 'Error al verificar la unicidad del código de barras.', error: error.message });
    }
};

export const updateStock = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const { presentations, components, ...productData } = req.body;
        const productId = req.params.id;
        const hasComponentsPayload = Object.prototype.hasOwnProperty.call(req.body, 'components');
        const hasRefillComponentPayload = Object.prototype.hasOwnProperty.call(req.body, 'refill_component_id');
        const hasRefillPricePayload = Object.prototype.hasOwnProperty.call(req.body, 'refill_price');

        const productBeforeUpdate = await StockModel.findByPk(productId, {
            transaction,
            lock: transaction.LOCK.UPDATE
        });
        if (!productBeforeUpdate) {
            throw new ValidationError('Producto no encontrado.', 404);
        }
        const oldValues = productBeforeUpdate.toJSON();
        const oldProductType = oldValues.product_type || 'simple';

        let targetProductType = oldProductType;
        if (productData.product_type !== undefined) {
            if (!['simple', 'composite'].includes(productData.product_type)) {
                throw new ValidationError('El tipo de producto debe ser simple o compuesto.');
            }
            targetProductType = productData.product_type;
        }

        let normalizedComponents = null;
        let effectiveComponents = [];
        if (targetProductType === 'composite') {
            if (Array.isArray(presentations) && presentations.length > 0) {
                throw new ValidationError('Un producto compuesto no puede tener presentaciones de venta.');
            }

            productData.product_type = 'composite';
            productData.stock_mode = productData.stock_mode === 'derived'
                ? 'derived'
                : (productData.stock_mode === 'stocked'
                    ? 'stocked'
                    : (oldProductType === 'composite' ? (oldValues.stock_mode || 'stocked') : 'stocked'));

            if (hasComponentsPayload) {
                const validation = await validateRecipeComponents({
                    parentStockId: productId,
                    components,
                    transaction
                });
                normalizedComponents = validation.components;
                effectiveComponents = normalizedComponents;
            } else if (oldProductType !== 'composite') {
                throw new ValidationError('Un producto compuesto debe tener al menos un insumo en su receta.');
            } else {
                const existingRecipe = await ProductComponentModel.findAll({
                    where: { parent_stock_id: productId },
                    attributes: ['component_stock_id'],
                    transaction
                });
                if (existingRecipe.length === 0) {
                    throw new ValidationError('Un producto compuesto debe tener al menos un insumo en su receta.');
                }
                effectiveComponents = existingRecipe.map(component => ({
                    component_stock_id: Number(component.component_stock_id)
                }));
            }
        } else {
            if (hasComponentsPayload && Array.isArray(components) && components.length > 0) {
                throw new ValidationError('Solo los productos compuestos pueden tener una receta.');
            }
            productData.product_type = 'simple';
            productData.stock_mode = 'stocked';
        }

        const refillConfiguration = targetProductType === 'composite'
            ? normalizeRefillConfiguration({
                productType: 'composite',
                refillComponentId: hasRefillComponentPayload
                    ? productData.refill_component_id
                    : oldValues.refill_component_id,
                refillPrice: hasRefillPricePayload
                    ? productData.refill_price
                    : oldValues.refill_price,
                components: effectiveComponents
            })
            : { refill_component_id: null, refill_price: null };
        productData.refill_component_id = refillConfiguration.refill_component_id;
        productData.refill_price = refillConfiguration.refill_price;

        await StockModel.update(productData, {
            where: { id: productId },
            transaction
        });

        await ProductPresentationsModel.destroy({
            where: { stock_id: productId },
            transaction
        });

        if (targetProductType === 'simple' && presentations && Array.isArray(presentations) && presentations.length > 0) {
            const presentationsToCreate = presentations.map(pres => ({
                ...pres,
                stock_id: productId
            }));
            await ProductPresentationsModel.bulkCreate(presentationsToCreate, { transaction });
        }

        if (targetProductType === 'composite' && normalizedComponents !== null) {
            await replaceRecipe({
                parentStockId: productId,
                components: normalizedComponents,
                transaction
            });
        }

        if (targetProductType === 'simple') {
            await ProductComponentModel.destroy({
                where: { parent_stock_id: productId },
                transaction
            });
        }

        const auditData = {
            user_id: req.usuario.id,
            action: 'ACTUALIZAR_STOCK',
            entity_type: 'stock',
            entity_id: productId,
            old_values: oldValues,
            new_values: {
                ...productData,
                ...(normalizedComponents !== null ? { components: normalizedComponents } : {})
            },
            details: `Se actualizó el producto ${oldValues.name} (ID: ${productId}).`
        };

        await transaction.commit();
        void logAudit(auditData, req);
        void logLowStockAlerts([productId], req.usuario.id);
        res.json({ "message": 'Registro actualizado correctamente' });

    } catch (error) {
        await transaction.rollback();
        console.error("Error en updateStock:", error);
        res.status(error.statusCode || 500).json({ message: error.message });
    }
}

// no borrar
export const deleteStock = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const productId = req.params.id;

        // Obtener datos para la auditoría ANTES de eliminar
        const productToDelete = await StockModel.findByPk(productId, { transaction });
        if (!productToDelete) {
            await transaction.rollback();
            return res.status(404).json({ message: 'Producto no encontrado' });
        }

        const productionOrderCount = await ProductionOrderModel.count({
            where: { parent_stock_id: productId },
            transaction
        });
        if (productionOrderCount > 0) {
            throw new ValidationError('No se puede eliminar el producto porque tiene órdenes de producción asociadas.', 409);
        }

        const usedInRecipeCount = await ProductComponentModel.count({
            where: { component_stock_id: productId },
            transaction
        });
        if (usedInRecipeCount > 0) {
            throw new ValidationError('No se puede eliminar el producto porque es insumo de una receta.', 409);
        }

        await productToDelete.destroy({ transaction });

        const auditData = {
            user_id: req.usuario.id,
            action: 'ELIMINAR_PRODUCTO',
            entity_type: 'stock',
            entity_id: productId,
            old_values: productToDelete.toJSON(),
            details: `Se eliminó el producto: ${productToDelete.name} (ID: ${productId}).`
        };

        await transaction.commit();
        void logAudit(auditData, req);
        res.json({ message: 'Registro eliminado correctamente' });
    } catch (error) {
        await transaction.rollback();
        res.status(error.statusCode || 500).json({ message: error.message });
    }
};

export const importarStock = async (req, res) => {
    const transaction = await db.transaction();
    try {
        if (!req.file) {
            await transaction.rollback();
            return res.status(400).json({ message: 'No se ha subido ningún archivo.' });
        }

        const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
        const sheetName = workbook.SheetNames[0];
        const worksheet = workbook.Sheets[sheetName];
        const data = XLSX.utils.sheet_to_json(worksheet);

        let importedCount = 0;
        let updatedCount = 0;
        let errorCount = 0;
        const errors = [];

        for (const row of data) {
            try {
                const {
                    codigo_barras: barcode,
                    nombre: name,
                    descripcion: description,
                    costo: cost,
                    precio: price,
                    stock,
                    min_stock,
                    tipo_venta = 'unitario', // Default to 'unitario' if not provided unidad: unitName,
                    unidad: unitName,
                    categoria: categoryName,
                    proveedor: supplierName
                } = row;

                if (!name || !unitName || !categoryName) {
                    errors.push(`Fila con datos incompletos (nombre, unidad o categoría): ${JSON.stringify(row)}`);
                    errorCount++;
                    continue;
                }

                // Buscar o crear Unidad
                const [unit, unitCreated] = await UnitModel.findOrCreate({
                    where: { name: unitName },
                    defaults: { name: unitName },
                    transaction
                });
                // Buscar o crear Categoría
                const [category, categoryCreated] = await StockCategoryModel.findOrCreate({
                    where: { name: categoryName },
                    defaults: { name: categoryName },
                    transaction
                });
                // Buscar o crear Proveedor (opcional)
                let supplierId = null;
                if (supplierName) {
                    const [supplier, supplierCreated] = await SupplierModel.findOrCreate({
                        where: { nombre: supplierName },
                        defaults: { nombre: supplierName },
                        transaction
                    });
                    supplierId = supplier.id;
                }

                // Buscar o crear/actualizar Stock
                const [stockItem, created] = await StockModel.findOrCreate({
                    where: { barcode: barcode || null }, // Usar barcode como identificador único si existe
                    defaults: {
                        name,
                        description: description || null,
                        cost: parseFloat(cost) || 0,
                        price: parseFloat(price) || 0,
                        stock: parseInt(stock) || 0,
                        min_stock: parseInt(min_stock) || 0,
                        units_id: unit.id,
                        tipo_venta, // Add tipo_venta to the creation logic units_id: unit.id,
                        category_id: category.id,
                        supplier_id: supplierId,
                        visible: 1 // Por defecto visible
                    },
                    transaction
                });

                if (!created) {
                    // Si no se creó, significa que ya existía, entonces actualizamos
                    await stockItem.update({
                        name,
                        description: description || null,
                        cost: parseFloat(cost) || 0,
                        price: parseFloat(price) || 0,
                        stock: parseInt(stock) || 0, // Actualizar stock existente
                        min_stock: parseInt(min_stock) || 0,
                        units_id: unit.id,
                        category_id: category.id,
                        supplier_id: supplierId,
                        visible: 1
                    }, { transaction });
                    updatedCount++;
                } else {
                    importedCount++;
                }
            } catch (rowError) {
                const errorMessage = `Error procesando fila ${JSON.stringify(row)}: ${rowError.message}`;
                errors.push(errorMessage);
                errorCount++;
                console.error(errorMessage); // LOG: Error por fila
            }
        }

        await transaction.commit();

        // Registrar auditoría
        await logAudit({
            user_id: req.user ? req.user.id : null, // Asume que req.user está disponible si hay autenticación
            action: 'IMPORTAR_STOCK',
            entity_type: 'stock',
            entity_id: null, // No hay un ID de entidad único para la importación masiva
            new_values: { importedCount, updatedCount, errorCount, errors },
            details: `Importación de stock desde Excel. Nuevos: ${importedCount}, Actualizados: ${updatedCount}, Errores: ${errorCount}`
        }, req);

        res.json({
            message: 'Importación de stock finalizada.',
            imported: importedCount,
            updated: updatedCount,
            errors: errorCount,
            details: errors.length > 0 ? errors : 'No se encontraron errores.'
        });

    } catch (error) {
        await transaction.rollback();
        console.error("Error al importar stock (catch principal):", error);
        res.status(500).json({ message: 'Error al importar stock: ' + error.message });
    }
};

// Landing

export const getAllElements = async (req, res) => {
    try {
        const userPermissions = req.session.usuario?.permisos || [];

        if (userPermissions.length === 0) {
            return res.json([]); // Si no tiene permisos, no ve ninguna tarjeta.
        }

        // 1. Encontrar los IDs de los permisos que tiene el usuario
        const permissions = await PermissionModel.findAll({
            where: {
                nombre: { [Op.in]: userPermissions }
            },
            attributes: ['id']
        });
        const permissionIds = permissions.map(p => p.id);

        if (permissionIds.length === 0) {
            return res.json([]); // Si los nombres de permisos no corresponden a ningun ID, no ve nada.
        }

        // 2. Usar una consulta SQL para obtener los elementos del landing a los que el usuario tiene acceso
        const query = `
            SELECT DISTINCT le.*
            FROM landing_elementos AS le
            JOIN landing_permisos AS lp ON le.id = lp.landing_elemento_id
            WHERE lp.permiso_id IN (:permissionIds)
            ORDER BY le.orden ASC
        `;

        const elements = await db.query(query, {
            replacements: { permissionIds },
            type: db.QueryTypes.SELECT,
            model: ElementLandingModel,
            mapToModel: true
        });

        res.json(elements);

    } catch (error) {
        console.error('Error en getAllElements:', error);
        res.status(500).json({ message: 'Error al obtener los elementos del landing: ' + error.message });
    }
};
// no borrar

export const updateElement = async (req, res) => {
    try {
        await ElementLandingModel.bulkCreate(
            req.body,
            {
                updateOnDuplicate: ['orden']
            }
        )
        res.json({ "message": 'Registro actualizado correctamente' })
    } catch (error) {
        res.json({ message: error.message })
    }
}
// no borrar
export const getCategories = async (req, res) => {
    try {
        const categories = await StockCategoryModel.findAll({
            order: [['name', 'ASC']]
        });
        res.json(categories);
    } catch (error) {
        console.error("Error al obtener las categorías:", error);
        res.status(500).json({ message: 'Error al obtener las categorías: ' + error.message });
    }
}

export const createCategory = async (req, res) => {
    try {
        const { name, description } = req.body;
        if (!name || name.trim() === '') {
            return res.status(400).json({ message: 'El nombre de la categoría es obligatorio.' });
        }
        const existing = await StockCategoryModel.findOne({ where: { name: name.trim() } });
        if (existing) {
            return res.status(409).json({ message: 'Ya existe una categoría con ese nombre.' });
        }
        const newCategory = await StockCategoryModel.create({
            name: name.trim(),
            description: description ? description.trim() : null,
        });
        await logAudit({
            user_id: req.usuario?.id,
            action: 'CREAR_CATEGORIA',
            entity_type: 'stock_category',
            entity_id: newCategory.id,
            new_values: { name: newCategory.name },
            details: `Se creó la categoría "${newCategory.name}".`
        }, req);
        res.status(201).json(newCategory);
    } catch (error) {
        console.error('Error al crear categoría:', error);
        res.status(500).json({ message: 'Error al crear la categoría: ' + error.message });
    }
};


//no borrar
export const getUnits = async (req, res) => {
    try {
        const units = await UnitModel.findAll({
            order: [['name', 'ASC']]
        });
        res.json(units);
    } catch (error) {
        console.error("Error al obtener las unidades:", error);
        res.status(500).json({ message: 'Error al obtener las unidades: ' + error.message });
    }
}

// Customers Controllers
export const getCustomers = async (req, res) => {
    try {
        const customers = await CustomerModel.findAll({
            order: [['id', 'ASC']]
        });
        res.json(customers);
    } catch (error) {
        res.json({ message: error.message });
    }
};

// Payment Methods Controllers
export const getPaymentMethods = async (req, res) => {
    try {
        const paymentMethods = await PaymentModel.findAll({
            order: [['id', 'ASC']]
        });
        res.json(paymentMethods);
    } catch (error) {
        res.json({ message: error.message });
    }
};

// NUEVO: Obtener todos los métodos de pago con su info de recargo
export const getPaymentSurcharges = async (req, res) => {
    try {
        const paymentMethods = await PaymentModel.findAll({
            order: [['method', 'ASC']]
        });
        res.json(paymentMethods);
    } catch (error) {
        console.error("Error al obtener la configuración de recargos:", error);
        res.status(500).json({ message: 'Error interno al obtener la configuración de recargos.' });
    }
};

// NUEVO: Actualizar la configuración de recargo de un método de pago
export const updatePaymentSurcharge = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const { id } = req.params;
        const { surcharge_active, surcharge_percentage } = req.body;

        const paymentMethod = await PaymentModel.findByPk(id, { transaction });

        if (!paymentMethod) {
            await transaction.rollback();
            return res.status(404).json({ message: 'Método de pago no encontrado.' });
        }

        const oldValues = {
            surcharge_active: paymentMethod.surcharge_active,
            surcharge_percentage: paymentMethod.surcharge_percentage
        };

        await paymentMethod.update({
            surcharge_active,
            surcharge_percentage
        }, { transaction });

        await logAudit({
            user_id: req.usuario.id,
            action: 'UPDATE_SURCHARGE_CONFIG',
            entity_type: 'payments',
            entity_id: id,
            old_values: oldValues,
            new_values: { surcharge_active, surcharge_percentage },
            details: `Se actualizó el recargo para el método de pago '${paymentMethod.method}'.`
        }, req, transaction);

        await transaction.commit();
        res.json({ message: 'Configuración de recargo actualizada correctamente.' });

    } catch (error) {
        await transaction.rollback();
        console.error("Error al actualizar la configuración de recargo:", error);
        res.status(500).json({ message: 'Error al actualizar la configuración de recargo.' });
    }
};


// Obtener un método de pago por ID
export const getPaymentMethodById = async (req, res) => {
    try {
        const paymentMethod = await PaymentModel.findByPk(req.params.id);
        if (paymentMethod) {
            res.json(paymentMethod);
        } else {
            res.status(404).json({ message: 'Método de pago no encontrado' });
        }
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

export const createPaymentMethod = async (req, res) => {
    try {
        const newPaymentMethod = await PaymentModel.create(req.body);
        res.json({
            message: 'Método de pago creado correctamente',
            id: newPaymentMethod.id
        });
    } catch (error) {
        console.error("Error al crear método de pago:", error);
        res.status(500).json({ message: error.message });
    }
};

// Actualizar método de pago
export const updatePaymentMethod = async (req, res) => {
    try {
        const { id } = req.params;
        const { method, description, active } = req.body;

        const paymentMethod = await PaymentModel.findByPk(id);

        if (!paymentMethod) {
            return res.status(404).json({ message: 'Método de pago no encontrado.' });
        }

        await paymentMethod.update({
            method,
            description,
            active
        });

        res.json({ message: 'Método de pago actualizado correctamente.', paymentMethod });

    } catch (error) {
        console.error("Error al actualizar método de pago:", error);
        res.status(500).json({ message: 'Error al actualizar el método de pago.' });
    }
};

// Eliminar método de pago
export const deletePaymentMethod = async (req, res) => {
    try {
        const { id } = req.params;

        const deleted = await PaymentModel.destroy({
            where: { id }
        });

        if (deleted) {
            res.json({ message: 'Método de pago eliminado correctamente.' });
        } else {
            res.status(404).json({ message: 'Método de pago no encontrado.' });
        }

    } catch (error) {
        console.error("Error al eliminar método de pago:", error);
        res.status(500).json({ message: 'Error al eliminar el método de pago.' });
    }
};

//  USUARIO
// crear usuario

// Crear un nuevo usuario de forma segura
export const createUser = async (req, res) => {
    try {
        const { username, password, roleId, nombre, activo } = req.body;

        // 1. Validar que los datos necesarios están presentes
        if (!username || !password || !roleId || !nombre) {
            return res.status(400).json({ message: 'Todos los campos son requeridos: nombre, username, password, roleId.' });
        }

        // 2. Hashear la contraseña
        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        // 3. Crear el usuario en la base de datos
        const newUser = await UsuarioModel.create({
            username,
            password: hashedPassword,
            rol_id: roleId,
            nombre,
            activo: activo !== undefined ? activo : true, // Por defecto, activo es true
        });

        // 4. Excluir la contraseña de la respuesta
        const { password: _, ...userWithoutPassword } = newUser.toJSON();

        res.status(201).json({
            message: 'Usuario creado correctamente',
            user: userWithoutPassword
        });

    } catch (error) {
        console.error("Error al crear usuario:", error);
        // Manejar errores de validación de Sequelize (ej. username único)
        if (error.name === 'SequelizeUniqueConstraintError') {
            return res.status(409).json({ message: 'El nombre de usuario ya existe.' });
        }
        res.status(500).json({ message: 'Error interno al crear el usuario.' });
    }
};

// --- Métodos para Roles ---

// Obtener todos los roles
export const getRoles = async (req, res) => {
    try {
        const roles = await RoleModel.findAll();
        res.json(roles);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// Obtener un rol por ID
export const getRoleById = async (req, res) => {
    try {
        const role = await RoleModel.findByPk(req.params.id);
        if (role) {
            res.json(role);
        } else {
            res.status(404).json({ message: 'Rol no encontrado' });
        }
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// Crear un nuevo rol
export const createRole = async (req, res) => {
    try {
        const newRole = await RoleModel.create(req.body);
        res.status(201).json(newRole);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// Actualizar un rol
export const updateRole = async (req, res) => {
    try {
        const [updated] = await RoleModel.update(req.body, {
            where: { id: req.params.id }
        });
        if (updated) {
            const updatedRole = await RoleModel.findByPk(req.params.id);
            res.json(updatedRole);
        } else {
            res.status(404).json({ message: 'Rol no encontrado' });
        }
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// Eliminar un rol
export const deleteRole = async (req, res) => {
    try {
        const deleted = await RoleModel.destroy({
            where: { id: req.params.id }
        });
        if (deleted) {
            res.status(204).json({ message: 'Rol eliminado' });
        } else {
            res.status(404).json({ message: 'Rol no encontrado' });
        }
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// --- Métodos para Usuarios ---

// Obtener todos los usuarios
export const getUsers = async (req, res) => {
    try {
        const users = await UsuarioModel.findAll({
            where: {
                id: { [Op.ne]: 1 } // Excluir al super administrador
            },
            attributes: ['id', 'username', 'nombre', 'activo', 'rol_id'],
            include: [{
                model: RoleModel,
                as: 'rol',
                attributes: ['id', 'nombre']
            }],
            order: [['id', 'ASC']]
        });
        res.json(users);
    } catch (error) {
        console.error("Error en getUsers:", error);
        res.status(500).json({ message: error.message });
    }
};

// Obtener un usuario por ID
export const getUserById = async (req, res) => {
    try {
        const user = await UsuarioModel.findByPk(req.params.id, {
            include: [{
                model: RoleModel,
                as: 'rol',
                attributes: ['nombre']
            }]
        });
        if (user) {
            res.json(user);
        } else {
            res.status(404).json({ message: 'Usuario no encontrado' });
        }
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// Actualizar un usuario
export const updateUser = async (req, res) => {
    try {
        const { id } = req.params;
        const { nombre, username, password, roleId, activo } = req.body;

        // Regla: No se puede modificar al super administrador
        if (id === '1' || id === 1) {
            return res.status(403).json({ message: 'El super administrador (ID 1) no puede ser modificado.' });
        }

        const updateData = {
            nombre,
            username,
            activo,
            rol_id: roleId
        };

        // Solo actualizar y hashear la contraseña si se proporciona una nueva
        if (password) {
            const salt = await bcrypt.genSalt(10);
            updateData.password = await bcrypt.hash(password, salt);
        }

        const [updated] = await UsuarioModel.update(updateData, {
            where: { id }
        });

        if (updated) {
            const updatedUser = await UsuarioModel.findByPk(id);
            res.json(updatedUser);
        } else {
            res.status(404).json({ message: 'Usuario no encontrado' });
        }
    } catch (error) {
        console.error("Error al actualizar usuario:", error);
        res.status(500).json({ message: 'Error al actualizar usuario.', details: error.message });
    }
};

// Eliminar un usuario
export const deleteUser = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const userIdToDelete = parseInt(req.params.id, 10);
        const requestingUserId = req.usuario.id;

        // Regla 1: No se puede eliminar al super administrador
        if (userIdToDelete === 1) {
            await transaction.rollback();
            return res.status(403).json({ message: 'El administrador (ID 1) no puede ser eliminado.' });
        }

        // Regla 2: Un usuario no puede eliminarse a sí mismo
        if (userIdToDelete === requestingUserId) {
            await transaction.rollback();
            return res.status(403).json({ message: 'No puedes eliminar tu propia cuenta.' });
        }

        // Regla 3: No se puede eliminar al último administrador visible
        const userToDelete = await UsuarioModel.findByPk(userIdToDelete, { include: 'rol', transaction });

        // Regla 3: No se puede eliminar al último administrador visible
        if (userToDelete && userToDelete.rol.nombre === 'Administrador') {
            const adminRole = await RoleModel.findOne({ where: { nombre: 'Administrador' }, transaction });
            if (adminRole) {
                const adminCount = await UsuarioModel.count({
                    where: {
                        rol_id: adminRole.id,
                        id: { [Op.ne]: 1 } // Excluir al super admin del conteo
                    },
                    transaction
                });

                if (adminCount <= 1) {
                    await transaction.rollback();
                    return res.status(403).json({ message: 'No se puede eliminar al último administrador del sistema.' });
                }
            }
        }

        const deleted = await UsuarioModel.destroy({
            where: { id: userIdToDelete },
            transaction
        });

        if (deleted) {
            // Registrar en auditoría (sin esperar a que termine)
            logAudit({
                user_id: requestingUserId,
                action: 'ELIMINAR_USUARIO',
                entity_type: 'user',
                entity_id: userIdToDelete,
                old_values: userToDelete.toJSON(),
                details: `Se eliminó al usuario: ${userToDelete.username} (ID: ${userIdToDelete}).`
            }, req, transaction).catch(err => {
                // Opcional: Loggear el error de auditoría si falla, pero no bloquear la respuesta.
                console.error('Error al registrar la auditoría de eliminación de usuario (no bloqueante):', err);
            });

            await transaction.commit();
            res.status(204).send();
        } else {
            await transaction.rollback();
            res.status(404).json({ message: 'Usuario no encontrado.' });
        }
    } catch (error) {
        await transaction.rollback();
        res.status(500).json({ message: 'Error interno al eliminar el usuario.', details: error.message });
    }
};


// --- Métodos para Ventas (Sales) ---

// Crear una nueva venta (incluye detalles y actualización de stock)

// Helper function to check for low stock and log an audit event
export const logLowStockAlerts = async (stockIds, auditUserId) => {
    if (!auditUserId) return;

    const uniqueIds = [...new Set(stockIds)].filter(Boolean);
    if (!uniqueIds.length) return;

    try {
        const lowStockItems = await StockModel.findAll({
            where: {
                id: { [Op.in]: uniqueIds },
                [Op.or]: [db.literal('stock <= min_stock')]
            },
            attributes: ['id', 'name', 'stock', 'min_stock']
        });

        if (!lowStockItems.length) return;

        await AuditLogModel.bulkCreate(lowStockItems.map(item => ({
            user_id: auditUserId,
            action: 'ALERTA_STOCK_BAJO',
            entity_type: 'stock',
            entity_id: item.id,
            new_values: { current_stock: item.stock, min_stock: item.min_stock },
            details: `Alerta de stock bajo para el producto ${item.name}. Stock actual: ${item.stock}, Stock mínimo: ${item.min_stock}`
        })));
    } catch (error) {
        console.error('Error al registrar alertas de stock bajo:', error);
    }
};

export const checkLowStockAndLog = async (stockId, auditUserId) => {
    await logLowStockAlerts([stockId], auditUserId);
};

// --- FUNCION MODIFICADA Y OPTIMIZADA --- //
export const createSale = async (req, res) => {
    const MAX_RETRIES = 3;
    const BASE_DELAY = 50;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        const transaction = await db.transaction();
        try {
            console.time('createSale_total');

            const { total_amount, promotion_discount, customer_id, user_id, payments, tempValues, surcharge_amount, quote_id } = req.body;
    
            let { total_neto } = req.body;

            const activeSession = await CashSessionsModel.findOne({
                where: { user_id: user_id, status: 'abierta' },
                transaction
            });

            if (!activeSession) throw new ValidationError('No tienes una sesión de caja activa.', 403);
            if (!payments?.length) throw new ValidationError('Se requiere al menos un método de pago.');

            const paymentAmountError = getPaymentAmountError({
                total_amount,
                promotion_discount,
                surcharge_amount,
                payments
            });
            if (paymentAmountError) {
                throw new ValidationError(paymentAmountError);
            }

            let quoteToConvert = null;
            if (quote_id) {
                const userPermissions = req.usuario?.permisos || [];
                if (!userPermissions.includes('accion_convertir_presupuesto')) {
                    throw new ValidationError('No tienes permiso para convertir presupuestos en ventas.', 403);
                }

                quoteToConvert = await QuoteModel.findByPk(quote_id, {
                    transaction,
                    lock: transaction.LOCK.UPDATE
                });

                if (!quoteToConvert) {
                    throw new ValidationError('El presupuesto indicado no existe.', 404);
                }
                if (!['Administrador', 'Gerente'].includes(req.usuario?.rol_nombre)
                    && Number(quoteToConvert.user_id) !== Number(req.usuario?.id)) {
                    throw new ValidationError('No tienes acceso a este presupuesto.', 403);
                }
                if (quoteToConvert.status !== 'emitido') {
                    throw new ValidationError('Solo los presupuestos emitidos pueden convertirse en ventas.', 409);
                }
            }
            const isQuoteConversion = Boolean(quote_id);

            const newSale = await SaleModel.create({
                total_amount, promotion_discount, surcharge_amount, total_neto,
                customer_id, user_id, cash_session_id: activeSession.id
            }, { transaction });

            console.time('createSale_pre-load');
            const stockIds = [...new Set(tempValues.filter(i => i.stock_id && !i.is_manual_entry).map(i => i.stock_id))];
            const comboIds = [...new Set(tempValues.filter(i => i.type === 'combo').map(i => i.id))];
            const paymentMethodIds = [...new Set(payments.map(p => p.payment_method_id))];
            const presentationIds = [...new Set(tempValues
                .filter(i => i.presentation_id && !i.is_manual_entry)
                .map(i => Number(i.presentation_id)))];

            const [stockItems, comboItems, paymentMethodsList, presentationItems] = await Promise.all([
                stockIds.length ? StockModel.findAll({
                    where: { id: { [Op.in]: stockIds } },
                    include: [{ model: UnitModel, as: 'unit', attributes: ['id', 'name', 'abreviatura'], required: false }],
                    transaction
                }) : [],
                comboIds.length ? ComboItem.findAll({ where: { combo_id: { [Op.in]: comboIds } }, transaction }) : [],
                paymentMethodIds.length ? PaymentModel.findAll({ where: { id: { [Op.in]: paymentMethodIds } }, transaction }) : [],
                presentationIds.length ? ProductPresentationsModel.findAll({
                    where: { id: { [Op.in]: presentationIds } },
                    transaction
                }) : []
            ]);
            console.timeEnd('createSale_pre-load');

            const stockItemsMap = new Map(stockItems.map(s => [s.id, s]));
            const refillComponentIds = [...new Set(
                stockItems
                    .map(stock => Number(stock.refill_component_id))
                    .filter(id => Number.isInteger(id) && id > 0)
            )];
            const refillComponentItems = refillComponentIds.length
                ? await StockModel.findAll({
                    where: { id: { [Op.in]: refillComponentIds } },
                    transaction
                })
                : [];
            const refillComponentMap = new Map(
                refillComponentItems.map(component => [Number(component.id), component])
            );
            const presentationItemsMap = new Map(presentationItems.map(p => [p.id, p]));
            const comboItemsMap = new Map();
            comboItems.forEach(item => {
                if (!comboItemsMap.has(item.combo_id)) comboItemsMap.set(item.combo_id, []);
                comboItemsMap.get(item.combo_id).push(item);
            });
            const paymentMethodsMap = new Map(paymentMethodsList.map(pm => [pm.id, pm]));

            const compositeStockIds = stockItems
                .filter(stock => stock.product_type === 'composite')
                .map(stock => Number(stock.id));
            const recipeRows = compositeStockIds.length
                ? await ProductComponentModel.findAll({
                    where: { parent_stock_id: { [Op.in]: compositeStockIds } },
                    attributes: ['id', 'parent_stock_id'],
                    transaction
                })
                : [];
            const recipeCountByStockId = new Map();
            recipeRows.forEach(row => {
                const key = Number(row.parent_stock_id);
                recipeCountByStockId.set(key, (recipeCountByStockId.get(key) || 0) + 1);
            });

            const creditBalancePayments = payments.filter(payment => {
                const method = paymentMethodsMap.get(payment.payment_method_id);
                if (!method) return false;
                return method.is_credit_balance === true
                    || Number(method.is_credit_balance) === 1
                    || method.method?.toLowerCase().includes('saldo a favor');
            });

            let appliedCreditBalance = 0;
            if (creditBalancePayments.length > 0) {
                if (Number(customer_id) === 1 || !customer_id) {
                    throw new ValidationError('No se puede aplicar saldo a favor al Consumidor Final.');
                }

                if (creditBalancePayments.some(payment => !(Number(payment.amount) > 0))) {
                    throw new ValidationError('El monto de saldo a favor debe ser mayor a cero.');
                }

                const requestedCreditBalance = creditBalancePayments.reduce(
                    (sum, payment) => sum + Number(payment.amount),
                    0
                );

                const customer = await CustomerModel.findByPk(customer_id, {
                    transaction,
                    lock: transaction.LOCK.UPDATE
                });

                if (!customer) {
                    throw new ValidationError('Cliente no encontrado.');
                }

                const availableCreditBalance = Number(customer.credit_balance) || 0;
                if (requestedCreditBalance > availableCreditBalance + 0.001) {
                    throw new ValidationError(`Saldo a favor insuficiente: disponible $${availableCreditBalance.toFixed(2)}, solicitado $${requestedCreditBalance.toFixed(2)}.`);
                }

                appliedCreditBalance = Number(requestedCreditBalance.toFixed(2));
                await customer.update({
                    credit_balance: Number((availableCreditBalance - appliedCreditBalance).toFixed(2))
                }, { transaction });
            }

            console.time('createSale_payment-processing');
            const salePaymentsToCreate = payments.map(p => ({
                sale_id: newSale.id,
                payment_method_id: p.payment_method_id,
                amount: p.amount
            }));
            await SalePaymentModel.bulkCreate(salePaymentsToCreate, { transaction });

            const creditPayments = [];
            for (const payment of payments) {
                const method = paymentMethodsMap.get(payment.payment_method_id);
                if (method?.method && (method.method.toLowerCase().includes('credito') || method.method.toLowerCase().includes('cuenta corriente'))) {
                    creditPayments.push({ customer_id, amount: payment.amount });
                }
            }
            if (creditPayments.length && customer_id !== 1) {
                const totalCreditAmount = creditPayments.reduce((sum, p) => sum + parseFloat(p.amount), 0);
                await CustomerModel.increment('debt', { by: totalCreditAmount, where: { id: customer_id }, transaction });
            }
            console.timeEnd('createSale_payment-processing');

            const validationErrors = [];
            const normalizedItems = new Map();

            for (const item of tempValues) {
                if (item.is_manual_entry) {
                    const manualQuantity = toPositiveNumber(item.quantity);
                    if (manualQuantity === null || manualQuantity <= 0) {
                        validationErrors.push(`${item.name || 'El producto manual'} requiere una cantidad mayor a cero`);
                        continue;
                    }
                    const lineTotal = toPositiveNumber(item.final_price);
                    if (lineTotal === null || lineTotal < 0) {
                        validationErrors.push(`Importe inválido para ${item.name || 'producto manual'}`);
                        continue;
                    }
                    const rawUnitCost = toPositiveNumber(item.purchase_cost);
                    const unitCost = rawUnitCost !== null && rawUnitCost > 0
                        ? rawUnitCost
                        : lineTotal / manualQuantity;
                    normalizedItems.set(item, {
                        baseQuantity: manualQuantity,
                        lineTotal,
                        presentation: null,
                        presentationCount: null,
                        unitName: item.unit_name || null,
                        unitCost,
                        productName: item.product_name || item.name || null,
                        isRefill: false,
                        refillComponent: null,
                        refillQuantity: 0,
                        refillPrice: null
                    });
                    continue;
                }

                if (item.type === 'combo') {
                    const lineTotal = toPositiveNumber(item.final_price);
                    if (lineTotal === null || lineTotal < 0) {
                        validationErrors.push(`Importe inválido para combo ID ${item.id}`);
                    }
                    continue;
                }

                const stockItem = stockItemsMap.get(item.stock_id);
                if (!stockItem) {
                    validationErrors.push(`Producto ID ${item.stock_id} no encontrado`);
                    continue;
                }
                if (Number(stockItem.is_sellable) === 0) {
                    validationErrors.push(`${stockItem.name} no está disponible para la venta`);
                    continue;
                }
                if (stockItem.product_type === 'composite') {
                    if (stockItem.stock_mode === 'derived') {
                        validationErrors.push(`${stockItem.name} es un producto derivado y se produce automáticamente en la fase 2`);
                        continue;
                    }
                    if ((recipeCountByStockId.get(Number(stockItem.id)) || 0) === 0) {
                        validationErrors.push(`${stockItem.name} no tiene una receta cargada`);
                        continue;
                    }
                    if (item.presentation_id) {
                        validationErrors.push(`${stockItem.name} es compuesto y no admite presentaciones`);
                        continue;
                    }
                }

                const rawQuantity = toPositiveNumber(item.quantity);
                if (rawQuantity === null || rawQuantity <= 0) {
                    validationErrors.push(`${stockItem.name} requiere una cantidad mayor a cero`);
                    continue;
                }

                const isRefill = item.is_refill === true
                    || item.is_refill === 1
                    || item.is_refill === '1'
                    || item.is_refill === 'true';
                let refillComponent = null;
                let refillPrice = null;
                if (isRefill) {
                    if (item.presentation_id) {
                        validationErrors.push(`${stockItem.name} no permite refill con presentaciones`);
                        continue;
                    }
                    if (stockItem.product_type !== 'composite' || !stockItem.refill_component_id) {
                        validationErrors.push(`${stockItem.name} no tiene un envase/refill configurado`);
                        continue;
                    }
                    refillComponent = refillComponentMap.get(Number(stockItem.refill_component_id));
                    if (!refillComponent) {
                        validationErrors.push(`No se encontró el insumo refill de ${stockItem.name}`);
                        continue;
                    }
                    if (!Number.isInteger(rawQuantity)) {
                        validationErrors.push(`La cantidad de ${stockItem.name} debe ser entera para reingresar envases`);
                        continue;
                    }
                    if (
                        stockItem.refill_price === null
                        || stockItem.refill_price === undefined
                        || String(stockItem.refill_price).trim() === ''
                    ) {
                        validationErrors.push(`${stockItem.name} no tiene precio refill configurado`);
                        continue;
                    }
                    refillPrice = Number(stockItem.refill_price);
                    if (!Number.isFinite(refillPrice) || refillPrice < 0) {
                        validationErrors.push(`El precio refill de ${stockItem.name} no es válido`);
                        continue;
                    }
                }

                let presentation = null;
                let presentationCount = null;
                let baseQuantity = rawQuantity;
                let lineTotal = toPositiveNumber(item.final_price);

                if (item.presentation_id) {
                    presentation = presentationItemsMap.get(Number(item.presentation_id));
                    if (!presentation) {
                        validationErrors.push(`Presentación ID ${item.presentation_id} no encontrada`);
                        continue;
                    }
                    if (Number(presentation.stock_id) !== Number(stockItem.id)) {
                        validationErrors.push(`La presentación ${presentation.name} no pertenece a ${stockItem.name}`);
                        continue;
                    }

                    const factor = toPositiveNumber(presentation.quantity_in_base_units);
                    if (factor === null || factor <= 0) {
                        validationErrors.push(`Factor inválido para la presentación ${presentation.name}`);
                        continue;
                    }

                    presentationCount = toPositiveNumber(item.presentation_quantity);
                    if (presentationCount === null) {
                        presentationCount = Number((rawQuantity / factor).toFixed(6));
                    }
                    if (!Number.isInteger(presentationCount) || presentationCount <= 0) {
                        validationErrors.push(`La cantidad de ${presentation.name} debe ser un número entero`);
                        continue;
                    }

                    baseQuantity = Number((presentationCount * factor).toFixed(3));
                    if (lineTotal === null) {
                        lineTotal = Number((presentationCount * Number(presentation.price)).toFixed(2));
                    }
                }

                if (lineTotal === null || lineTotal < 0) {
                    validationErrors.push(`Importe inválido para ${stockItem.name}`);
                    continue;
                }
                if (Number(stockItem.stock) < baseQuantity) {
                    const availableStock = Number(stockItem.stock);
                    const missingStock = baseQuantity - availableStock;
                    const unit = stockItem.unit?.abreviatura || stockItem.unit?.name || '';
                    const unitSuffix = unit ? ` ${unit}` : '';
                    const presentationLabel = presentation ? ` (${presentation.name})` : '';
                    if (isQuoteConversion && stockItem.product_type === 'composite') {
                        validationErrors.push(
                            `No se puede convertir el presupuesto: ${stockItem.name}${presentationLabel} no tiene stock suficiente — stock actual ${formatStockQuantity(availableStock)}${unitSuffix}, solicitado ${formatStockQuantity(baseQuantity)}${unitSuffix}. Producí primero desde Stock y volvé a convertir.`
                        );
                    } else if (!item.force_sale) {
                        validationErrors.push(
                            `Stock insuficiente: ${stockItem.name}${presentationLabel} — stock actual ${formatStockQuantity(availableStock)}${unitSuffix}, solicitado ${formatStockQuantity(baseQuantity)}${unitSuffix}, faltan ${formatStockQuantity(missingStock)}${unitSuffix}`
                        );
                    }
                }
                if (!presentation && !stockAllowsDecimalQuantity(stockItem) && !Number.isInteger(baseQuantity)) {
                    validationErrors.push(`${stockItem.name} requiere cantidad entera`);
                }

                normalizedItems.set(item, {
                    baseQuantity,
                    lineTotal,
                    presentation,
                    presentationCount,
                    unitName: stockItem.unit?.name || null,
                    isRefill,
                    refillComponent,
                    refillQuantity: isRefill ? baseQuantity : 0,
                    refillPrice
                });
            }
            if (validationErrors.length) throw new ValidationError(validationErrors.join('; '));

            const stockUpdates = new Map();
            const stockIncrements = new Map();
            const saleDetailsToCreate = [];
            const auditLogsToCreate = [];
            const stocksToCheck = new Set();

            for (const item of tempValues) {
                if (item.type === 'combo') {
                    saleDetailsToCreate.push({
                        sales_Id: newSale.id,
                        combo_id: item.id,
                        quantity: item.quantity,
                        price: item.final_price / item.quantity,
                        cost: 0,
                        line_total: toPositiveNumber(item.final_price) ?? 0,
                        is_refill: false
                    });
                    const components = comboItemsMap.get(item.id) || [];
                    components.forEach(comp => {
                        const qty = comp.quantity * item.quantity;
                        stockUpdates.set(comp.stock_id, (stockUpdates.get(comp.stock_id) || 0) + qty);
                        stocksToCheck.add(comp.stock_id);
                    });
                } else {
                    const { stock_id, promotion_id } = item;
                    const stockItem = stockItemsMap.get(stock_id);
                    const normalized = normalizedItems.get(item) || {
                        baseQuantity: Number(item.quantity),
                        lineTotal: toPositiveNumber(item.final_price) ?? 0,
                        presentation: null,
                        presentationCount: null,
                        unitName: null,
                        unitCost: null,
                        productName: null,
                        isRefill: false,
                        refillComponent: null,
                        refillQuantity: 0,
                        refillPrice: null
                    };
                    const {
                        baseQuantity,
                        lineTotal,
                        presentation,
                        presentationCount,
                        unitName,
                        unitCost,
                        productName,
                        isRefill,
                        refillComponent,
                        refillQuantity,
                        refillPrice
                    } = normalized;
                    const fullUnitCost = item.is_manual_entry
                        ? (unitCost ?? (baseQuantity > 0 ? lineTotal / baseQuantity : 0))
                        : (Number(stockItem?.cost) || 0);
                    const refillComponentCost = isRefill
                        ? (Number(refillComponent?.cost) || 0)
                        : 0;
                    const resolvedUnitCost = isRefill
                        ? Math.max(0, fullUnitCost - refillComponentCost)
                        : fullUnitCost;

                    saleDetailsToCreate.push({
                        sales_Id: newSale.id,
                        stock_id: item.is_manual_entry ? null : stock_id,
                        promotion_id: promotion_id || null,
                        quantity: baseQuantity,
                        price: lineTotal / baseQuantity,
                        cost: resolvedUnitCost,
                        presentation_id: presentation?.id || null,
                        presentation_name: presentation?.name || null,
                        presentation_quantity: presentationCount,
                        unit_name: unitName,
                        product_name: item.is_manual_entry ? (productName || item.name || 'Producto manual') : null,
                        line_total: lineTotal,
                        is_refill: Boolean(isRefill),
                        refill_component_id: isRefill ? refillComponent.id : null,
                        refill_component_name: isRefill ? refillComponent.name : null,
                        refill_quantity: isRefill ? refillQuantity : null,
                        refill_unit_cost: isRefill ? refillComponentCost : null
                    });

                    if (item.is_manual_entry) {
                        auditLogsToCreate.push({ user_id, action: 'VENTA_PRODUCTO_MANUAL', entity_type: 'sale_item', entity_id: newSale.id, session_id: activeSession.id, new_values: { product_name: productName || item.name, price: item.price, quantity: baseQuantity, cost: resolvedUnitCost }, details: `Venta de producto manual: ${baseQuantity} x ${item.name}` });
                    } else if (stock_id) {
                        stockUpdates.set(stock_id, (stockUpdates.get(stock_id) || 0) + baseQuantity);
                        stocksToCheck.add(stock_id);
                        if (presentation) {
                            const soldPresentationPrice = lineTotal / presentationCount;
                            if (Math.abs(Number(presentation.price) - soldPresentationPrice) > 0.0001) {
                                auditLogsToCreate.push({ user_id, action: 'CAMBIO_PRECIO_MANUAL', entity_type: 'sale_item', entity_id: stock_id, session_id: activeSession.id, new_values: { sale_id: newSale.id, product_name: stockItem.name, presentation_name: presentation.name, original_price: presentation.price, new_price: soldPresentationPrice }, details: `Precio modificado: ${stockItem.name} (${presentation.name})` });
                            }
                        } else {
                            const referencePrice = isRefill ? refillPrice : Number(stockItem?.price);
                            if (Number(referencePrice) !== Number(item.price)) {
                                auditLogsToCreate.push({ user_id, action: 'CAMBIO_PRECIO_MANUAL', entity_type: 'sale_item', entity_id: stock_id, session_id: activeSession.id, new_values: { sale_id: newSale.id, product_name: stockItem.name, original_price: referencePrice, new_price: item.price, is_refill: Boolean(isRefill) }, details: `Precio modificado: ${stockItem.name}${isRefill ? ' (refill)' : ''}` });
                            }
                        }
                        if (isRefill && refillComponent) {
                            stockIncrements.set(
                                refillComponent.id,
                                (stockIncrements.get(refillComponent.id) || 0) + refillQuantity
                            );
                            auditLogsToCreate.push({
                                user_id,
                                action: 'VENTA_REFILL',
                                entity_type: 'sale_item',
                                entity_id: stock_id,
                                session_id: activeSession.id,
                                new_values: {
                                    sale_id: newSale.id,
                                    product_name: stockItem.name,
                                    refill_component_id: refillComponent.id,
                                    refill_component_name: refillComponent.name,
                                    refill_quantity: refillQuantity,
                                    refill_price: refillPrice,
                                    refill_unit_cost: refillComponentCost
                                },
                                details: `Venta refill: ${refillQuantity} envase(s) de ${refillComponent.name} por ${stockItem.name}`
                            });
                        }
                        if (item.force_sale && Number(stockItem.stock) - baseQuantity < 0) {
                            auditLogsToCreate.push({ user_id, action: 'VENTA_FORZADA_STOCK_NEGATIVO', entity_type: 'stock', entity_id: stock_id, session_id: activeSession.id, new_values: { product_name: stockItem.name, quantity: baseQuantity, stock_before: stockItem.stock, stock_after: Number(stockItem.stock) - baseQuantity }, details: `Venta forzada: ${baseQuantity} x ${stockItem.name}` });
                        }
                    }
                }
            }

            const netStockUpdates = new Map(stockUpdates);
            for (const [stockId, qty] of stockIncrements.entries()) {
                netStockUpdates.set(stockId, (netStockUpdates.get(stockId) || 0) - qty);
            }

            console.time('createSale_batch-writes');
            await Promise.all([
                SaleDetailModel.bulkCreate(saleDetailsToCreate, { transaction }),
                ...Array.from(netStockUpdates.entries()).map(([stockId, qty]) => {
                    if (qty === 0) return Promise.resolve();
                    if (qty > 0) {
                        return StockModel.decrement('stock', { by: qty, where: { id: stockId }, transaction });
                    }
                    return StockModel.increment('stock', { by: Math.abs(qty), where: { id: stockId }, transaction });
                })
            ]);
            console.timeEnd('createSale_batch-writes');

            let pendingSaleAuditLogs = [];
            let pendingLowStockAuditLogs = [];
            let pendingQuoteAudit = null;

            if (auditLogsToCreate.length) {
                const commonAuditData = { ip_address: req.ip, user_agent: req.get('user-agent'), createdAt: new Date() };
                pendingSaleAuditLogs = auditLogsToCreate.map(log => ({ ...log, ...commonAuditData }));
            }

            if (stocksToCheck.size) {
                const lowStockItems = await StockModel.findAll({
                    where: { id: { [Op.in]: Array.from(stocksToCheck) }, [Op.or]: [db.literal('stock <= min_stock')] },
                    attributes: ['id', 'name', 'stock', 'min_stock'],
                    transaction
                });
                if (lowStockItems.length) {
                    const commonAuditData = { user_id, action: 'ALERTA_STOCK_BAJO', entity_type: 'stock', ip_address: req.ip, user_agent: req.get('user-agent'), createdAt: new Date() };
                    pendingLowStockAuditLogs = lowStockItems.map(item => ({ ...commonAuditData, entity_id: item.id, new_values: { current_stock: item.stock, min_stock: item.min_stock }, details: `Stock bajo: ${item.name} (${item.stock}/${item.min_stock})` }));
                }
            }

            if (quoteToConvert) {
                await quoteToConvert.update({
                    status: 'convertido',
                    converted_sale_id: newSale.id
                }, { transaction });

                pendingQuoteAudit = {
                    user_id: req.usuario?.id || user_id,
                    action: 'CONVERTIR_PRESUPUESTO',
                    entity_type: 'quote',
                    entity_id: quoteToConvert.id,
                    new_values: {
                        quote_number: quoteToConvert.quote_number,
                        sale_id: newSale.id,
                        total_amount
                    },
                    details: `Se convirtió el presupuesto ${quoteToConvert.quote_number} en la venta ${newSale.id}.`,
                };
            }

            await transaction.commit();

            if (pendingSaleAuditLogs.length) {
                void AuditLogModel.bulkCreate(pendingSaleAuditLogs).catch(error => {
                    console.error('Error al registrar auditoría de venta:', error);
                });
            }
            if (pendingLowStockAuditLogs.length) {
                void AuditLogModel.bulkCreate(pendingLowStockAuditLogs).catch(error => {
                    console.error('Error al registrar alertas de stock bajo:', error);
                });
            }
            if (pendingQuoteAudit) {
                void logAudit(pendingQuoteAudit, req);
            }
            if (appliedCreditBalance > 0) {
                void logAudit({
                    user_id,
                    action: 'USO_SALDO_A_FAVOR',
                    entity_type: 'customer',
                    entity_id: customer_id,
                    session_id: activeSession.id,
                    new_values: { sale_id: newSale.id, amount: appliedCreditBalance },
                    details: `Se aplicó $${appliedCreditBalance} de saldo a favor en la venta #${newSale.id}.`
                }, req);
            }

            console.timeEnd('createSale_total');
            return res.json({ message: 'Venta registrada correctamente', id: newSale.id });

        } catch (error) {
            await transaction.rollback();
            if ((error.original?.code === 'ER_LOCK_DEADLOCK' || error.original?.code === 'ER_LOCK_WAIT_TIMEOUT') && attempt < MAX_RETRIES) {
                console.warn(`⚠️ Deadlock detectado. Reintento ${attempt}/${MAX_RETRIES}`);
                await new Promise(r => setTimeout(r, BASE_DELAY * Math.pow(2, attempt - 1)));
                continue;
            }
            if (error instanceof ValidationError) {
                console.error(`❌ createSale: Error de validación: ${error.message}`);
                return res.status(error.statusCode).json({ error: error.message, message: error.message });
            }
            console.error(`❌ createSale error (intento ${attempt}):`, error);
            return res.status(500).json({ error: `Error al registrar venta: ${error.message}` });
        }
    }
    return res.status(500).json({ error: 'No se pudo registrar la venta tras múltiples intentos. Reintente más tarde.' });
};


// Obtener todas las ventas con filtros avanzados y paginación
export const getSales = async (req, res) => {
    try {
        const {
            page = 1,
            limit = 10,
            startDate,
            endDate,
            userId,
            customerId,
            paymentMethodId,
            minTotal,
            maxTotal
        } = req.query;

        const userPermissions = req.usuario.permisos || [];
        const canViewGlobal = userPermissions.includes('ver_ventas_global');

        let whereClause = {};
        let paymentInclude = {
            model: SalePaymentModel,
            as: 'sale_payments',
            required: false,
            include: [{
                model: PaymentModel,
                as: 'payment',
                attributes: ['method']
            }]
        };

        // Filtro por fecha
        if (startDate && endDate) {
            whereClause.createdAt = {
                [Op.between]: [new Date(startDate), (() => {
                    const d = new Date(endDate);
                    d.setHours(23, 59, 59, 999);
                    return d;
                })()]
            };
        }

        // Filtro por usuario
        if (canViewGlobal) {
            if (userId) {
                whereClause.user_id = userId;
            }
        } else {
            // Si no puede ver global, forzar a ver solo sus ventas
            whereClause.user_id = req.usuario.id;
        }

        // Filtro por cliente
        if (customerId) {
            whereClause.customer_id = customerId;
        }

        // Filtro por método de pago
        if (paymentMethodId) {
            paymentInclude.where = { payment_method_id: paymentMethodId };
            paymentInclude.required = true; // INNER JOIN para asegurar que solo salgan ventas con ese pago
        }

        // Filtro por total neto
        if (minTotal && maxTotal) {
            whereClause.total_neto = { [Op.between]: [parseFloat(minTotal), parseFloat(maxTotal)] };
        } else if (minTotal) {
            whereClause.total_neto = { [Op.gte]: parseFloat(minTotal) };
        } else if (maxTotal) {
            whereClause.total_neto = { [Op.lte]: parseFloat(maxTotal) };
        }

        const offset = (parseInt(page) - 1) * parseInt(limit);

        const { count, rows } = await SaleModel.findAndCountAll({
            where: whereClause,
            include: [
                { model: CustomerModel, attributes: ['id', 'name'] },
                { model: UsuarioModel, attributes: ['id', 'username'] },
                paymentInclude
            ],
            order: [['createdAt', 'DESC']],
            limit: parseInt(limit),
            offset: offset,
            distinct: true // Necesario cuando se usa `required: true` en un include
        });

        res.json({
            sales: rows,
            pagination: {
                total: count,
                page: parseInt(page),
                limit: parseInt(limit),
                totalPages: Math.ceil(count / limit)
            }
        });
    } catch (error) {
        console.error("Error al obtener las ventas:", error);
        res.status(500).json({ message: error.message || 'Error al obtener las ventas.' });
    }
};

// Obtener los detalles completos de una venta específica
export const getSaleDetails = async (req, res) => {
    try {
        const saleId = req.params.id;
        const sale = await SaleModel.findByPk(saleId, {
            include: [
                { model: CustomerModel }, // Datos completos del cliente
                { model: UsuarioModel },   // Datos completos del usuario (cajero)
                {
                    model: SaleDetailModel,
                    include: [ // Anidar detalles del producto y promoción dentro de cada item de venta
                        { model: StockModel }, // Datos completos del producto
                        { model: PromotionModel } // Datos completos de la promoción
                    ]
                },
                {
                    model: SalePaymentModel,
                    as: 'sale_payments',
                    attributes: ['amount'], // Pedir el monto de la tabla intermedia
                    include: [{
                        model: PaymentModel,
                        as: 'payment',
                        attributes: ['method']
                    }]
                }
            ]
        });

        if (!sale) {
            return res.status(404).json({ message: 'Venta no encontrada.' });
        }

        // Mapear los detalles para asegurar que la cantidad se incluya siempre
        const saleJSON = sale.toJSON();
        saleJSON.sale_details = saleJSON.sale_details.map(detail => ({
            ...detail,
            quantity: detail.quantity // Asegurar que la cantidad esté presente
        }));


        res.json(sale);
    } catch (error) {
        console.error("Error al obtener detalles de la venta:", error);
        res.status(500).json({ message: error.message || 'Error al obtener los detalles de la venta.' });
    }
};

// Crear detalles de venta (similar a createPurchasesDetails)


export const getSalesDetails = async (req, res) => {
    try {
        const {
            page = 0,
            limit = 10,
            startDate,
            endDate,
            productId,
            supplierId,
        } = req.query;

        let whereClause = {};
        let saleWhereClause = {};
        let stockIncludeWhereClause = {};

        if (startDate && endDate) {
            const start = new Date(startDate);
            start.setUTCHours(0, 0, 0, 0);
            const end = new Date(endDate);
            end.setUTCHours(23, 59, 59, 999);
            saleWhereClause.createdAt = {
                [Op.between]: [start, end]
            };
        } else if (startDate) {
            const start = new Date(startDate);
            start.setUTCHours(0, 0, 0, 0);
            saleWhereClause.createdAt = {
                [Op.gte]: start
            };
        } else if (endDate) {
            const end = new Date(endDate);
            end.setUTCHours(23, 59, 59, 999);
            saleWhereClause.createdAt = {
                [Op.lte]: end
            };
        }

        if (productId) {
            whereClause.stock_id = productId;
        }

        if (supplierId) {
            stockIncludeWhereClause.supplier_id = supplierId;
        }

        const offset = parseInt(page) * parseInt(limit);

        const { count, rows } = await SaleDetailModel.findAndCountAll({
            where: whereClause,
            include: [
                {
                    model: SaleModel,
                    as: 'sale',
                    where: saleWhereClause,
                    required: Object.keys(saleWhereClause).length > 0,
                    include: [
                        {
                            model: UsuarioModel,
                            as: 'usuario',
                            attributes: ['username']
                        }
                    ]
                },
                {
                    model: StockModel,
                    as: 'stock',
                    attributes: ['id', 'barcode', 'name', 'description', 'price', 'cost', 'stock', 'min_stock', 'supplier_id', 'visible', 'createdAt', 'updatedAt', 'category_id', 'units_id'],
                    where: stockIncludeWhereClause,
                    required: Object.keys(stockIncludeWhereClause).length > 0,
                    include: [
                        {
                            model: SupplierModel,
                            attributes: ['nombre']
                        }
                    ]
                }
            ],
            order: [
                [{ model: SaleModel, as: 'sale' }, 'createdAt', 'DESC']
            ],
            limit: parseInt(limit),
            offset: offset
        });

        res.json({ rows, count });
    } catch (error) {
        console.error('Error getting sales details:', error);
        res.status(500).json({ message: error.message });
    }
};

// Eliminar una venta (para manejo de transacciones fallidas)
export const deleteSale = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const saleId = req.params.id;

        const sale = await SaleModel.findByPk(saleId, {
            transaction,
            lock: transaction.LOCK.UPDATE
        });
        if (!sale) {
            throw new ValidationError('Venta no encontrada.', 404);
        }

        const activeCreditNote = await CreditNoteModel.findOne({
            where: { sale_id: saleId },
            transaction
        });
        if (activeCreditNote) {
            throw new ValidationError(
                `No se puede eliminar la venta porque tiene la nota de crédito #${activeCreditNote.numero} asociada (${activeCreditNote.estado}).`,
                409
            );
        }

        const details = await SaleDetailModel.findAll({
            where: { sales_Id: saleId },
            transaction
        });
        const comboIds = [...new Set(details
            .filter(detail => detail.combo_id)
            .map(detail => Number(detail.combo_id)))];
        const comboItems = comboIds.length
            ? await ComboItem.findAll({
                where: { combo_id: { [Op.in]: comboIds } },
                transaction
            })
            : [];
        const comboItemsMap = new Map();
        comboItems.forEach(item => {
            if (!comboItemsMap.has(Number(item.combo_id))) comboItemsMap.set(Number(item.combo_id), []);
            comboItemsMap.get(Number(item.combo_id)).push(item);
        });

        const stockUpdates = new Map();
        for (const detail of details) {
            if (detail.stock_id) {
                const stockId = Number(detail.stock_id);
                stockUpdates.set(stockId, (stockUpdates.get(stockId) || 0) + Number(detail.quantity));
            }
            if (detail.combo_id) {
                const components = comboItemsMap.get(Number(detail.combo_id)) || [];
                components.forEach(component => {
                    const stockId = Number(component.stock_id);
                    const quantity = Number(component.quantity) * Number(detail.quantity);
                    stockUpdates.set(stockId, (stockUpdates.get(stockId) || 0) + quantity);
                });
            }
        }

        for (const [stockId, quantity] of stockUpdates.entries()) {
            if (!Number.isFinite(quantity) || quantity === 0) continue;
            await StockModel.increment('stock', {
                by: quantity,
                where: { id: stockId },
                transaction
            });
        }

        await SaleDetailModel.destroy({
            where: { sales_Id: saleId },
            transaction
        });

        await SaleModel.destroy({
            where: { id: saleId },
            transaction
        });

        await transaction.commit();

        void logAudit({
            user_id: req.usuario?.id || null,
            action: 'ELIMINAR_VENTA',
            entity_type: 'sale',
            entity_id: saleId,
            old_values: sale.toJSON(),
            new_values: {
                restored_stock: Object.fromEntries(stockUpdates)
            },
            details: `Se eliminó la venta #${saleId} y se repuso el stock de sus productos.`
        }, req);

        res.json({ message: 'Venta eliminada correctamente' });
    } catch (error) {
        if (!transaction.finished) {
            await transaction.rollback();
        }
        console.error("Error al eliminar la venta:", error);
        res.status(error.statusCode || 500).json({ message: error.message });
    }
};

// login de usuario

export const loginUsu = async (req, res) => {

    try {
        const login = await UsuarioModel.findAll({
            where: {
                username: req.params.username,
            },
            attributes: { exclude: ['createdAt', 'updatedAt'] },
        });
        if (login.length === 0) {
            let respuesta = ({ ...login, error: "No existe el usuario, debe darse de alta", pass: "sin Pass" });
            res.json(respuesta);
        } else {

            res.json(login[0].dataValues)
        }


    } catch (error) {
        //console.log({ error })
    }
}

// --- Métodos para Sesiones de Caja (Cash Sessions) ---

// Abrir una nueva sesión de caja
export const openCashSession = async (req, res) => {
    try {
        const { user_id, opening_amount } = req.body;

        // Verificar que no haya una sesión abierta para este usuario
        const existingSession = await CashSessionsModel.findOne({
            where: {
                user_id: user_id,
                status: 'abierta'
            },
            raw: true // Asegura que el resultado sea un objeto de datos plano
        });

        if (existingSession) {
            return res.status(400).json({
                error: 'Ya existe una sesión de caja abierta para este usuario',
                session: existingSession
            });
        }

        // Crear nueva sesión de caja
        const newSession = await CashSessionsModel.create({
            user_id,
            opening_amount,
            opened_at: new Date(),
            status: 'abierta'
        }, { ignoreDuplicates: false });

        // Registrar auditoría
        await logAudit({
            user_id,
            action: 'ABRIR_SESION_CAJA',
            entity_type: 'cash_session',
            entity_id: newSession.id,
            new_values: {
                opening_amount,
                status: 'abierta'
            },
            details: `Apertura de sesión de caja con monto inicial: ${opening_amount}`
        }, req);
        res.status(201).json({ message: 'Sesión de caja abierta correctamente', session: newSession });
    } catch (error) {
        console.error("Error al abrir sesión de caja:", error);
        res.status(500).json({ message: 'Error al abrir la sesión de caja: ' + error.message });
    }
};

export const directCloseSessionByAdmin = async (req, res) => {
    const t = await db.transaction(); // Use db.transaction()
    try {
        const { session_id } = req.params; // Changed from 'id' to 'session_id'
        const { declared_amount, notes } = req.body;
        const adminUserId = req.usuario.id; // Assuming req.usuario is set by auth middleware


        const session = await CashSessionsModel.findByPk(session_id, { transaction: t }); // Use session_id here

        if (!session) {
            await t.rollback();
            return res.status(404).json({ message: 'Sesión de caja no encontrada.' });
        }

        if (session.status === 'cerrada') {
            await t.rollback();
            return res.status(400).json({ message: 'La sesión ya está cerrada.' });
        }

        // Calcular el total de ventas de la sesión
        const sales = await SaleModel.findAll({ // Use SaleModel
            where: { cash_session_id: session.id },
            attributes: [
                [db.fn('SUM', db.col('total_neto')), 'totalSales'] // Use db.fn and db.col
            ],
            transaction: t
        });
        const totalSales = parseFloat(sales[0].dataValues.totalSales || 0);

        // Calcular movimientos de efectivo (ingresos y egresos)
        const movements = await CashSessionMovementModel.findAll({ // Use CashSessionMovementModel
            where: { cash_session_id: session.id },
            attributes: [
                [db.fn('SUM', db.literal('CASE WHEN type = \'ingreso\' THEN amount ELSE 0 END')), 'totalIncome'],
                [db.fn('SUM', db.literal('CASE WHEN type = \'egreso\' THEN amount ELSE 0 END')), 'totalExpense']
            ],
            transaction: t
        });
        const totalIncome = parseFloat(movements[0].dataValues.totalIncome || 0);
        const totalExpense = parseFloat(movements[0].dataValues.totalExpense || 0);

        // Calcular ventas en efectivo (cashSales)
        const cashSalesResult = await SalePaymentModel.findAll({
            attributes: [
                [db.fn('SUM', db.col('sale_payment.amount')), 'cashSales']
            ],
            include: [{
                model: SaleModel,
                as: 'sale',
                attributes: [],
                where: { cash_session_id: session.id }, // Moved the filter here
                required: true // INNER JOIN
            }, {
                model: PaymentModel,
                as: 'payment',
                attributes: [],
                where: { method: 'Efectivo' }, // Assuming 'Efectivo' is the method name for cash
                required: true // INNER JOIN
            }],
            group: ['sale.cash_session_id'], // Group by session_id to get one sum
            transaction: t
        });
        const cashSales = parseFloat(cashSalesResult[0]?.dataValues?.cashSales || 0);


        // Calcular el monto esperado en caja
        const expectedCash = parseFloat(session.opening_amount) + cashSales + totalIncome - totalExpense;
        const finalDiscrepancy = declared_amount - expectedCash;

        session.status = 'cerrada';
        session.cashier_declared_amount = declared_amount;
        session.admin_verified_amount = declared_amount;
        session.final_discrepancy = finalDiscrepancy;
        session.closed_at = new Date();
        session.verified_at = new Date();
        session.closed_by_user_id = session.user_id; // El usuario original que abrió la caja
        session.verified_by_admin_id = adminUserId; // El administrador que la cierra
        session.total_sales_at_close = totalSales;
        session.admin_notes = notes || 'Cierre directo por administrador.';

        await session.save({ transaction: t });

        const auditData = {
            user_id: adminUserId,
            action: 'CIERRE_DIRECTO_CAJA_ADMIN',
            entity_type: 'cash_session',
            entity_id: session.id,
            old_values: { status: session.previous('status') },
            new_values: { status: session.status, declared: declared_amount, final_discrepancy: finalDiscrepancy },
            details: `Administrador cerró la caja de ${session.user_id === adminUserId ? 'su propia caja' : `el cajero ${session.user_id}`} directamente. Declarado: ${declared_amount}, Diferencia Final: ${finalDiscrepancy}`
        };

        await t.commit();
        void logAudit(auditData, req);
        res.status(200).json({ message: 'Caja cerrada directamente con éxito', session });
    } catch (error) {
        await t.rollback();
        console.error('Error al cerrar la caja directamente:', error);
        res.status(500).json({ message: error.message });
    }
};


// --- NUEVO FLUJO DE CIERRE DE CAJA EN 2 PASOS ---

// Paso 1: Obtener el resumen para el cierre (para el cajero)
export const getSummaryForClose = async (req, res) => {
    try {
        const { session_id } = req.params;
        const session = await CashSessionsModel.findByPk(session_id);

        if (!session || session.status !== 'abierta') {
            return res.status(404).json({ message: 'No se encontró una sesión de caja abierta con ese ID.' });
        }

        const aggregates = await getSessionAggregates([session.id]);
        const aggregate = aggregates.get(String(session.id)) || {
            total_sales: 0,
            payment_methods: {},
            totalIncome: 0,
            totalExpense: 0
        };

        res.json({
            opening_amount: parseFloat(session.opening_amount),
            sales_by_method: aggregate.payment_methods,
            total_sales: aggregate.total_sales,
            totalIncome: aggregate.totalIncome,
            totalExpense: aggregate.totalExpense
        });

    } catch (error) {
        console.error("Error en getSummaryForClose:", error);
        res.status(500).json({ error: error.message });
    }
};

// Paso 2: Iniciar el cierre (Cajero o Admin para su propia caja)
export const initiateClosure = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const { session_id } = req.params;
        const { cashier_declared_amount, notes } = req.body;
        const user = req.user; // Contiene id, rol, etc.

        const session = await CashSessionsModel.findByPk(session_id, { transaction });

        if (!session || session.status !== 'abierta') {
            await transaction.rollback();
            return res.status(404).json({ message: 'La sesión no está abierta o no existe.' });
        }

        // --- Recalcular el resumen para asegurar datos frescos ---
        const aggregates = await getSessionAggregates([session.id], transaction);
        const aggregate = aggregates.get(String(session.id)) || {
            total_sales: 0,
            payment_methods: {},
            totalIncome: 0,
            totalExpense: 0
        };
        const cashSales = Object.entries(aggregate.payment_methods).reduce((sum, [method, amount]) => (
            method.toLowerCase().includes('efectivo') ? sum + Number(amount) : sum
        ), 0);
        const totalSales = aggregate.total_sales;
        const totalIncome = aggregate.totalIncome;
        const totalExpense = aggregate.totalExpense;
        const expected_cash = parseFloat(session.opening_amount) + cashSales + totalIncome - totalExpense;
        // --- Fin del recálculo ---

        // --- Lógica de Cierre Directo para Administradores ---
        const isAdminClosingOwnSession = (user.rol_nombre === 'Administrador' || user.rol_nombre === 'Gerente') && session.user_id === user.id;

        if (isAdminClosingOwnSession) {
            const final_discrepancy = parseFloat(cashier_declared_amount) - expected_cash;

            await session.update({
                status: 'cerrada',
                cashier_declared_amount, // El admin declara su propio monto
                admin_verified_amount: cashier_declared_amount, // Se auto-verifica
                final_discrepancy,
                notes,
                total_sales_at_close: totalSales,
                closed_by_user_id: user.id,
                verified_by_admin_id: user.id, // Se auto-verifica
                closed_at_user: new Date(),
                verified_at: new Date()
            }, { transaction });

            const auditData = {
                user_id: user.id,
                action: 'CIERRE_DIRECTO_CAJA_ADMIN',
                entity_type: 'cash_session',
                entity_id: session.id,
                new_values: { status: 'cerrada', declared: cashier_declared_amount, final_discrepancy },
                details: `Administrador cerró su propia caja directamente. Declarado: ${cashier_declared_amount}, Diferencia Final: ${final_discrepancy}`
            };

            await transaction.commit();
            void logAudit(auditData, req);
            return res.json({ message: 'Sesión de caja cerrada y verificada directamente.' });
        }

        // --- Flujo Normal para Cajeros ---
        const preliminary_discrepancy = parseFloat(cashier_declared_amount) - expected_cash;

        await session.update({
            status: 'pendiente_cierre',
            cashier_declared_amount,
            notes,
            total_sales_at_close: totalSales,
            preliminary_discrepancy,
            closed_by_user_id: user.id,
            closed_at_user: new Date()
        }, { transaction });

        const auditData = {
            user_id: user.id,
            action: 'INICIO_CIERRE_CAJA',
            entity_type: 'cash_session',
            entity_id: session.id,
            new_values: { status: 'pendiente_cierre', declared: cashier_declared_amount, discrepancy: preliminary_discrepancy },
            details: `Cajero inició cierre. Declarado: ${cashier_declared_amount}, Diferencia Preliminar: ${preliminary_discrepancy}`
        };

        await transaction.commit();
        void logAudit(auditData, req);
        res.json({ message: 'Cierre de caja iniciado. Pendiente de revisión por administrador.' });

    } catch (error) {
        await transaction.rollback();
        console.error("Error en initiateClosure:", error);
        res.status(500).json({ error: error.message });
    }
};

// Paso 3: Finalizar el cierre (Admin)
export const finalizeClosure = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const { session_id } = req.params;
        const { admin_verified_amount, admin_notes } = req.body;
        const admin_id = req.user.id;

        const session = await CashSessionsModel.findByPk(session_id, { transaction });

        if (!session || session.status !== 'pendiente_cierre') {
            await transaction.rollback();
            return res.status(404).json({ message: 'La sesión no está pendiente de cierre.' });
        }

        // Recalcular ventas en efectivo para el cálculo final
        const aggregates = await getSessionAggregates([session.id], transaction);
        const aggregate = aggregates.get(String(session.id)) || {
            payment_methods: {},
            totalIncome: 0,
            totalExpense: 0
        };
        const cashSales = Object.entries(aggregate.payment_methods).reduce((sum, [method, amount]) => (
            method.toLowerCase().includes('efectivo') ? sum + Number(amount) : sum
        ), 0);
        const totalIncome = aggregate.totalIncome;
        const totalExpense = aggregate.totalExpense;
        const expected_cash = parseFloat(session.opening_amount) + cashSales + totalIncome - totalExpense;
        const final_discrepancy = parseFloat(admin_verified_amount) - expected_cash;

        // Actualizar la sesión para cerrarla definitivamente
        await session.update({
            status: 'cerrada',
            admin_verified_amount,
            final_discrepancy,
            verified_by_admin_id: admin_id,
            verified_at: new Date(),
            notes: `${session.notes || ''}\n\nVerificación Admin: ${admin_notes || 'Sin notas.'}`
        }, { transaction });

        const auditData = {
            user_id: admin_id,
            action: 'FINALIZAR_CIERRE_CAJA',
            entity_type: 'cash_session',
            entity_id: session.id,
            new_values: { status: 'cerrada', verified_amount: admin_verified_amount, final_discrepancy },
            details: `Admin finalizó cierre. Verificado: ${admin_verified_amount}, Diferencia Final: ${final_discrepancy}`
        };

        await transaction.commit();
        void logAudit(auditData, req);
        res.json({ message: 'Sesión de caja cerrada y verificada correctamente.' });

    } catch (error) {
        await transaction.rollback();
        console.error("Error en finalizeClosure:", error);
        res.status(500).json({ error: error.message });
    }
};

const addClosedAtAlias = (session) => ({
    ...session,
    closed_at: session.verified_at || session.closed_at_user || null
});

// Obtener sesión de caja activa del usuario
export const getActiveCashSession = async (req, res) => {
    const { user_id } = req.params;
    //console.log(`[Backend] getActiveCashSession: Recibida solicitud para user_id: ${user_id}`);
    try {
        const session = await CashSessionsModel.findOne({
            where: {
                user_id: user_id,
                status: 'abierta'
            },
            include: [{
                model: UsuarioModel,
                as: 'usuario',
                attributes: ['id', 'username', 'rol_id'],
                include: [{
                    model: RoleModel,
                    as: 'rol',
                    attributes: ['nombre']
                }]
            }]
        });

        //console.log(`[Backend] getActiveCashSession: Resultado de findOne para user_id ${user_id}: ${session ? 'Sesión encontrada' : 'No se encontró sesión'}`);
        if (session) {
            //console.log(`[Backend] getActiveCashSession: Sesión encontrada - ID: ${session.id}, Status: ${session.status}`);
        }

        if (!session) {
            //console.log(`[Backend] getActiveCashSession: No se encontró sesión activa para user_id: ${user_id}`);
            return res.status(200).json({ hasActiveSession: false, session: null });
        }

        //console.log(`[Backend] getActiveCashSession: Sesión activa encontrada para user_id: ${user_id}, ID de sesión: ${session.id}`);
        // Calcular el current_cash si la sesión está abierta
        const movements = await CashSessionMovementModel.findAll({
            where: { cash_session_id: session.id }
        });

        // Calcular total de ventas de la sesión
        const salesResult = await SaleModel.findOne({
            attributes: [
                [db.fn('SUM', db.col('total_neto')), 'totalSales']
            ],
            where: { cash_session_id: session.id },
            raw: true
        });
        const totalSales = parseFloat(salesResult?.totalSales || 0);

        let totalIngresos = 0;
        let totalEgresos = 0;

        movements.forEach(movement => {
            if (movement.type === 'ingreso') {
                totalIngresos += parseFloat(movement.amount);
            } else if (movement.type === 'egreso') {
                totalEgresos += parseFloat(movement.amount);
            }
        });

        const currentCash = parseFloat(session.opening_amount) + totalSales + totalIngresos - totalEgresos;

        return res.status(200).json({
            hasActiveSession: true,
            session: {
                ...addClosedAtAlias(session.toJSON()),
                current_cash: currentCash
            }
        });

    } catch (error) {
        console.error("Error al obtener sesión de caja activa:", error);
        return res.status(500).json({ message: "Error interno del servidor al obtener sesión de caja activa." });
    }
};

const getSessionAggregates = async (sessionIds, transaction = null) => {
    const ids = [...new Set(sessionIds)].filter(Boolean);
    if (!ids.length) return new Map();

    const queryOptions = {
        replacements: { ids },
        type: QueryTypes.SELECT,
        ...(transaction ? { transaction } : {})
    };

    const runSalesQuery = () => db.query(`
        SELECT cash_session_id,
               COUNT(*) AS sales_count,
               COALESCE(SUM(total_neto), 0) AS total_sales,
               COALESCE(SUM(promotion_discount), 0) AS total_discounts
        FROM sales
        WHERE cash_session_id IN (:ids)
        GROUP BY cash_session_id
    `, queryOptions);
    const runPaymentQuery = () => db.query(`
        SELECT s.cash_session_id, p.method, COALESCE(SUM(sp.amount), 0) AS total
        FROM sale_payments sp
        JOIN sales s ON s.id = sp.sale_id
        JOIN payments p ON p.id = sp.payment_method_id
        WHERE s.cash_session_id IN (:ids)
        GROUP BY s.cash_session_id, p.method
    `, queryOptions);
    const runMovementQuery = () => db.query(`
        SELECT cash_session_id, type, COALESCE(SUM(amount), 0) AS total
        FROM cash_session_movements
        WHERE cash_session_id IN (:ids)
        GROUP BY cash_session_id, type
    `, queryOptions);

    const [salesRows, paymentRows, movementRows] = transaction
        ? [await runSalesQuery(), await runPaymentQuery(), await runMovementQuery()]
        : await Promise.all([runSalesQuery(), runPaymentQuery(), runMovementQuery()]);

    return buildSessionAggregateMap(ids, salesRows, paymentRows, movementRows);
};

const getSessionHourlySales = async (sessionId) => {
    const rows = await db.query(`
        SELECT HOUR(createdAt) AS hour, COUNT(*) AS count
        FROM sales
        WHERE cash_session_id = :sessionId
        GROUP BY HOUR(createdAt)
    `, { replacements: { sessionId }, type: QueryTypes.SELECT });

    return rows.reduce((acc, row) => {
        acc[row.hour] = Number(row.count || 0);
        return acc;
    }, {});
};

export const getActiveCashSessions = async (req, res) => {
    try {
        const whereClause = {
            status: { [Op.in]: ['abierta', 'pendiente_cierre'] }
        };

        if (req.usuario.rol_nombre === 'Cajero') {
            whereClause.user_id = req.usuario.id;
        }

        const rows = await CashSessionsModel.findAll({
            where: whereClause,
            include: [
                {
                    model: UsuarioModel,
                    required: false,
                    attributes: ['id', 'username'],
                    include: [{ model: RoleModel, as: 'rol', attributes: ['nombre'] }]
                }
            ],
            order: [['opened_at', 'DESC']],
            limit: 100
        });

        const aggregates = await getSessionAggregates(rows.map(session => session.id));
        const sessions = rows.map((session) => {
            const plainSession = addClosedAtAlias(session.toJSON());
            const aggregate = aggregates.get(String(session.id));

            if (plainSession.usuario?.rol) {
                plainSession.usuario.rol_nombre = plainSession.usuario.rol.nombre;
            }

            const paymentMethods = aggregate?.payment_methods || {};
            const totalIncome = Number(aggregate?.totalIncome || 0);
            const totalExpense = Number(aggregate?.totalExpense || 0);
            const openingAmount = parseFloat(plainSession.opening_amount);

            plainSession.payment_methods = paymentMethods;
            plainSession.sales_count = Number(aggregate?.sales_count || 0);
            plainSession.expected_cash = openingAmount + Number(paymentMethods.Efectivo || 0) + totalIncome - totalExpense;
            plainSession.current_cash = openingAmount + Number(aggregate?.total_sales || 0) + totalIncome - totalExpense;
            plainSession.total_sales_at_close = Number(aggregate?.total_sales || 0);

            return plainSession;
        });

        res.json({ sessions });
    } catch (error) {
        console.error('Error al obtener sesiones de caja activas:', error);
        res.status(500).json({ error: error.message });
    }
};

// Obtener historial de sesiones de caja
export const getCashSessionHistory = async (req, res) => {
    try {
        const { user_id, status, start_date, end_date, final_discrepancy, page = 1, limit = 10 } = req.query;
        const requestingUser = req.usuario;

        let whereClause = {};

        if (requestingUser.rol_nombre === 'Cajero') { // Changed from .rol to .rol_nombre
            whereClause.user_id = requestingUser.id;
        } else if (user_id) {
            whereClause.user_id = user_id;
        }

        if (status) {
            const statusArray = status.split(',').map(s => s.trim());
            whereClause.status = { [Op.in]: statusArray };
        }

        if (start_date && end_date) {
            whereClause.opened_at = {
                [Op.between]: [new Date(start_date), (() => {
                    const [year, month, day] = end_date.split('-').map(Number);
                    const d = new Date(year, month - 1, day);
                    d.setHours(23, 59, 59, 999);
                    return d;
                })()]
            };
        }

        if (final_discrepancy) {
            if (final_discrepancy === 'positiva') whereClause.final_discrepancy = { [Op.gt]: 0 };
            else if (final_discrepancy === 'negativa') whereClause.final_discrepancy = { [Op.lt]: 0 };
            else if (final_discrepancy === 'nula') whereClause.final_discrepancy = 0;
        }

        const offset = (parseInt(page) - 1) * parseInt(limit);

        const { count, rows } = await CashSessionsModel.findAndCountAll({
            where: whereClause,
            include: [
                {
                    model: UsuarioModel,
                    required: false, // LEFT OUTER JOIN
                    attributes: ['id', 'username'],
                    include: [{ model: RoleModel, as: 'rol', attributes: ['nombre'] }]
                }
            ],
            order: [['opened_at', 'DESC']],
            limit: parseInt(limit),
            offset: offset
        });

        const aggregates = await getSessionAggregates(rows.map(session => session.id));

        const detailedSessions = rows.map((session) => {
            const plainSession = addClosedAtAlias(session.toJSON());
            const aggregate = aggregates.get(String(session.id));

            if (plainSession.usuario) {
                if (plainSession.usuario.rol) {
                    plainSession.usuario.rol_nombre = plainSession.usuario.rol.nombre;
                } else {
                    plainSession.usuario.rol_nombre = 'Desconocido';
                }
            }

            const paymentMethodsSummary = aggregate?.payment_methods || {};
            const cashSales = Number(paymentMethodsSummary['Efectivo'] || 0);
            const totalIncome = Number(aggregate?.totalIncome || 0);
            const totalExpense = Number(aggregate?.totalExpense || 0);

            plainSession.payment_methods = paymentMethodsSummary;
            plainSession.sales_count = Number(aggregate?.sales_count || 0);
            plainSession.expected_cash = parseFloat(plainSession.opening_amount) + cashSales + totalIncome - totalExpense;
            plainSession.current_cash = parseFloat(plainSession.opening_amount) + Number(aggregate?.total_sales || 0) + totalIncome - totalExpense;
            plainSession.total_sales_at_close = Number(aggregate?.total_sales || 0);

            if (plainSession.status === 'pendiente_cierre' || plainSession.status === 'cerrada') {
                plainSession.preliminary_discrepancy = parseFloat(plainSession.cashier_declared_amount) - plainSession.expected_cash;
            }
            if (plainSession.status === 'cerrada' && plainSession.admin_verified_amount !== null) {
                plainSession.final_discrepancy = parseFloat(plainSession.admin_verified_amount) - plainSession.expected_cash;
            }

            return plainSession;
        });

        res.json({
            sessions: detailedSessions,
            pagination: {
                total: count,
                page: parseInt(page),
                limit: parseInt(limit),
                totalPages: Math.ceil(count / limit)
            }
        });
    } catch (error) {
        console.error("Error al obtener historial de sesiones:", error);
        res.status(500).json({ error: error.message });
    }
};
// export const getCashSessionHistory = async (req, res) => {
//     try {
//         const { user_id, status, start_date, end_date, final_discrepancy, page = 1, limit = 10 } = req.query;
//         const requestingUser = req.user;

//         let whereClause = {};

//         if (requestingUser.rol === 'Cajero') {
//             whereClause.user_id = requestingUser.id;
//         } else if (user_id) {
//             whereClause.user_id = user_id;
//         }

//         if (status) {
//             const statusArray = status.split(',').map(s => s.trim());
//             whereClause.status = { [Op.in]: statusArray };
//         }

//         if (start_date && end_date) {
//             whereClause.opened_at = {
//                 [Op.between]: [new Date(start_date), (() => {
//                     const [year, month, day] = end_date.split('-').map(Number);
//                     const d = new Date(year, month - 1, day);
//                     d.setHours(23, 59, 59, 999);
//                     return d;
//                 })()]
//             };
//         }

//         if (final_discrepancy) {
//             if (final_discrepancy === 'positiva') whereClause.final_discrepancy = { [Op.gt]: 0 };
//             else if (final_discrepancy === 'negativa') whereClause.final_discrepancy = { [Op.lt]: 0 };
//             else if (final_discrepancy === 'nula') whereClause.final_discrepancy = 0;
//         }

//         const offset = (parseInt(page) - 1) * parseInt(limit);

//         const { count, rows } = await CashSessionsModel.findAndCountAll({
//             where: whereClause,
//             include: [
//                 {
//                     model: UsuarioModel,
//                     attributes: ['id', 'username'],
//                     include: [{ model: RoleModel, as: 'rol', attributes: ['nombre'], required: true }]
//                 }
//             ],
//             order: [['opened_at', 'DESC']],
//             limit: parseInt(limit),
//             offset: offset
//         });

//         // Recalcular dinámicamente los montos para cada sesión
//         const detailedSessions = await Promise.all(rows.map(async (session) => {
//             const plainSession = session.toJSON();

//             // 1. Calcular ventas y desglosar por método de pago
//             const sales = await SaleModel.findAll({
//                 where: { cash_session_id: session.id },
//                 include: [{
//                     model: SalePaymentModel,
//                     as: 'sale_payments',
//                     include: [{ model: PaymentModel, as: 'payment' }]
//                 }]
//             });

//             const paymentMethodsSummary = {};
//             sales.forEach(sale => {
//                 (sale.sale_payments || []).forEach(p => {
//                     const methodName = p.payment?.method || 'Desconocido';
//                     paymentMethodsSummary[methodName] = (paymentMethodsSummary[methodName] || 0) + parseFloat(p.amount);
//                 });
//             });
//             plainSession.payment_methods = paymentMethodsSummary;

//             const cashSales = paymentMethodsSummary['Efectivo'] || 0;

//             // 2. Calcular movimientos de caja
//             const movements = await CashSessionMovementModel.findAll({ where: { cash_session_id: session.id } });
//             const totalIncome = movements.filter(m => m.type === 'ingreso').reduce((sum, m) => sum + parseFloat(m.amount), 0);
//             const totalExpense = movements.filter(m => m.type === 'egreso').reduce((sum, m) => sum + parseFloat(m.amount), 0);

//             // 3. Calcular monto esperado
//             const expected_cash = parseFloat(session.opening_amount) + cashSales + totalIncome - totalExpense;

//             // 4. Recalcular discrepancias
//             plainSession.expected_cash = expected_cash;
//             if (plainSession.status === 'pendiente_cierre' || plainSession.status === 'cerrada') {
//                 plainSession.preliminary_discrepancy = parseFloat(plainSession.cashier_declared_amount) - expected_cash;
//             }
//             if (plainSession.status === 'cerrada' && plainSession.admin_verified_amount !== null) {
//                 plainSession.final_discrepancy = parseFloat(plainSession.admin_verified_amount) - expected_cash;
//             }

//             // 5. Asignar el total de ventas correcto
//             plainSession.total_sales_at_close = sales.reduce((sum, sale) => sum + parseFloat(sale.total_neto), 0);


//             return plainSession;
//         }));

//         res.json({
//             sessions: detailedSessions,
//             pagination: {
//                 total: count,
//                 page: parseInt(page),
//                 limit: parseInt(limit),
//                 totalPages: Math.ceil(count / limit)
//             }
//         });
//     } catch (error) {
//         console.error("Error al obtener historial de sesiones:", error);
//         res.status(500).json({ error: error.message });
//     }
// };

// Obtener resumen de ventas de la sesión actual
export const getCurrentSessionSummary = async (req, res) => {
    try {
        const { user_id } = req.params;

        // Buscar sesión activa
        const activeSession = await CashSessionsModel.findOne({
            where: {
                user_id: user_id,
                status: 'abierta'
            }
        });

        if (!activeSession) {
            return res.status(404).json({ message: 'No hay sesión de caja activa' });
        }

        // Obtener ventas de la sesión actual
        const sales = await SaleModel.findAll({
            where: {
                user_id: user_id,
                createdAt: {
                    [Op.gte]: activeSession.opened_at,
                    [Op.lte]: new Date()
                }
            },
            include: [
                {
                    model: CustomerModel,
                    attributes: ['name']
                },
                {
                    model: SalePaymentModel,
                    as: 'sale_payments',
                    attributes: ['amount'],
                    include: [{
                        model: PaymentModel,
                        as: 'payment',
                        attributes: ['method']
                    }]
                }
            ],
            order: [['createdAt', 'DESC']]
        });

        // Calcular totales por método de pago
        const paymentMethodTotals = {};
        sales.forEach(sale => {
            const plainSale = sale.toJSON(); // Convertir a objeto plano
            (plainSale.sale_payments || []).forEach(sp => {
                const methodName = sp.payment?.method || 'Desconocido';
                paymentMethodTotals[methodName] = (paymentMethodTotals[methodName] || 0) + parseFloat(sp.amount);
            });
        });

        // Calcular totales
        const summary = {
            session: activeSession,
            sales_count: sales.length,
            total_sales: sales.reduce((sum, sale) => sum + parseFloat(sale.total_neto), 0),
            total_discounts: sales.reduce((sum, sale) => sum + parseFloat(sale.promotion_discount || 0), 0),
            sales: sales,
            payment_method_totals: paymentMethodTotals
        };

        res.json(summary);
    } catch (error) {
        console.error("Error al obtener resumen de sesión:", error);
        res.status(500).json({ error: error.message });
    }
};

const fetchSessionSales = async (sessionId, page = 1, limit = 50) => {
    const parsedPage = Math.max(parseInt(page, 10) || 1, 1);
    const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
    const offset = (parsedPage - 1) * parsedLimit;

    const { count, rows: idRows } = await SaleModel.findAndCountAll({
        where: { cash_session_id: sessionId },
        attributes: ['id'],
        order: [['createdAt', 'DESC']],
        limit: parsedLimit,
        offset,
        raw: true
    });

    const ids = idRows.map(row => row.id);
    let sales = [];

    if (ids.length) {
        sales = await SaleModel.findAll({
            where: { id: { [Op.in]: ids } },
            include: [
                {
                    model: CustomerModel,
                    attributes: ['name']
                },
                {
                    model: SalePaymentModel,
                    as: 'sale_payments',
                    attributes: ['amount'],
                    include: [{
                        model: PaymentModel,
                        as: 'payment',
                        attributes: ['method']
                    }]
                },
                {
                    model: SaleDetailModel,
                    include: [
                        {
                            model: StockModel,
                            attributes: ['name', 'price'],
                            include: [{ model: SupplierModel, attributes: ['nombre'] }]
                        },
                        {
                            model: ComboModel,
                            attributes: ['name']
                        }
                    ]
                }
            ],
            order: [['createdAt', 'DESC']]
        });
    }

    return {
        sales,
        pagination: {
            total: count,
            page: parsedPage,
            limit: parsedLimit,
            totalPages: Math.ceil(count / parsedLimit)
        }
    };
};

// Obtener ventas paginadas de una sesión específica
export const getCashSessionSales = async (req, res) => {
    try {
        const { session_id } = req.params;
        const session = await CashSessionsModel.findByPk(session_id, { attributes: ['id'] });

        if (!session) {
            return res.status(404).json({ message: 'Sesión de caja no encontrada' });
        }

        const result = await fetchSessionSales(session_id, req.query.page, req.query.limit);
        res.json(result);
    } catch (error) {
        console.error('Error al obtener ventas de la sesión:', error);
        res.status(500).json({ error: error.message });
    }
};

// Obtener resumen detallado de una sesión específica
export const getCashSessionSummary = async (req, res) => {
    try {
        const { session_id } = req.params;

        // Buscar la sesión específica
        const session = await CashSessionsModel.findByPk(session_id, {
            include: [
                {
                    model: UsuarioModel,
                    attributes: ['id', 'username'],
                    include: [{
                        model: RoleModel,
                        as: 'rol',
                        attributes: ['nombre']
                    }]
                },
                {
                    model: CashSessionMovementModel,
                    as: 'movements',
                    attributes: ['type', 'amount', 'description', 'createdAt'],
                    order: [['createdAt', 'ASC']]
                }
            ]
        });

        if (!session) {
            return res.status(404).json({ message: 'Sesión de caja no encontrada' });
        }

        const includeSales = req.query.includeSales === 'true' || req.query.include_sales === 'true';
        const aggregates = await getSessionAggregates([session.id]);
        const aggregate = aggregates.get(String(session.id)) || {
            sales_count: 0,
            total_sales: 0,
            total_discounts: 0,
            payment_methods: {},
            totalIncome: 0,
            totalExpense: 0
        };
        const paymentMethods = { ...aggregate.payment_methods };
        const salesResult = includeSales
            ? await fetchSessionSales(session.id, 1, 200)
            : { sales: [], pagination: null };

        const summary = {
            ...addClosedAtAlias(session.toJSON()),
            sales_count: aggregate.sales_count,
            total_sales: aggregate.total_sales,
            total_discounts: aggregate.total_discounts,
            sales: salesResult.sales,
            sales_pagination: salesResult.pagination,
            totalIncome: aggregate.totalIncome,
            totalExpense: aggregate.totalExpense,
            average_sale: aggregate.sales_count > 0 ? aggregate.total_sales / aggregate.sales_count : 0,
            payment_methods: paymentMethods,
            hourly_sales: await getSessionHourlySales(session.id)
        };

        res.json(summary);
    } catch (error) {
        console.error("Error al obtener resumen de sesión:", error);
        res.status(500).json({ error: error.message });
    }
};

// --- Métodos para Auditoría ---

// Obtener logs de auditoría con filtros
export const getAuditLogs = async (req, res) => {
    try {
        const {
            user_id,
            action,
            entity_type,
            start_date,
            end_date,
            session_id, // Nuevo parámetro
            page = 1,
            limit = 50
        } = req.query;

        let whereClause = {};

        if (user_id) {
            whereClause.user_id = user_id;
        }

        if (action) {
            whereClause.action = action;
        }

        if (entity_type) {
            whereClause.entity_type = entity_type;
        }

        if (session_id) { // Nuevo filtro
            whereClause.session_id = session_id;
        }

        if (start_date && end_date) {
            whereClause.createdAt = {
                [Op.between]: [new Date(start_date), (() => {
                    const [yearEnd, monthEnd, dayEnd] = end_date.split('-').map(Number);
                    const endDateObj = new Date(yearEnd, monthEnd - 1, dayEnd);
                    endDateObj.setHours(23, 59, 59, 999);
                    return endDateObj;
                })()]
            };
        }

        const offset = (page - 1) * limit;

        const { count, rows } = await AuditLogModel.findAndCountAll({
            where: whereClause,
            include: [
                {
                    model: UsuarioModel,
                    as: 'usuario', // Alias para la asociación
                    attributes: ['id', 'username'],
                    include: [{
                        model: RoleModel,
                        as: 'rol',
                        attributes: ['nombre']
                    }]
                }
            ],
            order: [['createdAt', 'DESC']],
            limit: parseInt(limit),
            offset: offset
        });

        res.json({
            logs: rows,
            pagination: {
                total: count,
                page: parseInt(page),
                limit: parseInt(limit),
                totalPages: Math.ceil(count / limit)
            }
        });
    } catch (error) {
        console.error("Error al obtener logs de auditoría:", error);
        res.status(500).json({ error: error.message });
    }
};

// Ejecutar cierre automático manual (para testing)
export const manualAutoCloseSessions = async (req, res) => {
    try {
        const { manualAutoClose } = await import('../services/scheduledTasks.js');
        await manualAutoClose();
        res.json({
            message: 'Cierre automático ejecutado manualmente',
            timestamp: new Date().toISOString()
        });
    } catch (error) {
        console.error("Error en cierre automático manual:", error);
        res.status(500).json({ error: error.message });
    }
};
// Obtener estadísticas de auditoría
export const getAuditStats = async (req, res) => {
    try {
        const { start_date, end_date } = req.query;

        let whereClause = {};
        if (start_date && end_date) {
            whereClause.createdAt = {
                [Op.between]: [new Date(start_date), (() => {
                    const [yearEnd, monthEnd, dayEnd] = end_date.split('-').map(Number);
                    const endDateObj = new Date(yearEnd, monthEnd - 1, dayEnd);
                    endDateObj.setHours(23, 59, 59, 999);
                    return endDateObj;
                })()]
            };
        }

        // Estadísticas por acción
        const actionStats = await AuditLogModel.findAll({
            where: whereClause,
            attributes: [
                'action',
                [db.fn('COUNT', db.col('id')), 'count']
            ],
            group: ['action'],
            order: [[db.fn('COUNT', db.col('id')), 'DESC']]
        });

        // Estadísticas por tipo de entidad
        const entityStats = await AuditLogModel.findAll({
            where: whereClause,
            attributes: [
                'entity_type',
                [db.fn('COUNT', db.col('id')), 'count']
            ],
            group: ['entity_type'],
            order: [[db.fn('COUNT', db.col('id')), 'DESC']]
        });

        // Estadísticas por usuario
        const userStats = await AuditLogModel.findAll({
            where: whereClause,
            attributes: [
                'user_id',
                [db.fn('COUNT', db.col('audit_logs.id')), 'count']
            ],
            include: [
                {
                    model: UsuarioModel,
                    as: 'usuario',
                    attributes: ['id', 'username'],
                    include: [{
                        model: RoleModel,
                        as: 'rol',
                        attributes: ['id', 'nombre']
                    }]
                }
            ],
            group: [
                'audit_logs.user_id',
                'usuario.id',
                'usuario.username',
                'usuario.rol.id',
                'usuario.rol.nombre'
            ],
            order: [[db.fn('COUNT', db.col('audit_logs.id')), 'DESC']],
            limit: 10
        });

        res.json({
            actionStats,
            entityStats,
            userStats
        });
    } catch (error) {
        console.error("Error al obtener estadísticas de auditoría:", error);
        res.status(500).json({ error: error.message });
    }
};
// Obtener actividad reciente de un usuario
export const getUserActivity = async (req, res) => {
    try {
        const { user_id } = req.params;
        const { limit = 20 } = req.query;

        const activity = await AuditLogModel.findAll({
            where: { user_id },
            include: [
                {
                    model: UsuarioModel,
                    attributes: ['username'],
                    include: [{
                        model: RoleModel,
                        as: 'rol',
                        attributes: ['nombre']
                    }]
                }
            ],
            order: [['createdAt', 'DESC']],
            limit: parseInt(limit)
        });

        res.json(activity);
    } catch (error) {
        console.error("Error al obtener actividad del usuario:", error);
        res.status(500).json({ error: error.message });
    }
};

// Obtener alertas de stock bajo
export const getLowStockAlerts = async (req, res) => {
    try {
        const alerts = await AuditLogModel.findAll({
            where: {
                action: 'LOW_STOCK_ALERT'
            },
            include: [
                {
                    model: StockModel,
                    as: 'stockItem',
                    attributes: ['name', 'stock', 'min_stock', 'barcode'],
                    required: false // Para incluir logs incluso si el producto ya no existe
                },
                {
                    model: UsuarioModel,
                    as: 'usuario',
                    attributes: ['username']
                }
            ],
            order: [['createdAt', 'DESC']],
            limit: 50 // Limitar el número de alertas para no sobrecargar
        });

        res.json(alerts);
    } catch (error) {
        console.error("Error al obtener alertas de stock bajo:", error);
        res.status(500).json({ error: error.message });
    }
};

// Obtener estadísticas de clientes
export const getCustomersStats = async (req, res) => {
    try {


        const totalCustomers = await CustomerModel.count();

        const customersWithDebt = await CustomerModel.count({
            where: {
                debt: { [Op.gt]: 0 }
            }
        });

        const totalDebt = await CustomerModel.sum('debt');

        const avgDebt = await CustomerModel.findAll({
            attributes: [
                [db.fn('AVG', db.col('debt')), 'avg_debt']
            ],
            where: {
                debt: { [Op.gt]: 0 }
            }
        });

        res.json({
            totalCustomers,
            customersWithDebt,
            totalDebt: totalDebt || 0,
            averageDebt: avgDebt[0].dataValues.avg_debt || 0
        });
    } catch (error) {
        console.error("Error al obtener estadísticas de clientes:", error);
        res.status(500).json({ error: error.message });
    }
};

// Registrar un ingreso de efectivo en una sesión de caja
export const registerIncome = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const { id: cash_session_id } = req.params;
        const { amount, description } = req.body;
        const user_id = req.usuario.id;

        if (!amount || parseFloat(amount) <= 0 || !description) {
            await transaction.rollback();
            return res.status(400).json({ message: 'El monto y la descripción son obligatorios.' });
        }

        const session = await CashSessionsModel.findByPk(cash_session_id, { transaction });

        if (!session || session.status !== 'abierta') {
            await transaction.rollback();
            return res.status(404).json({ message: 'La sesión de caja no está abierta o no existe.' });
        }

        // Crear el registro del movimiento
        await CashSessionMovementModel.create({
            cash_session_id,
            user_id,
            type: 'ingreso',
            amount: parseFloat(amount),
            description
        }, { transaction });

        // Registrar en auditoría
        await logAudit({
            user_id,
            action: 'CASH_INCOME',
            entity_type: 'cash_session',
            entity_id: cash_session_id,
            new_values: { amount, description },
            details: `Ingreso de efectivo: ${amount} por "${description}"`
        }, req, transaction);

        await transaction.commit();
        res.json({ message: 'Ingreso registrado correctamente.' });

    } catch (error) {
        await transaction.rollback();
        console.error("Error en registerIncome:", error);
        res.status(500).json({ error: error.message });
    }
};

// Registrar un egreso de efectivo en una sesión de caja
export const registerExpense = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const { id: cash_session_id } = req.params;
        const { amount, description } = req.body;
        const user_id = req.usuario.id;

        if (!amount || parseFloat(amount) <= 0 || !description) {
            await transaction.rollback();
            return res.status(400).json({ message: 'El monto y la descripción son obligatorios.' });
        }

        const session = await CashSessionsModel.findByPk(cash_session_id, { transaction });

        if (!session || session.status !== 'abierta') {
            await transaction.rollback();
            return res.status(404).json({ message: 'La sesión de caja no está abierta o no existe.' });
        }

        // Crear el registro del movimiento
        await CashSessionMovementModel.create({
            cash_session_id,
            user_id,
            type: 'egreso',
            amount: parseFloat(amount),
            description
        }, { transaction });

        // Registrar en auditoría
        await logAudit({
            user_id,
            action: 'CASH_EXPENSE',
            entity_type: 'cash_session',
            entity_id: cash_session_id,
            new_values: { amount, description },
            details: `Egreso de efectivo: ${amount} por "${description}"`
        }, req, transaction);

        await transaction.commit();
        res.json({ message: 'Egreso registrado correctamente.' });

    } catch (error) {
        await transaction.rollback();
        console.error("Error en registerExpense:", error);
        res.status(500).json({ error: error.message });
    }
};

// Crear nuevo cliente
export const createCustomer = async (req, res) => {
    const transaction = await db.transaction();

    try {
        const {
            name,
            email,
            phone,
            address,
            dni,
            discount_percentage = 0,
            credit_limit = 0,
            debt = 0
        } = req.body;

        // Validaciones básicas
        if (!name || name.trim().length < 2) {
            await transaction.rollback();
            return res.status(400).json({
                success: false,
                message: 'El nombre es requerido y debe tener al menos 2 caracteres'
            });
        }

        // Verificar duplicados
        const existingCustomer = await CustomerModel.findOne({
            where: {
                [Op.or]: [
                    email ? { email } : null,
                    phone ? { phone } : null,
                    dni ? { dni } : null
                ].filter(Boolean)
            },
            transaction
        });

        if (existingCustomer) {
            await transaction.rollback();
            let duplicateField = '';
            if (existingCustomer.email === email) duplicateField = 'email';
            else if (existingCustomer.phone === phone) duplicateField = 'teléfono';
            else if (existingCustomer.dni === dni) duplicateField = 'DNI';

            return res.status(400).json({
                success: false,
                message: `Ya existe un cliente con este ${duplicateField}`
            });
        }

        const newCustomer = await CustomerModel.create({
            name: name.trim(),
            email: email?.trim() || null,
            phone: phone?.trim() || null,
            address: address?.trim() || null,
            dni: dni?.trim() || null,
            discount_percentage: parseFloat(discount_percentage) || 0,
            credit_limit: parseFloat(credit_limit) || 0,
            debt: parseFloat(debt) || 0
        }, { transaction });

        // Registrar en auditoría
        await logAudit({
            user_id: req.usuario.id,
            action: 'CREAR_CLIENTE',
            entity_type: 'customer',
            entity_id: newCustomer.id,
            new_values: newCustomer.toJSON(),
            details: `Se creó el cliente: ${newCustomer.name} (ID: ${newCustomer.id}).`
        }, req, transaction);

        await transaction.commit();

        res.status(201).json({
            success: true,
            message: 'Cliente creado exitosamente',
            data: newCustomer
        });
    } catch (error) {
        await transaction.rollback();
        console.error('Error al crear cliente:', error);
        console.error('Error name:', error.name);
        console.error('Errorerrors:', error.errors);

        if (error.name === 'SequelizeValidationError') {
            return res.status(400).json({
                success: false,
                message: 'Datos de entrada inválidos',
                errors: error.errors.map(err => ({
                    field: err.path,
                    message: err.message
                }))
            });
        }

        res.status(500).json({
            success: false,
            message: 'Error interno del servidor',
            error: error.message
        });
    }
};

// Eliminar cliente
export const deleteCustomer = async (req, res) => {
    const transaction = await db.transaction();

    try {
        const { id } = req.params;

        const customer = await CustomerModel.findByPk(id, { transaction });
        if (!customer) {
            await transaction.rollback();
            return res.status(404).json({
                success: false,
                message: 'Cliente no encontrado'
            });
        }

        // Verificar si el cliente tiene ventas asociadas
        const salesCount = await SaleModel.count({ where: { customer_id: id }, transaction });

        if (salesCount > 0) {
            await transaction.rollback();
            return res.status(400).json({
                success: false,
                message: 'No se puede eliminar el cliente porque tiene ventas asociadas'
            });
        }

        await customer.destroy({ transaction });

        // Registrar en auditoría
        await logAudit({
            user_id: req.usuario.id,
            action: 'ELIMINAR_CLIENTE',
            entity_type: 'customer',
            entity_id: id,
            old_values: customer.toJSON(),
            details: `Se eliminó al cliente: ${customer.name} (ID: ${id}).`
        }, req, transaction);

        await transaction.commit();

        res.json({
            success: true,
            message: 'Cliente eliminado exitosamente'
        });
    } catch (error) {
        await transaction.rollback();
        console.error('Error al eliminar cliente:', error);
        res.status(500).json({
            success: false,
            message: 'Error interno del servidor',
            error: error.message
        });
    }
};
// Exportar clientes a CSV
export const exportCustomersCSV = async (req, res) => {
    try {
        const customers = await CustomerModel.findAll({
            order: [['name', 'ASC']]
        });

        // Crear CSV header
        const csvHeader = 'ID,Nombre,Email,Teléfono,Dirección,DNI,Descuento %,Límite Crédito,Deuda,Fecha Creación\n';

        // Crear CSV rows
        const csvRows = customers.map(customer => {
            return [
                customer.id,
                `"${customer.name}"`,
                `"${customer.email || ''}"`,
                `"${customer.phone || ''}"`,
                `"${customer.address || ''}"`,
                `"${customer.dni || ''}"`,
                customer.discount_percentage,
                customer.credit_limit,
                customer.debt,
                customer.createdAt.toISOString().split('T')[0]
            ].join(',');
        }).join('\n');

        const csvContent = csvHeader + csvRows;

        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', 'attachment; filename=clientes.csv');
        res.send(csvContent);
    } catch (error) {
        console.error('Error al exportar clientes:', error);
        res.status(500).json({
            success: false,
            message: 'Error al exportar clientes',
            error: error.message
        });
    }
};
// Obtener todos los clientes con paginación y filtros
export const getAllCustomers = async (req, res) => {
    try {
        const {
            page = 1,
            limit = 10,
            search = '',
            sortBy = 'name',
            sortOrder = 'ASC',
            debt_status = 'all',
            start_date,
            end_date
        } = req.query;

        // Ensure sortOrder is always valid
        const finalSortOrder = (sortOrder && (sortOrder.toUpperCase() === 'ASC' || sortOrder.toUpperCase() === 'DESC')) ? sortOrder.toUpperCase() : 'ASC';

        const offset = (page - 1) * limit;

        // Construir condiciones de búsqueda
        const whereConditions = {
            // Excluir el cliente genérico "Consumidor Final"
            name: { [Op.ne]: 'Consumidor Final' }
        };

        // Aplicar filtro por fechas de creación
        if (start_date && end_date) {
            whereConditions.createdAt = {
                [Op.between]: [new Date(start_date), (() => {
                    const d = new Date(end_date);
                    d.setHours(23, 59, 59, 999);
                    return d;
                })()]
            };
        }

        // Aplicar filtro por estado de deuda
        if (debt_status === 'with_debt') {
            whereConditions.debt = { [Op.gt]: 0 };
        } else if (debt_status === 'no_debt') {
            whereConditions.debt = 0;
        }

        if (search) {
            whereConditions[Op.and] = [
                { name: { [Op.ne]: 'Consumidor Final' } },
                {
                    [Op.or]: [
                        { name: { [Op.like]: `%${search}%` } },
                        { email: { [Op.like]: `%${search}%` } },
                        { phone: { [Op.like]: `%${search}%` } },
                        { dni: { [Op.like]: `%${search}%` } },
                        { id: { [Op.like]: `%${search}%` } }
                    ]
                }
            ];
        }

        const { count, rows } = await CustomerModel.findAndCountAll({
            attributes: [
                'id',
                'name',
                'email',
                'phone',
                'address',
                'dni',
                'debt',
                'credit_balance',
                'credit_limit',
                'discount_percentage',
                'createdAt'
            ],
            where: whereConditions,
            order: [[sortBy.replace(/`/g, ''), finalSortOrder]],
            limit: parseInt(limit),
            offset: parseInt(offset),
            include: [{
                model: CustomerPaymentsModel,
                as: 'payments',
                attributes: ['id', 'amount', 'payment_date', 'payment_method'],
                limit: 5,
                order: [['payment_date', 'DESC']]
            }]
        });

        res.json({
            success: true,
            data: rows,
            pagination: {
                currentPage: parseInt(page),
                totalPages: Math.ceil(count / limit),
                totalItems: count,
                itemsPerPage: parseInt(limit)
            }
        });
    } catch (error) {
        console.error('Error al obtener clientes:', error);
        res.status(500).json({
            success: false,
            message: 'Error interno del servidor',
            error: error.message
        });
    }
};

export const getTotalCustomersDebt = async (req, res) => {
    try {
        const {
            search = '',
            debt_status = 'all'
        } = req.query;

        const whereConditions = {
            name: { [Op.ne]: 'Consumidor Final' }
        };

        if (debt_status === 'with_debt') {
            whereConditions.debt = { [Op.gt]: 0 };
        } else if (debt_status === 'no_debt') {
            whereConditions.debt = { [Op.eq]: 0 };
        }

        if (search) {
            whereConditions[Op.and] = [
                { name: { [Op.ne]: 'Consumidor Final' } },
                {
                    [Op.or]: [
                        { name: { [Op.like]: `%${search}%` } },
                        { email: { [Op.like]: `%${search}%` } },
                        { phone: { [Op.like]: `%${search}%` } },
                        { dni: { [Op.like]: `%${search}%` } },
                        { id: { [Op.like]: `%${search}%` } }
                    ]
                }
            ];
        }

        const totalDebt = await CustomerModel.sum('debt', {
            where: whereConditions,
        });

        res.json({
            success: true,
            totalDebt: totalDebt || 0
        });

    } catch (error) {
        console.error('Error al obtener la deuda total de clientes:', error);
        res.status(500).json({
            success: false,
            message: 'Error interno del servidor',
            error: error.message
        });
    }
};

// Obtener un cliente por ID
export const getCustomerById = async (req, res) => {
    try {
        const { id } = req.params;

        const customer = await CustomerModel.findByPk(id, {
            include: [{
                model: CustomerPaymentsModel,
                as: 'payments',
                order: [['payment_date', 'DESC']]
            }]
        });

        if (!customer) {
            return res.status(404).json({
                success: false,
                message: 'Cliente no encontrado'
            });
        }

        // --- START of new logic ---

        // 1. Calculate total payments received
        const totalPaymentsReceived = customer.payments.reduce((sum, payment) => sum + parseFloat(payment.amount), 0);

        // 2. Find the ID for the 'Credito' payment method
        const creditPaymentMethod = await PaymentModel.findOne({
            where: { method: { [Op.like]: '%Credito%' } }
        });

        let totalCreditSales = 0;
        if (creditPaymentMethod) {
            // 3. Find all sales on credit for this customer
            const creditSales = await SaleModel.findAll({
                where: { customer_id: id },
                include: [{
                    model: SalePaymentModel,
                    as: 'sale_payments',
                    where: { payment_method_id: creditPaymentMethod.id },
                    required: true
                }]
            });
            // 4. Sum the total of those sales
            totalCreditSales = creditSales.reduce((sum, sale) => sum + parseFloat(sale.total_neto), 0);
        }

        // 5. Total de todas las compras del cliente
        const totalPurchases = await SaleModel.sum('total_neto', {
            where: { customer_id: id }
        });

        // 6. Add the calculated totals to the customer object
        const customerData = customer.toJSON();
        customerData.totalCreditSales = totalCreditSales;
        customerData.totalPaymentsReceived = totalPaymentsReceived;
        customerData.totalPurchases = Number(totalPurchases) || 0;

        // --- END of new logic ---

        res.json({
            success: true,
            data: customerData // Send the modified object
        });
    } catch (error) {
        console.error('Error al obtener cliente:', error);
        res.status(500).json({
            success: false,
            message: 'Error interno del servidor',
            error: error.message
        });
    }
};

// Obtener historial de pagos del cliente
export const getCustomerPaymentHistory = async (req, res) => {
    try {
        const { customer_id } = req.params;
        const { page = 1, limit = 10, start_date, end_date } = req.query;

        const offset = (page - 1) * limit;

        const customer = await CustomerModel.findByPk(customer_id);
        if (!customer) {
            return res.status(404).json({
                success: false,
                message: 'Cliente no encontrado'
            });
        }

        // Construir condiciones de búsqueda
        let whereConditions = { customer_id };

        // Filtro por fechas si se proporcionan
        if (start_date && end_date) {
            const [yearStart, monthStart, dayStart] = start_date.split('-').map(Number);
            const startDateObj = new Date(yearStart, monthStart - 1, dayStart); // Month is 0-indexed
            startDateObj.setHours(0, 0, 0, 0); // Set to the beginning of the day

            const [yearEnd, monthEnd, dayEnd] = end_date.split('-').map(Number);
            const endDateObj = new Date(yearEnd, monthEnd - 1, dayEnd); // Month is 0-indexed
            endDateObj.setHours(23, 59, 59, 999); // Set to the end of the day

            whereConditions.payment_date = {
                [Op.between]: [startDateObj, endDateObj]
            };
        }

        const { count, rows } = await CustomerPaymentsModel.findAndCountAll({
            where: whereConditions,
            order: [['payment_date', 'DESC']],
            limit: parseInt(limit),
            offset: parseInt(offset)
        });

        // Convertir instancias de Sequelize a objetos planos
        const plainRows = rows.map(row => row.toJSON());

        res.json({
            success: true,
            data: {
                payments: plainRows,
                pagination: {
                    currentPage: parseInt(page),
                    totalPages: Math.ceil(count / limit),
                    totalItems: count,
                    itemsPerPage: parseInt(limit)
                }
            }
        });
    } catch (error) {
        console.error('Error al obtener historial de pagos:', error);
        res.status(500).json({
            success: false,
            message: 'Error interno del servidor',
            error: error.message
        });
    }
};

// Registrar un nuevo pago para un cliente
export const registerCustomerPayment = async (req, res) => {
    const transaction = await db.transaction();

    try {
        const { customer_id } = req.params;
        const user_id = req.usuario.id;
        const { amount, payment_method = 'efectivo', notes, cash_session_id } = req.body; // cash_session_id viene del front

        const customer = await CustomerModel.findByPk(customer_id, { transaction });
        if (!customer) {
            await transaction.rollback();
            return res.status(404).json({ success: false, message: 'Cliente no encontrado' });
        }

        const parsedAmount = parseFloat(amount);
        if (isNaN(parsedAmount) || parsedAmount <= 0) {
            await transaction.rollback();
            return res.status(400).json({ success: false, message: 'El monto del pago debe ser un número positivo' });
        }

        const paymentData = {
            customer_id,
            amount: parsedAmount,
            payment_date: new Date(),
            payment_method,
            notes,
            created_by: req.usuario.nombre,
            cash_session_id: cash_session_id || null // Asociar si se proporciona
        };
        const payment = await CustomerPaymentsModel.create(paymentData, { transaction });

        // Si el pago es en efectivo y se proporcionó una sesión, registrar el movimiento de caja.
        if (cash_session_id && payment_method === 'efectivo') {
            const session = await CashSessionsModel.findByPk(cash_session_id, { transaction });
            if (!session || session.status !== 'abierta') {
                await transaction.rollback();
                return res.status(400).json({ message: 'La sesión de caja proporcionada no está abierta o no es válida.' });
            }

            await CashSessionMovementModel.create({
                cash_session_id: cash_session_id,
                user_id: user_id,
                type: 'ingreso',
                amount: parsedAmount,
                description: `Abono de cliente: ${customer.name}`
            }, { transaction });

            await logAudit({
                user_id: user_id,
                action: 'CASH_INCOME',
                entity_type: 'cash_session',
                entity_id: cash_session_id,
                session_id: cash_session_id,
                new_values: { amount: parsedAmount, description: `Abono de cliente: ${customer.name}` },
                details: `Ingreso de efectivo por cobranza: ${parsedAmount} a cliente ${customer.name}`
            }, req, transaction);
        }

        const newDebt = parseFloat(customer.debt) - parsedAmount;
        await customer.update({ debt: newDebt }, { transaction });

        await logAudit({
            user_id: user_id,
            action: 'REGISTRAR_PAGO_CLIENTE',
            entity_type: 'customer_payment',
            entity_id: payment.id,
            session_id: cash_session_id || null,
            new_values: { customer_id, amount: parsedAmount, new_debt: newDebt },
            details: `Se registró un pago de ${parsedAmount} para el cliente ${customer.name}. Deuda actualizada a ${newDebt}.`
        }, req, transaction);

        await transaction.commit();

        res.status(201).json({
            success: true,
            message: 'Pago registrado exitosamente',
            data: payment
        });
    } catch (error) {
        await transaction.rollback();
        console.error('Error al registrar el pago:', error);
        res.status(500).json({
            success: false,
            message: 'Error interno del servidor',
            error: error.message
        });
    }
};

export const getCustomerCreditHistory = async (req, res) => {
    try {
        const { customer_id } = req.params;
        const { page = 1, limit = 10, start_date, end_date } = req.query;

        const offset = (page - 1) * limit;

        const whereClause = {
            customer_id: customer_id
        };

        if (start_date && end_date) {
            whereClause.createdAt = {
                [Op.between]: [new Date(start_date), new Date(end_date)]
            };
        }

        const creditWhere = {
            method: {
                [Op.or]: [
                    { [Op.like]: '%credito%' },
                    { [Op.like]: '%crédito%' },
                    { [Op.like]: '%cuenta corriente%' },
                    { [Op.like]: '%Credito%' },
                    { [Op.like]: '%Crédito%' },
                    { [Op.like]: '%CREDITO%' },
                    { [Op.like]: '%CRÉDITO%' }
                ]
            }
        };

        const { count, rows } = await SaleModel.findAndCountAll({
            where: whereClause,
            include: [
                {
                    model: SaleDetailModel,
                    include: [{ model: StockModel, attributes: ['name', 'price'] }]
                },
                {
                    model: UsuarioModel,
                    attributes: ['username']
                }
            ],
            order: [['createdAt', 'DESC']],
            limit: parseInt(limit),
            offset: parseInt(offset),
            distinct: true,
            subQuery: false // Solución definitiva para evitar la subconsulta problemática
        });

        // Asegurarse de que los objetos sean planos para facilitar el acceso en el frontend
        const plainRows = rows.map(row => row.toJSON());

        // Cuando se usa subQuery: false y distinct, el `count` es un array de los elementos contados.
        const totalItems = count;

        res.json({
            success: true,
            data: {
                purchases: plainRows, // Se renombra a 'purchases' para mayor claridad en el frontend.
                pagination: {
                    currentPage: parseInt(page),
                    totalPages: Math.ceil(totalItems / limit),
                    totalItems: totalItems,
                    itemsPerPage: parseInt(limit)
                }
            }
        });
    } catch (error) {
        console.error('Error al obtener historial de crédito:', error);
        res.status(500).json({
            success: false,
            message: 'Error interno del servidor al obtener historial de compras.',
            error: error.message,
            sql: error.sql
        });
    }
};

// --- Métodos para Proveedores (Suppliers) ---

const normalizeSupplierBoolean = (value, defaultValue = true) => {
    if (value === undefined) return defaultValue;
    if (value === true || value === 1 || value === '1' || value === 'true') return true;
    if (value === false || value === 0 || value === '0' || value === 'false') return false;
    return defaultValue;
};

const validateSupplierName = async (nombre, excludeId = null) => {
    const trimmed = String(nombre || '').trim();
    if (!trimmed) {
        throw new ValidationError('El nombre del proveedor es obligatorio.');
    }
    const where = { nombre: trimmed };
    if (excludeId) where.id = { [Op.ne]: excludeId };
    const existing = await SupplierModel.findOne({ where });
    if (existing) {
        throw new ValidationError('Ya existe un proveedor con ese nombre.');
    }
    return trimmed;
};

const validateSupplierCuit = async (cuit, excludeId = null) => {
    const trimmed = String(cuit || '').trim();
    if (!trimmed) return null;
    const where = { cuit: trimmed };
    if (excludeId) where.id = { [Op.ne]: excludeId };
    const existing = await SupplierModel.findOne({ where });
    if (existing) {
        throw new ValidationError('Ya existe un proveedor con ese CUIT.');
    }
    return trimmed;
};

export const createSupplier = async (req, res) => {
    try {
        const body = req.body || {};
        const nombre = await validateSupplierName(body.nombre);
        const cuit = await validateSupplierCuit(body.cuit);
        const initialDebt = roundMoney(body.initial_debt || 0);
        if (!Number.isFinite(initialDebt) || initialDebt < 0) {
            throw new ValidationError('La deuda inicial no puede ser negativa.');
        }

        const newSupplier = await SupplierModel.create({
            nombre,
            cuit,
            telefono: String(body.telefono || '').trim() || null,
            email: String(body.email || '').trim() || null,
            direccion: String(body.direccion || '').trim() || null,
            contacto: String(body.contacto || '').trim() || null,
            condiciones_pago: String(body.condiciones_pago || '').trim() || null,
            notas: String(body.notas || '').trim() || null,
            activo: normalizeSupplierBoolean(body.activo, true),
            initial_debt: initialDebt,
            initial_debt_notes: String(body.initial_debt_notes || '').trim() || null,
            initial_debt_date: body.initial_debt_date || null,
            updated_by: req.usuario?.id || null
        });

        await logAudit({
            user_id: req.usuario.id,
            action: 'CREAR_PROVEEDOR',
            entity_type: 'supplier',
            entity_id: newSupplier.id,
            new_values: { nombre, cuit, initial_debt: initialDebt },
            details: `Se creó el proveedor ${nombre}.`
        }, req);

        res.status(201).json(await enrichSupplier(newSupplier));
    } catch (error) {
        console.error('Error al crear proveedor:', error);
        res.status(error.statusCode || 500).json({ message: error.message });
    }
};

export const getAllSuppliers = async (req, res) => {
    try {
        const { page, limit, search, activo } = req.query;
        const where = {};

        if (search) {
            where[Op.or] = [
                { nombre: { [Op.like]: `%${search}%` } },
                { cuit: { [Op.like]: `%${search}%` } },
                { telefono: { [Op.like]: `%${search}%` } },
                { email: { [Op.like]: `%${search}%` } }
            ];
        }
        if (activo !== undefined && activo !== '') {
            where.activo = normalizeSupplierBoolean(activo, true);
        }

        const order = [['nombre', 'ASC']];
        const isPaginated = page !== undefined || limit !== undefined;

        if (isPaginated) {
            const pageNumber = Math.max(1, parseInt(page) || 1);
            const limitNumber = Math.min(200, Math.max(1, parseInt(limit) || 20));
            const { count, rows } = await SupplierModel.findAndCountAll({
                where,
                order,
                limit: limitNumber,
                offset: (pageNumber - 1) * limitNumber
            });
            const enrichedRows = await enrichSuppliersBatch(rows);

            return res.json({
                rows: enrichedRows,
                pagination: {
                    total: count,
                    page: pageNumber,
                    limit: limitNumber,
                    totalPages: Math.ceil(count / limitNumber)
                }
            });
        }

        const suppliers = await SupplierModel.findAll({ where, order });
        res.json(await enrichSuppliersBatch(suppliers));
    } catch (error) {
        console.error('Error al obtener proveedores:', error);
        res.status(500).json({ message: error.message });
    }
};

export const getSuppliers = getAllSuppliers;

export const getSupplierById = async (req, res) => {
    try {
        const supplier = await SupplierModel.findByPk(req.params.id);
        if (!supplier) {
            return res.status(404).json({ message: 'Proveedor no encontrado' });
        }
        res.json(await enrichSupplier(supplier));
    } catch (error) {
        console.error('Error al obtener proveedor:', error);
        res.status(500).json({ message: error.message });
    }
};

export const updateSupplier = async (req, res) => {
    try {
        const supplier = await SupplierModel.findByPk(req.params.id);
        if (!supplier) {
            return res.status(404).json({ message: 'Proveedor no encontrado' });
        }

        const body = req.body || {};
        const updateData = {};

        if (body.nombre !== undefined) {
            updateData.nombre = await validateSupplierName(body.nombre, supplier.id);
        }
        if (body.cuit !== undefined) {
            updateData.cuit = await validateSupplierCuit(body.cuit, supplier.id);
        }
        if (body.telefono !== undefined) updateData.telefono = String(body.telefono || '').trim() || null;
        if (body.email !== undefined) updateData.email = String(body.email || '').trim() || null;
        if (body.direccion !== undefined) updateData.direccion = String(body.direccion || '').trim() || null;
        if (body.contacto !== undefined) updateData.contacto = String(body.contacto || '').trim() || null;
        if (body.condiciones_pago !== undefined) updateData.condiciones_pago = String(body.condiciones_pago || '').trim() || null;
        if (body.notas !== undefined) updateData.notas = String(body.notas || '').trim() || null;
        if (body.activo !== undefined) updateData.activo = normalizeSupplierBoolean(body.activo, supplier.activo);
        if (body.initial_debt !== undefined) {
            const initialDebt = roundMoney(body.initial_debt || 0);
            if (!Number.isFinite(initialDebt) || initialDebt < 0) {
                throw new ValidationError('La deuda inicial no puede ser negativa.');
            }
            updateData.initial_debt = initialDebt;
        }
        if (body.initial_debt_notes !== undefined) {
            updateData.initial_debt_notes = String(body.initial_debt_notes || '').trim() || null;
        }
        if (body.initial_debt_date !== undefined) {
            updateData.initial_debt_date = body.initial_debt_date || null;
        }
        if (updateData.activo === false && supplier.activo) {
            const financials = await getSupplierBalance(supplier.id);
            if (Math.abs(financials.balance) > 0.01) {
                throw new ValidationError('No se puede desactivar un proveedor con saldo pendiente. Regularice la cuenta corriente primero.');
            }
        }
        updateData.updated_by = req.usuario?.id || null;

        const oldValues = supplier.toJSON();
        await supplier.update(updateData);

        await logAudit({
            user_id: req.usuario.id,
            action: 'EDITAR_PROVEEDOR',
            entity_type: 'supplier',
            entity_id: supplier.id,
            old_values: oldValues,
            new_values: updateData,
            details: `Se editó el proveedor ${supplier.nombre}.`
        }, req);

        res.json(await enrichSupplier(supplier));
    } catch (error) {
        console.error('Error al actualizar proveedor:', error);
        res.status(error.statusCode || 500).json({ message: error.message });
    }
};

export const deactivateSupplier = async (req, res) => {
    try {
        const supplier = await SupplierModel.findByPk(req.params.id);
        if (!supplier) {
            return res.status(404).json({ message: 'Proveedor no encontrado' });
        }

        const financials = await getSupplierBalance(supplier.id);
        if (Math.abs(financials.balance) > 0.01) {
            return res.status(400).json({
                message: 'No se puede desactivar un proveedor con saldo pendiente. Regularice la cuenta corriente primero.'
            });
        }

        await supplier.update({ activo: false, updated_by: req.usuario?.id || null });
        await logAudit({
            user_id: req.usuario.id,
            action: 'DESACTIVAR_PROVEEDOR',
            entity_type: 'supplier',
            entity_id: supplier.id,
            old_values: { activo: true },
            new_values: { activo: false },
            details: `Se desactivó el proveedor ${supplier.nombre}.`
        }, req);

        res.json(await enrichSupplier(supplier));
    } catch (error) {
        console.error('Error al desactivar proveedor:', error);
        res.status(error.statusCode || 500).json({ message: error.message });
    }
};

export const getSupplierAccount = async (req, res) => {
    try {
        const financials = await getSupplierBalance(req.params.id);
        const allocationState = await getSupplierAllocationState(financials.supplier.id);

        const payments = await SupplierPaymentsModel.findAll({
            where: { supplier_id: financials.supplier.id },
            include: [{
                model: PurchaseModel,
                as: 'purchase',
                attributes: ['id', 'factura', 'payment_condition']
            }, {
                model: SupplierPaymentAllocationModel,
                as: 'allocations',
                include: [{
                    model: PurchaseModel,
                    as: 'purchase',
                    attributes: ['id', 'factura']
                }]
            }],
            order: [['payment_date', 'DESC'], ['id', 'DESC']]
        });

        const plainPurchases = allocationState.purchases
            .map(({ purchase, paid, balance }) => ({
                ...purchase.toJSON(),
                paid,
                balance
            }))
            .sort((left, right) => Number(right.id) - Number(left.id));

        res.json({
            supplier: {
                ...financials.supplier.toJSON(),
                initial_debt: financials.initial_debt,
                purchases_total: financials.purchases_total,
                payments_total: financials.payments_total,
                balance: financials.balance
            },
            summary: {
                initial_debt: financials.initial_debt,
                purchases_total: financials.purchases_total,
                payments_total: financials.payments_total,
                balance: financials.balance
            },
            purchases: plainPurchases,
            payments: payments.map(payment => payment.toJSON())
        });
    } catch (error) {
        console.error('Error al obtener cuenta de proveedor:', error);
        res.status(error.statusCode || 500).json({ message: error.message });
    }
};

export const registerSupplierPayment = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const { id: supplierId } = req.params;
        const { amount, payment_method = 'efectivo', notes, cash_session_id, affect_cash = true, purchase_id, payment_date } = req.body;

        const supplier = await SupplierModel.findByPk(supplierId, {
            transaction,
            lock: transaction.LOCK.UPDATE
        });
        if (!supplier) {
            throw new ValidationError('Proveedor no encontrado', 404);
        }
        if (!supplier.activo) {
            throw new ValidationError('El proveedor está inactivo.');
        }

        const parsedAmount = roundMoney(amount);
        if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
            throw new ValidationError('El monto del pago debe ser un número positivo.');
        }

        const financials = await getSupplierBalance(supplierId, transaction);
        const allocationState = await getSupplierAllocationState(supplierId, transaction);

        let purchase = null;
        let purchaseRow = null;
        let allocations = [];

        if (purchase_id) {
            purchase = await PurchaseModel.findByPk(purchase_id, {
                transaction,
                lock: transaction.LOCK.UPDATE
            });
            if (!purchase || Number(purchase.supplier_id) !== Number(supplier.id)) {
                throw new ValidationError('La compra indicada no pertenece al proveedor.');
            }

            purchaseRow = allocationState.purchases.find(
                row => Number(row.purchase.id) === Number(purchase.id)
            );
            if (!purchaseRow) {
                throw new ValidationError('La compra indicada no pertenece al proveedor.');
            }
            if (purchaseRow.balance <= 0.01) {
                throw new ValidationError('La compra no tiene saldo pendiente.');
            }
            if (parsedAmount > purchaseRow.balance + 0.01) {
                throw new ValidationError('El pago no puede superar el saldo pendiente de la compra.');
            }

            allocations = [{
                purchase_id: purchase.id,
                target_type: 'purchase',
                amount: parsedAmount
            }];
        } else {
            allocations = buildFifoAllocations({ state: allocationState, amount: parsedAmount });
        }

        if (parsedAmount > financials.balance + 0.01) {
            throw new ValidationError('El pago no puede superar el saldo pendiente del proveedor.');
        }

        const payment = await createSupplierPaymentWithCash({
            req,
            transaction,
            supplier,
            purchase,
            amount: parsedAmount,
            payment_method,
            notes,
            cash_session_id,
            affect_cash,
            payment_date
        });

        if (!purchase) {
            await SupplierPaymentAllocationModel.bulkCreate(
                allocations.map(allocation => ({
                    ...allocation,
                    supplier_payment_id: payment.id
                })),
                { transaction }
            );
        }

        const paymentAllocations = await SupplierPaymentAllocationModel.findAll({
            where: { supplier_payment_id: payment.id },
            order: [['id', 'ASC']],
            transaction
        });

        await logAudit({
            user_id: req.usuario.id,
            action: 'REGISTRAR_PAGO_PROVEEDOR',
            entity_type: 'supplier_payment',
            entity_id: payment.id,
            session_id: payment.cash_session_id || null,
            new_values: {
                supplier_id: supplier.id,
                purchase_id: purchase?.id || null,
                amount: parsedAmount,
                payment_method: normalizePaymentMethod(payment_method),
                allocations: allocations.map(allocation => ({
                    purchase_id: allocation.purchase_id,
                    target_type: allocation.target_type,
                    amount: allocation.amount
                }))
            },
            details: `Se registró un pago de ${parsedAmount} al proveedor ${supplier.nombre}.`
        }, req, transaction);

        await transaction.commit();

        res.status(201).json({
            success: true,
            message: 'Pago registrado exitosamente',
            data: {
                ...payment.toJSON(),
                allocations: paymentAllocations.map(allocation => allocation.toJSON())
            },
            balance: roundMoney(financials.balance - parsedAmount),
            purchase_balance: purchaseRow
                ? roundMoney(purchaseRow.balance - parsedAmount)
                : null
        });
    } catch (error) {
        if (!transaction.finished) {
            await transaction.rollback();
        }
        console.error('Error al registrar pago a proveedor:', error);
        res.status(error.statusCode || 500).json({
            success: false,
            message: error.message
        });
    }
};

export const voidSupplierPayment = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const { id: supplierId, paymentId } = req.params;
        const { reason } = req.body || {};

        const payment = await SupplierPaymentsModel.findOne({
            where: { id: paymentId, supplier_id: supplierId },
            transaction,
            lock: transaction.LOCK.UPDATE
        });
        if (!payment) {
            throw new ValidationError('Pago no encontrado', 404);
        }
        if (payment.voided_at) {
            throw new ValidationError('El pago ya está anulado.');
        }

        const supplier = await SupplierModel.findByPk(supplierId, { transaction });
        if (!supplier) {
            throw new ValidationError('Proveedor no encontrado', 404);
        }

        const { affectedPurchases } = await voidSupplierPaymentInTransaction({
            req,
            transaction,
            supplier,
            payment,
            reason
        });

        await transaction.commit();

        const financials = await getSupplierBalance(supplier.id);
        res.json({
            success: true,
            message: 'Pago anulado correctamente',
            data: payment,
            payment_condition: affectedPurchases.length > 0 ? 'cuenta corriente' : null,
            affected_purchases: affectedPurchases,
            balance: financials.balance
        });
    } catch (error) {
        if (!transaction.finished) {
            await transaction.rollback();
        }
        console.error('Error al anular pago a proveedor:', error);
        res.status(error.statusCode || 500).json({
            success: false,
            message: error.message
        });
    }
};

export const correctPurchaseCondition = async (req, res) => {
    try {
        const purchase = await PurchaseModel.findByPk(req.params.id);
        if (!purchase) {
            return res.status(404).json({ message: 'Compra no encontrada' });
        }

        const requested = String(req.body?.condition || '').trim().toLowerCase().replace(/_/g, ' ');
        const allowed = ['contado', 'cheque', 'cuenta corriente'];
        if (!allowed.includes(requested)) {
            throw new ValidationError('Condición inválida. Use contado, cheque o cuenta corriente.');
        }

        const reason = String(req.body?.reason || '').trim();
        if (!reason) {
            throw new ValidationError('El motivo de la corrección es obligatorio.');
        }

        const previousCondition = purchase.payment_condition;
        await purchase.update({
            payment_condition: requested,
            updated_by: req.usuario?.id || null
        });

        await PurchaseConditionChangeModel.create({
            purchase_id: purchase.id,
            from_condition: previousCondition,
            to_condition: requested,
            reason,
            changed_by: req.usuario?.nombre || req.usuario?.username || 'Sistema',
            changed_by_id: req.usuario?.id || null
        });

        await logAudit({
            user_id: req.usuario.id,
            action: 'CORREGIR_CONDICION_COMPRA',
            entity_type: 'purchase',
            entity_id: purchase.id,
            old_values: { payment_condition: previousCondition },
            new_values: { payment_condition: requested, reason },
            details: `Se corrigió la condición de la compra #${purchase.id} de ${previousCondition} a ${requested}.`
        }, req);

        res.json(purchase);
    } catch (error) {
        console.error('Error al corregir condición de compra:', error);
        res.status(error.statusCode || 500).json({ message: error.message });
    }
};

export const getSupplierReport = async (req, res) => {
    try {
        const suppliers = await SupplierModel.findAll({ order: [['nombre', 'ASC']] });
        const rows = await enrichSuppliersBatch(suppliers);
        const totals = rows.reduce((acc, row) => ({
            suppliers: acc.suppliers + 1,
            active: acc.active + (row.activo ? 1 : 0),
            purchases_total: roundMoney(acc.purchases_total + row.purchases_total),
            payments_total: roundMoney(acc.payments_total + row.payments_total),
            balance: roundMoney(acc.balance + row.balance)
        }), { suppliers: 0, active: 0, purchases_total: 0, payments_total: 0, balance: 0 });

        res.json({ rows, totals });
    } catch (error) {
        console.error('Error al obtener reporte de proveedores:', error);
        res.status(500).json({ message: error.message });
    }
};

const getSupplierOrderById = async (orderId) => {
    return SupplierOrderModel.findByPk(orderId, {
        include: [{
            model: SupplierModel,
            as: 'supplier',
            attributes: ['id', 'nombre', 'cuit', 'telefono'],
            required: false
        }, {
            model: SupplierOrderDetailModel,
            as: 'details',
            include: [{
                model: StockModel,
                as: 'stock',
                attributes: ['id', 'name'],
                required: false
            }],
            separate: true,
            order: [['orden', 'ASC']]
        }]
    });
};

// --- Pedidos a Proveedores (documento imprimible / PDF) ---
// El pedido no mueve stock, no genera compra ni saldo: solo se imprime y se envía al proveedor.

const ORDER_STATES = ['emitido', 'anulado'];

const normalizeOrderState = (value = 'emitido') => {
    const normalized = String(value).trim().toLowerCase();
    return ORDER_STATES.includes(normalized) ? normalized : 'emitido';
};

const unitLabelFrom = (unit) => {
    if (!unit) return null;
    const abreviatura = String(unit.abreviatura || '').trim();
    if (!abreviatura) return String(unit.name || '').trim() || null;
    if (abreviatura.toLowerCase() === 'un' || abreviatura.toLowerCase() === 'unidad') return 'Un.';
    return abreviatura;
};

const buildOrderDetails = async (details, transaction = null) => {
    if (!Array.isArray(details) || details.length === 0) {
        throw new ValidationError('El pedido debe tener al menos un ítem.');
    }

    const result = [];

    for (let index = 0; index < details.length; index++) {
        const detail = details[index];
        const cantidad = Number(detail.cantidad);
        if (!Number.isFinite(cantidad) || cantidad <= 0) {
            throw new ValidationError(`La cantidad de la línea ${index + 1} debe ser mayor a cero.`);
        }
        const detalle = String(detail.detalle || '').trim();
        if (!detalle) {
            throw new ValidationError(`Ingresá el producto de la línea ${index + 1}.`);
        }

        const stockId = detail.stock_id ? parseInt(detail.stock_id, 10) : null;
        let unitsId = detail.units_id ? parseInt(detail.units_id, 10) : null;
        let unidad = String(detail.unidad || '').trim() || null;

        if (Number.isFinite(stockId)) {
            // La unidad del ítem es la del producto: no se admite texto libre.
            const product = await StockModel.findByPk(stockId, { transaction });
            if (!product) {
                throw new ValidationError(`El producto de la línea ${index + 1} no existe.`);
            }
            unitsId = product.units_id || null;
            if (unitsId) {
                const unit = await UnitModel.findByPk(unitsId, { transaction });
                unidad = unitLabelFrom(unit) || unidad;
            }
        } else if (Number.isFinite(unitsId)) {
            const unit = await UnitModel.findByPk(unitsId, { transaction });
            if (!unit) {
                throw new ValidationError(`La unidad de la línea ${index + 1} no existe.`);
            }
            unidad = unitLabelFrom(unit) || unidad;
        } else {
            throw new ValidationError(`Seleccioná la unidad de la línea ${index + 1}.`);
        }

        result.push({
            stock_id: Number.isFinite(stockId) ? stockId : null,
            units_id: Number.isFinite(unitsId) ? unitsId : null,
            cantidad: roundMoney(cantidad),
            unidad,
            detalle,
            orden: index + 1
        });
    }

    return result;
};

export const getSupplierOrders = async (req, res) => {
    try {
        const { page = 1, limit = 20, supplier_id, estado, startDate, endDate } = req.query;
        const where = {};

        if (supplier_id) where.supplier_id = supplier_id;
        if (estado) where.estado = normalizeOrderState(estado);

        if (startDate && endDate) {
            const start = new Date(startDate);
            const end = new Date(endDate);
            end.setHours(23, 59, 59, 999);
            where.fecha = { [Op.between]: [start, end] };
        } else if (startDate) {
            where.fecha = { [Op.gte]: new Date(startDate) };
        } else if (endDate) {
            const end = new Date(endDate);
            end.setHours(23, 59, 59, 999);
            where.fecha = { [Op.lte]: end };
        }

        const pageNumber = Math.max(1, parseInt(page) || 1);
        const limitNumber = Math.min(200, Math.max(1, parseInt(limit) || 20));
        const offset = (pageNumber - 1) * limitNumber;

        const { count, rows } = await SupplierOrderModel.findAndCountAll({
            where,
            include: [{
                model: SupplierModel,
                as: 'supplier',
                attributes: ['id', 'nombre'],
                required: false
            }],
            order: [['id', 'DESC']],
            limit: limitNumber,
            offset
        });

        res.json({
            rows,
            pagination: {
                total: count,
                page: pageNumber,
                limit: limitNumber,
                totalPages: Math.ceil(count / limitNumber)
            }
        });
    } catch (error) {
        console.error('Error al obtener los pedidos a proveedores:', error);
        res.status(500).json({ message: 'Error al obtener los pedidos a proveedores: ' + error.message });
    }
};

export const getSupplierOrder = async (req, res) => {
    try {
        const order = await SupplierOrderModel.findByPk(req.params.id, {
            include: [{
                model: SupplierModel,
                as: 'supplier',
                attributes: ['id', 'nombre', 'cuit', 'telefono'],
                required: false
            }, {
                model: SupplierOrderDetailModel,
                as: 'details',
                include: [{
                    model: StockModel,
                    as: 'stock',
                    attributes: ['id', 'name'],
                    required: false
                }],
                separate: true,
                order: [['orden', 'ASC']]
            }]
        });

        if (!order) {
            return res.status(404).json({ message: 'Pedido no encontrado' });
        }

        res.json(order);
    } catch (error) {
        console.error('Error al obtener el pedido a proveedor:', error);
        res.status(500).json({ message: 'Error al obtener el pedido a proveedor: ' + error.message });
    }
};

export const getSupplierOrderProducts = async (req, res) => {
    try {
        const { supplier_id } = req.query;
        const preferredSupplierId = supplier_id ? Number(supplier_id) : null;

        // Se listan todos los productos visibles: los del proveedor primero y el resto despues.
        const products = await StockModel.findAll({
            where: { visible: 1 },
            attributes: ['id', 'name', 'cost', 'units_id', 'category_id', 'supplier_id'],
            include: [
                { model: UnitModel, as: 'unit', attributes: ['id', 'name', 'abreviatura'], required: false },
                { model: StockCategoryModel, as: 'stockCategory', attributes: ['id', 'name'], required: false },
                { model: SupplierModel, as: 'supplier', attributes: ['id', 'nombre'], required: false }
            ],
            order: [['name', 'ASC']]
        });

        const rows = products.map((product) => {
            const data = product.toJSON();
            return {
                ...data,
                supplierName: data.supplier ? data.supplier.nombre : null
            };
        });

        if (Number.isFinite(preferredSupplierId)) {
            rows.sort((a, b) => {
                const aPreferred = Number(a.supplier_id) === preferredSupplierId ? 0 : 1;
                const bPreferred = Number(b.supplier_id) === preferredSupplierId ? 0 : 1;
                if (aPreferred !== bPreferred) return aPreferred - bPreferred;
                return String(a.name).localeCompare(String(b.name), 'es');
            });
        }

        res.json(rows);
    } catch (error) {
        console.error('Error al obtener los productos para el pedido:', error);
        res.status(500).json({ message: 'Error al obtener los productos para el pedido: ' + error.message });
    }
};

export const getSupplierOrderUnits = async (req, res) => {
    try {
        const units = await UnitModel.findAll({
            attributes: ['id', 'name', 'abreviatura'],
            order: [['name', 'ASC']]
        });
        res.json(units);
    } catch (error) {
        console.error('Error al obtener las unidades para el pedido:', error);
        res.status(500).json({ message: 'Error al obtener las unidades para el pedido: ' + error.message });
    }
};

export const createSupplierOrder = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const body = req.body || {};
        const supplierId = body.supplier_id;
        const fecha = body.fecha;

        if (!supplierId) {
            throw new ValidationError('Debe seleccionar un proveedor.');
        }
        if (!fecha) {
            throw new ValidationError('Debe indicar la fecha del pedido.');
        }

        const supplier = await SupplierModel.findByPk(supplierId, { transaction });
        if (!supplier) {
            throw new ValidationError('Proveedor no encontrado', 404);
        }
        if (!supplier.activo) {
            throw new ValidationError('No se pueden crear pedidos a un proveedor inactivo.');
        }

        const details = await buildOrderDetails(body.details, transaction);

        // Correlativo de pedido: contador transaccional (navegable y ajustable desde la base).
        const counter = await SupplierOrderCounterModel.findByPk(1, {
            transaction,
            lock: transaction.LOCK.UPDATE
        });
        if (!counter) {
            throw new ValidationError('No se pudo obtener el correlativo de pedidos.');
        }
        const numero = Number(counter.ultimo_numero || 0) + 1;

        const order = await SupplierOrderModel.create({
            numero,
            fecha,
            supplier_id: supplier.id,
            rubro: String(body.rubro || '').trim() || null,
            tipo: String(body.tipo || 'MATERIALES').trim().toUpperCase(),
            estado: 'emitido',
            notas: String(body.notas || '').trim() || null,
            created_by: req.usuario?.nombre || req.usuario?.username || 'Sistema',
            created_by_id: req.usuario?.id || null
        }, { transaction });

        await SupplierOrderDetailModel.bulkCreate(
            details.map(detail => ({ ...detail, supplier_order_id: order.id })),
            { transaction }
        );

        await counter.update({ ultimo_numero: numero }, { transaction });

        await logAudit({
            user_id: req.usuario.id,
            action: 'CREAR_PEDIDO_PROVEEDOR',
            entity_type: 'supplier_order',
            entity_id: order.id,
            new_values: {
                supplier_id: supplier.id,
                items: details.length
            },
            details: `Se creó el pedido Nº ${String(order.numero).padStart(5, '0')} para el proveedor ${supplier.nombre} con ${details.length} ítems.`
        }, req, transaction);

        await transaction.commit();

        const created = await getSupplierOrderById(order.id);
        res.status(201).json(created);
    } catch (error) {
        if (!transaction.finished) {
            await transaction.rollback();
        }
        console.error('Error al crear el pedido a proveedor:', error);
        res.status(error.statusCode || 500).json({ message: 'Error al crear el pedido: ' + error.message });
    }
};

export const updateSupplierOrder = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const order = await SupplierOrderModel.findByPk(req.params.id, { transaction });
        if (!order) {
            throw new ValidationError('Pedido no encontrado', 404);
        }
        if (order.estado === 'anulado') {
            throw new ValidationError('No se puede editar un pedido anulado.');
        }

        const body = req.body || {};
        const supplierId = body.supplier_id || order.supplier_id;
        const supplier = await SupplierModel.findByPk(supplierId, { transaction });
        if (!supplier) {
            throw new ValidationError('Proveedor no encontrado', 404);
        }
        if (!supplier.activo) {
            throw new ValidationError('No se pueden dejar pedidos a un proveedor inactivo.');
        }

        const details = await buildOrderDetails(body.details, transaction);

        await order.update({
            fecha: body.fecha || order.fecha,
            supplier_id: supplier.id,
            rubro: body.rubro !== undefined ? (String(body.rubro || '').trim() || null) : order.rubro,
            tipo: body.tipo ? String(body.tipo).trim().toUpperCase() : order.tipo,
            notas: body.notas !== undefined ? (String(body.notas || '').trim() || null) : order.notas
        }, { transaction });

        await SupplierOrderDetailModel.destroy({
            where: { supplier_order_id: order.id },
            transaction
        });

        await SupplierOrderDetailModel.bulkCreate(
            details.map(detail => ({ ...detail, supplier_order_id: order.id })),
            { transaction }
        );

        await logAudit({
            user_id: req.usuario.id,
            action: 'EDITAR_PEDIDO_PROVEEDOR',
            entity_type: 'supplier_order',
            entity_id: order.id,
            new_values: { items: details.length },
            details: `Se editó el pedido Nº ${String(order.numero).padStart(5, '0')} del proveedor ${supplier.nombre}.`
        }, req, transaction);

        await transaction.commit();

        const updated = await getSupplierOrderById(order.id);
        res.json(updated);
    } catch (error) {
        if (!transaction.finished) {
            await transaction.rollback();
        }
        console.error('Error al actualizar el pedido a proveedor:', error);
        res.status(error.statusCode || 500).json({ message: 'Error al actualizar el pedido: ' + error.message });
    }
};

export const voidSupplierOrder = async (req, res) => {
    try {
        const order = await SupplierOrderModel.findByPk(req.params.id);
        if (!order) {
            return res.status(404).json({ message: 'Pedido no encontrado' });
        }
        if (order.estado === 'anulado') {
            return res.status(400).json({ message: 'El pedido ya está anulado.' });
        }

        await order.update({ estado: 'anulado' });

        await logAudit({
            user_id: req.usuario.id,
            action: 'ANULAR_PEDIDO_PROVEEDOR',
            entity_type: 'supplier_order',
            entity_id: order.id,
            old_values: { estado: order.estado },
            new_values: { estado: 'anulado' },
            details: `Se anuló el pedido Nº ${String(order.numero).padStart(5, '0')}.`
        }, req);

        res.json({ success: true, message: 'Pedido anulado correctamente.', data: order });
    } catch (error) {
        console.error('Error al anular el pedido a proveedor:', error);
        res.status(error.statusCode || 500).json({ message: 'Error al anular el pedido: ' + error.message });
    }
};

// --- Dashboard Endpoints ---

export const getDashboardOverview = async (req, res) => {
    try {
        const permissions = req.usuario?.permisos || [];
        const now = new Date();

        const startOfDay = new Date(now);
        startOfDay.setHours(0, 0, 0, 0);
        const endOfDay = new Date(now);
        endOfDay.setHours(23, 59, 59, 999);

        const yesterday = new Date(now);
        yesterday.setDate(yesterday.getDate() - 1);
        const startOfYesterday = new Date(yesterday);
        startOfYesterday.setHours(0, 0, 0, 0);
        const endOfYesterday = new Date(yesterday);
        endOfYesterday.setHours(23, 59, 59, 999);

        const startOfWeek = new Date(now);
        startOfWeek.setDate(now.getDate() - now.getDay());
        startOfWeek.setHours(0, 0, 0, 0);
        const endOfWeek = new Date(startOfWeek);
        endOfWeek.setDate(endOfWeek.getDate() + 6);
        endOfWeek.setHours(23, 59, 59, 999);
        const startOfLastWeek = new Date(startOfWeek);
        startOfLastWeek.setDate(startOfLastWeek.getDate() - 7);
        const endOfLastWeek = new Date(startOfWeek);
        endOfLastWeek.setDate(endOfLastWeek.getDate() - 1);
        endOfLastWeek.setHours(23, 59, 59, 999);

        const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
        const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0);
        endOfMonth.setHours(23, 59, 59, 999);
        const startOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        const endOfLastMonth = new Date(now.getFullYear(), now.getMonth(), 0);
        endOfLastMonth.setHours(23, 59, 59, 999);

        const [salesRow] = await db.query(`
            SELECT
                COALESCE(SUM(CASE WHEN createdAt BETWEEN :startOfDay AND :endOfDay THEN total_neto ELSE 0 END), 0) AS today,
                COALESCE(SUM(CASE WHEN createdAt BETWEEN :startOfYesterday AND :endOfYesterday THEN total_neto ELSE 0 END), 0) AS yesterday,
                COALESCE(SUM(CASE WHEN createdAt BETWEEN :startOfWeek AND :endOfWeek THEN total_neto ELSE 0 END), 0) AS week,
                COALESCE(SUM(CASE WHEN createdAt BETWEEN :startOfLastWeek AND :endOfLastWeek THEN total_neto ELSE 0 END), 0) AS lastWeek,
                COALESCE(SUM(CASE WHEN createdAt BETWEEN :startOfMonth AND :endOfMonth THEN total_neto ELSE 0 END), 0) AS month,
                COALESCE(SUM(CASE WHEN createdAt BETWEEN :startOfLastMonth AND :endOfLastMonth THEN total_neto ELSE 0 END), 0) AS lastMonth
            FROM sales
        `, {
            replacements: {
                startOfDay, endOfDay, startOfYesterday, endOfYesterday,
                startOfWeek, endOfWeek, startOfLastWeek, endOfLastWeek,
                startOfMonth, endOfMonth, startOfLastMonth, endOfLastMonth
            },
            type: QueryTypes.SELECT
        });

        const calculateChange = (current, previous) => {
            if (Number(previous) > 0) return (((Number(current) - Number(previous)) / Number(previous)) * 100).toFixed(2);
            return Number(current) > 0 ? '100.00' : '0.00';
        };

        const overview = {
            summary: {},
            sales: null,
            lowStock: null
        };

        if (permissions.includes('ver_vista_compras') || permissions.includes('ver_widget_compras_hoy')) {
            overview.summary.purchasesToday = await PurchaseModel.sum('cost', {
                where: { createdAt: { [Op.between]: [startOfDay, endOfDay] } }
            }) || 0;
        }

        if (permissions.includes('listar_clientes') || permissions.includes('ver_widget_total_clientes')) {
            overview.summary.customersTotal = await CustomerModel.count({ where: { id: { [Op.ne]: 1 } } });
        }

        if (permissions.includes('listar_proveedores') || permissions.includes('ver_widget_total_proveedores')) {
            overview.summary.suppliersTotal = await SupplierModel.count();
        }

        if (permissions.includes('listar_ventas_historial')) {
            overview.sales = {
                today: { total: Number(salesRow?.today || 0), change: calculateChange(salesRow?.today, salesRow?.yesterday) },
                week: { total: Number(salesRow?.week || 0), change: calculateChange(salesRow?.week, salesRow?.lastWeek) },
                month: { total: Number(salesRow?.month || 0), change: calculateChange(salesRow?.month, salesRow?.lastMonth) }
            };
        }

        if (permissions.includes('ver_informe_stock_bajo') || permissions.includes('listar_productos')) {
            const products = await StockModel.findAll({
                where: {
                    visible: 1,
                    stock: { [Op.lte]: db.col('min_stock') }
                },
                attributes: [
                    'id', 'name', 'stock', 'min_stock', 'units_id',
                    [db.col('unit.abreviatura'), 'unitAbbreviation'],
                    [db.col('stockCategory.name'), 'categoryName'],
                    [db.col('supplier.nombre'), 'supplierName']
                ],
                include: [
                    { model: UnitModel, as: 'unit', attributes: [], required: true },
                    { model: StockCategoryModel, as: 'stockCategory', attributes: [], required: true },
                    { model: SupplierModel, as: 'supplier', attributes: [], required: false }
                ],
                order: [['stock', 'ASC']],
                limit: 20,
                raw: true
            });
            overview.lowStock = { products };
        }

        res.json(overview);
    } catch (error) {
        console.error('Error al obtener el resumen del Dashboard:', error);
        res.status(500).json({ message: 'Error al obtener el resumen del Dashboard', error: error.message });
    }
};

export const getDashboardNovedades = async (req, res) => {
    try {
        const permissions = req.usuario?.permisos || [];
        const now = new Date();
        const startOfDay = new Date(now);
        startOfDay.setHours(0, 0, 0, 0);
        const endOfDay = new Date(now);
        endOfDay.setHours(23, 59, 59, 999);
        const activeWhere = {
            is_active: true,
            start_date: { [Op.lte]: endOfDay },
            end_date: { [Op.gte]: startOfDay }
        };

        const result = {
            promotions: null,
            combos: null,
            presentations: null
        };

        if (permissions.includes('ver_vista_promociones')) {
            const [activeCount, latestPromotion, highlights] = await Promise.all([
                PromotionModel.count({ where: activeWhere }),
                PromotionModel.findOne({ order: [['createdAt', 'DESC']], attributes: ['name'] }),
                PromotionModel.findAll({
                    where: activeWhere,
                    order: [['createdAt', 'DESC']],
                    attributes: ['id', 'name'],
                    limit: 3
                })
            ]);
            result.promotions = { activeCount, latestPromotion, highlights };
        }

        if (permissions.includes('ver_vista_combos')) {
            const [activeCount, latestCombo, highlights] = await Promise.all([
                ComboModel.count({ where: activeWhere }),
                ComboModel.findOne({ order: [['createdAt', 'DESC']], attributes: ['name'] }),
                ComboModel.findAll({
                    where: activeWhere,
                    order: [['createdAt', 'DESC']],
                    attributes: ['id', 'name', 'price'],
                    limit: 3
                })
            ]);
            result.combos = { activeCount, latestCombo, highlights };
        }

        if (permissions.includes('listar_presentaciones') || permissions.includes('listar_productos')) {
            const [totalCount, latestPresentation] = await Promise.all([
                ProductPresentationsModel.count(),
                ProductPresentationsModel.findOne({
                    order: [['createdAt', 'DESC']],
                    include: [{ model: StockModel, as: 'stock', attributes: ['name'] }],
                    attributes: ['name']
                })
            ]);

            const recentStockIdsResult = await ProductPresentationsModel.findAll({
                attributes: ['stock_id', [db.fn('MAX', db.col('createdAt')), 'max_createdAt']],
                group: ['stock_id'],
                order: [[db.fn('MAX', db.col('createdAt')), 'DESC']],
                limit: 3,
                raw: true
            });
            const recentStockIds = recentStockIdsResult.map(item => item.stock_id);

            const presentationsByStock = recentStockIds.length
                ? await Promise.all(recentStockIds.map(stockId => ProductPresentationsModel.findAll({
                    where: { stock_id: stockId },
                    order: [['createdAt', 'DESC']],
                    limit: 2,
                    include: [{
                        model: StockModel,
                        as: 'stock',
                        attributes: ['name', 'description', 'category_id', 'tipo_venta'],
                        required: true,
                        include: [{ model: UnitModel, as: 'unit', attributes: ['name'] }]
                    }]
                })))
                : [];

            const highlights = presentationsByStock.flat().map(presentation => ({
                ...presentation.toJSON(),
                productName: presentation.stock.name,
                productDescription: presentation.stock.description,
                tipo_venta: presentation.stock.tipo_venta,
                unitName: presentation.stock.unit?.name || null
            }));

            result.presentations = {
                totalCount,
                latestPresentation: latestPresentation ? {
                    name: latestPresentation.name,
                    productName: latestPresentation.stock?.name || null
                } : null,
                highlights
            };
        }

        res.json(result);
    } catch (error) {
        console.error('Error al obtener novedades del Dashboard:', error);
        res.status(500).json({ message: 'Error al obtener novedades del Dashboard', error: error.message });
    }
};

// Ventas de hoy
export const getSalesToday = async (req, res) => {
    try {
        const today = new Date();
        const startOfDay = new Date(today.setHours(0, 0, 0, 0));
        const endOfDay = new Date(today.setHours(23, 59, 59, 999));

        const yesterday = new Date();
        yesterday.setDate(yesterday.getDate() - 1);
        const startOfYesterday = new Date(yesterday.setHours(0, 0, 0, 0));
        const endOfYesterday = new Date(yesterday.setHours(23, 59, 59, 999));

        const totalToday = await SaleModel.sum('total_neto', { where: { createdAt: { [Op.between]: [startOfDay, endOfDay] } } });
        const totalYesterday = await SaleModel.sum('total_neto', { where: { createdAt: { [Op.between]: [startOfYesterday, endOfYesterday] } } });

        const change = totalYesterday > 0 ? ((totalToday - totalYesterday) / totalYesterday) * 100 : (totalToday > 0 ? 100 : 0);

        res.json({ total: totalToday || 0, change: change.toFixed(2) });
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// Ventas de la semana
export const getSalesWeek = async (req, res) => {
    try {
        const today = new Date();
        const startOfWeek = new Date(today.setDate(today.getDate() - today.getDay()));
        startOfWeek.setHours(0, 0, 0, 0);
        const endOfWeek = new Date(startOfWeek);
        endOfWeek.setDate(endOfWeek.getDate() + 6);
        endOfWeek.setHours(23, 59, 59, 999);

        const startOfLastWeek = new Date(startOfWeek);
        startOfLastWeek.setDate(startOfLastWeek.getDate() - 7);
        const endOfLastWeek = new Date(startOfWeek);
        endOfLastWeek.setDate(endOfLastWeek.getDate() - 1);
        endOfLastWeek.setHours(23, 59, 59, 999);

        const totalWeek = await SaleModel.sum('total_neto', { where: { createdAt: { [Op.between]: [startOfWeek, endOfWeek] } } });
        const totalLastWeek = await SaleModel.sum('total_neto', { where: { createdAt: { [Op.between]: [startOfLastWeek, endOfLastWeek] } } });

        const change = totalLastWeek > 0 ? ((totalWeek - totalLastWeek) / totalLastWeek) * 100 : (totalWeek > 0 ? 100 : 0);

        res.json({ total: totalWeek || 0, change: change.toFixed(2) });
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// Ventas del mes
export const getSalesMonth = async (req, res) => {
    try {
        const today = new Date();
        const startOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);
        const endOfMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0);
        endOfMonth.setHours(23, 59, 59, 999);

        const startOfLastMonth = new Date(today.getFullYear(), today.getMonth() - 1, 1);
        const endOfLastMonth = new Date(today.getFullYear(), today.getMonth(), 0);
        endOfLastMonth.setHours(23, 59, 59, 999);

        const totalMonth = await SaleModel.sum('total_neto', { where: { createdAt: { [Op.between]: [startOfMonth, endOfMonth] } } });
        const totalLastMonth = await SaleModel.sum('total_neto', { where: { createdAt: { [Op.between]: [startOfLastMonth, endOfLastMonth] } } });

        const change = totalLastMonth > 0 ? ((totalMonth - totalLastMonth) / totalLastMonth) * 100 : (totalMonth > 0 ? 100 : 0);

        res.json({ total: totalMonth || 0, change: change.toFixed(2) });
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// Compras de hoy
export const getPurchasesToday = async (req, res) => {
    try {
        const today = new Date();
        const startOfDay = new Date(today.setHours(0, 0, 0, 0));
        const endOfDay = new Date(today.setHours(23, 59, 59, 999));

        const total = await PurchaseModel.sum('cost', { where: { createdAt: { [Op.between]: [startOfDay, endOfDay] } } });
        res.json({ total: total || 0 });
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// Total de clientes
export const getTotalCustomers = async (req, res) => {
    try {
        // Excluir el id 1 ("Consumidor Final"): es un placeholder del modal de ventas,
        // no un cliente real (no se muestra en el componente Clientes).
        const total = await CustomerModel.count({ where: { id: { [Op.ne]: 1 } } });
        res.json({ total });
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// Total de proveedores
export const getTotalSuppliers = async (req, res) => {
    try {
        const total = await SupplierModel.count();
        res.json({ total });
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// Top 5 productos más vendidos
export const getTopProducts = async (req, res) => {
    try {
        const topProducts = await SaleDetailModel.findAll({
            attributes: [
                'stock_id',
                [db.fn('SUM', db.col('quantity')), 'cantidadVendida'],
                [db.fn('SUM', db.literal('`sale_detail`.`quantity` * `sale_detail`.`price`')), 'totalVendido']
            ],
            group: ['stock_id', 'stock.id', 'stock.name', 'stock.stock'],
            order: [[db.fn('SUM', db.col('quantity')), 'DESC']],
            limit: 5,
            include: [{
                model: StockModel,
                as: 'stock',
                attributes: ['name', 'stock']
            }]
        });

        const result = topProducts.map(p => ({
            id: p.stock_id,
            nombre: p.stock.name,
            stock: parseInt(p.stock.stock, 10),
            cantidadVendida: parseInt(p.get('cantidadVendida'), 10),
            totalVendido: parseFloat(p.get('totalVendido')).toFixed(2),
            maxStock: 100 // This value should be dynamic, perhaps from the stock model
        }));

        res.json(result);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

export const getProfitMarginReport = async (req, res) => {
    try {
        const { startDate, endDate } = req.query;

        if (!startDate || !endDate) {
            return res.status(400).json({ message: 'Las fechas de inicio y fin son requeridas.' });
        }

        const endDateObj = (() => {
            const [year, month, day] = endDate.split('-').map(Number);
            const d = new Date(year, month - 1, day);
            d.setHours(23, 59, 59, 999);
            return d;
        })();

        const dateRangeWhere = {
            createdAt: {
                [Op.between]: [new Date(startDate), endDateObj]
            }
        };

        const comboCostSubQuery = `(
            SELECT SUM(ci.quantity * s_inner.cost)
            FROM combo_items ci
            JOIN stocks s_inner ON ci.stock_id = s_inner.id
            WHERE ci.combo_id = \`sale_detail\`.\`combo_id\`
        )`;

        const results = await SaleDetailModel.findAll({
            attributes: [
                [db.fn('COALESCE', db.col('stock.name'), db.col('combo.name'), db.col('sale_detail.product_name'), 'Producto Manual'), 'productName'],
                [db.fn('SUM', db.col('quantity')), 'totalQuantitySold'],
                [db.fn('SUM', db.literal('`sale_detail`.`quantity` * `sale_detail`.`price`')), 'totalRevenue'],
                [db.literal(`SUM(\`sale_detail\`.\`quantity\` * CASE WHEN \`sale_detail\`.\`stock_id\` IS NOT NULL THEN \`sale_detail\`.\`cost\` WHEN \`sale_detail\`.\`combo_id\` IS NOT NULL THEN ${comboCostSubQuery} ELSE CASE WHEN \`sale_detail\`.\`cost\` > 0 THEN \`sale_detail\`.\`cost\` ELSE \`sale_detail\`.\`price\` END END)`), 'totalCost'],
                [db.literal(`(SUM(\`sale_detail\`.\`quantity\` * \`sale_detail\`.\`price\`) - SUM(\`sale_detail\`.\`quantity\` * CASE WHEN \`sale_detail\`.\`stock_id\` IS NOT NULL THEN \`sale_detail\`.\`cost\` WHEN \`sale_detail\`.\`combo_id\` IS NOT NULL THEN ${comboCostSubQuery} ELSE CASE WHEN \`sale_detail\`.\`cost\` > 0 THEN \`sale_detail\`.\`cost\` ELSE \`sale_detail\`.\`price\` END END))`), 'totalProfit']
            ],
            include: [
                { model: StockModel, as: 'stock', attributes: [], required: false },
                { model: ComboModel, as: 'combo', attributes: [], required: false }
            ],
            where: dateRangeWhere,
            group: ['productName'],
            order: [[db.literal('totalProfit'), 'DESC']]
        });

        const overallTotals = await SaleDetailModel.findOne({
            attributes: [
                [db.literal('SUM(`sale_detail`.`quantity` * `sale_detail`.`price`)'), 'overallRevenue'],
                [db.literal(`SUM(\`sale_detail\`.\`quantity\` * CASE WHEN \`sale_detail\`.\`stock_id\` IS NOT NULL THEN \`sale_detail\`.\`cost\` WHEN \`sale_detail\`.\`combo_id\` IS NOT NULL THEN ${comboCostSubQuery} ELSE CASE WHEN \`sale_detail\`.\`cost\` > 0 THEN \`sale_detail\`.\`cost\` ELSE \`sale_detail\`.\`price\` END END)`), 'overallCost'],
                [db.literal(`(SUM(\`sale_detail\`.\`quantity\` * \`sale_detail\`.\`price\`) - SUM(\`sale_detail\`.\`quantity\` * CASE WHEN \`sale_detail\`.\`stock_id\` IS NOT NULL THEN \`sale_detail\`.\`cost\` WHEN \`sale_detail\`.\`combo_id\` IS NOT NULL THEN ${comboCostSubQuery} ELSE CASE WHEN \`sale_detail\`.\`cost\` > 0 THEN \`sale_detail\`.\`cost\` ELSE \`sale_detail\`.\`price\` END END))`), 'overallProfit']
            ],
            where: dateRangeWhere
        });


        res.json({
            success: true,
            report: results,
            summary: overallTotals
        });

    } catch (error) {
        console.error("Error al generar el reporte de margen de ganancia:", error);
        res.status(500).json({ message: 'Error al generar el reporte', error: error.message });
    }
};

// export const getProfitMarginReport = async (req, res) => {
//     try {
//         const { startDate, endDate } = req.query;

//         // Validar fechas
//         if (!startDate || !endDate) {
//             return res.status(400).json({ message: 'Las fechas de inicio y fin son requeridas.' });
//         }

//         const results = await SaleDetailModel.findAll({
//             attributes: [
//                 [db.col('stock.name'), 'productName'],
//                 [db.fn('SUM', db.col('quantity')), 'totalQuantitySold'],
//                 [db.fn('SUM', db.literal('`sale_detail`.quantity * `sale_detail`.price')), 'totalRevenue'],
//                 [db.fn('SUM', db.literal('`sale_detail`.quantity * `sale_detail`.cost')), 'totalCost'],
//                 [db.literal('SUM(`sale_detail`.quantity * `sale_detail`.price) - SUM(`sale_detail`.quantity * `sale_detail`.cost)'), 'totalProfit'],

//             ],
//             include: [{
//                 model: StockModel,
//                 as: 'stock',
//                 attributes: []
//             }],
//             where: {
//                 createdAt: {
//                     [Op.between]: [new Date(startDate), (() => {
//                         const [yearEnd, monthEnd, dayEnd] = endDate.split('-').map(Number);
//                         const endDateObj = new Date(yearEnd, monthEnd - 1, dayEnd);
//                         endDateObj.setHours(23, 59, 59, 999);
//                         return endDateObj;
//                     })()]
//                 }
//             },
//             group: ['stock.name'],
//             order: [[db.literal('totalProfit'), 'DESC']]
//         });

//         // Calcular totales generales
//         const overallTotals = await SaleDetailModel.findOne({
//             attributes: [
//                 [db.fn('SUM', db.literal('`sale_detail`.quantity * `sale_detail`.price')), 'overallRevenue'],
//                 [db.fn('SUM', db.literal('`sale_detail`.quantity * `sale_detail`.cost')), 'overallCost'],
//                 [db.literal('SUM(`sale_detail`.quantity * `sale_detail`.price) - SUM(`sale_detail`.quantity * `sale_detail`.cost)'), 'overallProfit']
//             ],
//             where: {
//                 createdAt: {
//                     [Op.between]: [new Date(startDate), (() => {
//                         const [yearEnd, monthEnd, dayEnd] = endDate.split('-').map(Number);
//                         const endDateObj = new Date(yearEnd, monthEnd - 1, dayEnd);
//                         endDateObj.setHours(23, 59, 59, 999);
//                         return endDateObj;
//                     })()]
//                 }
//             }
//         });

//         res.json({
//             success: true,
//             report: results,
//             summary: overallTotals
//         });

//     } catch (error) {
//         console.error("Error al generar el reporte de margen de ganancia:", error);
//         res.status(500).json({ message: 'Error al generar el reporte', error: error.message });
//     }
// };

// FUNCIONES IMPORTADAS DESDE CONTROLLERBACKUP

export const getCustomerPurchaseHistory = async (req, res) => {
    try {
        const { customer_id } = req.params;
        const { page = 1, limit = 10, start_date, end_date } = req.query;

        const offset = (page - 1) * limit;

        const customer = await CustomerModel.findByPk(customer_id);
        if (!customer) {
            return res.status(404).json({
                success: false,
                message: 'Cliente no encontrado'
            });
        }

        let whereConditions = { customer_id };

        if (start_date && end_date) {
            const [yearStart, monthStart, dayStart] = start_date.split('-').map(Number);
            const startDateObj = new Date(yearStart, monthStart - 1, dayStart);
            startDateObj.setHours(0, 0, 0, 0);

            const [yearEnd, monthEnd, dayEnd] = end_date.split('-').map(Number);
            const endDateObj = new Date(yearEnd, monthEnd - 1, dayEnd);
            endDateObj.setHours(23, 59, 59, 999);

            whereConditions.createdAt = {
                [Op.between]: [startDateObj, endDateObj]
            };
        }

        const totalItems = await SaleModel.count({ where: whereConditions });

        const pageSaleIds = (await SaleModel.findAll({
            where: whereConditions,
            attributes: ['id'],
            order: [['createdAt', 'DESC'], ['id', 'DESC']],
            offset: parseInt(offset),
            limit: parseInt(limit),
            raw: true
        })).map(sale => sale.id);

        const rows = pageSaleIds.length > 0 ? await SaleModel.findAll({
            where: { id: { [Op.in]: pageSaleIds } },
            include: [
                {
                    model: SaleDetailModel,
                    include: [{ model: StockModel, attributes: ['name', 'price'] }]
                },
                {
                    model: SalePaymentModel,
                    as: 'sale_payments',
                    include: [{
                        model: PaymentModel,
                        as: 'payment',
                        attributes: ['method']
                    }]
                },
                {
                    model: UsuarioModel,
                    attributes: ['username']
                }
            ],
            order: [['createdAt', 'DESC'], ['id', 'DESC']]
        }) : [];

        // Asegurarse de que los objetos sean planos para facilitar el acceso en el frontend
        const plainRows = rows.map(row => row.toJSON());

        // Consultar Notas de Crédito de estas ventas para conocer su estado de devolución
        const saleIds = plainRows.map(r => r.id);
        const creditNotes = saleIds.length > 0 ? await CreditNoteModel.findAll({
            where: { sale_id: { [Op.in]: saleIds }, estado: { [Op.ne]: 'anulada' } },
            include: [{ model: CreditNoteDetailModel, as: 'details' }]
        }) : [];

        const creditNotesBySale = new Map();
        for (const cn of creditNotes) {
            const list = creditNotesBySale.get(Number(cn.sale_id)) || [];
            list.push(cn.toJSON ? cn.toJSON() : cn);
            creditNotesBySale.set(Number(cn.sale_id), list);
        }

        const enrichedPurchases = plainRows.map(purchase => {
            const cns = creditNotesBySale.get(Number(purchase.id)) || [];
            const hasCreditNotes = cns.length > 0;

            let totalPurchasedQty = 0;
            let totalReturnedQty = 0;

            const returnedByDetail = new Map();
            for (const cn of cns) {
                for (const d of cn.details || []) {
                    if (d.sale_detail_id) {
                        const cur = returnedByDetail.get(Number(d.sale_detail_id)) || 0;
                        returnedByDetail.set(Number(d.sale_detail_id), cur + Number(d.quantity));
                    }
                }
            }

            for (const d of purchase.sale_details || []) {
                const qty = Number(d.quantity);
                totalPurchasedQty += qty;
                const ret = returnedByDetail.get(Number(d.id)) || 0;
                totalReturnedQty += ret;
            }

            const isFullyReturned = totalPurchasedQty > 0 && (totalReturnedQty >= totalPurchasedQty - 0.001);
            const isPartiallyReturned = hasCreditNotes && !isFullyReturned;

            return {
                ...purchase,
                credit_notes: cns,
                has_credit_notes: hasCreditNotes,
                is_fully_returned: isFullyReturned,
                is_partially_returned: isPartiallyReturned,
                total_returned_qty: totalReturnedQty
            };
        });

        res.json({
            success: true,
            data: {
                customer,
                purchases: enrichedPurchases, // Se renombra a 'purchases' para mayor claridad en el frontend.
                pagination: {
                    currentPage: parseInt(page),
                    totalPages: Math.ceil(totalItems / limit),
                    totalItems: totalItems,
                    itemsPerPage: parseInt(limit)
                }
            }
        });
    } catch (error) {
        console.error('Error al obtener historial de compras del cliente:', error);
        res.status(500).json({
            success: false,
            message: 'Error interno del servidor al obtener historial de compras.',
            error: error.message,
            sql: error.sql
        });
    }
};

export const updateCustomer = async (req, res) => {
    const transaction = await db.transaction();

    try {
        const { id } = req.params;
        const {
            name,
            email,
            phone,
            address,
            dni,
            discount_percentage,
            credit_limit,
            debt
        } = req.body;

        const customer = await CustomerModel.findByPk(id, { transaction });
        if (!customer) {
            await transaction.rollback();
            return res.status(404).json({
                success: false,
                message: 'Cliente no encontrado'
            });
        }
        const oldDebt = customer.debt;

        // Verificar duplicados (excluyendo el cliente actual)
        if (email || phone || dni) {
            const existingCustomer = await CustomerModel.findOne({
                where: {
                    id: { [Op.ne]: id },
                    [Op.or]: [
                        email ? { email } : null,
                        phone ? { phone } : null,
                        dni ? { dni } : null
                    ].filter(Boolean)
                },
                transaction
            });

            if (existingCustomer) {
                await transaction.rollback();
                let duplicateField = '';
                if (existingCustomer.email === email) duplicateField = 'email';
                else if (existingCustomer.phone === phone) duplicateField = 'teléfono';
                else if (existingCustomer.dni === dni) duplicateField = 'DNI';

                return res.status(400).json({
                    success: false,
                    message: `Ya existe otro cliente con este ${duplicateField}`
                });
            }
        }

        // Actualizar campos
        const updateData = {};
        if (name !== undefined) updateData.name = name.trim();
        if (email !== undefined) updateData.email = email?.trim() || null;
        if (phone !== undefined) updateData.phone = phone?.trim() || null;
        if (address !== undefined) updateData.address = address?.trim() || null;
        if (dni !== undefined) updateData.dni = dni?.trim() || null;
        if (discount_percentage !== undefined) updateData.discount_percentage = parseFloat(discount_percentage) || 0;
        if (credit_limit !== undefined) updateData.credit_limit = parseFloat(credit_limit) || 0;
        if (debt !== undefined) updateData.debt = parseFloat(debt) || 0;

        await customer.update(updateData, { transaction });

        // Log debt change if it happened
        if (debt !== undefined && parseFloat(debt) !== parseFloat(oldDebt)) {
            await logAudit({
                user_id: req.usuario.id,
                action: 'MANUAL_DEBT_UPDATE',
                entity_type: 'customer',
                entity_id: customer.id,
                old_values: { debt: oldDebt },
                new_values: { debt: parseFloat(debt) },
                details: `Se modificó manualmente la deuda del cliente ${customer.name} (ID: ${customer.id}).`
            }, req, transaction);
        }

        await transaction.commit();

        res.json({
            success: true,
            message: 'Cliente actualizado exitosamente',
            data: customer
        });
    } catch (error) {
        await transaction.rollback();
        console.error('Error al actualizar cliente:', error);

        if (error.name === 'SequelizeValidationError') {
            return res.status(400).json({
                success: false,
                message: 'Datos de entrada inválidos',
                errors: error.errors.map(err => ({
                    field: err.path,
                    message: err.message
                }))
            });
        }

        res.status(500).json({
            success: false,
            message: 'Error interno del servidor',
            error: error.message
        });
    }
};

export const getTopSellingProducts = async (req, res) => {
    try {
        const days = Math.min(Math.max(parseInt(req.query.days, 10) || 90, 1), 365);
        const since = new Date();
        since.setDate(since.getDate() - days);

        const topProducts = await SaleDetailModel.findAll({
            attributes: [
                'stock_id',
                [db.fn('SUM', db.col('sale_detail.quantity')), 'cantidadVendida'],
                [db.fn('SUM', db.literal('`sale_detail`.`quantity` * `sale_detail`.`price`')), 'totalVendido']
            ],
            include: [{
                model: StockModel,
                as: 'stock',
                attributes: ['name', 'stock', 'min_stock'],
                where: {
                    name: {
                        [Op.ne]: 'Producto Manual'
                    }
                }
            }, {
                model: SaleModel,
                as: 'sale',
                attributes: [],
                required: true,
                where: {
                    createdAt: { [Op.gte]: since }
                }
            }],
            group: ['stock_id', 'stock.id'],
            order: [
                [db.fn('SUM', db.col('quantity')), 'DESC']
            ],
            limit: 5,
            raw: true,
        });

        const formattedProducts = topProducts.map(p => ({
            id: p.stock_id,
            nombre: p['stock.name'],
            stock: parseInt(p['stock.stock'], 10),
            maxStock: (parseInt(p['stock.stock'], 10) + parseInt(p.cantidadVendida, 10)) > 100 ? (parseInt(p['stock.stock'], 10) + parseInt(p.cantidadVendida, 10)) : 100,
            cantidadVendida: parseInt(p.cantidadVendida, 10),
            totalVendido: parseFloat(p.totalVendido).toFixed(2)
        }));

        res.json(formattedProducts);
    } catch (error) {
        console.error("Error in getTopSellingProducts:", error);
        res.status(500).json({ message: error.message });
    }
};

// Crear un nuevo movimiento de caja
export const createCashMovement = async (req, res) => {
    try {
        const { cash_session_id, amount, type, description } = req.body;
        const user_id = req.usuario.id; // Asume que el user_id está disponible en req.usuario

        // Verificar que la sesión de caja exista y esté abierta
        const session = await CashSessionsModel.findByPk(cash_session_id);
        if (!session || session.status !== 'abierta') {
            return res.status(400).json({ message: 'La sesión de caja no existe o no está abierta.' });
        }

        const newMovement = await CashSessionMovementModel.create({
            cash_session_id,
            user_id,
            amount: parseFloat(amount),
            type,
            description
        });

        await logAudit({
            user_id,
            action: 'CASH_MOVEMENT_CREATED',
            entity_type: 'cash_movement',
            entity_id: newMovement.id,
            new_values: { cash_session_id, amount, type, description },
            details: `Movimiento de caja registrado: ${type} de ${amount} en sesión ${cash_session_id}.`
        }, req);

        res.status(201).json({ message: 'Movimiento de caja registrado correctamente', id: newMovement.id, movement: newMovement });
    } catch (error) {
        console.error("Error al crear movimiento de caja:", error);
        res.status(500).json({ message: error.message });
    }
};

export const updateThemePreference = async (req, res) => {
    try {
        // 1. Obtener el tema del cuerpo de la solicitud y el ID de usuario de la sesión.
        const { theme } = req.body;
        const userId = req.session.usuario.id;

        // 2. Validar que el tema sea 'light' o 'dark'.
        if (!['light', 'dark'].includes(theme)) {
            return res.status(400).json({ message: 'Valor de tema no válido. Debe ser "light" o "dark".' });
        }

        // 3. Actualizar la base de datos usando el modelo de Sequelize.
        await UsuarioModel.update({ theme_preference: theme }, {
            where: { id: userId }
        });

        // 4. Responder con éxito.
        res.status(200).json({ message: 'Preferencia de tema actualizada correctamente.' });

    } catch (error) {
        // 5. Manejar errores.
        console.error('Error al actualizar la preferencia de tema:', error);
        res.status(500).json({ message: 'Error interno del servidor al actualizar el tema.' });
    }
};
// --- Métodos para la Gestión de Temas ---

export const getThemeSettings = async (req, res) => {
    try {
        const themeSettings = await ThemeSettingModel.findOne({
            where: { key: 'activeTheme' }
        });

        if (themeSettings) {
            res.json(themeSettings.value);
        } else {
            // If no theme is set, return an empty object
            res.json({});
        }
    } catch (error) {
        console.error("Error al obtener la configuración del tema:", error);
        res.status(500).json({ message: 'Error al obtener la configuración del tema', error: error.message });
    }
};

export const updateThemeSettings = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const { mode, palette } = req.body;

        if (!palette || !mode || !['light', 'dark'].includes(mode)) {
            await transaction.rollback();
            return res.status(400).json({ message: 'El modo (light/dark) y el objeto de paleta son requeridos.' });
        }

        const themeSettings = await ThemeSettingModel.findOne({
            where: { key: 'activeTheme' },
            transaction
        });

        let currentFullPalette;
        if (themeSettings && typeof themeSettings.value === 'object' && !Array.isArray(themeSettings.value)) {
            currentFullPalette = themeSettings.value;
        } else {
            currentFullPalette = { light: {}, dark: {} };
        }

        // Update the palette for the specific mode
        currentFullPalette[mode] = palette;

        await ThemeSettingModel.upsert({
            key: 'activeTheme',
            value: currentFullPalette
        }, { transaction });

        await logAudit({
            user_id: req.usuario.id,
            action: 'ACTUALIZAR_TEMA',
            entity_type: 'theme',
            entity_id: null,
            new_values: { mode, palette }, // Log the mode and the changed palette
            details: `Se actualizó la paleta de colores del modo ${mode}.`
        }, req, transaction);

        await transaction.commit();
        res.json({ message: 'Tema actualizado correctamente.' });
    } catch (error) {
        await transaction.rollback();
        console.error("Error al actualizar la configuración del tema:", error);
        res.status(500).json({ message: 'Error al actualizar la configuración del tema', error: error.message, stack: error.stack });
    }
};

// --- Métodos para Tickets Pendientes ---

// Obtener todos los tickets pendientes
export const getPendingTickets = async (req, res) => {
    try {
        const tickets = await PendingTicketModel.findAll({
            include: [
                {
                    model: UsuarioModel,
                    attributes: ['id', 'nombre', 'username']
                },
                {
                    model: CashSessionsModel,
                    attributes: ['id', 'status']
                }
            ],
            order: [['createdAt', 'DESC']]
        });
        res.json(tickets);
    } catch (error) {
        console.error("Error al obtener tickets pendientes:", error);
        res.status(500).json({ message: 'Error al obtener tickets pendientes', error: error.message });
    }
};

// Crear un nuevo ticket pendiente
export const createPendingTicket = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const { name, ticket_data, cash_session_id } = req.body;
        const user_id = req.usuario.id;

        if (!name || !ticket_data || !user_id || !cash_session_id) {
            await transaction.rollback();
            return res.status(400).json({ message: 'Faltan datos requeridos para crear el ticket pendiente.' });
        }

        const newTicket = await PendingTicketModel.create({
            name,
            ticket_data,
            user_id,
            cash_session_id
        }, { transaction });

        await logAudit({
            user_id,
            action: 'CREAR_TICKET_PENDIENTE',
            entity_type: 'pending_ticket',
            entity_id: newTicket.id,
            new_values: { name, ticket_data },
            details: `Se creó el ticket pendiente "${name}".`
        }, req, transaction);


        await transaction.commit();
        res.status(201).json({ message: 'Ticket pendiente guardado correctamente', ticket: newTicket });

    } catch (error) {
        await transaction.rollback();
        console.error("Error al crear ticket pendiente:", error);
        res.status(500).json({ message: 'Error al crear el ticket pendiente', error: error.message });
    }
};

export const updatePendingTicket = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const { id } = req.params;
        const { name, ticket_data } = req.body;
        const user_id = req.usuario.id;

        const ticket = await PendingTicketModel.findByPk(id, { transaction });

        if (!ticket) {
            await transaction.rollback();
            return res.status(404).json({ message: 'Ticket pendiente no encontrado.' });
        }

        const oldValues = {
            name: ticket.name,
            ticket_data: ticket.ticket_data
        };

        await ticket.update({ name, ticket_data }, { transaction });

        await logAudit({
            user_id,
            action: 'ACTUALIZAR_TICKET_PENDIENTE',
            entity_type: 'pending_ticket',
            entity_id: ticket.id,
            old_values: oldValues,
            new_values: { name, ticket_data },
            details: `Se actualizó el ticket pendiente "${name}".`
        }, req, transaction);

        await transaction.commit();
        res.status(200).json({ message: 'Ticket pendiente actualizado correctamente', ticket });

    } catch (error) {
        await transaction.rollback();
        console.error("Error al actualizar ticket pendiente:", error);
        res.status(500).json({ message: 'Error al actualizar el ticket pendiente', error: error.message });
    }
};

// Obtener un ticket pendiente por ID
export const getPendingTicketById = async (req, res) => {
    try {
        const { id } = req.params;
        const ticket = await PendingTicketModel.findByPk(id, {
            include: [
                {
                    model: UsuarioModel,
                    attributes: ['id', 'nombre', 'username']
                }
            ]
        });

        if (!ticket) {
            return res.status(404).json({ message: 'Ticket pendiente no encontrado.' });
        }

        res.json(ticket);
    } catch (error) {
        console.error("Error al obtener ticket pendiente por ID:", error);
        res.status(500).json({ message: 'Error al obtener el ticket pendiente', error: error.message });
    }
};

export const getCombosSummary = async (req, res) => {
    try {
        const currentDate = new Date();
        const startOfDay = new Date(currentDate);
        startOfDay.setHours(0, 0, 0, 0);
        
        const endOfDay = new Date(currentDate);
        endOfDay.setHours(23, 59, 59, 999);

        const activeCount = await ComboModel.count({
            where: {
                is_active: true,
                start_date: { [Op.lte]: endOfDay },
                end_date: { [Op.gte]: startOfDay }
            }
        });
        const latestCombo = await ComboModel.findOne({
            order: [['createdAt', 'DESC']],
            attributes: ['name']
        });
        res.json({ activeCount, latestCombo });
    } catch (error) {
        res.status(500).json({ message: 'Error al obtener el resumen de combos', error: error.message });
    }
};


export const checkBarcodeExists = async (req, res) => {
    try {
        const { barcode } = req.query;
        if (!barcode) {
            return res.status(400).json({ message: 'El código de barras es requerido.' });
        }

        const existingProduct = await StockModel.findOne({
            where: { barcode }
        });

        if (existingProduct) {
            return res.json({ exists: true, product: existingProduct });
        } else {
            return res.json({ exists: false });
        }
    } catch (error) {
        console.error('Error al verificar el código de barras:', error);
        res.status(500).json({ message: 'Error al verificar el código de barras', error: error.message });
    }
};

// Eliminar un ticket pendiente
export const deletePendingTicket = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const { id } = req.params;
        const user_id = req.usuario.id;

        const ticket = await PendingTicketModel.findByPk(id, { transaction });

        if (!ticket) {
            await transaction.rollback();
            return res.status(404).json({ message: 'Ticket pendiente no encontrado.' });
        }

        await ticket.destroy({ transaction });

        await logAudit({
            user_id,
            action: 'ELIMINAR_TICKET_PENDIENTE',
            entity_type: 'pending_ticket',
            entity_id: id,
            new_values: { name: ticket.name },
            details: `Se eliminó el ticket pendiente "${ticket.name}".`
        }, req, transaction);

        await transaction.commit();
        res.json({ message: 'Ticket pendiente eliminado correctamente.' });

    } catch (error) {
        await transaction.rollback();
        console.error("Error al eliminar ticket pendiente:", error);
        res.status(500).json({ message: 'Error al eliminar el ticket pendiente', error: error.message });
    }
};

// --- Métodos para Promociones ---

// Obtener todas las promociones
export const getPromotions = async (req, res) => {
    try {
        const { is_active, limit } = req.query;
        let whereClause = {};
        const currentDate = new Date();

        // Filtro por estado activo y vigente
        if (is_active === 'true') {
            const startOfDay = new Date(currentDate);
            startOfDay.setHours(0, 0, 0, 0);
            
            const endOfDay = new Date(currentDate);
            endOfDay.setHours(23, 59, 59, 999);

            whereClause.is_active = true;
            whereClause.start_date = { [Op.lte]: endOfDay };
            whereClause.end_date = { [Op.gte]: startOfDay };
        }

        const promotions = await PromotionModel.findAll({
            where: whereClause,
            order: [['createdAt', 'DESC']], // Ordenar por más recientes
            limit: limit ? parseInt(limit) : undefined, // Aplicar límite si se proporciona
            include: [
                {
                    model: StockModel,
                    as: 'stocks',
                    attributes: ['id', 'name'],
                    through: { attributes: [] }
                },
                {
                    model: ProductPresentationsModel,
                    as: 'presentations',
                    attributes: ['id', 'name'],
                    through: { attributes: [] }
                }
            ]
        });

        res.json(promotions);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// Obtener una promoción por ID
export const getPromotionById = async (req, res) => {
    try {
        const promotion = await PromotionModel.findByPk(req.params.id, {
            include: [
                {
                    model: StockModel,
                    as: 'stocks',
                    attributes: ['id', 'name'],
                    through: { attributes: [] }
                },
                {
                    model: ProductPresentationsModel,
                    as: 'presentations',
                    attributes: ['id', 'name'],
                    through: { attributes: [] }
                }
            ]
        });
        if (promotion) {
            res.json(promotion);
        } else {
            res.status(404).json({ message: 'Promoción no encontrada' });
        }
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// Crear una nueva promoción
export const createPromotion = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const { products, presentations, ...promotionData } = req.body;
        const newPromotion = await PromotionModel.create(promotionData, { transaction });

        if (products && products.length > 0) {
            await newPromotion.addStocks(products, { transaction });
        }

        if (presentations && presentations.length > 0) {
            await newPromotion.addPresentations(presentations, { transaction });
        }

        await transaction.commit();
        res.status(201).json(newPromotion);
    } catch (error) {
        await transaction.rollback();
        res.status(500).json({ message: error.message });
    }
};

// Actualizar una promoción
export const updatePromotion = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const { products, presentations, ...promotionData } = req.body;
        const promotion = await PromotionModel.findByPk(req.params.id);

        if (!promotion) {
            await transaction.rollback();
            return res.status(404).json({ message: 'Promoción no encontrada' });
        }

        await promotion.update(promotionData, { transaction });

        if (products) {
            await promotion.setStocks(products, { transaction });
        }

        if (presentations) {
            await promotion.setPresentations(presentations, { transaction });
        }

        await transaction.commit();
        res.json(promotion);
    } catch (error) {
        await transaction.rollback();
        res.status(500).json({ message: error.message });
    }
};

// Eliminar una promoción
export const deletePromotion = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const promotionId = req.params.id;

        // 1. Check if the promotion has been used in any sales details
        const salesCount = await SaleDetailModel.count({
            where: { promotion_id: promotionId },
            transaction
        });

        if (salesCount > 0) {
            await transaction.rollback();
            return res.status(400).json({ message: 'No se puede eliminar la promoción porque ha sido utilizada en ventas históricas.' });
        }

        // 2. Get promotion data for audit log before deleting
        const promotionToDelete = await PromotionModel.findByPk(promotionId, { transaction });
        if (!promotionToDelete) {
            await transaction.rollback();
            return res.status(404).json({ message: 'Promoción no encontrada' });
        }

        // 3. Delete associated product_promotions entries
        await ProductPromotionsModel.destroy({
            where: { promotion_id: promotionId },
            transaction
        });

        // 4. Delete the promotion itself
        const deleted = await PromotionModel.destroy({
            where: { id: promotionId },
            transaction
        });

        if (deleted) {
            // 5. Log audit
            await logAudit({
                user_id: req.usuario.id,
                action: 'ELIMINAR_PROMOCION',
                entity_type: 'promotion',
                entity_id: promotionId,
                old_values: promotionToDelete.toJSON(),
                details: `Se eliminó la promoción: ${promotionToDelete.name} (ID: ${promotionId}).`
            }, req, transaction);

            await transaction.commit();
            res.status(204).send();
        } else {
            await transaction.rollback();
            res.status(404).json({ message: 'Promoción no encontrada' });
        }
    } catch (error) {
        await transaction.rollback();
        console.error("Error al eliminar promoción:", error);
        res.status(500).json({ message: error.message });
    }
};

export const getPresentations = async (req, res) => {
    try {
        const { search, category_id, limit, mode } = req.query; // Add mode

        // --- NEW DASHBOARD LOGIC ---
        if (mode === 'dashboard') {
            // 1. Get the 3 stock_ids with the most recent presentations
            const recentStockIdsResult = await ProductPresentationsModel.findAll({
                attributes: ['stock_id', [db.fn('MAX', db.col('createdAt')), 'max_createdAt']],
                group: ['stock_id'],
                order: [[db.fn('MAX', db.col('createdAt')), 'DESC']],
                limit: 3,
                raw: true
            });
            const recentStockIds = recentStockIdsResult.map(item => item.stock_id);

            if (recentStockIds.length === 0) {
                return res.json({ presentations: [] });
            }

            // 2. Fetch top 2 presentations for each of those stock_ids
            const presentationsPromises = recentStockIds.map(stockId =>
                ProductPresentationsModel.findAll({
                    where: { stock_id: stockId },
                    order: [['createdAt', 'DESC']],
                    limit: 2,
                    include: [
                        {
                            model: StockModel,
                            as: 'stock',
                            attributes: ['name', 'description', 'category_id', 'tipo_venta'],
                            required: true,
                            include: [{ model: UnitModel, as: 'unit', attributes: ['name'] }]
                        }
                    ]
                })
            );

            const presentationsByStock = await Promise.all(presentationsPromises);
            const allPresentations = presentationsByStock.flat(); // Flatten the array of arrays

            // 3. Format and send
            const formattedPresentations = allPresentations.map(p => ({
                ...p.toJSON(),
                productName: p.stock.name,
                productDescription: p.stock.description,
                tipo_venta: p.stock.tipo_venta,
                unitName: p.stock.unit.name
            }));

            return res.json({ presentations: formattedPresentations });
        }

        // --- EXISTING LOGIC ---
        let whereClause = {};

        if (search) {
            whereClause[Op.or] = [
                { name: { [Op.like]: `%${search}%` } },
                { '$stock.name$': { [Op.like]: `%${search}%` } },
                { '$stock.description$': { [Op.like]: `%${search}%` } }
            ];
        }
        if (category_id) {
            whereClause['$stock.category_id$'] = category_id;
        }

        const presentations = await ProductPresentationsModel.findAll({
            where: whereClause,
            order: [['createdAt', 'DESC']], // Ordenar por más recientes
            limit: limit ? parseInt(limit) : undefined, // Aplicar límite si se proporciona
            include: [
                {
                    model: StockModel,
                    as: 'stock',
                    attributes: ['name', 'description', 'category_id', 'tipo_venta'],
                    required: true,
                    include: [{ model: UnitModel, as: 'unit', attributes: ['name'] }]
                }
            ]
        });

        // Mapear para incluir el nombre y descripción del producto principal
        const formattedPresentations = presentations.map(p => ({
            ...p.toJSON(),
            productName: p.stock.name,
            productDescription: p.stock.description,
            tipo_venta: p.stock.tipo_venta,
            unitName: p.stock.unit.name
        }));

        res.json({ presentations: formattedPresentations });
    } catch (error) {
        console.error("Error en getPresentations:", error);
        res.status(500).json({ message: error.message });
    }
};

// --- Métodos para Combos ---

// Obtener todos los combos
export const getCombos = async (req, res) => {
    try {
        const { search, is_active, limit } = req.query; // Obtener parámetros de búsqueda, estado y límite
        const currentDate = new Date();

        let whereClause = {};

        // Filtrar por nombre si se proporciona búsqueda
        if (search) {
            whereClause.name = { [Op.like]: `%${search}%` };
        }

        // Filtrar por estado si se proporciona is_active
        if (is_active === 'true') {
            const startOfDay = new Date(currentDate);
            startOfDay.setHours(0, 0, 0, 0);
            
            const endOfDay = new Date(currentDate);
            endOfDay.setHours(23, 59, 59, 999);

            whereClause.is_active = true;
            whereClause.start_date = { [Op.lte]: endOfDay };
            whereClause.end_date = { [Op.gte]: startOfDay };
        } else if (is_active === 'false') {
            const startOfDay = new Date(currentDate);
            startOfDay.setHours(0, 0, 0, 0);
            
            const endOfDay = new Date(currentDate);
            endOfDay.setHours(23, 59, 59, 999);

            whereClause[Op.or] = [
                { is_active: false },
                { start_date: { [Op.gt]: endOfDay } },
                { end_date: { [Op.lt]: startOfDay } }
            ];
        }

        const combos = await ComboModel.findAll({
            where: whereClause, // Aplicar la cláusula where
            order: [['createdAt', 'DESC']], // Ordenar por más recientes
            limit: limit ? parseInt(limit) : undefined, // Aplicar límite si se proporciona
            include: [
                {
                    model: ComboItem,
                    as: 'combo_items',
                    include: [
                        {
                            model: StockModel,
                            as: 'stock',
                            attributes: ['id', 'name', 'price']
                        }
                    ]
                }
            ]
        });

        res.json(combos); // Devolver los combos filtrados
    } catch (error) {
        console.error("Error en getCombos:", error);
        res.status(500).json({ message: 'Error al obtener los combos', error: error.message });
    }
};

// Obtener un combo por ID
export const getComboById = async (req, res) => {
    try {
        const combo = await ComboModel.findByPk(req.params.id, {
            include: [
                {
                    model: ComboItem,
                    as: 'combo_items',
                    include: [
                        {
                            model: StockModel,
                            as: 'stock',
                            attributes: ['id', 'name', 'price']
                        }
                    ]
                }
            ]
        });
        if (combo) {
            res.json(combo);
        } else {
            res.status(404).json({ message: 'Combo no encontrado' });
        }
    } catch (error) {
        console.error("Error en getComboById:", error);
        res.status(500).json({ message: 'Error al obtener el combo', error: error.message });
    }
};

// Obtener un combo por código de barras
export const getComboByBarcode = async (req, res) => {
    try {
        const { barcode } = req.params;
        const combo = await ComboModel.findOne({
            where: { barcode: barcode, is_active: true },
            include: [
                {
                    model: ComboItem,
                    as: 'combo_items',
                    include: [
                        {
                            model: StockModel,
                            as: 'stock',
                            attributes: ['id', 'name', 'price']
                        }
                    ]
                }
            ]
        });
        if (combo) {
            res.json(combo);
        } else {
            res.json(null);
        }
    } catch (error) {
        console.error("Error en getComboByBarcode:", error);
        res.status(500).json({ message: 'Error al buscar combo por código de barras', error: error.message });
    }
};


// Crear un nuevo combo
export const createCombo = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const { name, barcode, price, is_active, start_date, end_date, combo_items } = req.body;

        const newCombo = await ComboModel.create({
            name,
            barcode,
            price,
            is_active,
            start_date,
            end_date
        }, { transaction });

        if (combo_items && combo_items.length > 0) {
            const itemsToCreate = combo_items.map(item => ({
                combo_id: newCombo.id,
                stock_id: item.stock_id,
                quantity: item.quantity,
                component_presentation_id: item.component_presentation_id
            }));
            await ComboItem.bulkCreate(itemsToCreate, { transaction });
        }

        await transaction.commit();
        res.status(201).json(newCombo);
    } catch (error) {
        await transaction.rollback();
        console.error("Error en createCombo:", error);
        res.status(500).json({ message: 'Error al crear el combo', error: error.message });
    }
};

// Actualizar un combo
export const updateCombo = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const { id } = req.params;
        const { name, barcode, price, is_active, start_date, end_date, combo_items } = req.body;

        await ComboModel.update({
            name,
            barcode,
            price,
            is_active,
            start_date,
            end_date
        }, { where: { id }, transaction });

        await ComboItem.destroy({ where: { combo_id: id }, transaction });

        if (combo_items && combo_items.length > 0) {
            const itemsToCreate = combo_items.map(item => ({
                combo_id: id,
                stock_id: item.stock_id,
                quantity: item.quantity,
                component_presentation_id: item.component_presentation_id
            }));
            await ComboItem.bulkCreate(itemsToCreate, { transaction });
        }

        await transaction.commit();
        res.json({ message: 'Combo actualizado correctamente' });
    } catch (error) {
        await transaction.rollback();
        console.error("Error en updateCombo:", error);
        res.status(500).json({ message: 'Error al actualizar el combo', error: error.message });
    }
};

// Eliminar un combo
export const deleteCombo = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const { id } = req.params;

        const combo = await ComboModel.findByPk(id, { transaction });
        if (!combo) {
            await transaction.rollback();
            return res.status(404).json({ message: 'Combo no encontrado.' });
        }

        // Si el combo ya se vendió, la FK de sale_details lo protege: no se puede
        // eliminar físicamente. Se informa y se sugiere desactivarlo en su lugar.
        const salesCount = await SaleDetailModel.count({ where: { combo_id: id }, transaction });
        if (salesCount > 0) {
            await transaction.rollback();
            return res.status(409).json({ message: `No se puede eliminar el combo "${combo.name}" porque tiene ${salesCount} venta(s) asociada(s). Desactívalo (is_active) en lugar de eliminarlo.` });
        }

        await ComboItem.destroy({ where: { combo_id: id }, transaction });

        await ComboModel.destroy({ where: { id }, transaction });

        await transaction.commit();
        res.json({ message: 'Combo eliminado correctamente' });
    } catch (error) {
        await transaction.rollback();
        console.error("Error en deleteCombo:", error);
        res.status(500).json({ message: 'Error al eliminar el combo', error: error.message });
    }
};

// Asignar una promoción a un producto o presentación
export const assignPromotion = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const { promotion_id, stock_id, presentation_id } = req.body;

        if (!promotion_id || (!stock_id && !presentation_id)) {
            await transaction.rollback();
            return res.status(400).json({ message: 'Se requiere promotion_id y al menos stock_id o presentation_id.' });
        }

        const data = { promotion_id };
        if (stock_id) data.stock_id = stock_id;
        if (presentation_id) data.presentation_id = presentation_id;

        const assignment = await ProductPromotionsModel.create(data, { transaction });

        await transaction.commit();
        res.status(201).json(assignment);
    } catch (error) {
        await transaction.rollback();
        res.status(500).json({ message: error.message });
    }
};

const calculateEAN13CheckDigit = (barcode) => {
    if (barcode.length !== 12) {
        throw new Error("Input must be 12 digits for EAN-13 check digit calculation.");
    }
    let sum = 0;
    for (let i = 0; i < 12; i++) {
        sum += parseInt(barcode[i]) * (i % 2 === 0 ? 1 : 3);
    }
    const checksum = (10 - (sum % 10)) % 10;
    return checksum.toString();
};

export const generateInternalBarcode = async (req, res) => {
    const { type } = req.params;
    const transaction = await db.transaction();

    try {
        const prefixes = {
            presentation: '201',
            combo: '202'
        };

        const prefix = prefixes[type];
        if (!prefix) {
            await transaction.rollback();
            return res.status(400).json({ message: 'Tipo de código de barras no válido.' });
        }

        let lastSequentialNumber = 0; // Start from 0 to ensure first generated is 1

        // Find the maximum barcode ONLY within internally generated barcode tables
        let maxBarcodeFromInternallyGenerated = null;

        const maxPres = await ProductPresentationsModel.max('barcode', {
            where: { barcode: { [Op.like]: `${prefix}%` } },
            transaction
        });
        if (maxPres) {
            maxBarcodeFromInternallyGenerated = maxPres;
        }

        const maxCombo = await ComboModel.max('barcode', {
            where: { barcode: { [Op.like]: `${prefix}%` } },
            transaction
        });
        if (maxCombo && (!maxBarcodeFromInternallyGenerated || maxCombo > maxBarcodeFromInternallyGenerated)) {
            maxBarcodeFromInternallyGenerated = maxCombo;
        }

        if (maxBarcodeFromInternallyGenerated) {
            const lastSequentialPart = maxBarcodeFromInternallyGenerated.substring(prefix.length, maxBarcodeFromInternallyGenerated.length - 1); // Exclude check digit
            lastSequentialNumber = parseInt(lastSequentialPart, 10);
        }

        let newBarcode;
        let isUnique = false;
        let attempts = 0;
        const MAX_ATTEMPTS = 100; // Prevent infinite loops

        while (!isUnique && attempts < MAX_ATTEMPTS) {
            attempts++;
            const currentSequential = lastSequentialNumber + attempts; // Increment from last found or 0
            const sequentialPart = currentSequential.toString().padStart(9, '0');
            const barcodeWithoutCheckDigit = prefix + sequentialPart;
            const checkDigit = calculateEAN13CheckDigit(barcodeWithoutCheckDigit);
            newBarcode = barcodeWithoutCheckDigit + checkDigit;

            // Check uniqueness across ALL barcode tables (internal and external)
            const existingInPresentations = await ProductPresentationsModel.findOne({
                where: { barcode: newBarcode },
                transaction
            });
            const existingInCombos = await ComboModel.findOne({
                where: { barcode: newBarcode },
                transaction
            });
            const existingInStocks = await StockModel.findOne({
                where: { barcode: newBarcode },
                transaction
            });

            if (!existingInPresentations && !existingInCombos && !existingInStocks) {
                isUnique = true;
            } else {
                // If not unique, the loop will continue and increment attempts, trying a new sequential number
            }
        }

        if (!isUnique) {
            await transaction.rollback();
            return res.status(500).json({ message: 'No se pudo generar un código de barras único después de varios intentos.' });
        }

        await transaction.commit();
        res.json({ barcode: newBarcode });

    } catch (error) {
        await transaction.rollback();
        console.error("Error al generar código de barras interno:", error);
        res.status(500).json({ message: 'Error al generar el código de barras.', error: error.message });
    }
};

export const getPromotionsSummary = async (req, res) => {
    try {
        const currentDate = new Date();
        const startOfDay = new Date(currentDate);
        startOfDay.setHours(0, 0, 0, 0);
        
        const endOfDay = new Date(currentDate);
        endOfDay.setHours(23, 59, 59, 999);

        const activeCount = await PromotionModel.count({
            where: {
                is_active: true,
                start_date: { [Op.lte]: endOfDay },
                end_date: { [Op.gte]: startOfDay }
            }
        });
        const latestPromotion = await PromotionModel.findOne({
            order: [['createdAt', 'DESC']],
            attributes: ['name']
        });
        res.json({ activeCount, latestPromotion });
    } catch (error) {
        res.status(500).json({ message: 'Error al obtener el resumen de promociones', error: error.message });
    }
};

export const getDailyCutReport = async (req, res) => {
    try {
        const { date, userId } = req.query;

        if (!date) {
            return res.status(400).json({ message: 'La fecha es requerida para el reporte de corte de caja.' });
        }

        const [year, month, day] = date.split('-').map(Number);
        const startDate = new Date(year, month - 1, day, 0, 0, 0, 0);
        const endDate = new Date(year, month - 1, day, 23, 59, 59, 999);

        let cashSessionWhereClause = {
            opened_at: {
                [Op.between]: [startDate, endDate]
            }
        };

        if (userId) {
            cashSessionWhereClause.user_id = userId;
        }

        const cashSessions = await CashSessionsModel.findAll({
            where: cashSessionWhereClause,
            include: [
                {
                    model: UsuarioModel,
                    attributes: ['id', 'username'],
                    include: [{ model: RoleModel, as: 'rol', attributes: ['nombre'] }]
                }
            ]
        });

        if (cashSessions.length === 0) {
            return res.status(200).json({ message: 'No se encontraron sesiones de caja para la fecha y usuario especificados.', report: {} });
        }

        let totalOpeningAmount = 0, totalCashSales = 0, totalCardSales = 0, totalOtherSales = 0;
        let totalIncome = 0, totalExpense = 0, totalCustomerPayments = 0, totalSalesAmount = 0;
        let totalProfit = 0, totalCost = 0, totalRevenue = 0;
        const salesByCategory = {}, salesByPaymentMethod = {};
        const detailedSessions = [];

        for (const session of cashSessions) {
            totalOpeningAmount += parseFloat(session.opening_amount || 0);

            const movements = await CashSessionMovementModel.findAll({ where: { cash_session_id: session.id } });
            const sessionIncome = movements.filter(m => m.type === 'ingreso').reduce((sum, m) => sum + parseFloat(m.amount), 0);
            const sessionExpense = movements.filter(m => m.type === 'egreso').reduce((sum, m) => sum + parseFloat(m.amount), 0);
            totalIncome += sessionIncome;
            totalExpense += sessionExpense;

            const sales = await SaleModel.findAll({
                where: { cash_session_id: session.id },
                include: [
                    { model: SalePaymentModel, as: 'sale_payments', include: [{ model: PaymentModel, as: 'payment' }] },
                    {
                        model: SaleDetailModel,
                        include: [
                            { model: StockModel, include: [{ model: StockCategoryModel, as: 'stockCategory' }] },
                            { model: ComboModel, include: [{ model: ComboItem, as: 'combo_items', include: [{ model: StockModel, as: 'stock' }] }] }
                        ]
                    }
                ]
            });

            const currentSessionSales = sales.reduce((acc, sale) => acc + parseFloat(sale.total_neto || 0), 0);

            for (const sale of sales) {
                totalSalesAmount += parseFloat(sale.total_neto || 0);
                totalRevenue += parseFloat(sale.total_amount || 0);

                for (const payment of sale.sale_payments) {
                    const methodName = payment.payment?.method || 'Desconocido';
                    salesByPaymentMethod[methodName] = (salesByPaymentMethod[methodName] || 0) + parseFloat(payment.amount);
                    if (methodName.toLowerCase().includes('efectivo')) {
                        totalCashSales += parseFloat(payment.amount);
                    } else if (methodName.toLowerCase().includes('tarjeta')) {
                        totalCardSales += parseFloat(payment.amount);
                    } else {
                        totalOtherSales += parseFloat(payment.amount);
                    }
                }

                for (const detail of sale.sale_details) {
                    const categoryName = detail.stock?.stockCategory?.name || 'Sin Categoría';
                    salesByCategory[categoryName] = (salesByCategory[categoryName] || 0) + (parseFloat(detail.quantity) * parseFloat(detail.price));
                    if (detail.stock_id) {
                        totalCost += parseFloat(detail.quantity) * parseFloat(detail.cost || 0);
                    } else if (detail.combo_id && detail.combo?.combo_items) {
                        let comboCost = 0;
                        for (const comboItem of detail.combo.combo_items) {
                            comboCost += parseFloat(comboItem.quantity) * parseFloat(comboItem.stock?.cost || 0);
                        }
                        totalCost += parseFloat(detail.quantity) * comboCost;
                    } else if (!detail.combo_id) {
                        const manualUnitCost = parseFloat(detail.cost || 0) > 0
                            ? parseFloat(detail.cost)
                            : parseFloat(detail.price || 0);
                        totalCost += parseFloat(detail.quantity) * manualUnitCost;
                    }
                }
            }
            
            const customerPayments = await CustomerPaymentsModel.findAll({ where: { cash_session_id: session.id } });
            totalCustomerPayments += customerPayments.reduce((sum, p) => sum + parseFloat(p.amount), 0);

            detailedSessions.push({
                ...session.toJSON(),
                totalSalesAtClose: session.status === 'cerrada' ? parseFloat(session.total_sales_at_close || 0) : currentSessionSales
            });
        }

        totalProfit = totalRevenue - totalCost;

        const report = {
            date: date,
            cashier: userId ? cashSessions[0].usuario.username : 'Todos',
            cashierId: userId || null,
            totals: { openingAmount: totalOpeningAmount, totalIncome, totalExpense, totalCashSales, totalCardSales, totalOtherSales, totalSalesAmount, totalCustomerPayments, totalRevenue, totalCost, totalProfit },
            salesByPaymentMethod: salesByPaymentMethod,
            salesByCategory: salesByCategory,
            sessions: detailedSessions.map(s => ({
                id: s.id,
                username: s.usuario?.username || 'Usuario Desconocido',
                rol: s.usuario?.rol?.nombre || 'Rol Desconocido',
                openingAmount: parseFloat(s.opening_amount || 0),
                openedAt: s.opened_at,
                closedAt: s.closed_at,
                status: s.status,
                cashierDeclaredAmount: parseFloat(s.cashier_declared_amount || 0),
                adminVerifiedAmount: parseFloat(s.admin_verified_amount || 0),
                finalDiscrepancy: parseFloat(s.final_discrepancy || 0),
                preliminaryDiscrepancy: parseFloat(s.preliminary_discrepancy || 0),
                totalSalesAtClose: s.totalSalesAtClose
            }))
        };

        res.json({ success: true, report });

    } catch (error) {
        console.error("Error al generar el reporte de corte de caja:", error);
        res.status(500).json({ message: 'Error al generar el reporte de corte de caja', error: error.message });
    }
};

export const getPresentationsSummary = async (req, res) => {
    try {
        const totalCount = await ProductPresentationsModel.count();
        const latestPresentation = await ProductPresentationsModel.findOne({
            order: [['createdAt', 'DESC']],
            include: [{
                model: StockModel,
                as: 'stock',
                attributes: ['name']
            }],
            attributes: ['name']
        });

        const formattedLatest = latestPresentation ? {
            name: latestPresentation.name,
            productName: latestPresentation.stock.name
        } : null;

        res.json({ totalCount, latestPresentation: formattedLatest });
    } catch (error) {
        res.status(500).json({ message: 'Error al obtener el resumen de presentaciones', error: error.message });
    }
};

export const getUserModules = async (req, res) => {
    try {
        const { user_id } = req.params;
        const user = await UsuarioModel.findByPk(user_id);

        if (!user) {
            return res.status(404).json({ message: 'Usuario no encontrado.' });
        }

        // 1. Obtener permisos del rol usando una consulta directa
        const rolePermissionsQuery = `
            SELECT p.nombre
            FROM roles_permisos rp
            JOIN permisos p ON rp.permiso_id = p.id
            WHERE rp.rol_id = ?
        `;
        const rolePermissionsResult = await db.query(rolePermissionsQuery, {
            replacements: [user.rol_id],
            type: db.QueryTypes.SELECT
        });
        const rolePermissions = rolePermissionsResult.map(p => p.nombre);

        // 2. Obtener overrides explícitos del usuario
        const userOverrides = await UserPermissionModel.findAll({
            where: { user_id: user_id },
            include: [{ model: PermissionModel, as: 'permiso', attributes: ['nombre'] }]
        });
        const overridesMap = new Map(userOverrides.map(ov => [ov.permiso.nombre, ov.type]));

        // 3. Determinar el estado de cada módulo
        const moduleStatus = {};
        for (const moduleName in modulePermissions) {
            const viewPermission = `ver_tarjeta_${moduleName.toLowerCase()}`;
            const override = overridesMap.get(viewPermission);

            if (override) {
                // El override tiene precedencia
                moduleStatus[moduleName] = override === 'grant';
            } else {
                // Si no hay override, se verifica el permiso del rol
                moduleStatus[moduleName] = rolePermissions.includes(viewPermission);
            }
        }

        res.json(moduleStatus);

    } catch (error) {
        console.error(`[getUserModules] Error al obtener módulos del usuario:`, error);
        res.status(500).json({ message: 'Error al obtener los módulos del usuario.' });
    }
};

export const updateUserModules = async (req, res) => {
    const transaction = await db.transaction();
    try {
        const { user_id } = req.params;
        const { module, active } = req.body;

        if (!module || !modulePermissions[module]) {
            await transaction.rollback();
            return res.status(400).json({ message: 'Módulo no válido.' });
        }

        const permissionsToUpdate = [...(modulePermissions[module].acciones || []), ...(modulePermissions[module].vista ? [modulePermissions[module].vista] : [])];

        const permissionRecords = await PermissionModel.findAll({
            where: { nombre: { [Op.in]: permissionsToUpdate } },
            attributes: ['id'],
            transaction
        });
        const permissionIds = permissionRecords.map(p => p.id);


        if (permissionIds.length === 0) {
            await transaction.commit();
            return res.status(200).json({ message: `Módulo '${module}' no tiene permisos configurados para actualizar.` });
        }

        if (active) {
            // Si se activa el módulo, conceder explícitamente todos los permisos del módulo
            const overridePromises = permissionIds.map(pid => {
                return UserPermissionModel.upsert({
                    user_id: user_id,
                    permission_id: pid,
                    type: 'grant'
                }, { transaction });
            });
            await Promise.all(overridePromises);

        } else {
            // Si se desactiva el módulo, revocar explícitamente todos los permisos del módulo
            const overridePromises = permissionIds.map(pid => {
                return UserPermissionModel.upsert({
                    user_id: user_id,
                    permission_id: pid,
                    type: 'revoke'
                }, { transaction });
            });
            await Promise.all(overridePromises);
        }

        await transaction.commit();
        res.status(200).json({ message: `Módulo '${module}' ${active ? 'concedido' : 'revocado'} para el usuario.` });

    } catch (error) {
        await transaction.rollback();
        console.error(`[updateUserModules] Error al actualizar módulos para el usuario:`, error);
        res.status(500).json({ message: 'Error al actualizar los módulos del usuario.' });
    }
};

/**
 * @description Obtiene la configuración del negocio. Crea una por defecto si no existe.
 */
export const getBusinessConfig = async (req, res) => {
    try {
        let config = await BusinessConfigModel.findOne();
        if (!config) {
            config = await BusinessConfigModel.create({
                name: 'Mi Negocio',
                cuit: '',
                iibb: '',
                taxCondition: '',
                address: '',
                phone: '',
                email: '',
                website: '',
                logo: '',
                footerText: '¡Gracias por su preferencia!'
            });
        }
        res.json(config);
    } catch (error) {
        console.error("Error al obtener la configuración del negocio:", error);
        res.status(500).json({ message: 'Error interno al obtener la configuración.' });
    }
};

/**
 * @description Actualiza la configuración del negocio.
 */
export const updateBusinessConfig = async (req, res) => {
    try {
        const { id, ...data } = req.body;
        
        // Buscamos si existe, si no, usamos el ID 1 por defecto
        const configId = id || 1;
        
        const [updated] = await BusinessConfigModel.update(data, {
            where: { id: configId }
        });

        const updatedConfig = await BusinessConfigModel.findByPk(configId);

        if (updatedConfig) {
            await logAudit({
                user_id: req.usuario?.id || req.user?.id,
                action: 'ACTUALIZACION',
                entity_type: 'business_config',
                entity_id: updatedConfig.id,
                details: `Actualización de datos del negocio: ${updatedConfig.name}`,
                ip_address: req.ip
            });

            return res.json(updatedConfig);
        }
        res.status(404).json({ message: 'Configuración no encontrada.' });
    } catch (error) {
        console.error("Error al actualizar la configuración del negocio:", error);
        res.status(500).json({ message: 'Error interno al actualizar la configuración.' });
    }
};
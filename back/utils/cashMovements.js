const roundMoney = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

export const isCashPaymentMethod = (method) => (
    typeof method === 'string' && method.toLowerCase().includes('efectivo')
);

export const getMovementPaymentMethodName = (movement) => {
    const plainMovement = typeof movement?.toJSON === 'function' ? movement.toJSON() : movement;

    if (plainMovement?.payment?.method) {
        return plainMovement.payment.method;
    }

    if (plainMovement?.payment_method_id == null) {
        return 'Efectivo';
    }

    return 'Método no disponible';
};

export const buildMovementsByMethod = (movements = []) => {
    const totals = {};

    for (const movement of movements) {
        const plainMovement = typeof movement?.toJSON === 'function' ? movement.toJSON() : movement;
        const method = getMovementPaymentMethodName(plainMovement);
        const amount = parseFloat(plainMovement?.amount || 0);

        if (!Number.isFinite(amount)) continue;

        if (!totals[method]) {
            totals[method] = { income: 0, expense: 0 };
        }

        if (plainMovement.type === 'ingreso') {
            totals[method].income += amount;
        } else if (plainMovement.type === 'egreso') {
            totals[method].expense += amount;
        }
    }

    return Object.entries(totals).reduce((acc, [method, values]) => {
        acc[method] = {
            income: roundMoney(values.income),
            expense: roundMoney(values.expense)
        };
        return acc;
    }, {});
};

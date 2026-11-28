export const formatCurrency = (amount) => new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS'
}).format(Number(amount) || 0);

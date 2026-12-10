import moment from 'moment';
import 'moment/locale/es';

const escapeHtml = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const formatCurrency = (amount) => new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS'
}).format(Number(amount) || 0);

const getMovementMethod = (movement) => (
    movement.payment?.method
    || (movement.payment_method_id == null ? 'Efectivo' : 'Método no disponible')
);

const printHtml = (html) => {
    const iframe = document.createElement('iframe');
    iframe.style.position = 'absolute';
    iframe.style.width = '0px';
    iframe.style.height = '0px';
    iframe.style.border = 'none';
    iframe.style.visibility = 'hidden';
    document.body.appendChild(iframe);

    const cleanup = () => {
        if (iframe.parentNode) {
            iframe.parentNode.removeChild(iframe);
        }
    };

    iframe.onload = () => {
        try {
            iframe.contentWindow.focus();
            iframe.contentWindow.print();
        } finally {
            setTimeout(cleanup, 500);
        }
    };

    const printDocument = iframe.contentDocument || iframe.contentWindow.document;
    printDocument.open();
    printDocument.write(html);
    printDocument.close();
};

export const printCashMovementsReport = ({
    movements = [],
    totals = {},
    filterSummary = [],
    businessConfig = {}
}, { isThermal = false } = {}) => {
    moment.locale('es');

    const generatedAt = moment().format('DD/MM/YYYY HH:mm');
    const filterText = filterSummary.map(item => escapeHtml(item)).join(' &nbsp;|&nbsp; ');

    if (isThermal) {
        const movementRows = movements.map((movement) => {
            const isIncome = movement.type === 'ingreso';

            return `
                <div class="movement">
                    <div class="movement-top">
                        <span>${isIncome ? 'INGRESO' : 'EGRESO'} - ${escapeHtml(getMovementMethod(movement))}</span>
                        <span>${formatCurrency(movement.amount)}</span>
                    </div>
                    <div class="movement-meta">
                        <span>${moment(movement.createdAt).format('DD/MM/YYYY HH:mm')}</span>
                        <span>#${escapeHtml(movement.cash_session_id)}</span>
                    </div>
                    <div class="movement-meta">
                        <span>${escapeHtml(movement.usuario?.username || 'N/D')}</span>
                    </div>
                    ${movement.description ? `<div class="movement-description">${escapeHtml(movement.description)}</div>` : ''}
                </div>
            `;
        }).join('');

        const thermalHtml = `
            <!DOCTYPE html>
            <html lang="es">
            <head>
                <meta charset="UTF-8">
                <title>Reporte de Movimientos de Caja</title>
                <style>
                    @page { margin: 0; size: auto; }

                    * { box-sizing: border-box; }

                    body {
                        width: 72mm;
                        margin: 0;
                        padding: 0;
                        font-family: 'Courier New', Courier, monospace;
                        font-size: 10px;
                        line-height: 1.25;
                        color: #000;
                        background: #fff;
                    }

                    .center { text-align: center; }

                    .company-logo {
                        max-width: 24mm;
                        max-height: 22mm;
                        margin-bottom: 2mm;
                    }

                    .company-name {
                        font-size: 14px;
                        font-weight: bold;
                    }

                    .company-info {
                        font-size: 9px;
                    }

                    h1 {
                        margin: 3mm 0 1mm;
                        font-size: 13px;
                        text-align: center;
                        text-transform: uppercase;
                    }

                    .generated-at {
                        font-size: 8px;
                        text-align: center;
                        margin-bottom: 2mm;
                    }

                    .filters {
                        padding: 1.5mm 0;
                        margin-bottom: 2mm;
                        border-top: 1px dashed #000;
                        border-bottom: 1px dashed #000;
                        font-size: 8.5px;
                        word-break: break-word;
                    }

                    .total-line {
                        display: flex;
                        justify-content: space-between;
                        gap: 4px;
                        font-size: 10px;
                        font-weight: bold;
                    }

                    .totals {
                        padding: 1.5mm 0;
                        margin-bottom: 2mm;
                        border-bottom: 1px dashed #000;
                    }

                    .movement {
                        border-bottom: 1px dashed #999;
                        padding: 1.5mm 0;
                        page-break-inside: avoid;
                    }

                    .movement-top {
                        display: flex;
                        justify-content: space-between;
                        gap: 4px;
                        font-size: 10px;
                        font-weight: bold;
                    }

                    .movement-top span:last-child {
                        white-space: nowrap;
                    }

                    .movement-meta {
                        display: flex;
                        justify-content: space-between;
                        gap: 4px;
                        font-size: 8.5px;
                    }

                    .movement-description {
                        font-size: 9px;
                        word-break: break-word;
                    }

                    .empty-state {
                        padding: 4mm 0;
                        text-align: center;
                        font-size: 9px;
                    }

                    .footer {
                        padding-top: 2mm;
                        margin-top: 2mm;
                        border-top: 1px dashed #000;
                        text-align: center;
                        font-size: 8.5px;
                    }
                </style>
            </head>
            <body>
                <div class="center">
                    ${businessConfig?.logo ? `<img src="${escapeHtml(businessConfig.logo)}" class="company-logo" alt="Logo">` : ''}
                    <div class="company-name">${escapeHtml(businessConfig?.name || 'Sistema POS')}</div>
                    <div class="company-info">${businessConfig?.address ? `${escapeHtml(businessConfig.address)}<br>` : ''}</div>
                    <div class="company-info">${businessConfig?.phone ? `Tel: ${escapeHtml(businessConfig.phone)}` : ''}</div>
                </div>

                <h1>Movimientos de Caja</h1>
                <div class="generated-at">${generatedAt}</div>

                <div class="filters">${filterText}</div>

                <div class="totals">
                    <div class="total-line"><span>Ingresos:</span><span>${formatCurrency(totals.totalIncome)}</span></div>
                    <div class="total-line"><span>Egresos:</span><span>${formatCurrency(totals.totalExpense)}</span></div>
                    <div class="total-line"><span>Neto:</span><span>${formatCurrency(totals.net)}</span></div>
                </div>

                ${movements.length > 0 ? movementRows : '<div class="empty-state">No se encontraron movimientos.</div>'}

                <div class="footer">
                    ${movements.length} movimiento${movements.length === 1 ? '' : 's'} listado${movements.length === 1 ? '' : 's'}
                </div>
            </body>
            </html>
        `;

        printHtml(thermalHtml);
        return;
    }

    const rowsHtml = movements.map((movement) => {
        const isIncome = movement.type === 'ingreso';

        return `
            <tr>
                <td>${moment(movement.createdAt).format('DD/MM/YYYY HH:mm')}</td>
                <td class="${isIncome ? 'positive' : 'negative'}">${isIncome ? 'Ingreso' : 'Egreso'}</td>
                <td>${escapeHtml(getMovementMethod(movement))}</td>
                <td>${escapeHtml(movement.description || '-')}</td>
                <td>${escapeHtml(movement.usuario?.username || 'N/D')}</td>
                <td>#${escapeHtml(movement.cash_session_id)}</td>
                <td class="amount ${isIncome ? 'positive' : 'negative'}">${formatCurrency(movement.amount)}</td>
            </tr>
        `;
    }).join('');

    const a4Html = `
        <!DOCTYPE html>
        <html lang="es">
        <head>
            <meta charset="UTF-8">
            <title>Reporte de Movimientos de Caja</title>
            <style>
                @page {
                    size: A4 portrait;
                    margin: 12mm;
                }

                * {
                    box-sizing: border-box;
                }

                body {
                    margin: 0;
                    padding: 0;
                    font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
                    color: #333;
                    background: #fff;
                    font-size: 12px;
                    line-height: 1.45;
                }

                .container {
                    max-width: 1000px;
                    margin: 0 auto;
                }

                .header {
                    text-align: center;
                    padding-bottom: 16px;
                    margin-bottom: 18px;
                    border-bottom: 2px solid #0056b3;
                }

                .company-logo {
                    max-height: 70px;
                    max-width: 180px;
                    margin-bottom: 8px;
                }

                .company-name {
                    font-size: 22px;
                    font-weight: bold;
                    color: #222;
                }

                .company-info {
                    margin-top: 4px;
                    color: #666;
                    font-size: 11px;
                }

                h1 {
                    margin: 14px 0 4px;
                    color: #004085;
                    font-size: 22px;
                }

                .generated-at {
                    color: #777;
                    font-size: 10px;
                }

                .filters {
                    margin-bottom: 16px;
                    padding: 10px 12px;
                    background: #f7f9fc;
                    border: 1px solid #e1e7ef;
                    border-radius: 5px;
                    color: #555;
                    font-size: 11px;
                }

                .totals {
                    display: table;
                    width: 100%;
                    border-spacing: 10px 0;
                    margin: 0 -10px 16px;
                }

                .total-card {
                    display: table-cell;
                    width: 33.33%;
                    padding: 12px;
                    border: 1px solid #e1e7ef;
                    border-radius: 6px;
                    background: #fbfcfe;
                    text-align: center;
                }

                .total-label {
                    display: block;
                    color: #666;
                    font-size: 10px;
                    text-transform: uppercase;
                    letter-spacing: 0.04em;
                    margin-bottom: 4px;
                }

                .total-value {
                    display: block;
                    font-size: 17px;
                    font-weight: bold;
                    white-space: nowrap;
                }

                table {
                    width: 100%;
                    border-collapse: collapse;
                    font-size: 10.5px;
                }

                thead {
                    display: table-header-group;
                }

                th {
                    background: #eef3fa;
                    color: #334;
                    text-align: left;
                    padding: 8px 7px;
                    border: 1px solid #d9e1ec;
                    font-weight: 600;
                }

                td {
                    padding: 7px;
                    border: 1px solid #e5e9f0;
                    vertical-align: top;
                }

                tbody tr:nth-child(even) {
                    background: #fafbfd;
                }

                .amount {
                    text-align: right;
                    white-space: nowrap;
                    font-weight: 600;
                }

                .positive {
                    color: #1b7f3b;
                }

                .negative {
                    color: #c0392b;
                }

                .empty-state {
                    padding: 24px;
                    text-align: center;
                    color: #777;
                    border: 1px dashed #ccd4df;
                    border-radius: 6px;
                }

                .footer {
                    margin-top: 18px;
                    padding-top: 10px;
                    border-top: 1px solid #e1e7ef;
                    text-align: center;
                    color: #777;
                    font-size: 10px;
                }

                @media print {
                    .container {
                        max-width: none;
                    }

                    .total-card,
                    th {
                        -webkit-print-color-adjust: exact;
                        print-color-adjust: exact;
                    }
                }
            </style>
        </head>
        <body>
            <div class="container">
                <div class="header">
                    ${businessConfig?.logo ? `<img src="${escapeHtml(businessConfig.logo)}" class="company-logo" alt="Logo">` : ''}
                    <div class="company-name">${escapeHtml(businessConfig?.name || 'Sistema POS')}</div>
                    <div class="company-info">
                        ${businessConfig?.address ? `${escapeHtml(businessConfig.address)}<br>` : ''}
                        ${businessConfig?.phone ? `Tel: ${escapeHtml(businessConfig.phone)}` : ''}
                        ${businessConfig?.email ? `${businessConfig?.phone ? ' | ' : ''}Email: ${escapeHtml(businessConfig.email)}` : ''}
                    </div>
                    <h1>Reporte de Movimientos de Caja</h1>
                    <div class="generated-at">Generado el ${generatedAt}</div>
                </div>

                <div class="filters">
                    ${filterText}
                </div>

                <div class="totals">
                    <div class="total-card">
                        <span class="total-label">Total Ingresos</span>
                        <span class="total-value positive">${formatCurrency(totals.totalIncome)}</span>
                    </div>
                    <div class="total-card">
                        <span class="total-label">Total Egresos</span>
                        <span class="total-value negative">${formatCurrency(totals.totalExpense)}</span>
                    </div>
                    <div class="total-card">
                        <span class="total-label">Neto</span>
                        <span class="total-value">${formatCurrency(totals.net)}</span>
                    </div>
                </div>

                ${movements.length > 0 ? `
                    <table>
                        <thead>
                            <tr>
                                <th>Fecha</th>
                                <th>Tipo</th>
                                <th>Método</th>
                                <th>Descripción</th>
                                <th>Cajero</th>
                                <th>Sesión</th>
                                <th class="amount">Monto</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${rowsHtml}
                        </tbody>
                    </table>
                ` : '<div class="empty-state">No se encontraron movimientos para los filtros seleccionados.</div>'}

                <div class="footer">
                    ${movements.length} movimiento${movements.length === 1 ? '' : 's'} listado${movements.length === 1 ? '' : 's'}
                </div>
            </div>
        </body>
        </html>
    `;

    printHtml(a4Html);
};

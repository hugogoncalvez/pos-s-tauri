import moment from 'moment';
import 'moment/locale/es';

import Swal from 'sweetalert2';
import { attachPrintLifecycle } from './printLifecycle';
import { buildReportHeader, reportHeaderStyles } from './printReportHeader';

export const printDailyCutReport = (report, { formatCurrency, businessConfig }) => {
    if (!report) {
        console.error("No hay datos de reporte para imprimir.");
        return;
    }

    moment.locale('es');

    const { date, cashier, totals, salesByPaymentMethod, salesByCategory, sessions } = report;

    const formattedDate = moment(date).format('DD [de] MMMM [de] YYYY');

    const reportHeader = buildReportHeader({
        businessConfig,
        title: 'Corte de Caja',
        meta: [
            { label: 'Fecha del Corte', value: formattedDate },
            { label: 'Cajero', value: cashier || 'N/A' },
            { label: 'Generado', value: moment().format('DD/MM/YYYY HH:mm') }
        ]
    });

    let salesByPaymentMethodHtml = '';
    for (const method in salesByPaymentMethod) {
        salesByPaymentMethodHtml += `
            <div class="info-row">
                <span class="label">${method}:</span>
                <span class="value">${formatCurrency(salesByPaymentMethod[method])}</span>
            </div>
        `;
    }

    let salesByCategoryHtml = '';
    for (const category in salesByCategory) {
        salesByCategoryHtml += `
            <div class="info-row">
                <span class="label">${category}:</span>
                <span class="value">${formatCurrency(salesByCategory[category])}</span>
            </div>
        `;
    }

    let sessionsDetailHtml = '';
    if (sessions && sessions.length > 1) {
        sessionsDetailHtml = `
            <div class="section">
                <h2>Detalle de Sesiones Individuales</h2>
                ${sessions.map(session => `
                    <div class="session-card">
                        <div class="info-grid">
                            <div class="info-row"><span class="label">Cajero:</span><span class="value">${session.username} (${session.rol})</span></div>
                            <div class="info-row"><span class="label">Apertura:</span><span class="value">${moment(session.openedAt).format('DD/MM/YYYY HH:mm')}</span></div>
                            <div class="info-row"><span class="label">Monto Inicial:</span><span class="value">${formatCurrency(session.openingAmount)}</span></div>
                            <div class="info-row"><span class="label">Ventas al Cierre:</span><span class="value">${formatCurrency(session.totalSalesAtClose)}</span></div>
                            <div class="info-row"><span class="label">Estado:</span><span class="value">${session.status}</span></div>
                            ${session.status === 'cerrada' ? `
                                <div class="info-row">
                                    <span class="label">Diferencia Final:</span>
                                    <span class="value ${session.finalDiscrepancy < 0 ? 'negative' : 'positive'}">${formatCurrency(session.finalDiscrepancy)}</span>
                                </div>
                            ` : ''}
                        </div>
                    </div>
                `).join('')}
            </div>
        `;
    }

    const printContent = `
        <!DOCTYPE html>
        <html lang="es">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Reporte de Corte de Caja - ${formattedDate}</title>
            <style>
                @page { size: A4 portrait; margin: 0; }
                body {
                    font-family: 'Segoe UI', Arial, sans-serif;
                    margin: 0;
                    padding: 15px;
                    color: #1f2933;
                    line-height: 1.5;
                    -webkit-print-color-adjust: exact;
                    print-color-adjust: exact;
                }
                .container {
                    max-width: 800px;
                    margin: 0 auto;
                    background: #fff;
                    padding: 20px;
                    border: 1px solid #e5e7eb;
                }
                ${reportHeaderStyles()}
                h2, h3 {
                    color: #1f2933;
                    border-bottom: 1px solid #e5e7eb;
                    padding-bottom: 8px;
                    margin-top: 18px;
                    margin-bottom: 10px;
                }
                h2 {
                    font-size: 18px;
                    color: #c2410c;
                }
                .info-grid {
                    display: grid;
                    grid-template-columns: 1fr 1fr;
                    gap: 10px;
                    margin-bottom: 12px;
                }
                .info-row {
                    display: flex;
                    justify-content: space-between;
                    padding: 4px 0;
                    border-bottom: 1px dotted #e5e7eb;
                }
                .info-row:last-child {
                    border-bottom: none;
                }
                .label {
                    font-weight: 600;
                    color: #4b5563;
                }
                .value {
                    font-weight: 600;
                    color: #1f2933;
                }
                .total-row {
                    font-size: 16px;
                    font-weight: bold;
                    padding: 8px 0;
                    border-top: 2px solid #e5e7eb;
                    margin-top: 10px;
                }
                .positive {
                    color: #28a745;
                }
                .negative {
                    color: #dc3545;
                }
                .section {
                    margin-bottom: 16px;
                    padding: 12px;
                    background-color: #f9fafb;
                    border-radius: 5px;
                    border: 1px solid #e5e7eb;
                }
                .session-card {
                    border: 1px solid #e5e7eb;
                    border-radius: 5px;
                    padding: 10px;
                    margin-bottom: 10px;
                    background-color: #fff;
                }
                @media print {
                    body {
                        margin: 0;
                        padding: 15px;
                    }
                    .container {
                        box-shadow: none;
                        border-radius: 0;
                        padding: 15px;
                        border: 1px solid #eee;
                    }
                    h2 {
                        font-size: 18px;
                    }
                    .info-grid {
                        grid-template-columns: 1fr 1fr;
                    }
                }
            </style>
        </head>
        <body>
            <div class="container">
                ${reportHeader}

                <div class="section">
                    <h2>Entradas de Efectivo</h2>
                    <div class="info-grid">
                        <div class="info-row"><span class="label">Dinero Inicial en Caja:</span><span class="value">${formatCurrency(totals.openingAmount)}</span></div>
                        <div class="info-row"><span class="label">Ingresos de Caja:</span><span class="value">${formatCurrency(totals.totalIncome)}</span></div>
                        <div class="info-row total-row"><span class="label">Total Entradas:</span><span class="value">${formatCurrency(totals.openingAmount + totals.totalIncome)}</span></div>
                    </div>
                </div>

                <div class="section">
                    <h2>Dinero en Caja</h2>
                    <div class="info-grid">
                        <div class="info-row"><span class="label">Ventas en Efectivo:</span><span class="value">${formatCurrency(totals.totalCashSales)}</span></div>
                        <div class="info-row"><span class="label">Ingresos de Caja:</span><span class="value">${formatCurrency(totals.totalIncome)}</span></div>
                        <div class="info-row"><span class="label">Egresos de Caja:</span><span class="value negative">${formatCurrency(totals.totalExpense)}</span></div>
                        <div class="info-row total-row"><span class="label">Total en Caja (Esperado):</span><span class="value">${formatCurrency(totals.openingAmount + totals.totalCashSales + totals.totalIncome - totals.totalExpense)}</span></div>
                    </div>
                </div>

                <div class="section">
                    <h2>Pagos de Contado</h2>
                    <div class="info-grid">
                        ${salesByPaymentMethodHtml}
                        <div class="info-row total-row"><span class="label">Total Pagos Contado:</span><span class="value">${formatCurrency(totals.totalSalesAmount)}</span></div>
                    </div>
                </div>

                <div class="section">
                    <h2>Ventas por Categoría</h2>
                    <div class="info-grid">
                        ${salesByCategoryHtml}
                    </div>
                </div>

                <div class="section">
                    <h2>Pagos de Clientes</h2>
                    <div class="info-grid">
                        <div class="info-row"><span class="label">Total Abonos Clientes:</span><span class="value positive">${formatCurrency(totals.totalCustomerPayments)}</span></div>
                    </div>
                </div>

                <div class="section">
                    <h2>Totales Generales</h2>
                    <div class="info-grid">
                        <div class="info-row"><span class="label">Ventas Totales:</span><span class="value">${formatCurrency(totals.totalSalesAmount + totals.totalCustomerPayments)}</span></div>
                        <div class="info-row"><span class="label">Ganancia Bruta:</span><span class="value positive">${formatCurrency(totals.totalProfit)}</span></div>
                        <div class="info-row"><span class="label">Costo de Productos Vendidos:</span><span class="value negative">${formatCurrency(totals.totalCost)}</span></div>
                    </div>
                </div>

                ${sessionsDetailHtml}
            </div>
        </body>
        </html>
    `;

    const iframe = document.createElement('iframe');
    iframe.style.position = 'absolute';
    iframe.style.width = '0px';
    iframe.style.height = '0px';
    iframe.style.border = 'none';
    iframe.style.visibility = 'hidden';
    document.body.appendChild(iframe);

    iframe.onload = () => {
        const printLifecycle = attachPrintLifecycle(iframe);
        try {
            iframe.contentWindow.focus();
            iframe.contentWindow.print();
        } catch (error) {
            console.error('Error al intentar imprimir:', error);
            printLifecycle.cleanup({ restoreFocus: true });
            Swal.fire('Error', 'No se pudo completar la impresión.', 'error');
        }
    };

    const printDocument = iframe.contentDocument || iframe.contentWindow.document;
    printDocument.open();
    printDocument.write(printContent);
    printDocument.close();
};

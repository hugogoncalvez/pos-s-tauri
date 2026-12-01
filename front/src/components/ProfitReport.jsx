import React, { useState, useMemo, useEffect } from 'react';
import moment from 'moment';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { AdapterMoment } from '@mui/x-date-pickers/AdapterMoment';
import { StyledDatePicker } from '../styledComponents/ui/StyledDatePicker';
import { motion } from 'framer-motion';
import Swal from 'sweetalert2';

import { Box, Typography, useMediaQuery, InputAdornment, IconButton, Paper } from '@mui/material';
import Grid from '@mui/material/Grid';
import { StyledCard } from '../styledComponents/ui/StyledCard';
import ClearIcon from '@mui/icons-material/Clear';
import SearchIcon from '@mui/icons-material/Search';
import PrintIcon from '@mui/icons-material/Print';

import { UseFetchQuery } from '../hooks/useQuery';
import { EnhancedTable } from '../styledComponents/EnhancedTable';
import { variants } from '../styles/variants';
import { useTheme } from '@mui/material/styles';
import { StyledButton } from '../styledComponents/ui/StyledButton';
import { StyledTextField } from '../styledComponents/ui/StyledTextField';
import ProfitReportSkeleton from '../styledComponents/skeletons/ProfitReportSkeleton';
import { attachPrintLifecycle } from '../functions/printLifecycle';
import { buildReportHeader, reportHeaderStyles } from '../functions/printReportHeader';

function ProfitReport() {
    const theme = useTheme();
    const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
    const [page, setPage] = useState(0);
    const [rowsPerPage, setRowsPerPage] = useState(5);
    const [filters, setFilters] = useState({
        startDate: moment().startOf('month').format('YYYY-MM-DD'),
        endDate: moment().endOf('day').format('YYYY-MM-DD'),
    });

    const { data: businessConfig } = UseFetchQuery('businessConfig', '/business-config', true);
    const { data: profitMarginData, isLoading: profitMarginLoading, refetch } = UseFetchQuery('profitMarginData', `/reports/profit-margin?startDate=${filters.startDate}&endDate=${filters.endDate}`, true);

    const handleDateFilterChange = (e) => {
        setFilters(prev => ({ ...prev, [e.target.name]: e.target.value }));
    };

    const resetFilter = (field) => {
        setFilters(prev => ({ ...prev, [field]: '' }));
    };

    const handleApplyFilters = () => {
        refetch();
    };

    const handleClearFilters = () => {
        setFilters({
            startDate: moment().startOf('month').format('YYYY-MM-DD'),
            endDate: moment().endOf('day').format('YYYY-MM-DD'),
        });
    };

    const handlePrint = () => {
        if (!profitMarginData || !Array.isArray(profitMarginData.report) || profitMarginData.report.length === 0) {
            Swal.fire({
                icon: 'warning',
                title: 'Sin datos',
                text: 'No hay datos disponibles para imprimir. Realiza una consulta primero.',
            });
            return;
        }

        Swal.fire({
            title: 'Generando reporte de márgenes...',
            text: 'Preparando el reporte para impresión...',
            allowOutsideClick: false,
            didOpen: () => {
                Swal.showLoading();
            }
        });

        try {
            const currentDate = moment().format('DD/MM/YYYY HH:mm');
            const totalProfit = parseFloat(profitMarginData.summary.overallProfit || 0);
            const processedData = profitMarginData.report.map(item => ({
                productName: item.productName,
                totalQuantitySold: item.totalQuantitySold,
                totalCost: `$ ${parseFloat(item.totalCost || 0).toFixed(2)}`,
                totalSales: `$ ${parseFloat(item.totalRevenue || 0).toFixed(2)}`,
                profit: parseFloat(item.totalProfit || 0)
            }));

            const periodLabel = `${moment(filters.startDate).format('DD/MM/YYYY')} - ${moment(filters.endDate).format('DD/MM/YYYY')}`;
            const reportHeader = buildReportHeader({
                businessConfig,
                title: 'Márgenes de Ganancia',
                meta: [
                    { label: 'Período', value: periodLabel },
                    { label: 'Tipo', value: 'Márgenes de Ganancia' },
                    { label: 'Generado', value: currentDate }
                ]
            });

            let htmlContent = `
            <html>
            <head>
                <title>Reporte de Márgenes de Ganancia</title>
                <meta charset="UTF-8">
                <style>
                    * {
                        margin: 0;
                        padding: 0;
                        box-sizing: border-box;
                    }
                    body { font-family: 'Segoe UI', Arial, sans-serif; margin: 0; padding: 15px; color: #1f2933; background: #fff; line-height: 1.4; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
                    .report-container { max-width: 1000px; margin: 0 auto; background: #fff; }
                    ${reportHeaderStyles()}
                    .summary-section { background: #f9fafb; color: #1f2933; padding: 18px 20px; border-radius: 6px; margin-bottom: 20px; text-align: center; border: 1px solid #e5e7eb; }
                    .summary-title { font-size: 16px; margin-bottom: 6px; color: #4b5563; }
                    .summary-amount { font-size: 30px; font-weight: bold; color: ${totalProfit >= 0 ? '#28a745' : '#dc3545'}; }
                    .table-container { background: white; border-radius: 6px; overflow: hidden; border: 1px solid #e5e7eb; margin-bottom: 20px; }
                    table { width: 100%; border-collapse: collapse; font-size: 11px; }
                    thead { background: #f9fafb; border-bottom: 2px solid #c2410c; }
                    th { color: #1f2933; padding: 10px 8px; text-align: left; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; border-bottom: 1px solid #e5e7eb; }
                    td { padding: 9px 8px; border-bottom: 1px solid #f1f3f5; vertical-align: middle; }
                    tbody tr:nth-child(even) { background-color: #f9fafb; }
                    .text-center { text-align: center; } .text-right { text-align: right; } .text-left { text-align: left; }
                    .profit-positive { color: #28a745; font-weight: bold; }
                    .profit-negative { color: #dc3545; font-weight: bold; }
                    .total-row { background: #fff7ed !important; color: #1f2933; font-weight: bold; font-size: 11.5px; border-top: 2px solid #c2410c; }
                    .total-row td { border-bottom: none; padding: 10px 8px; }
                    .statistics-section { display: flex; justify-content: space-around; margin: 20px 0; gap: 14px; }
                    .stat-card { background: white; padding: 14px; border-radius: 6px; text-align: center; box-shadow: none; border: 1px solid #e5e7eb; border-top: 3px solid #c2410c; flex: 1; }
                    .stat-number { font-size: 22px; font-weight: bold; color: #c2410c; margin-bottom: 3px; }
                    .stat-label { font-size: 11px; color: #4b5563; text-transform: uppercase; letter-spacing: 0.5px; }
                    .report-footer { background: #f9fafb; padding: 12px 16px; text-align: center; border-top: 1px solid #e5e7eb; margin-top: 18px; border-radius: 6px; }
                    .footer-info { font-size: 10.5px; color: #4b5563; line-height: 1.4; }
                    @media print { body { margin: 0; padding: 15px; font-size: 10px; } .report-meta, .summary-section, thead, .total-row { -webkit-print-color-adjust: exact; print-color-adjust: exact; } .summary-section { background: #f9fafb !important; border: 1px solid #333 !important; } thead { background: #f9fafb !important; border-bottom: 2px solid #c2410c !important; } .total-row { background: #fff7ed !important; border-top: 2px solid #c2410c !important; } .no-print { display: none; } table { font-size: 9px; } th { padding: 8px 4px; } td { padding: 6px 4px; } }
                </style>
            </head>
            <body>
                <div class="report-container">
                    ${reportHeader}
            `;

            const formattedTotal = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(totalProfit);
            htmlContent += `<div class="summary-section"><div class="summary-title">Ganancia Total del Período</div><div class="summary-amount">${formattedTotal}</div></div>`;

            const totalProducts = processedData.length;
            const totalQuantitySold = processedData.reduce((sum, item) => sum + parseFloat(item.totalQuantitySold || 0), 0);
            const profitableProducts = processedData.filter(item => parseFloat(item.profit) > 0).length;

            htmlContent += `<div class="statistics-section"><div class="stat-card"><div class="stat-number">${totalProducts}</div><div class="stat-label">Productos Analizados</div></div><div class="stat-card"><div class="stat-number">${totalQuantitySold.toLocaleString()}</div><div class="stat-label">Unidades Vendidas</div></div><div class="stat-card"><div class="stat-number">${profitableProducts}</div><div class="stat-label">Productos Rentables</div></div></div>`;

            htmlContent += '<div class="table-container"><table><thead><tr><th class="text-left">Producto</th><th class="text-center">Cantidad Vendida</th><th class="text-right">Costo Total</th><th class="text-right">Venta Total</th><th class="text-right">Ganancia</th></tr></thead><tbody>';

            processedData.forEach(row => {
                const profitValue = parseFloat(row.profit);
                const profitClass = profitValue >= 0 ? 'profit-positive' : 'profit-negative';
                htmlContent += `<tr><td class="text-left">${row.productName || 'N/A'}</td><td class="text-center">${row.totalQuantitySold}</td><td class="text-right">${row.totalCost}</td><td class="text-right">${row.totalSales}</td><td class="text-right ${profitClass}">$ ${profitValue.toFixed(2)}</td></tr>`;
            });

            htmlContent += `<tr class="total-row"><td colspan="4" class="text-right"><strong>GANANCIA TOTAL:</strong></td><td class="text-right"><strong>${formattedTotal}</strong></td></tr>`;
            htmlContent += '</tbody></table></div>';

            htmlContent += `<div class="report-footer"><div class="footer-info">Este reporte de márgenes fue generado automáticamente el ${currentDate}<br>Los datos reflejan las ganancias obtenidas en el período seleccionado<br>Para consultas o aclaraciones, contacte al administrador del sistema</div></div>`;
            htmlContent += '</div></body></html>';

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
                    Swal.fire({ icon: 'error', title: 'Error de Impresión', text: 'No se pudo abrir el diálogo de impresión.' });
                } finally {
                    Swal.close();
                }
            };

            const printDocument = iframe.contentDocument || iframe.contentWindow.document;
            printDocument.open();
            printDocument.write(htmlContent);
            printDocument.close();

        } catch (error) {
            console.error("Error al generar el reporte para imprimir:", error);
            Swal.close();
            Swal.fire({
                icon: 'error',
                title: 'Error',
                text: 'No se pudo generar el reporte de márgenes. Por favor, intente de nuevo.',
            });
        }
    };

    const columns = useMemo(() => [
        { id: 'productName', label: 'Producto' },
        { id: 'totalQuantitySold', label: 'Cantidad Vendida' },
        { id: 'totalCost', label: 'Costo Total' },
        { id: 'totalSales', label: 'Venta Total' },
        {
            id: 'profit',
            label: 'Ganancia',
            valueGetter: ({ row }) => parseFloat(row.profit || 0),
            cellStyle: (row) => ({
                color: parseFloat(row.profit || 0) >= 0 ? theme.palette.success.main : theme.palette.error.main,
                fontWeight: 'bold'
            }),
            format: (value) => `$ ${parseFloat(value || 0).toFixed(2)}`
        },
    ], [theme.palette]);

    const processedData = useMemo(() => {
        if (!profitMarginData || !Array.isArray(profitMarginData.report)) {
            return [];
        }
        return profitMarginData.report.map(item => ({
            productName: item.productName,
            totalQuantitySold: item.totalQuantitySold,
            totalCost: `$ ${parseFloat(item.totalCost || 0).toFixed(2)}`,
            totalSales: `$ ${parseFloat(item.totalRevenue || 0).toFixed(2)}`,
            profit: parseFloat(item.totalProfit || 0)
        }));
    }, [profitMarginData]);

    const paginatedData = useMemo(() => {
        const startIndex = page * rowsPerPage;
        return processedData.slice(startIndex, startIndex + rowsPerPage);
    }, [processedData, page, rowsPerPage]);

    const totalProfit = useMemo(() => {
        if (!profitMarginData || !profitMarginData.summary) {
            return 0;
        }
        return parseFloat(profitMarginData.summary.overallProfit || 0);
    }, [profitMarginData]);



    return (
        <motion.div
            initial="hidden"
            animate="enter"
            exit="exit"
            variants={variants}
            transition={{ duration: 1.5, type: "easeInOut" }}
            className="relative"
        >
            <Paper
                elevation={3}
                sx={{
                    p: { xs: 2, sm: 3 },
                    mb: 3,
                    mt: 2,
                    background: (theme) => theme.palette.background.componentHeaderBackground,
                    color: theme.palette.primary.contrastText
                }}
            >
                <Typography variant={isMobile ? "h5" : "h4"} gutterBottom>
                    Reporte de Márgenes de Ganancia
                </Typography>
                <Typography variant="body1" sx={{ opacity: 0.9 }}>
                    Consulta la ganancia de tus productos en un rango de fechas.
                </Typography>
            </Paper>

            <StyledCard elevation={2} sx={{ p: 2, mb: 3 }}>
                <LocalizationProvider dateAdapter={AdapterMoment}>
                    <Grid container spacing={2} sx={{ justifyContent: 'center', padding: 2 }}>
                        <Grid sx={{ width: 'clamp(250px, 25%, 350px)' }}>
                            <StyledDatePicker
                                label="Fecha Desde"
                                value={filters.startDate ? moment(filters.startDate) : null}
                                onChange={(newValue) => {
                                    handleDateFilterChange({ target: { name: 'startDate', value: newValue ? newValue.format('YYYY-MM-DD') : '' } });
                                }}
                                format="DD/MM/YYYY"
                                slotProps={{
                                    textField: {
                                        InputProps: {
                                            startAdornment: (
                                                <InputAdornment position="start">
                                                    <IconButton size="small" onClick={() => resetFilter('startDate')}>
                                                        <ClearIcon fontSize="small" color="error" />
                                                    </IconButton>
                                                </InputAdornment>
                                            )
                                        }
                                    }
                                }}
                            />
                        </Grid>
                        <Grid sx={{ width: 'clamp(250px, 25%, 350px)' }}>
                            <StyledDatePicker
                                label="Fecha Hasta"
                                value={filters.endDate ? moment(filters.endDate) : null}
                                onChange={(newValue) => {
                                    handleDateFilterChange({ target: { name: 'endDate', value: newValue ? newValue.format('YYYY-MM-DD') : '' } });
                                }}
                                format="DD/MM/YYYY"
                                slotProps={{
                                    textField: {
                                        InputProps: {
                                            startAdornment: (
                                                <InputAdornment position="start">
                                                    <IconButton size="small" onClick={() => resetFilter('endDate')}>
                                                        <ClearIcon fontSize="small" color="error" />
                                                    </IconButton>
                                                </InputAdornment>
                                            )
                                        }
                                    }
                                }}
                            />
                        </Grid>
                        <Grid sx={{ width: 'clamp(150px, 15%, 250px)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <StyledButton
                                variant="contained"
                                onClick={handleApplyFilters}
                                startIcon={<SearchIcon />}
                                fullWidth
                            >
                                Consultar
                            </StyledButton>
                        </Grid>
                        <Grid sx={{ width: 'clamp(150px, 15%, 250px)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <StyledButton
                                variant="outlined"
                                color="secondary"
                                onClick={handleClearFilters}
                                fullWidth
                            >
                                Limpiar Filtros
                            </StyledButton>
                        </Grid>
                        <Grid sx={{ width: 'clamp(150px, 15%, 250px)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <StyledButton
                                variant="contained"
                                color="success"
                                onClick={handlePrint}
                                startIcon={<PrintIcon />}
                                fullWidth
                            >
                                Imprimir Reporte
                            </StyledButton>
                        </Grid>
                    </Grid>
                </LocalizationProvider>
            </StyledCard>

            {profitMarginLoading ? (
                <ProfitReportSkeleton />
            ) : (
                <Paper elevation={2} sx={{ p: 2, mb: 3 }}>
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
                        <Typography variant="h6" gutterBottom>
                            Resultados del Reporte
                        </Typography>
                        <Typography variant="h6">
                            Ganancia Total: <span style={{ color: totalProfit >= 0 ? 'green' : 'red' }}>{`$ ${totalProfit.toFixed(2)}`}</span>
                        </Typography>
                    </Box>
                    <EnhancedTable
                        columns={columns}
                        data={paginatedData}
                        loading={false} // Set to false as the skeleton handles the loading state
                        count={processedData.length}
                        page={page}
                        rowsPerPage={rowsPerPage}
                        onPageChange={(e, newPage) => setPage(newPage)}
                        onRowsPerPageChange={(e) => {
                            setRowsPerPage(parseInt(e.target.value, 10));
                            setPage(0);
                        }}
                    />
                </Paper>
            )}
        </motion.div>
    );
}

export default ProfitReport;
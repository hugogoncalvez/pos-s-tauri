import { useEffect, useMemo, useState } from 'react';
import PropTypes from 'prop-types';
import {
    Alert,
    Autocomplete,
    Box,
    Chip,
    DialogActions,
    DialogContent,
    DialogTitle,
    FormControlLabel,
    Grid,
    InputAdornment,
    Radio,
    RadioGroup,
    Typography
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { Clear as ClearIcon, Print as PrintIcon } from '@mui/icons-material';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { AdapterMoment } from '@mui/x-date-pickers/AdapterMoment';
import moment from 'moment';
import 'moment/locale/es';
import { StyledCard } from '../styledComponents/ui/StyledCard';
import { StyledButton } from '../styledComponents/ui/StyledButton';
import { StyledAutocomplete } from '../styledComponents/ui/StyledAutocomplete';
import { StyledDatePicker } from '../styledComponents/ui/StyledDatePicker';
import { StyledDialog } from '../styledComponents/ui/StyledDialog';
import { StyledTextField } from '../styledComponents/ui/StyledTextField';
import { EnhancedTable } from '../styledComponents/EnhancedTable';
import { UseFetchQuery } from '../hooks/useQuery';
import { useForm } from '../hooks/useForm';
import { Api } from '../api/api';
import { mostrarError } from '../functions/MostrarError';
import { mostrarInfo } from '../functions/mostrarInfo';
import { printCashMovementsReport } from '../functions/printCashMovementsReport';

const typeOptions = [
    { value: '', label: 'Todos' },
    { value: 'ingreso', label: 'Ingreso' },
    { value: 'egreso', label: 'Egreso' }
];

const PRINT_FORMAT_STORAGE_PREFIX = 'pos.cashMovementsPrintFormat.';

const loadPrintFormat = (userId) => {
    try {
        return localStorage.getItem(`${PRINT_FORMAT_STORAGE_PREFIX}${userId ?? 'default'}`) === 'a4' ? 'a4' : '80mm';
    } catch {
        return '80mm';
    }
};

const savePrintFormat = (userId, format) => {
    try {
        localStorage.setItem(`${PRINT_FORMAT_STORAGE_PREFIX}${userId ?? 'default'}`, format);
    } catch {
        return false;
    }
};

const CashMovementsPanel = ({ active = true, usersData = [], businessConfig = null, userId = null }) => {
    const theme = useTheme();
    const [page, setPage] = useState(0);
    const [rowsPerPage, setRowsPerPage] = useState(10);
    const [isPrinting, setIsPrinting] = useState(false);
    const [printDialogOpen, setPrintDialogOpen] = useState(false);
    const [printFormat, setPrintFormat] = useState(() => loadPrintFormat(userId));

    const [filters, handleFilterChange, resetFilters] = useForm({
        startDate: moment().startOf('month').format('YYYY-MM-DD'),
        endDate: moment().format('YYYY-MM-DD'),
        type: '',
        userId: null,
        paymentMethodId: null
    });

    const { data: paymentMethodsData } = UseFetchQuery(
        ['paymentMethods'],
        '/payment',
        active,
        0,
        {
            select: (data) => (Array.isArray(data) ? data : []).filter(method => (
                method.active
                && String(method.method || '').trim().toLowerCase() !== 'credito'
                && String(method.method || '').trim().toLowerCase() !== 'mixto'
            ))
        }
    );

    const paymentMethods = useMemo(() => (
        Array.isArray(paymentMethodsData) ? paymentMethodsData : []
    ), [paymentMethodsData]);

    const queryString = useMemo(() => {
        const params = new URLSearchParams();

        if (filters.startDate) params.set('start_date', filters.startDate);
        if (filters.endDate) params.set('end_date', filters.endDate);
        if (filters.type) params.set('type', filters.type);
        if (filters.userId) params.set('user_id', filters.userId);
        if (filters.paymentMethodId) params.set('payment_method_id', filters.paymentMethodId);

        params.set('page', page + 1);
        params.set('limit', rowsPerPage);

        return params.toString();
    }, [filters.startDate, filters.endDate, filters.type, filters.userId, filters.paymentMethodId, page, rowsPerPage]);

    const { data, isLoading, error } = UseFetchQuery(
        ['cashMovements', queryString],
        `/cash-movements?${queryString}`,
        active
    );

    const formatCurrency = (amount) => new Intl.NumberFormat('es-AR', {
        style: 'currency',
        currency: 'ARS'
    }).format(amount || 0);

    const formatDate = (date) => moment(date).format('DD/MM/YYYY HH:mm');

    const totals = data?.totals || { totalIncome: 0, totalExpense: 0, net: 0 };
    const movements = data?.movements || [];
    const totalRows = data?.pagination?.total || 0;

    useEffect(() => {
        setPage(0);
    }, [filters.startDate, filters.endDate, filters.type, filters.userId, filters.paymentMethodId]);

    useEffect(() => {
        if (!filters.startDate || !filters.endDate) return;

        if (moment(filters.startDate).isAfter(moment(filters.endDate))) {
            handleFilterChange({ target: { name: 'endDate', value: filters.startDate } });
        }
    }, [filters.startDate, filters.endDate, handleFilterChange]);

    const selectedUser = (Array.isArray(usersData) ? usersData : []).find(user => user.id === filters.userId);
    const selectedPaymentMethod = paymentMethods.find(method => String(method.id) === String(filters.paymentMethodId));
    const selectedTypeLabel = typeOptions.find(option => option.value === filters.type)?.label || 'Todos';

    const filterSummary = [
        `Desde: ${filters.startDate ? moment(filters.startDate).format('DD/MM/YYYY') : 'Todos'}`,
        `Hasta: ${filters.endDate ? moment(filters.endDate).format('DD/MM/YYYY') : 'Todos'}`,
        `Tipo: ${selectedTypeLabel}`,
        `Cajero: ${selectedUser?.username || 'Todos'}`,
        `Método: ${selectedPaymentMethod?.method || 'Todos'}`
    ];

    const handlePrint = async (isThermal = false) => {
        if (isPrinting) return;

        setIsPrinting(true);

        try {
            const params = new URLSearchParams();

            if (filters.startDate) params.set('start_date', filters.startDate);
            if (filters.endDate) params.set('end_date', filters.endDate);
            if (filters.type) params.set('type', filters.type);
            if (filters.userId) params.set('user_id', filters.userId);
            if (filters.paymentMethodId) params.set('payment_method_id', filters.paymentMethodId);

            const limit = 100;
            const maxPages = 50;
            let currentPage = 1;
            let totalPages = 1;
            let allMovements = [];
            let reportTotals = totals;

            do {
                params.set('page', String(currentPage));
                params.set('limit', String(limit));

                const { data: reportData } = await Api.get(`/cash-movements?${params.toString()}`);

                allMovements = allMovements.concat(reportData.movements || []);
                reportTotals = reportData.totals || reportTotals;
                totalPages = reportData.pagination?.totalPages || 1;
                currentPage += 1;
            } while (currentPage <= totalPages && currentPage <= maxPages);

            printCashMovementsReport({
                movements: allMovements,
                totals: reportTotals,
                filterSummary,
                businessConfig
            }, { isThermal });

            if (totalPages > maxPages) {
                mostrarInfo(`Se imprimieron los primeros ${maxPages * limit} movimientos.`, theme);
            }
        } catch (err) {
            mostrarError(err.response?.data?.message || 'No se pudo generar el reporte de movimientos.', theme);
        } finally {
            setIsPrinting(false);
        }
    };

    const handleOpenPrintDialog = () => {
        setPrintFormat(loadPrintFormat(userId));
        setPrintDialogOpen(true);
    };

    const handleConfirmPrint = async () => {
        savePrintFormat(userId, printFormat);
        setPrintDialogOpen(false);
        await handlePrint(printFormat === '80mm');
    };

    const renderTotalsCard = (title, value, color) => (
        <StyledCard sx={{ height: '100%', minWidth: 0 }}>
            <Box sx={{ p: { xs: 1.5, sm: 2 }, minWidth: 0 }}>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 0.5 }}>
                    {title}
                </Typography>
                <Typography
                    component="div"
                    title={formatCurrency(value)}
                    sx={{
                        color,
                        fontWeight: 'bold',
                        fontSize: { xs: '1.35rem', sm: 'clamp(1.1rem, 2.4vw, 1.6rem)' },
                        lineHeight: 1.2,
                        fontVariantNumeric: 'tabular-nums',
                        overflowWrap: 'anywhere'
                    }}
                >
                    {formatCurrency(value)}
                </Typography>
            </Box>
        </StyledCard>
    );

    return (
        <Box>
            <Box
                sx={{
                    display: 'grid',
                    gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' },
                    gap: 2,
                    mb: 2
                }}
            >
                {renderTotalsCard('Total Ingresos', totals.totalIncome, 'success.main')}
                {renderTotalsCard('Total Egresos', totals.totalExpense, 'error.main')}
                {renderTotalsCard('Neto', totals.net, 'primary.main')}
            </Box>

            <StyledCard sx={{ p: 2, mb: 3 }}>
                <Typography variant="h6" gutterBottom>Filtros de Movimientos</Typography>
                <LocalizationProvider dateAdapter={AdapterMoment}>
                    <Grid container spacing={2} justifyContent="center" alignItems="center">
                        <Grid sx={{ width: 'clamp(180px, 18%, 220px)' }}>
                            <StyledDatePicker
                                label="Fecha Desde"
                                value={filters.startDate ? moment(filters.startDate) : null}
                                onChange={(newValue) => {
                                    handleFilterChange({ target: { name: 'startDate', value: newValue ? newValue.format('YYYY-MM-DD') : '' } });
                                }}
                                format="DD/MM/YYYY"
                                slotProps={{
                                    textField: {
                                        InputProps: {
                                            startAdornment: (
                                                <InputAdornment position="start">
                                                    <AutocompleteClearButton onClick={() => {
                                                        handleFilterChange({ target: { name: 'startDate', value: '' } });
                                                    }} />
                                                </InputAdornment>
                                            )
                                        }
                                    }
                                }}
                            />
                        </Grid>
                        <Grid sx={{ width: 'clamp(180px, 18%, 220px)' }}>
                            <StyledDatePicker
                                label="Fecha Hasta"
                                value={filters.endDate ? moment(filters.endDate) : null}
                                onChange={(newValue) => {
                                    handleFilterChange({ target: { name: 'endDate', value: newValue ? newValue.format('YYYY-MM-DD') : '' } });
                                }}
                                format="DD/MM/YYYY"
                                slotProps={{
                                    textField: {
                                        InputProps: {
                                            startAdornment: (
                                                <InputAdornment position="start">
                                                    <AutocompleteClearButton onClick={() => {
                                                        handleFilterChange({ target: { name: 'endDate', value: '' } });
                                                    }} />
                                                </InputAdornment>
                                            )
                                        }
                                    }
                                }}
                            />
                        </Grid>
                        <Grid sx={{ width: 'clamp(150px, 15%, 200px)' }}>
                            <Autocomplete
                                options={typeOptions}
                                getOptionLabel={(option) => option.label}
                                value={typeOptions.find(option => option.value === filters.type) || null}
                                onChange={(event, newValue) => {
                                    handleFilterChange({ target: { name: 'type', value: newValue ? newValue.value : '' } });
                                }}
                                isOptionEqualToValue={(option, value) => option.value === value.value}
                                fullWidth
                                renderInput={(params) => (
                                    <StyledTextField {...params} label="Tipo" />
                                )}
                            />
                        </Grid>
                        <Grid sx={{ width: 'clamp(180px, 18%, 220px)' }}>
                            <StyledAutocomplete
                                options={Array.isArray(usersData) ? usersData : []}
                                getOptionLabel={(option) => option.username || ''}
                                isOptionEqualToValue={(option, value) => option.id === value.id}
                                value={(Array.isArray(usersData) ? usersData : []).find(user => user.id === filters.userId) || null}
                                onChange={(event, newValue) => {
                                    handleFilterChange({ target: { name: 'userId', value: newValue ? newValue.id : null } });
                                }}
                                fullWidth
                                renderInput={(params) => (
                                    <StyledTextField
                                        {...params}
                                        label="Cajero"
                                        InputProps={{
                                            ...params.InputProps,
                                            startAdornment: (
                                                <InputAdornment position="start">
                                                    <AutocompleteClearButton onClick={() => {
                                                        handleFilterChange({ target: { name: 'userId', value: null } });
                                                    }} />
                                                </InputAdornment>
                                            )
                                        }}
                                    />
                                )}
                            />
                        </Grid>
                        <Grid sx={{ width: 'clamp(180px, 18%, 220px)' }}>
                            <Autocomplete
                                options={paymentMethods}
                                getOptionLabel={(option) => option.method || ''}
                                isOptionEqualToValue={(option, value) => String(option.id) === String(value.id)}
                                value={paymentMethods.find(method => String(method.id) === String(filters.paymentMethodId)) || null}
                                onChange={(event, newValue) => {
                                    handleFilterChange({ target: { name: 'paymentMethodId', value: newValue ? newValue.id : null } });
                                }}
                                fullWidth
                                renderInput={(params) => (
                                    <StyledTextField
                                        {...params}
                                        label="Método de Pago"
                                        InputProps={{
                                            ...params.InputProps,
                                            startAdornment: (
                                                <InputAdornment position="start">
                                                    <AutocompleteClearButton onClick={() => {
                                                        handleFilterChange({ target: { name: 'paymentMethodId', value: null } });
                                                    }} />
                                                </InputAdornment>
                                            )
                                        }}
                                    />
                                )}
                            />
                        </Grid>
                        <Grid sx={{ width: 'clamp(120px, 10%, 160px)' }}>
                            <StyledButton variant="outlined" color="secondary" onClick={resetFilters} sx={{ padding: '2px 12px' }}>
                                Limpiar Filtros
                            </StyledButton>
                        </Grid>
                    </Grid>
                </LocalizationProvider>
            </StyledCard>

            {error && (
                <Alert severity="error" sx={{ mb: 2 }}>
                    {error.response?.data?.message || 'Error al cargar los movimientos de caja.'}
                </Alert>
            )}

            <StyledCard sx={{ p: 2 }}>
                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 1, mb: 1 }}>
                    <Typography variant="h6" color="text.primary">
                        Movimientos de Caja
                    </Typography>
                    <StyledButton
                        variant="outlined"
                        size="small"
                        startIcon={<PrintIcon />}
                        onClick={handleOpenPrintDialog}
                        disabled={isLoading || isPrinting || totalRows === 0}
                        sx={{ padding: '2px 12px' }}
                    >
                        {isPrinting ? 'Preparando...' : 'Imprimir'}
                    </StyledButton>
                </Box>
                <EnhancedTable
                    columns={[
                        { id: 'createdAt', label: 'Fecha', valueGetter: ({ row }) => formatDate(row.createdAt) },
                        {
                            id: 'type',
                            label: 'Tipo',
                            valueGetter: ({ row }) => (
                                <Chip
                                    label={row.type === 'ingreso' ? 'Ingreso' : 'Egreso'}
                                    color={row.type === 'ingreso' ? 'success' : 'error'}
                                    size="small"
                                />
                            )
                        },
                        {
                            id: 'payment',
                            label: 'Método',
                            valueGetter: ({ row }) => (
                                row.payment?.method
                                || (row.payment_method_id == null ? 'Efectivo' : 'Método no disponible')
                            )
                        },
                        {
                            id: 'amount',
                            label: 'Monto',
                            valueGetter: ({ row }) => formatCurrency(row.amount),
                            cellStyle: (row) => ({ color: row.type === 'ingreso' ? 'success.main' : 'error.main', fontWeight: 'bold' })
                        },
                        { id: 'description', label: 'Descripción', valueGetter: ({ row }) => row.description || '-' },
                        { id: 'user', label: 'Cajero', valueGetter: ({ row }) => row.usuario?.username || 'N/D' },
                        { id: 'cash_session_id', label: 'Sesión', valueGetter: ({ row }) => `#${row.cash_session_id}` }
                    ]}
                    data={movements}
                    loading={isLoading}
                    count={totalRows}
                    page={page}
                    rowsPerPage={rowsPerPage}
                    onPageChange={(event, newPage) => setPage(newPage)}
                    onRowsPerPageChange={(event) => {
                        setRowsPerPage(parseInt(event.target.value, 10));
                        setPage(0);
                    }}
                />
            </StyledCard>

            <StyledDialog
                open={printDialogOpen}
                onClose={() => setPrintDialogOpen(false)}
                maxWidth="xs"
                fullWidth
            >
                <DialogTitle>Formato de impresión</DialogTitle>
                <DialogContent>
                    <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                        Seleccioná el formato para el reporte de movimientos.
                    </Typography>
                    <RadioGroup
                        row
                        value={printFormat}
                        onChange={(event) => setPrintFormat(event.target.value)}
                    >
                        <FormControlLabel value="80mm" control={<Radio />} label="80 mm" />
                        <FormControlLabel value="a4" control={<Radio />} label="A4" />
                    </RadioGroup>
                </DialogContent>
                <DialogActions>
                    <StyledButton variant="outlined" color="secondary" onClick={() => setPrintDialogOpen(false)}>
                        Cancelar
                    </StyledButton>
                    <StyledButton variant="contained" onClick={handleConfirmPrint} disabled={isPrinting}>
                        {isPrinting ? 'Preparando...' : 'Imprimir'}
                    </StyledButton>
                </DialogActions>
            </StyledDialog>
        </Box>
    );
};

const AutocompleteClearButton = ({ onClick }) => (
    <ClearIcon
        fontSize="small"
        color="error"
        onClick={onClick}
        sx={{ cursor: 'pointer' }}
    />
);

CashMovementsPanel.propTypes = {
    active: PropTypes.bool,
    usersData: PropTypes.array,
    businessConfig: PropTypes.object,
    userId: PropTypes.oneOfType([PropTypes.string, PropTypes.number])
};

AutocompleteClearButton.propTypes = {
    onClick: PropTypes.func.isRequired
};

export default CashMovementsPanel;

import { useEffect, useMemo, useState } from 'react';
import PropTypes from 'prop-types';
import {
    Alert,
    Autocomplete,
    Box,
    Checkbox,
    DialogActions,
    DialogContent,
    DialogTitle,
    Divider,
    IconButton,
    MenuItem,
    Tooltip,
    Typography,
    useTheme,
} from '@mui/material';
import {
    Add as AddIcon,
    Close as CloseIcon,
    Delete as DeleteIcon,
    PersonAdd as PersonAddIcon,
    WarningAmber as WarningAmberIcon,
} from '@mui/icons-material';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { AdapterMoment } from '@mui/x-date-pickers/AdapterMoment';
import moment from 'moment';
import { StyledDialog } from '../styledComponents/ui/StyledDialog';
import { StyledTextField } from '../styledComponents/ui/StyledTextField';
import { StyledButton } from '../styledComponents/ui/StyledButton';
import { StyledDatePicker } from '../styledComponents/ui/StyledDatePicker';
import { UseFetchQuery } from '../hooks/useQuery';
import { usePermissions } from '../hooks/usePermissions';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { Api } from '../api/api';
import { mostrarConfirmacion } from '../functions/mostrarConfirmacion';
import { mostrarError } from '../functions/MostrarError';
import { mostrarExito } from '../functions/mostrarExito';
import { findStockShortages, getQuoteLineStockStatus, getRefillComponentName, isRefillableProduct } from '../functions/salesLogic';

const roundMoney = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const roundQuantity = (value) => Math.round((Number(value) + Number.EPSILON) * 1000) / 1000;
const isRefillFlag = (value) => value === true || value === 1 || value === '1' || value === 'true';

const formatStockQuantity = (value) => {
    const number = Number(value);
    if (!Number.isFinite(number)) return '—';
    return number.toLocaleString('es-AR', { maximumFractionDigits: 3 });
};

const formatStockValue = (value, unit) => {
    const formatted = formatStockQuantity(value);
    return unit ? `${formatted} ${unit}` : formatted;
};

const stockStatusColor = (status) => ({
    ok: 'success.main',
    insufficient: 'error.main',
    unknown: 'warning.main',
    unavailable: 'warning.main',
}[status] || 'text.secondary');

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
}[character]));

const createEmptyLine = () => ({
    key: `manual-${Date.now()}-${Math.random()}`,
    stock_id: null,
    presentation_id: null,
    product_name: '',
    presentation_name: null,
    unit_name: '',
    quantity: 1,
    unit_price: 0,
    cost: null,
    base_price: 0,
    is_refill: false,
    refill_price: null,
    refill_component_id: null,
    refill_component_name: null,
    is_manual_entry: true,
});

const mapQuoteLine = (line) => {
    const unitPrice = Number(line.unit_price) || 0;
    const rawBasePrice = Number(line.base_price);
    const isRefill = isRefillFlag(line.is_refill);

    return {
        key: `quote-${line.id || `${Date.now()}-${Math.random()}`}`,
        stock_id: line.stock_id || null,
        presentation_id: line.presentation_id || null,
        product_name: line.product_name || '',
        presentation_name: line.presentation_name || null,
        unit_name: line.unit_name || '',
        quantity: Number(line.quantity) || 0,
        unit_price: unitPrice,
        cost: line.cost !== null && line.cost !== undefined ? Number(line.cost) : null,
        base_price: Number.isFinite(rawBasePrice) && rawBasePrice >= 0 ? rawBasePrice : unitPrice,
        is_refill: isRefill,
        refill_price: isRefill ? unitPrice : null,
        refill_component_id: line.refill_component_id || null,
        refill_component_name: line.refill_component_name || null,
        is_manual_entry: !line.stock_id,
    };
};

const QuoteFormModal = ({ open, onClose, quote = null, onSaved }) => {
    const theme = useTheme();
    const { tienePermiso } = usePermissions();
    const { isOnline } = useOnlineStatus();
    const isEditing = Boolean(quote?.id);
    const canCreateCustomer = tienePermiso('accion_crear_cliente');

    const [form, setForm] = useState({
        quote_date: moment(),
        valid_until: moment().add(15, 'days'),
        status: 'borrador',
        discount: 0,
        notes: '',
        terms: '',
    });
    const [selectedCustomer, setSelectedCustomer] = useState({ id: 1, name: 'Consumidor Final' });
    const [lines, setLines] = useState([]);
    const [productChoice, setProductChoice] = useState(null);
    const [productInput, setProductInput] = useState('');
    const [saving, setSaving] = useState(false);
    const [quickCustomerOpen, setQuickCustomerOpen] = useState(false);
    const [creatingCustomer, setCreatingCustomer] = useState(false);
    const [newCustomer, setNewCustomer] = useState({
        name: '',
        dni: '',
        phone: '',
        address: '',
        email: '',
    });

    const { data: customersData, refetch: refetchCustomers } = UseFetchQuery(
        'customers',
        '/customers',
        open
    );
    const { data: stockData, isLoading: loadingProducts } = UseFetchQuery(
        'quoteProducts',
        '/stock?unpaginated=true',
        open
    );

    const customerOptions = useMemo(() => {
        const customers = Array.isArray(customersData) ? customersData : [];
        if (customers.some((customer) => Number(customer.id) === 1)) return customers;
        return [{ id: 1, name: 'Consumidor Final' }, ...customers];
    }, [customersData]);

    const stockProducts = useMemo(
        () => (Array.isArray(stockData?.products) ? stockData.products : []),
        [stockData]
    );

    const productOptions = useMemo(() => {
        return stockProducts.flatMap((product) => {
            const basePrice = Number(product.price) || 0;
            const refillAvailable = isRefillableProduct(product);
            const refillPrice = refillAvailable ? Number(product.refill_price) : null;
            const refillComponentName = getRefillComponentName(product);
            const baseOption = {
                key: `product-${product.id}`,
                label: product.name,
                stock_id: product.id,
                presentation_id: null,
                presentation_name: null,
                product_name: product.name,
                unit_name: product.unitAbbreviation || product.unitName || '',
                unit_price: basePrice,
                cost: product.cost !== null && product.cost !== undefined ? Number(product.cost) : null,
                base_price: basePrice,
                refill_price: refillPrice,
                refill_component_id: refillAvailable ? product.refill_component_id : null,
                refill_component_name: refillComponentName,
                is_refill_available: refillAvailable,
                type: 'product',
            };

            const presentationOptions = (product.presentations || [])
                .filter((presentation) => Number(presentation.price) >= 0)
                .map((presentation) => ({
                    key: `presentation-${presentation.id}`,
                    label: `${product.name} — ${presentation.name}`,
                    stock_id: product.id,
                    presentation_id: presentation.id,
                    presentation_name: presentation.name,
                    product_name: product.name,
                    unit_name: presentation.unitAbbreviation || presentation.unitName || product.unitAbbreviation || product.unitName || presentation.name,
                    unit_price: Number(presentation.price) || 0,
                    cost: product.cost !== null && product.cost !== undefined ? Number(product.cost) : null,
                    base_price: Number(presentation.price) || 0,
                    refill_price: null,
                    refill_component_id: null,
                    refill_component_name: null,
                    is_refill_available: false,
                    type: 'presentation',
                }));

            return [baseOption, ...presentationOptions];
        });
    }, [stockProducts]);

    const stockStatusByLine = useMemo(
        () => new Map(lines.map((line) => [line.key, getQuoteLineStockStatus(line, stockProducts)])),
        [lines, stockProducts]
    );

    const aggregateShortages = useMemo(() => {
        const items = lines.map((line) => {
            const status = stockStatusByLine.get(line.key);
            return {
                ...line,
                name: [line.product_name, line.presentation_name].filter(Boolean).join(' — '),
                quantity_for_stock_deduction: status?.requested ?? 0,
            };
        });
        return findStockShortages(items, stockProducts);
    }, [lines, stockStatusByLine, stockProducts]);

    const shortageByStockId = useMemo(
        () => new Map(aggregateShortages.map((shortage) => [Number(shortage.stockId), shortage])),
        [aggregateShortages]
    );

    const hasCompositeShortage = aggregateShortages.some(
        (shortage) => shortage.product?.product_type === 'composite'
    );

    const stockBaseUnitById = useMemo(
        () => new Map(stockProducts.map((product) => [
            Number(product.id),
            product.unitAbbreviation || product.unitName || '',
        ])),
        [stockProducts]
    );

    useEffect(() => {
        if (!open) return;

        const quoteDate = quote?.quote_date ? moment(quote.quote_date) : moment();
        const validUntil = quote?.valid_until ? moment(quote.valid_until) : quoteDate.clone().add(15, 'days');

        setForm({
            quote_date: quoteDate,
            valid_until: validUntil,
            status: quote?.status === 'emitido' ? 'emitido' : 'borrador',
            discount: Number(quote?.discount) || 0,
            notes: quote?.notes || '',
            terms: quote?.terms || '',
        });
        setSelectedCustomer({
            id: quote?.customer_id || 1,
            name: quote?.customer_name || 'Consumidor Final',
        });
        setLines(Array.isArray(quote?.details) ? quote.details.map(mapQuoteLine) : []);
        setProductChoice(null);
        setProductInput('');
        setQuickCustomerOpen(false);
        setNewCustomer({ name: '', dni: '', phone: '', address: '', email: '' });
    }, [open, quote]);

    const subtotal = useMemo(
        () => roundMoney(lines.reduce((sum, line) => sum + (Number(line.quantity) || 0) * (Number(line.unit_price) || 0), 0)),
        [lines]
    );
    const discount = Math.min(Number(form.discount) || 0, subtotal);
    const total = roundMoney(subtotal - discount);

    const updateForm = (field, value) => {
        setForm((current) => ({ ...current, [field]: value }));
    };

    const getLineProduct = (line) => stockProducts.find(
        (product) => Number(product.id) === Number(line.stock_id)
    );

    const getLineRefillAvailability = (line) => {
        if (line.is_manual_entry || line.presentation_id) return false;
        if (!Number.isInteger(Number(line.quantity)) || Number(line.quantity) <= 0) return false;
        return isRefillableProduct(getLineProduct(line));
    };

    const updateLine = (key, field, value) => {
        setLines((current) => current.map((line) => {
            if (line.key !== key) return line;
            const next = { ...line, [field]: value };

            if (field === 'quantity' && next.is_refill) {
                const quantity = Number(value);
                if (!Number.isInteger(quantity) || quantity <= 0) {
                    next.is_refill = false;
                    next.unit_price = next.base_price ?? next.unit_price;
                }
            }
            if (field === 'unit_price') {
                if (next.is_refill) {
                    next.refill_price = value;
                } else {
                    next.base_price = value;
                }
            }

            return next;
        }));
    };

    const toggleLineRefill = (key, checked) => {
        const line = lines.find((item) => item.key === key);
        if (!line) return;
        const product = getLineProduct(line);

        if (checked && !getLineRefillAvailability(line)) {
            mostrarError('El refill solo está disponible para productos compuestos con envase configurado y cantidad entera.', theme);
            return;
        }

        const basePrice = Number.isFinite(Number(line.base_price))
            ? Number(line.base_price)
            : (Number(product?.price) || Number(line.unit_price) || 0);
        const refillPrice = Number(
            line.refill_price
            ?? product?.refill_price
            ?? line.unit_price
        );

        if (checked && (!Number.isFinite(refillPrice) || refillPrice < 0)) {
            mostrarError('El producto no tiene un precio refill válido.', theme);
            return;
        }

        setLines((current) => current.map((item) => {
            if (item.key !== key) return item;
            return {
                ...item,
                is_refill: checked,
                base_price: basePrice,
                refill_price: checked ? refillPrice : item.refill_price,
                refill_component_id: checked
                    ? (item.refill_component_id || product?.refill_component_id || null)
                    : item.refill_component_id,
                refill_component_name: checked
                    ? (item.refill_component_name || getRefillComponentName(product))
                    : item.refill_component_name,
                unit_price: checked ? refillPrice : basePrice,
            };
        }));
    };

    const removeLine = (key) => {
        setLines((current) => current.filter((line) => line.key !== key));
    };

    const addProductOption = (option) => {
        if (!option) return;
        const key = `product-${Date.now()}-${Math.random()}`;
        setLines((current) => [
            ...current,
            {
                key,
                stock_id: option.stock_id,
                presentation_id: option.presentation_id,
                product_name: option.product_name,
                presentation_name: option.presentation_name,
                unit_name: option.unit_name,
                quantity: 1,
                unit_price: option.unit_price,
                cost: option.cost,
                base_price: option.base_price ?? option.unit_price,
                is_refill: false,
                refill_price: option.refill_price ?? null,
                refill_component_id: option.refill_component_id ?? null,
                refill_component_name: option.refill_component_name ?? null,
                is_manual_entry: false,
            },
        ]);
        setProductChoice(null);
        setProductInput('');
    };

    const addManualLine = () => {
        setLines((current) => [...current, createEmptyLine()]);
    };

    const handleCreateCustomer = async () => {
        if (String(newCustomer.name || '').trim().length < 2) {
            mostrarError('El nombre del cliente debe tener al menos 2 caracteres.', theme);
            return;
        }

        try {
            setCreatingCustomer(true);
            const payload = {
                name: newCustomer.name.trim(),
                credit_limit: 0,
                discount_percentage: 0,
            };
            if (newCustomer.dni.trim()) payload.dni = newCustomer.dni.trim();
            if (newCustomer.phone.trim()) payload.phone = newCustomer.phone.trim();
            if (newCustomer.address.trim()) payload.address = newCustomer.address.trim();
            if (newCustomer.email.trim()) payload.email = newCustomer.email.trim();

            const response = await Api.post('/customers', payload);
            const created = response.data?.data;
            await refetchCustomers();
            if (created) {
                setSelectedCustomer({ id: created.id, name: created.name });
            }
            setQuickCustomerOpen(false);
            setNewCustomer({ name: '', dni: '', phone: '', address: '', email: '' });
            mostrarExito('Cliente creado correctamente.', theme);
        } catch (error) {
            mostrarError(error.response?.data?.message || error.message || 'No se pudo crear el cliente.', theme);
        } finally {
            setCreatingCustomer(false);
        }
    };

    const handleSave = async () => {
        if (!isOnline) {
            mostrarError('Los presupuestos requieren conexión a internet para guardarse.', theme);
            return;
        }
        if (!selectedCustomer?.id) {
            mostrarError('Seleccione un cliente.', theme);
            return;
        }
        if (lines.length === 0) {
            mostrarError('Agregue al menos un ítem al presupuesto.', theme);
            return;
        }
        const invalidLine = lines.find((line) => (
            !String(line.product_name || '').trim()
            || Number(line.quantity) <= 0
            || ((line.presentation_id || line.is_refill) && !Number.isInteger(Number(line.quantity)))
            || Number(line.unit_price) < 0
        ));
        if (invalidLine) {
            mostrarError('Complete la descripción, una cantidad válida (entera para presentaciones y refill) y un precio válido en todos los ítems.', theme);
            return;
        }
        if (!form.quote_date || !form.valid_until) {
            mostrarError('Complete las fechas del presupuesto.', theme);
            return;
        }
        if (form.valid_until.isBefore(form.quote_date, 'day')) {
            mostrarError('La fecha de validez no puede ser anterior a la fecha del presupuesto.', theme);
            return;
        }

        if (aggregateShortages.length > 0) {
            const shortageList = aggregateShortages.map((shortage) => {
                const unit = stockBaseUnitById.get(Number(shortage.stockId)) || '';
                const available = formatStockValue(shortage.available, unit);
                const requested = formatStockValue(shortage.requested, unit);
                const missing = formatStockValue(shortage.missing, unit);
                return `<li><strong>${escapeHtml(shortage.name)}</strong>: stock actual ${escapeHtml(available)}, solicitado ${escapeHtml(requested)}, faltan ${escapeHtml(missing)}</li>`;
            }).join('');

            const result = await mostrarConfirmacion({
                title: 'Stock insuficiente',
                html: `
                    <p>Hay ${aggregateShortages.length === 1 ? '1 producto' : `${aggregateShortages.length} productos`} con stock insuficiente:</p>
                    <ul style="text-align: left; margin: 8px 0 0 16px; padding: 0;">
                        ${shortageList}
                    </ul>
                    <p style="margin-top: 12px;">El presupuesto se puede guardar igual. El stock se volverá a validar al convertirlo en venta.${hasCompositeShortage ? ' Los productos compuestos sin stock deberán producirse antes de convertir.' : ''}</p>
                `,
                icon: 'warning',
                confirmButtonText: 'Guardar igual',
                cancelButtonText: 'Revisar cantidades',
            }, theme);

            if (!result.isConfirmed) return;
        }

        const payload = {
            customer_id: selectedCustomer.id,
            quote_date: form.quote_date.format('YYYY-MM-DD'),
            valid_until: form.valid_until.format('YYYY-MM-DD'),
            status: form.status,
            discount: Number(form.discount) || 0,
            notes: form.notes || null,
            terms: form.terms || null,
            details: lines.map((line) => ({
                stock_id: line.stock_id || null,
                presentation_id: line.presentation_id || null,
                product_name: String(line.product_name || '').trim(),
                presentation_name: line.presentation_name || null,
                unit_name: String(line.unit_name || '').trim() || null,
                quantity: roundQuantity(line.quantity),
                unit_price: roundMoney(line.unit_price),
                cost: line.cost ?? null,
                base_price: roundMoney(line.base_price ?? line.unit_price),
                is_refill: Boolean(line.is_refill),
            })),
        };

        try {
            setSaving(true);
            const response = isEditing
                ? await Api.put(`/quotes/${quote.id}`, payload)
                : await Api.post('/quotes', payload);
            mostrarExito(isEditing ? 'Presupuesto actualizado correctamente.' : 'Presupuesto creado correctamente.', theme);
            if (onSaved) onSaved(response.data?.quote);
            onClose();
        } catch (error) {
            mostrarError(error.response?.data?.message || error.message || 'No se pudo guardar el presupuesto.', theme);
        } finally {
            setSaving(false);
        }
    };

    const renderStockCell = (line) => {
        const stock = stockStatusByLine.get(line.key);

        if (!stock || stock.status === 'not_applicable') {
            return <Typography variant="body2" color="text.secondary">—</Typography>;
        }

        if (loadingProducts) {
            return <Typography variant="body2" color="text.secondary">…</Typography>;
        }

        if (stock.status === 'unavailable' || stock.status === 'unknown' || stock.available === null) {
            const title = stock.status === 'unavailable'
                ? 'Producto o presentación no encontrado en stock'
                : 'No se pudo verificar el stock';
            return (
                <Tooltip title={title}>
                    <Typography
                        variant="body2"
                        color={stockStatusColor(stock.status)}
                        fontWeight={600}
                    >
                        —
                    </Typography>
                </Tooltip>
            );
        }

        const aggregateShortage = shortageByStockId.get(Number(line.stock_id));
        const isShort = stock.status === 'insufficient' || Boolean(aggregateShortage);
        const available = formatStockValue(stock.available, stock.baseUnit);
        const requestedValue = aggregateShortage ? aggregateShortage.requested : stock.requested;
        const requested = formatStockValue(requestedValue, stock.baseUnit);
        const missing = aggregateShortage
            ? Math.max(0, aggregateShortage.requested - aggregateShortage.available)
            : stock.missing;

        return (
            <Tooltip title={`Disponible: ${available}. Solicitado: ${requested}.`}>
                <Box sx={{ minWidth: 0, textAlign: 'center' }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 0.5 }}>
                        {isShort && <WarningAmberIcon fontSize="small" color="error" />}
                        <Typography
                            variant="body2"
                            color={isShort ? 'error.main' : 'success.main'}
                            fontWeight={isShort ? 700 : 600}
                        >
                            {available}
                        </Typography>
                    </Box>
                    {stock.presentationAvailable !== null && stock.presentationAvailable !== undefined && (
                        <Typography variant="caption" color="text.secondary" display="block">
                            ≈ {formatStockQuantity(stock.presentationAvailable)} {stock.presentationAvailable === 1 ? 'presentación' : 'presentaciones'}
                        </Typography>
                    )}
                    {isShort && (
                        <Typography variant="caption" color="error.main" display="block">
                            Faltan {formatStockValue(missing, stock.baseUnit)}{aggregateShortage ? ' en total' : ''}
                        </Typography>
                    )}
                </Box>
            </Tooltip>
        );
    };

    return (
        <>
            <StyledDialog open={open} onClose={onClose} fullWidth maxWidth="lg">
                <DialogTitle sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    {isEditing ? `Editar ${quote.quote_number || 'presupuesto'}` : 'Nuevo presupuesto'}
                    <IconButton onClick={onClose} aria-label="Cerrar">
                        <CloseIcon color="error" />
                    </IconButton>
                </DialogTitle>
                <DialogContent>
                    {!isOnline && (
                        <Alert severity="warning" sx={{ mb: 2 }}>
                            Sin conexión: no se pueden guardar presupuestos.
                        </Alert>
                    )}
                    <LocalizationProvider dateAdapter={AdapterMoment}>
                        <Box
                            sx={{
                                display: 'grid',
                                gridTemplateColumns: { xs: '1fr', md: '2fr 1fr 1fr' },
                                gap: 2,
                                mt: 1,
                            }}
                        >
                            <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
                                <Autocomplete
                                    fullWidth
                                    size="small"
                                    options={customerOptions}
                                    value={selectedCustomer}
                                    getOptionLabel={(option) => option?.name || ''}
                                    isOptionEqualToValue={(option, value) => Number(option.id) === Number(value?.id)}
                                    onChange={(_, value) => setSelectedCustomer(value || { id: 1, name: 'Consumidor Final' })}
                                    renderInput={(params) => (
                                        <StyledTextField {...params} label="Cliente" size="small" />
                                    )}
                                />
                                {canCreateCustomer && (
                                    <IconButton
                                        color="primary"
                                        onClick={() => setQuickCustomerOpen(true)}
                                        title="Crear cliente"
                                    >
                                        <PersonAddIcon />
                                    </IconButton>
                                )}
                            </Box>
                            <StyledDatePicker
                                label="Fecha"
                                value={form.quote_date}
                                onChange={(value) => updateForm('quote_date', value)}
                                format="DD/MM/YYYY"
                                slotProps={{ textField: { size: 'small' } }}
                            />
                            <StyledDatePicker
                                label="Válido hasta"
                                value={form.valid_until}
                                onChange={(value) => updateForm('valid_until', value)}
                                format="DD/MM/YYYY"
                                slotProps={{ textField: { size: 'small' } }}
                            />
                        </Box>
                    </LocalizationProvider>

                    <Divider sx={{ my: 2 }} />

                    <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', mb: 1 }}>
                        <Autocomplete
                            fullWidth
                            size="small"
                            options={productOptions}
                            loading={loadingProducts}
                            value={productChoice}
                            inputValue={productInput}
                            onChange={(_, value) => addProductOption(value)}
                            onInputChange={(_, value) => setProductInput(value)}
                            getOptionLabel={(option) => option?.label || ''}
                            isOptionEqualToValue={(option, value) => option.key === value?.key}
                            renderInput={(params) => (
                                <StyledTextField
                                    {...params}
                                    label="Agregar producto o presentación"
                                    size="small"
                                    placeholder="Buscar por nombre..."
                                />
                            )}
                        />
                        <StyledButton
                            variant="outlined"
                            startIcon={<AddIcon />}
                            onClick={addManualLine}
                            sx={{ whiteSpace: 'nowrap' }}
                        >
                            Línea manual
                        </StyledButton>
                    </Box>

                    <Box sx={{ overflowX: 'auto' }}>
                        <Box
                            sx={{
                                display: 'grid',
                                gridTemplateColumns: 'minmax(220px, 2.2fr) 90px 90px 90px 120px 130px 120px 40px',
                                gap: 1,
                                alignItems: 'center',
                                px: 1,
                                py: 0.75,
                                borderBottom: `1px solid ${theme.palette.divider}`,
                            }}
                        >
                            <Typography variant="caption" color="text.secondary">Descripción</Typography>
                            <Typography variant="caption" color="text.secondary">Unidad</Typography>
                            <Typography variant="caption" color="text.secondary">Cantidad</Typography>
                            <Tooltip title="El cliente trae el envase y se cobra el precio refill.">
                                <Typography variant="caption" color="text.secondary" align="center">Trae envase</Typography>
                            </Tooltip>
                            <Tooltip title="Stock disponible en unidades base">
                                <Typography variant="caption" color="text.secondary" align="center">Stock actual</Typography>
                            </Tooltip>
                            <Typography variant="caption" color="text.secondary">Precio unit.</Typography>
                            <Typography variant="caption" color="text.secondary" align="right">Subtotal</Typography>
                            <span />
                        </Box>
                        {lines.length === 0 ? (
                            <Box sx={{ py: 4, textAlign: 'center', color: 'text.secondary' }}>
                                <Typography variant="body2">Agregue productos o una línea manual.</Typography>
                            </Box>
                        ) : lines.map((line) => (
                            <Box
                                key={line.key}
                                sx={{
                                    display: 'grid',
                                    gridTemplateColumns: 'minmax(220px, 2.2fr) 90px 90px 90px 120px 130px 120px 40px',
                                    gap: 1,
                                    alignItems: 'center',
                                    px: 1,
                                    py: 0.75,
                                    borderBottom: `1px solid ${theme.palette.divider}`,
                                }}
                            >
                                <Box>
                                    {line.is_manual_entry ? (
                                        <StyledTextField
                                            size="small"
                                            value={line.product_name}
                                            onChange={(event) => updateLine(line.key, 'product_name', event.target.value)}
                                            placeholder="Descripción del ítem"
                                        />
                                    ) : (
                                        <>
                                            <Typography variant="body2" fontWeight={600}>{line.product_name}</Typography>
                                            {line.presentation_name && (
                                                <Typography variant="caption" color="text.secondary">
                                                    {line.presentation_name}
                                                </Typography>
                                            )}
                                            {line.is_refill && (
                                                <Typography variant="caption" color="info.main" fontWeight={700} display="block">
                                                    Refill — trae envase{line.refill_component_name ? ` (${line.refill_component_name})` : ''}
                                                </Typography>
                                            )}
                                        </>
                                    )}
                                </Box>
                                {line.is_manual_entry ? (
                                    <StyledTextField
                                        size="small"
                                        value={line.unit_name}
                                        onChange={(event) => updateLine(line.key, 'unit_name', event.target.value)}
                                        placeholder="Unidad"
                                    />
                                ) : (
                                    <Typography variant="body2">{line.unit_name || '-'}</Typography>
                                )}
                                <StyledTextField
                                    size="small"
                                    type="number"
                                    value={line.quantity}
                                    onChange={(event) => updateLine(line.key, 'quantity', event.target.value)}
                                    inputProps={{ min: 0, step: (line.presentation_id || line.is_refill) ? '1' : '0.001' }}
                                />
                                <Box sx={{ minWidth: 0, textAlign: 'center' }}>
                                    {(line.is_refill || getLineRefillAvailability(line)) ? (
                                        <Tooltip
                                            title={line.is_refill
                                                ? 'El cliente trae el envase. Destildá para cobrar el precio normal.'
                                                : 'El cliente trae el envase; se cobra el precio refill.'}
                                        >
                                            <Checkbox
                                                size="small"
                                                checked={Boolean(line.is_refill)}
                                                onChange={(event) => toggleLineRefill(line.key, event.target.checked)}
                                            />
                                        </Tooltip>
                                    ) : (
                                        <Typography variant="body2" color="text.secondary">—</Typography>
                                    )}
                                </Box>
                                <Box sx={{ minWidth: 0, textAlign: 'center' }}>
                                    {renderStockCell(line)}
                                </Box>
                                <StyledTextField
                                    size="small"
                                    type="number"
                                    value={line.unit_price}
                                    onChange={(event) => updateLine(line.key, 'unit_price', event.target.value)}
                                    inputProps={{ min: 0, step: '0.01' }}
                                />
                                <Typography variant="body2" fontWeight={600} align="right">
                                    {roundMoney((Number(line.quantity) || 0) * (Number(line.unit_price) || 0)).toLocaleString('es-AR', { style: 'currency', currency: 'ARS' })}
                                </Typography>
                                <IconButton size="small" color="error" onClick={() => removeLine(line.key)}>
                                    <DeleteIcon fontSize="small" />
                                </IconButton>
                            </Box>
                        ))}
                    </Box>

                    {aggregateShortages.length > 0 && (
                        <Alert severity="warning" sx={{ mt: 2 }}>
                            Hay {aggregateShortages.length === 1 ? '1 producto' : `${aggregateShortages.length} productos`} con stock insuficiente. Se puede guardar el presupuesto igual; el stock se volverá a validar al convertirlo en venta.{hasCompositeShortage ? ' Los compuestos sin stock deberán producirse antes de convertir.' : ''}
                        </Alert>
                    )}

                    <Box
                        sx={{
                            display: 'grid',
                            gridTemplateColumns: { xs: '1fr', md: '1fr 320px' },
                            gap: 2,
                            mt: 2,
                        }}
                    >
                        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
                            <StyledTextField
                                label="Notas"
                                value={form.notes}
                                onChange={(event) => updateForm('notes', event.target.value)}
                                multiline
                                minRows={2}
                            />
                            <StyledTextField
                                label="Condiciones"
                                value={form.terms}
                                onChange={(event) => updateForm('terms', event.target.value)}
                                multiline
                                minRows={2}
                                placeholder="Ej: validez, forma de pago, plazo de entrega..."
                            />
                        </Box>
                        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
                            <StyledTextField
                                select
                                label="Estado"
                                value={form.status}
                                onChange={(event) => updateForm('status', event.target.value)}
                            >
                                <MenuItem value="borrador">Borrador</MenuItem>
                                <MenuItem value="emitido">Emitido</MenuItem>
                            </StyledTextField>
                            <StyledTextField
                                label="Descuento general"
                                type="number"
                                value={form.discount}
                                onChange={(event) => updateForm('discount', event.target.value)}
                                inputProps={{ min: 0, step: '0.01' }}
                            />
                            <Box sx={{ border: `1px solid ${theme.palette.divider}`, borderRadius: 1, p: 1.5 }}>
                                <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
                                    <Typography variant="body2">Subtotal</Typography>
                                    <Typography variant="body2">
                                        {subtotal.toLocaleString('es-AR', { style: 'currency', currency: 'ARS' })}
                                    </Typography>
                                </Box>
                                <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
                                    <Typography variant="body2">Descuento</Typography>
                                    <Typography variant="body2">
                                        - {roundMoney(discount).toLocaleString('es-AR', { style: 'currency', currency: 'ARS' })}
                                    </Typography>
                                </Box>
                                <Divider sx={{ my: 1 }} />
                                <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
                                    <Typography variant="subtitle1" fontWeight={700}>Total</Typography>
                                    <Typography variant="subtitle1" fontWeight={700}>
                                        {total.toLocaleString('es-AR', { style: 'currency', currency: 'ARS' })}
                                    </Typography>
                                </Box>
                            </Box>
                        </Box>
                    </Box>
                </DialogContent>
                <DialogActions>
                    <StyledButton variant="outlined" onClick={onClose} disabled={saving}>
                        Cancelar
                    </StyledButton>
                    <StyledButton variant="contained" onClick={handleSave} disabled={saving || !isOnline}>
                        {saving ? 'Guardando...' : 'Guardar presupuesto'}
                    </StyledButton>
                </DialogActions>
            </StyledDialog>

            <StyledDialog
                open={quickCustomerOpen}
                onClose={() => setQuickCustomerOpen(false)}
                fullWidth
                maxWidth="sm"
            >
                <DialogTitle>Nuevo cliente</DialogTitle>
                <DialogContent>
                    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1.5, mt: 1 }}>
                        <StyledTextField
                            label="Nombre"
                            required
                            value={newCustomer.name}
                            onChange={(event) => setNewCustomer((current) => ({ ...current, name: event.target.value }))}
                            sx={{ gridColumn: { sm: '1 / -1' } }}
                        />
                        <StyledTextField
                            label="DNI / CUIT"
                            value={newCustomer.dni}
                            onChange={(event) => setNewCustomer((current) => ({ ...current, dni: event.target.value }))}
                        />
                        <StyledTextField
                            label="Teléfono"
                            value={newCustomer.phone}
                            onChange={(event) => setNewCustomer((current) => ({ ...current, phone: event.target.value }))}
                        />
                        <StyledTextField
                            label="Dirección"
                            value={newCustomer.address}
                            onChange={(event) => setNewCustomer((current) => ({ ...current, address: event.target.value }))}
                            sx={{ gridColumn: { sm: '1 / -1' } }}
                        />
                        <StyledTextField
                            label="Email"
                            type="email"
                            value={newCustomer.email}
                            onChange={(event) => setNewCustomer((current) => ({ ...current, email: event.target.value }))}
                            sx={{ gridColumn: { sm: '1 / -1' } }}
                        />
                    </Box>
                </DialogContent>
                <DialogActions>
                    <StyledButton variant="outlined" onClick={() => setQuickCustomerOpen(false)} disabled={creatingCustomer}>
                        Cancelar
                    </StyledButton>
                    <StyledButton variant="contained" onClick={handleCreateCustomer} disabled={creatingCustomer}>
                        {creatingCustomer ? 'Creando...' : 'Crear cliente'}
                    </StyledButton>
                </DialogActions>
            </StyledDialog>
        </>
    );
};

export default QuoteFormModal;

QuoteFormModal.propTypes = {
    open: PropTypes.bool.isRequired,
    onClose: PropTypes.func.isRequired,
    onSaved: PropTypes.func.isRequired,
    quote: PropTypes.shape({
        id: PropTypes.oneOfType([PropTypes.number, PropTypes.string]),
        quote_number: PropTypes.string,
        quote_date: PropTypes.string,
        valid_until: PropTypes.string,
        status: PropTypes.string,
        discount: PropTypes.oneOfType([PropTypes.number, PropTypes.string]),
        notes: PropTypes.string,
        terms: PropTypes.string,
        customer_id: PropTypes.oneOfType([PropTypes.number, PropTypes.string]),
        customer_name: PropTypes.string,
        details: PropTypes.arrayOf(PropTypes.object),
    }),
};

import { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import { useTheme } from '@mui/material/styles';
import { Api } from '../api/api';
import validator from 'validator';
import moment from 'moment';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { AdapterMoment } from '@mui/x-date-pickers/AdapterMoment';

import Grid from '@mui/material/Grid';
import {
    Alert,
    Box,
    Typography,
    Paper,
    IconButton,
    InputAdornment,
    Tooltip,
    CircularProgress,
    MenuItem,
    Menu,
    FormControlLabel,
    Checkbox,
    DialogTitle,
    DialogContent,
    DialogActions,
    Divider
} from '@mui/material';
import {
    Edit as EditIcon,
    DeleteForever as DeleteForeverIcon,
    Clear as ClearIcon,
    Print as PrintIcon,
    Close as CloseIcon,
    SaveAs as SaveAsIcon,
    KeyboardArrowDown,
    Addchart as AddchartIcon,
    PlaylistAdd as PlaylistAddIcon
} from '@mui/icons-material';

import { createFilterOptions } from '@mui/material/Autocomplete';
import { StyledAutocomplete } from '../styledComponents/ui/StyledAutocomplete';
import { StyledButton } from '../styledComponents/ui/StyledButton';
import { StyledCard } from '../styledComponents/ui/StyledCard';
import { StyledTextField } from '../styledComponents/ui/StyledTextField';
import { TextFieldWithClear } from '../styledComponents/ui/TextFieldWithClear';
import { StyledDialog } from '../styledComponents/ui/StyledDialog';
import { EnhancedTable } from '../styledComponents/EnhancedTable';
import { NewSupplierModal } from '../styledComponents/NewSupplierModal';
import { StyledDatePicker } from '../styledComponents/ui/StyledDatePicker';
//import { NewProductModal } from '../styledComponents/NewProductModal';

import { useForm } from '../hooks/useForm';
import { UseFetchQuery } from '../hooks/useQuery';
import { useCashRegister } from '../hooks/useCashRegister';
import { confirmAction } from '../functions/ConfirmDelete';
import { mostrarError } from '../functions/MostrarError';
import { mostrarExito } from '../functions/mostrarExito';
import { mostrarCarga } from '../functions/mostrarCarga';
import { manualPaymentMethods } from '../functions/manualPaymentMethods';
import Swal from 'sweetalert2';
import { debounce } from '../functions/Debounce';
import { attachPrintLifecycle } from '../functions/printLifecycle';
import PurchasesManagerSkeleton from '../styledComponents/skeletons/PurchasesManagerSkeleton';

moment.locale('es');

const extractApiError = (error, fallbackMessage) => {
    const responseData = error?.response?.data;
    const data = responseData && typeof responseData === 'object' ? responseData : {};
    const message = typeof responseData === 'string'
        ? responseData
        : data.message || error?.message || fallbackMessage;

    return {
        status: error?.response?.status || 0,
        code: data.code || null,
        data,
        message
    };
};

const buildStockQuantityMap = (items = []) => {
    const quantities = new Map();
    const names = new Map();

    items.forEach(item => {
        const stockId = Number(item.stock_id);
        const quantity = Number(item.totalPerUnits ?? item.quantity ?? 0);
        if (!Number.isFinite(stockId) || stockId <= 0 || !Number.isFinite(quantity) || quantity <= 0) {
            return;
        }
        quantities.set(stockId, Number(((quantities.get(stockId) || 0) + quantity).toFixed(3)));
        if (!names.has(stockId)) {
            names.set(stockId, item.name || item.stock?.name || 'Producto');
        }
    });

    return { quantities, names };
};

const getProductStockChanges = (original, currentItems) => {
    const current = buildStockQuantityMap(currentItems);
    const originalIds = [...original.quantities.keys()];
    const currentIds = [...current.quantities.keys()];
    const sameProductIds = originalIds.length === currentIds.length
        && originalIds.every(stockId => current.quantities.has(stockId));

    if (sameProductIds) {
        return { changed: false, removed: [], added: [] };
    }

    const removed = [];
    const added = [];
    const allIds = new Set([...original.quantities.keys(), ...current.quantities.keys()]);

    for (const stockId of allIds) {
        const oldQuantity = original.quantities.get(stockId) || 0;
        const newQuantity = current.quantities.get(stockId) || 0;
        const diff = Number((newQuantity - oldQuantity).toFixed(3));
        const name = current.names.get(stockId) || original.names.get(stockId) || 'Producto';

        if (diff < 0) {
            removed.push({ stock_id: stockId, name, quantity: Math.abs(diff) });
        } else if (diff > 0) {
            added.push({ stock_id: stockId, name, quantity: diff });
        }
    }

    return { changed: true, removed, added };
};

const PurchasesManager = () => {
    const theme = useTheme();

    // --- Estados para la tabla principal ---
    const [page, setPage] = useState(0);
    const [rowsPerPage, setRowsPerPage] = useState(5);
    const [totalRows, setTotalRows] = useState(0);
    const [filters, handleFilterChange, resetFilters] = useForm({
        factura: '',
        supplier: '',
        startDate: '',
        endDate: '',
        stock_id: ''
    });

    const [facturaInput, setFacturaInput] = useState('');
    const [supplierInput, setSupplierInput] = useState('');

    useEffect(() => {
        const handler = setTimeout(() => {
            if (facturaInput !== filters.factura) {
                handleFilterChange({ target: { name: 'factura', value: facturaInput } });
                setPage(0);
            }
        }, 500);
        return () => clearTimeout(handler);
    }, [facturaInput, filters.factura, handleFilterChange]);

    useEffect(() => {
        const handler = setTimeout(() => {
            if (supplierInput !== filters.supplier) {
                handleFilterChange({ target: { name: 'supplier', value: supplierInput } });
                setPage(0);
            }
        }, 500);
        return () => clearTimeout(handler);
    }, [supplierInput, filters.supplier, handleFilterChange]);

    useEffect(() => {
        if (filters.factura === '' && facturaInput !== '') setFacturaInput('');
    }, [filters.factura]);

    useEffect(() => {
        if (filters.supplier === '' && supplierInput !== '') setSupplierInput('');
    }, [filters.supplier]);

    const [barcodeInput, setBarcodeInput] = useState('');
    const [productSearchTerm, setProductSearchTerm] = useState('');

    // --- Estados para el Modal de Compra ---
    const [purchaseModalOpen, setPurchaseModalOpen] = useState(false);
    const [isEditingPurchase, setIsEditingPurchase] = useState(false);
    const [purchaseValues, handlePurchaseInputChange, resetPurchaseForm, , setPurchaseValues] = useForm();
    const [itemValues, handleItemInputChange, resetItemForm, , setItemValues] = useForm();
    const [tempItems, setTempItems] = useState([]);
    const [editingItemIndex, setEditingItemIndex] = useState(null);
    const [selectedProduct, setSelectedProduct] = useState(null);
    const [modalError, setModalError] = useState('');
    const [initialPayment, setInitialPayment] = useState({ amount: '', payment_method: 'efectivo', affect_cash: true });
    const { activeSession } = useCashRegister();

    // --- Estados para la visibilidad de secciones y modales ---
    const [openFilterSection, setOpenFilterSection] = useState(false);

    // --- Estados para otros modales ---
    const [detailsModalOpen, setDetailsModalOpen] = useState(false);
    const [selectedPurchase, setSelectedPurchase] = useState(null);
    const [selectedPurchaseDetails, setSelectedPurchaseDetails] = useState([]);
    const [openNewSupplierModal, setOpenNewSupplierModal] = useState(false);
    const [newSupplierName, setNewSupplierName] = useState('');
    const [openNewProductModal, setOpenNewProductModal] = useState(false);
    const [newProductName, setNewProductName] = useState('');

    // --- Confirmaciones de compras ---
    const [duplicateDialog, setDuplicateDialog] = useState({ open: false, duplicates: [] });
    const [productChangeDialog, setProductChangeDialog] = useState({ open: false, removed: [], added: [] });
    const [deletePaymentsDialog, setDeletePaymentsDialog] = useState({ open: false, purchase: null, payments: [] });
    const [isSavingPurchase, setIsSavingPurchase] = useState(false);
    const [isDeletingPurchase, setIsDeletingPurchase] = useState(false);

    // --- Refs para manejo de foco ---
    const quantityInputRef = useRef(null);
    const barcodeInputRef = useRef(null); // New ref for barcode input
    const barcodeRequestIdRef = useRef(0); // Descarta respuestas viejas de búsqueda por código
    const originalPurchaseItemsRef = useRef({ quantities: new Map(), names: new Map() });

    // --- Estados para la visibilidad de columnas ---
    const [columnVisibility, setColumnVisibility] = useState({
        createdAt: true,
        factura: true,
        supplier: true,
        payment_condition: true,
        cost: true,
        actions: true,
    });
    const [anchorEl, setAnchorEl] = useState(null);

    // --- Cálculos derivados ---
    const totalCost = useMemo(() => {
        return tempItems.reduce((total, item) => total + parseFloat(item.cost || 0), 0);
    }, [tempItems]);

    const initialPaid = useMemo(() => Number(initialPayment.amount) || 0, [initialPayment.amount]);
    const derivedCondition = useMemo(() => {
        if (initialPaid >= totalCost - 0.01 && totalCost > 0) {
            return initialPayment.payment_method === 'cheque' ? 'cheque' : 'contado';
        }
        return 'cuenta corriente';
    }, [initialPaid, totalCost, initialPayment.payment_method]);

    useEffect(() => {
        if (!activeSession) {
            setInitialPayment(prev => prev.affect_cash ? { ...prev, affect_cash: false } : prev);
        }
    }, [activeSession]);

    const debouncedSetProductSearchTerm = useCallback(
        debounce((newValue) => {
            setProductSearchTerm(newValue);
        }, 500), // 500ms de delay
        []
    );

    // --- Queries de datos ---
    const { data: suppliersData, isLoading: isLoadingSuppliers, refetch: refetchSuppliers } = UseFetchQuery('suppliers', '/suppliers', true, 0);
    const { data: stockData, isLoading: isLoadingStock, refetch: reStock } = UseFetchQuery(
        ['stock', productSearchTerm], // La clave de la query debe incluir el término de búsqueda
        `/stock?limit=100&name=${productSearchTerm}&purchasable=true`,
        true,
        0,
        { placeholderData: keepPreviousData } // Mantener datos anteriores mientras se carga
    );
    const products = stockData?.products || [];
    const { data: unitsData, isLoading: isLoadingUnits } = UseFetchQuery('units', '/units', true, 0);

    const purchaseQueryParams = new URLSearchParams({
        page: page + 1,
        limit: rowsPerPage,
        ...(filters.factura && { factura: filters.factura }),
        ...(filters.supplier && { supplier: filters.supplier }),
        ...(filters.startDate && { startDate: filters.startDate }),
        ...(filters.endDate && { endDate: filters.endDate }),
        ...(filters.stock_id && { stock_id: filters.stock_id }),
    }).toString();

    // Igual que en Stock: conserva la pantalla montada mientras se refresca,
    // para no perder el foco de los filtros al buscar.
    const { data: purchasesData, isLoading: isLoadingPurchases, refetch: refetchPurchases } = UseFetchQuery(
        ['purchases', purchaseQueryParams],
        `/purchases?${purchaseQueryParams}`,
        true,
        0,
        { placeholderData: keepPreviousData }
    );

    // --- Funcion para imprimir la compra ---

    const handlePrintPurchase = () => {
        if (!selectedPurchase || !selectedPurchaseDetails || selectedPurchaseDetails.length === 0) {
            mostrarError('No hay datos de compra disponibles para imprimir.', theme);
            return;
        }

        try {
            const currentDate = moment().format('DD/MM/YYYY HH:mm');
            const purchaseDate = moment.utc(selectedPurchase.createdAt).format('DD/MM/YYYY');

            const sanitizeHtml = (str) => {
                if (str == null) return '';
                return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
            };

            const iframe = document.createElement('iframe');
            iframe.style.position = 'absolute';
            iframe.style.width = '0px';
            iframe.style.height = '0px';
            iframe.style.border = 'none';
            iframe.style.visibility = 'hidden';
            document.body.appendChild(iframe);

            let htmlContent = `
            <html>
            <head>
                <title>Detalle de Compra #${selectedPurchase.id}</title>
                <meta charset="UTF-8">
                <style>
                    * { margin: 0; padding: 0; box-sizing: border-box; }
                    body { font-family: 'Segoe UI', Arial, sans-serif; margin: 0; padding: 20px; color: #333; background: #fff; line-height: 1.4; }
                    .purchase-container { max-width: 800px; margin: 0 auto; background: #fff; border: 2px solid #ddd; border-radius: 8px; overflow: hidden; }
                    .purchase-header { background: #f8f9fa; color: #333; padding: 30px; text-align: center; border-bottom: 2px solid #6c757d; }
                    .company-name { font-size: 28px; font-weight: bold; margin-bottom: 8px; color: #6c757d; }
                    .company-details { font-size: 14px; color: #666; margin-bottom: 20px; }
                    .purchase-title { font-size: 24px; font-weight: bold; margin-bottom: 10px; text-transform: uppercase; letter-spacing: 1px; color: #333; }
                    .purchase-number { font-size: 16px; color: #666; margin-bottom: 5px; }
                    .generated-date { font-size: 12px; color: #999; }
                    .purchase-body { padding: 25px; }
                    .info-section { background: #f8f9fa; border-radius: 6px; padding: 20px; margin-bottom: 25px; border-left: 4px solid #6c757d; }
                    .info-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 15px; }
                    .info-item { margin-bottom: 10px; }
                    .info-label { font-weight: 600; color: #555; margin-bottom: 5px; }
                    .info-value { color: #333; font-size: 15px; }
                    .total-highlight { background: #f8f9fa; color: #333; padding: 20px; border-radius: 8px; text-align: center; margin: 20px 0; border: 2px solid #6c757d; }
                    .total-amount { font-size: 28px; font-weight: bold; color: #6c757d; }
                    table { width: 100%; border-collapse: collapse; font-size: 12px; }
                    thead { background: #f8f9fa; border-bottom: 2px solid #6c757d; }
                    th { color: #333; padding: 12px 8px; text-align: left; font-weight: 600; text-transform: uppercase; letter-spacing: 0.5px; border-bottom: 1px solid #ddd; }
                    td { padding: 10px 8px; border-bottom: 1px solid #eee; vertical-align: middle; }
                    tbody tr:nth-child(even) { background-color: #f8f9fa; }
                    .text-right { text-align: right; }
                    .total-row { background: #e9ecef !important; color: #333; font-weight: bold; font-size: 13px; border-top: 2px solid #6c757d; }
                    .total-row td { border-bottom: none; padding: 15px 8px; }
                    .purchase-footer { background: #f8f9fa; padding: 20px; text-align: center; border-top: 2px dashed #ddd; margin-top: 30px; }
                    .footer-info { font-size: 11px; color: #666; line-height: 1.4; }
                    @media print { body { margin: 0; padding: 15px; font-size: 11px; } .purchase-container, .purchase-header, .info-section, .total-highlight, thead, .total-row { -webkit-print-color-adjust: exact; print-color-adjust: exact; } .purchase-container { border: 1px solid #000; } .purchase-header { background: #f8f9fa !important; border-bottom: 1px solid #000 !important; } .info-section { background: #f8f9fa !important; border-left: 2px solid #000 !important; } .total-highlight { background: #f8f9fa !important; border: 1px solid #000 !important; } thead { background: #f8f9fa !important; border-bottom: 1px solid #000 !important; } .total-row { background: #f0f0f0 !important; border-top: 1px solid #000 !important; } table { font-size: 10px; } th { padding: 6px 4px; } td { padding: 5px 4px; } }
                </style>
            </head>
            <body>
                <div class="purchase-container">
                    <div class="purchase-header">
                        <div class="purchase-title">Detalle de Compra</div>
                        <div class="purchase-number">#${selectedPurchase.id}</div>
                        <div class="generated-date">Impreso el ${currentDate}</div>
                    </div>
                    <div class="purchase-body">
                        <div class="info-section"><div class="info-grid"><div><div class="info-item"><div class="info-label">Proveedor:</div><div class="info-value">${sanitizeHtml(selectedPurchase.supplier)}</div></div><div class="info-item"><div class="info-label">Nº de Nota / Factura:</div><div class="info-value">${sanitizeHtml(selectedPurchase.factura)}</div></div></div><div><div class="info-item"><div class="info-label">Fecha de Compra:</div><div class="info-value">${purchaseDate}</div></div><div class="info-item"><div class="info-label">Total de Productos:</div><div class="info-value">${selectedPurchaseDetails.length} items</div></div></div></div></div>
                        <div class="total-highlight"><div style="margin-bottom: 10px; font-size: 16px;">Total de la Compra</div><div class="total-amount">${formatCurrency(selectedPurchase.cost)}</div></div>
                        <h3 style="color: #6c757d; border-bottom: 2px solid #6c757d; padding-bottom: 10px; margin-bottom: 20px;">Detalle de Productos</h3>
                        <div class="table-container"><table><thead><tr><th class="text-left">Producto</th><th class="text-left">Descripción</th><th class="text-center">Cantidad</th><th class="text-right">Costo Unitario</th><th class="text-right">Total</th></tr></thead><tbody>
            `;

            selectedPurchaseDetails.forEach((detail) => {
                htmlContent += `<tr><td class="text-left">${sanitizeHtml(detail.producto)}</td><td class="text-left">${sanitizeHtml(detail.description)}</td><td class="text-center">${formatQuantity(detail.cantidad)}</td><td class="text-right">${detail.precio}</td><td class="text-right">${detail.total}</td></tr>`;
            });

            htmlContent += `<tr class="total-row"><td colspan="4" class="text-right"><strong>TOTAL GENERAL:</strong></td><td class="text-right"><strong>${formatCurrency(selectedPurchase.cost)}</strong></td></tr></tbody></table></div></div>
                <div class="purchase-footer"><div class="footer-info">Documento interno de control de compras | Factura N° ${sanitizeHtml(selectedPurchase.factura)} | Proveedor: ${sanitizeHtml(selectedPurchase.supplier)} | Impreso: ${currentDate}</div></div>
            </div>
            </body>
            </html>`;

            iframe.onload = () => {
                const printLifecycle = attachPrintLifecycle(iframe);
                try {
                    iframe.contentWindow.focus();
                    iframe.contentWindow.print();
                } catch (error) {
                    console.error('Error al intentar imprimir:', error);
                    printLifecycle.cleanup({ restoreFocus: true });
                    mostrarError('No se pudo abrir el diálogo de impresión.', theme);
                }
            };

            const printDocument = iframe.contentDocument || iframe.contentWindow.document;
            printDocument.open();
            printDocument.write(htmlContent);
            printDocument.close();

        } catch (error) {
            console.error("Error al generar el reporte de compra para imprimir:", error);
            mostrarError('No se pudo generar el reporte de compra. Por favor, intente de nuevo.', theme);
        }
    };

    const kilogramoUnitId = useMemo(() => {
        return unitsData?.find(unit => unit.name === 'Kilogramo')?.id;
    }, [unitsData]);

    const isPesableProduct = useMemo(() => {
        return selectedProduct && selectedProduct.units_id === kilogramoUnitId && selectedProduct.tipo_venta === 'pesable';
    }, [selectedProduct, kilogramoUnitId]);

    // --- Mutaciones ---

    // --- Efectos ---
    useEffect(() => {
        if (purchasesData) {
            setTotalRows(purchasesData.pagination?.total || 0);
        }
    }, [purchasesData]);

    useEffect(() => {
        if (Object.hasOwn(itemValues, 'quantity') || Object.hasOwn(itemValues, 'cost')) {
            const totalPerUnits = parseFloat(itemValues.quantity || 0);
            const costPerUnits = (parseFloat(itemValues.cost || 0) / (totalPerUnits || 1));
            setItemValues(prevValues => ({
                ...prevValues,
                totalPerUnits: totalPerUnits,
                costPerUnits: isFinite(costPerUnits) ? costPerUnits.toFixed(3) : 0
            }));
        }
    }, [itemValues.quantity, itemValues.cost]);


    // --- Handlers de UI ---
    const handleOpenPurchaseModal = (purchase = null) => {
        setDuplicateDialog({ open: false, duplicates: [] });
        setProductChangeDialog({ open: false, removed: [], added: [] });

        if (purchase) {
            setIsEditingPurchase(true);
            // Formatear createdAt a YYYY-MM-DD para el formulario (input type="date")
            setPurchaseValues({
                ...purchase,
                createdAt: moment.utc(purchase.createdAt).format('YYYY-MM-DD')
            });
            setInitialPayment({ amount: '', payment_method: 'efectivo', affect_cash: true });
            const mappedItems = (purchase.details || []).map(detail => {
                const product = detail.stock; // The backend now sends the necessary stock info
                const hasLineTotal = detail.line_total !== null && detail.line_total !== undefined && detail.line_total !== '';
                const lineTotal = hasLineTotal
                    ? parseFloat(detail.line_total)
                    : parseFloat(detail.cost || 0) * parseFloat(detail.quantity || 0);

                return {
                    stock_id: detail.stock_id,
                    name: product?.name || 'Producto eliminado',
                    description: product?.description || '',
                    units_id: product?.units_id, // Store necessary fields
                    tipo_venta: product?.tipo_venta, // Store necessary fields
                    cost: Number.isFinite(lineTotal) ? lineTotal : 0,
                    costPerUnits: detail.cost, // Costo por unidad
                    quantity: parseFloat(detail.quantity),
                    totalPerUnits: parseFloat(detail.quantity)
                };
            });
            setTempItems(mappedItems);
            originalPurchaseItemsRef.current = buildStockQuantityMap(mappedItems);
        } else {
            setIsEditingPurchase(false);
            setPurchaseValues({ createdAt: moment().format('YYYY-MM-DD'), supplier_id: null, payment_condition: 'cuenta corriente' });
            setInitialPayment({ amount: '', payment_method: 'efectivo', affect_cash: true });
            resetItemForm();
            setTempItems([]);
            setEditingItemIndex(null);
            setSelectedProduct(null);
            originalPurchaseItemsRef.current = { quantities: new Map(), names: new Map() };
        }
        setModalError('');
        setPurchaseModalOpen(true);
    };

    const handleClosePurchaseModal = useCallback(() => {
        barcodeRequestIdRef.current += 1; // Invalida búsquedas pendientes al cerrar
        setPurchaseModalOpen(false);
        setBarcodeInput(''); // Clear barcode input on modal close
        setProductChangeDialog({ open: false, removed: [], added: [] });
        setDuplicateDialog({ open: false, duplicates: [] });
    }, []);

    const handleShowDetails = (purchase) => {
        setSelectedPurchase(purchase);
        const formattedDetails = (purchase.details || []).map(detail => {
            const hasLineTotal = detail.line_total !== null && detail.line_total !== undefined && detail.line_total !== '';
            const lineTotal = hasLineTotal
                ? parseFloat(detail.line_total)
                : parseFloat(detail.cost || 0) * parseFloat(detail.quantity || 0);

            return {
                id: detail.id,
                producto: detail.stock?.name || 'Producto eliminado',
                description: detail.stock?.description || '',
                cantidad: detail.quantity,
                precio: formatCurrency(detail.cost, 3),
                total: formatCurrency(Number.isFinite(lineTotal) ? lineTotal : 0),
            };
        });
        setSelectedPurchaseDetails(formattedDetails);
        setDetailsModalOpen(true);
    };

    const performDeletePurchase = async (purchase, confirmVoidPayments = false) => {
        if (!purchase || isDeletingPurchase) return;
        setIsDeletingPurchase(true);
        mostrarCarga(
            confirmVoidPayments ? 'Anulando pagos y eliminando compra...' : 'Eliminando compra...',
            theme
        );

        try {
            const response = await Api.delete(`/delPurchase/${purchase.id}`, {
                data: confirmVoidPayments ? { confirmVoidPayments: true } : {}
            });
            Swal.close();
            await Promise.allSettled([refetchPurchases(), reStock()]);
            mostrarExito(response.data?.message || 'Compra eliminada con éxito!', theme);
        } catch (error) {
            Swal.close();
            const apiError = extractApiError(error, 'Hubo un error al eliminar la compra.');
            if (
                apiError.status === 409
                && apiError.code === 'PURCHASE_ACTIVE_PAYMENTS_CONFIRMATION_REQUIRED'
                && apiError.data?.canVoidAndDelete
            ) {
                setDeletePaymentsDialog({
                    open: true,
                    purchase,
                    payments: Array.isArray(apiError.data.payments) ? apiError.data.payments : []
                });
                return;
            }
            mostrarError(apiError.message, theme);
        } finally {
            setIsDeletingPurchase(false);
        }
    };

    const handleDeletePurchase = (purchase) => {
        confirmAction(async () => {
            await performDeletePurchase(purchase, false);
        }, () => {}, '¿Estás seguro de eliminar esta compra?', theme);
    };

    const handleConfirmVoidPaymentsAndDelete = async () => {
        const purchase = deletePaymentsDialog.purchase;
        setDeletePaymentsDialog({ open: false, purchase: null, payments: [] });
        if (purchase) {
            await performDeletePurchase(purchase, true);
        }
    };

    // Al cambiar de producto se limpian los campos del ítem para no arrastrar
    // cantidad/costo del producto anterior.
    const handleProductSelection = useCallback((product) => {
        barcodeRequestIdRef.current += 1; // Invalida búsquedas por código pendientes
        setSelectedProduct(product || null);
        if (!product) {
            resetItemForm();
            return;
        }
        setItemValues({
            stock_id: product.id,
            name: product.name,
            description: product.description,
            ...(product.tipo_venta !== 'pesable' ? { quantity: 1 } : {}),
        });
    }, [resetItemForm, setItemValues]);

    const handleBarcodeSearch = useCallback(async (barcode) => {
        const requestId = ++barcodeRequestIdRef.current;
        const cleanBarcode = typeof barcode === 'string' ? barcode.trim() : '';

        if (!cleanBarcode) {
            handleProductSelection(null);
            setModalError('');
            return;
        }

        try {
            const { data: product } = await Api.get(`/stock/barcode/${cleanBarcode}?purchasable=true`);
            if (requestId !== barcodeRequestIdRef.current) return; // Llegó una respuesta vieja

            handleProductSelection(product);
            setModalError('');
            if (product) {
                setProductSearchTerm(product.name); // Update search term to ensure product is in options
                // Focus on the quantity input field (assuming it exists and is correctly referenced)
                if (quantityInputRef.current) {
                    quantityInputRef.current.focus();
                }
            }
        } catch (error) {
            if (requestId !== barcodeRequestIdRef.current) return; // Llegó una respuesta vieja
            console.error('Error al buscar producto por código de barras:', error);
            handleProductSelection(null);
            if (error.response?.status === 404) {
                setModalError('Producto no encontrado con este código de barras. Por favor, agregue el producto en el módulo de Stock.');
            } else {
                setModalError('Error al buscar producto: ' + (error.response?.data?.message || 'Error desconocido'));
            }
        }
    }, [handleProductSelection, quantityInputRef]);

    const debouncedSearchRef = useRef(debounce((barcode) => handleBarcodeSearch(barcode), 750));

    const handleBarcodeInputChange = useCallback((e) => {
        const newBarcode = e.target.value;
        barcodeRequestIdRef.current += 1; // Invalida cualquier búsqueda en curso
        setBarcodeInput(newBarcode);
        debouncedSearchRef.current(newBarcode); // Call the debounced function from useRef
    }, [debouncedSearchRef]);

    const handleBarcodeKeyDown = useCallback((e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            debouncedSearchRef.current.cancel(); // Cancel any pending debounced calls
            handleBarcodeSearch(e.target.value); // Use e.target.value for immediate search
        }
    }, [handleBarcodeSearch, debouncedSearchRef]);

    // --- Handlers para Items del Modal ---
    const handleAddItem = () => {
        // Crear una copia de los valores para poder modificarlos
        let processedItemValues = { ...itemValues };

        let isValid = false;
        const { quantity, cost } = processedItemValues;
        isValid = selectedProduct && validator.isNumeric((quantity || '').toString()) && quantity > 0 && validator.isNumeric((cost || '').toString()) && cost > 0;

        if (!isValid) {
            setModalError('Por favor, comprueba los campos del item. Producto, Cantidad y Costo son requeridos y deben ser mayores a 0.');
            return;
        }

        // Conservar el total exacto ingresado por el usuario
        processedItemValues.cost = parseFloat(processedItemValues.cost);

        // Usar los valores procesados para crear el nuevo item
        const newItem = { ...processedItemValues, name: selectedProduct.name, description: selectedProduct.description };

        if (editingItemIndex !== null) {
            const updatedItems = [...tempItems];
            updatedItems[editingItemIndex] = newItem;
            setTempItems(updatedItems);
            setEditingItemIndex(null);
        } else {
            setTempItems([...tempItems, newItem]);
        }
        resetItemForm();
        setSelectedProduct(null);
        setModalError('');
        setBarcodeInput(''); // Clear barcode input after adding item
    };

    const handleEditItem = (index) => {
        const item = tempItems[index];
        setEditingItemIndex(index);
        setItemValues(item);
        setBarcodeInput('');

        // Re-construct the product object from the item itself,
        // which now contains all necessary info.
        const product = {
            id: item.stock_id,
            name: item.name,
            description: item.description,
            units_id: item.units_id,
            tipo_venta: item.tipo_venta
        };
        setSelectedProduct(product);
    };

    const handleDeleteItem = (index) => {
        setTempItems(tempItems.filter((_, i) => i !== index));
        if (editingItemIndex === index) {
            setEditingItemIndex(null);
            resetItemForm();
            setSelectedProduct(null);
        } else if (editingItemIndex !== null && editingItemIndex > index) {
            setEditingItemIndex(editingItemIndex - 1);
        }
    };

    const handleSavePurchase = async (options = {}) => {
        if (isSavingPurchase) return;

        if (tempItems.length === 0) {
            setModalError('Debes agregar al menos un item a la compra.');
            return;
        }

        const { createdAt, factura, supplier, supplier_id } = purchaseValues;
        if (!createdAt) {
            setModalError('Por favor, selecciona la fecha de la compra.');
            return;
        }
        if (!supplier_id) {
            setModalError('Por favor, selecciona un proveedor.');
            return;
        }

        const finalFactura = factura?.trim() || 'S/N';
        const finalSupplier = supplier?.trim() || '';

        // Validación de la fecha
        const purchaseDate = moment(createdAt, 'YYYY-MM-DD', true); // Volver a YYYY-MM-DD
        if (!purchaseDate.isValid() || purchaseDate.year() < 2000) {
            setModalError('La fecha de la factura no es válida. Por favor, usa el formato AAAA-MM-DD y un año razonable.'); // Actualizar mensaje
            return;
        }
        if (purchaseDate.isAfter(moment())) {
            setModalError('La fecha de la factura no puede ser en el futuro.');
            return;
        }

        const paymentAmount = Number(initialPayment.amount) || 0;
        if (!isEditingPurchase && paymentAmount < 0) {
            setModalError('El pago inicial no puede ser negativo.');
            return;
        }
        if (!isEditingPurchase && paymentAmount > totalCost + 0.01) {
            setModalError('El pago inicial no puede superar el total de la compra.');
            return;
        }
        if (!isEditingPurchase && paymentAmount > 0 && !supplier_id) {
            setModalError('Para registrar un pago inicial debe seleccionar un proveedor registrado.');
            return;
        }

        if (isEditingPurchase && !options.productChangeConfirmed) {
            const changes = getProductStockChanges(originalPurchaseItemsRef.current, tempItems);
            if (changes.changed) {
                setModalError('');
                setProductChangeDialog({
                    open: true,
                    removed: changes.removed,
                    added: changes.added
                });
                return;
            }
        }

        setModalError('');
        setIsSavingPurchase(true);
        mostrarCarga('Guardando Compra...', theme);

        const purchaseData = {
            ...purchaseValues,
            factura: finalFactura,
            supplier: finalSupplier,
            supplier_id,
            cost: totalCost,
            ...(options.confirmDuplicate ? { confirmDuplicate: true } : {}),
            ...(isEditingPurchase ? {} : {
                payment_condition: derivedCondition,
                initial_payments: paymentAmount > 0 ? [{
                    amount: paymentAmount,
                    payment_method: initialPayment.payment_method,
                    notes: ''
                }] : [],
                cash_session_id: initialPayment.payment_method === 'efectivo' && initialPayment.affect_cash && activeSession?.id
                    ? activeSession.id
                    : null,
                affect_cash: initialPayment.affect_cash
            }),
            tempValues: tempItems.map(item => ({
                stock_id: item.stock_id,
                totalPerUnits: item.totalPerUnits,
                costPerUnits: parseFloat(item.costPerUnits),
                lineTotal: parseFloat(item.cost)
            }))
        };

        try {
            if (isEditingPurchase) {
                await Api.put(`/purchases/${purchaseValues.id}`, purchaseData);
            } else {
                await Api.post('/purchases/full', purchaseData);
            }

            await Promise.allSettled([refetchPurchases(), reStock()]);
            Swal.close();
            mostrarExito('Compra guardada con éxito!', theme);

            resetPurchaseForm();
            resetItemForm();
            setTempItems([]);
            setEditingItemIndex(null);
            setSelectedProduct(null);
            setModalError('');
            setDuplicateDialog({ open: false, duplicates: [] });
            originalPurchaseItemsRef.current = { quantities: new Map(), names: new Map() };
            handleClosePurchaseModal();

        } catch (error) {
            Swal.close();
            const apiError = extractApiError(error, 'Hubo un error al guardar la compra.');
            console.error('handleSavePurchase: Caught an error!', error);

            if (apiError.status === 409 && apiError.code === 'DUPLICATE_PURCHASE_CONFIRMATION_REQUIRED') {
                setModalError('');
                setDuplicateDialog({
                    open: true,
                    duplicates: Array.isArray(apiError.data.duplicates) ? apiError.data.duplicates : []
                });
                return;
            }

            setModalError(apiError.message);
        } finally {
            setIsSavingPurchase(false);
        }
    };

    const handleConfirmProductChange = async () => {
        setProductChangeDialog({ open: false, removed: [], added: [] });
        await handleSavePurchase({ productChangeConfirmed: true });
    };

    const handleCancelProductChange = () => {
        setProductChangeDialog({ open: false, removed: [], added: [] });
    };

    const handleConfirmDuplicate = async () => {
        setDuplicateDialog({ open: false, duplicates: [] });
        await handleSavePurchase({ confirmDuplicate: true, productChangeConfirmed: true });
    };

    const handleCancelDuplicate = () => {
        setDuplicateDialog({ open: false, duplicates: [] });
    };

    // --- Columnas y formato ---
    // Sin useMemo: los handlers capturan estado que se actualiza, y una lista
    // memorizada con [] dejaría closures viejos.
    const allColumns = [
        { id: 'createdAt', label: 'Fecha', align: 'center', valueGetter: ({ row }) => moment.utc(row.createdAt).format('DD/MM/YYYY') },
        { id: 'factura', label: 'Nota / Factura', align: 'center' },
        { id: 'supplier', label: 'Proveedor', align: 'center' },
        { id: 'payment_condition', label: 'Condición', align: 'center' },
        { id: 'cost', label: 'Total', align: 'center', valueGetter: ({ row }) => formatCurrency(row.cost) },
        {
            id: 'actions', label: 'Acciones', align: 'center', valueGetter: ({ row }) => (
                <>
                    <Tooltip title='Ver Detalle'>
                        <IconButton size='small' color='secondary' onClick={() => handleShowDetails(row)}>
                            <AddchartIcon fontSize='small' />
                        </IconButton>
                    </Tooltip>
                    <Tooltip title='Editar Compra'>
                        <IconButton size='small' color='info' onClick={() => handleOpenPurchaseModal(row)}>
                            <EditIcon fontSize='small' />
                        </IconButton>
                    </Tooltip>
                    <Tooltip title='Eliminar Compra'>
                        <IconButton size='small' color='warning' onClick={() => handleDeletePurchase(row)} disabled={isDeletingPurchase}>
                            <DeleteForeverIcon fontSize='small' />
                        </IconButton>
                    </Tooltip>
                </>
            )
        },
    ];

    const itemsColumns = [
        { id: 'name', label: 'Producto', align: 'center' },
        { id: 'totalPerUnits', label: 'Cantidad', align: 'center', valueGetter: ({ row }) => formatQuantity(row.totalPerUnits) },
        { id: 'cost', label: 'Costo Total', align: 'center', valueGetter: ({ row }) => formatCurrency(row.cost) },
        { id: 'actions', label: 'Acciones', align: 'center' },
    ];

    const detailColumns = [
        { id: 'producto', label: 'Producto', align: 'left' },
        { id: 'description', label: 'Descripción', align: 'left' },
        { id: 'cantidad', label: 'Cantidad', align: 'center' },
        { id: 'precio', label: 'Costo Unitario', align: 'right' },
        { id: 'total', label: 'Total', align: 'right' },
    ];

    const visibleColumns = allColumns.filter(col => columnVisibility[col.id]);

    const formatCurrency = (value, decimals = 2) => {
        const num = parseFloat(value);
        if (isNaN(num)) return '';
        return num.toLocaleString('es-AR', {
            style: 'currency',
            currency: 'ARS',
            minimumFractionDigits: decimals,
            maximumFractionDigits: decimals
        });
    };

    const formatQuantity = (value, decimals = 2) => {
        const num = parseFloat(value);
        if (isNaN(num)) return '';
        return num.toFixed(decimals);
    };

    const handlePageChange = (event, newPage) => setPage(newPage);
    const handleRowsPerPageChange = (event) => {
        setRowsPerPage(parseInt(event.target.value, 10));
        setPage(0);
    };

    const isLoading = isLoadingPurchases || isLoadingSuppliers || isLoadingStock;

    const isInitialLoading = !purchasesData && isLoadingPurchases;

    if (isInitialLoading) {
        return <PurchasesManagerSkeleton />;
    }

    return (
        <Box sx={{ p: 1 }}>
            <Paper elevation={3} sx={{ p: { xs: 2, sm: 3 }, mb: 3, mt: 2, background: (theme) => theme.palette.background.componentHeaderBackground, color: theme.palette.primary.contrastText }}>
                <Grid container justifyContent="space-between" alignItems="center">
                    <Grid>
                        <Typography variant="h4" gutterBottom>Gestión de Compras</Typography>
                        <Typography variant="body1" sx={{ opacity: 0.9 }}>Administra las compras de tu negocio</Typography>
                    </Grid>
                    <Grid>
                        <StyledButton variant="outlined" onClick={() => handleOpenPurchaseModal()} startIcon={<SaveAsIcon />}>
                            Nueva Compra
                        </StyledButton>
                    </Grid>
                </Grid>
            </Paper>

            <StyledCard sx={{ p: 2, mb: 3 }}>
                <Grid container justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
                    <Typography variant="h6">Filtros de Búsqueda</Typography>
                    <IconButton disableRipple size="small" onClick={() => setOpenFilterSection(!openFilterSection)} sx={{ p: 0 }}>
                        <KeyboardArrowDown sx={{ transition: '0.5s', transform: openFilterSection ? 'rotate(-180deg)' : 'rotate(0)', backgroundColor: 'primary.main', color: 'primary.contrastText', borderRadius: '50%' }} />
                    </IconButton>
                </Grid>
                <Box sx={{ height: openFilterSection ? 'auto' : 0, overflow: 'hidden', transition: 'height 0.3s ease-in-out' }}>
                    <LocalizationProvider dateAdapter={AdapterMoment}>
                        <Grid container spacing={2} justifyContent="center" alignItems="flex-start">
                            <Grid xs={12}>
                                <Box sx={{ border: `1px solid ${theme.palette.divider}`, borderRadius: 1, p: 2, height: '100%', backgroundColor: theme.palette.background.paper }}>
                                    <Typography variant="subtitle1" gutterBottom>Filtrar Tabla</Typography>
                                    <Grid container spacing={2}>
                                        <Grid xs={12} sm={6} md={3}><StyledTextField label="Nº de Nota / Factura" name="factura" value={facturaInput} onChange={(e) => setFacturaInput(e.target.value)} InputProps={{ startAdornment: <InputAdornment position="start"><IconButton onClick={() => setFacturaInput('')}><ClearIcon color='error' /></IconButton></InputAdornment> }} /></Grid>
                                        <Grid xs={12} sm={6} md={3}><StyledTextField label="Proveedor" name="supplier" value={supplierInput} onChange={(e) => setSupplierInput(e.target.value)} InputProps={{ startAdornment: <InputAdornment position="start"><IconButton onClick={() => setSupplierInput('')}><ClearIcon color='error' /></IconButton></InputAdornment> }} /></Grid>
                                        <Grid xs={12} sm={6} md={3}><StyledDatePicker
                                            label="Fecha Inicio"
                                            value={filters.startDate ? moment(filters.startDate) : null}
                                            onChange={(newValue) => {
                                                handleFilterChange({ target: { name: 'startDate', value: newValue ? newValue.format('YYYY-MM-DD') : '' } });
                                                setPage(0);
                                            }}
                                            format="DD/MM/YYYY"
                                            slotProps={{
                                                textField: {
                                                    InputProps: {
                                                        startAdornment: (
                                                            <InputAdornment position="start">
                                                                <IconButton size='small' onClick={() => {
                                                                    handleFilterChange({ target: { name: 'startDate', value: '' } });
                                                                    setPage(0);
                                                                }}>
                                                                    <ClearIcon fontSize='small' color='error' />
                                                                </IconButton>
                                                            </InputAdornment>
                                                        )
                                                    }
                                                }
                                            }}
                                        /></Grid>
                                        <Grid xs={12} sm={6} md={3}><StyledDatePicker
                                            label="Fecha Fin"
                                            value={filters.endDate ? moment(filters.endDate) : null}
                                            onChange={(newValue) => {
                                                handleFilterChange({ target: { name: 'endDate', value: newValue ? newValue.format('YYYY-MM-DD') : '' } });
                                                setPage(0);
                                            }}
                                            format="DD/MM/YYYY"
                                            slotProps={{
                                                textField: {
                                                    InputProps: {
                                                        startAdornment: (
                                                            <InputAdornment position="start">
                                                                <IconButton size='small' onClick={() => {
                                                                    handleFilterChange({ target: { name: 'endDate', value: '' } });
                                                                    setPage(0);
                                                                }}>
                                                                    <ClearIcon fontSize='small' color='error' />
                                                                </IconButton>
                                                            </InputAdornment>
                                                        )
                                                    }
                                                }
                                            }}
                                        /></Grid>
                                        <Grid xs={12} sm={6} md={4}><StyledAutocomplete
                                            options={products || []}
                                            getOptionLabel={(option) => (typeof option === 'string' ? option : option?.name || '')}
                                            getOptionKey={(option) => option.id}
                                            isOptionEqualToValue={(option, value) => option?.id === value?.id} onChange={(event, value) => { handleFilterChange({ target: { name: 'stock_id', value: value ? value.id : '' } }); setPage(0); }}
                                            onInputChange={(event, newInputValue) => {
                                                debouncedSetProductSearchTerm(newInputValue);
                                            }}
                                            loading={isLoadingStock}
                                            filterOptions={(x) => x}
                                            value={products.find(p => p.id === filters.stock_id) || null}
                                            renderInput={(params) => (<StyledTextField {...params} label="Filtrar por producto contenido" InputProps={{ ...params.InputProps, startAdornment: <InputAdornment position="start"><IconButton onClick={() => handleFilterChange({ target: { name: 'stock_id', value: '' } })}><ClearIcon color='error' /></IconButton></InputAdornment>, endAdornment: (<>{isLoadingStock ? <CircularProgress color="inherit" size={20} /> : null}{params.InputProps.endAdornment}</>) }} />)}
                                        /></Grid>
                                        <Grid xs={12} sm={6} md={4} sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}><StyledButton variant="outlined" color="secondary" onClick={() => { resetFilters(); setPage(0); }}>Limpiar Filtros</StyledButton></Grid>
                                    </Grid>
                                </Box>
                            </Grid>
                        </Grid>
                    </LocalizationProvider>
                </Box>
            </StyledCard>

            <StyledCard sx={{ p: 2 }}>
                <Grid container justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
                    <Grid><Typography variant="h6" gutterBottom>Listado de Compras</Typography></Grid>
                    <Grid><StyledButton aria-controls="columns-menu" aria-haspopup="true" onClick={(event) => setAnchorEl(event.currentTarget)} variant="outlined">Mostrar/Ocultar Columnas</StyledButton><Menu id="columns-menu" anchorEl={anchorEl} keepMounted open={Boolean(anchorEl)} onClose={() => setAnchorEl(null)}>{allColumns.map((column) => (column.id !== 'actions' && (<MenuItem key={column.id}><FormControlLabel control={<Checkbox checked={!!columnVisibility[column.id]} onChange={(event) => { setColumnVisibility({ ...columnVisibility, [column.id]: event.target.checked, }); }} />} label={column.label} /></MenuItem>)))}</Menu></Grid>
                </Grid>
                <EnhancedTable columns={visibleColumns} data={purchasesData?.rows || []} loading={isLoading} count={totalRows} page={page} rowsPerPage={rowsPerPage} onPageChange={handlePageChange} onRowsPerPageChange={handleRowsPerPageChange} />
            </StyledCard>

            <StyledDialog open={purchaseModalOpen} onClose={handleClosePurchaseModal} maxWidth="xl" fullWidth>
                <DialogTitle sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', backgroundColor: 'background.dialog', color: 'text.primary' }}>
                    {isEditingPurchase ? 'Editar Compra' : 'Nueva Compra'}
                    <IconButton onClick={handleClosePurchaseModal}><CloseIcon color="error" /></IconButton>
                </DialogTitle>
                <DialogContent sx={{ p: 0, backgroundColor: 'background.paper' }}>
                    <Box sx={{ backgroundColor: 'background.dialog', p: 3 }}>
                        {modalError && <Alert severity="error" sx={{ mb: 2 }}>{modalError}</Alert>}
                        <Grid container spacing={2} sx={{ mt: 0 }} justifyContent="center">
                            <Grid size={{ xs: 12, md: 3 }}>
                                <LocalizationProvider dateAdapter={AdapterMoment}>
                                    <StyledDatePicker
                                        label="Fecha"
                                        value={purchaseValues.createdAt ? moment(purchaseValues.createdAt) : null}
                                        onChange={(newValue) => {
                                            handlePurchaseInputChange({ target: { name: 'createdAt', value: newValue ? newValue.format('YYYY-MM-DD') : '' } });
                                        }}
                                        format="DD/MM/YYYY"
                                        slotProps={{
                                            textField: {
                                                InputProps: {
                                                    startAdornment: (
                                                        <InputAdornment position="start">
                                                            <IconButton size='small' onClick={() => handlePurchaseInputChange({ target: { name: 'createdAt', value: '' } })}>
                                                                <ClearIcon fontSize='small' color='error' />
                                                            </IconButton>
                                                        </InputAdornment>
                                                    )
                                                }
                                            }
                                        }}
                                    />
                                </LocalizationProvider>
                            </Grid>
                            <Grid size={{ xs: 12, md: 3 }}>
                                <TextFieldWithClear
                                    fullWidth
                                    label="Nº de Nota / Factura (Opcional)"
                                    name="factura"
                                    value={purchaseValues.factura || ''}
                                    onChange={handlePurchaseInputChange}
                                    onClear={() => handlePurchaseInputChange({ target: { name: 'factura', value: '' } })}
                                />
                            </Grid>
                            <Grid size={{ xs: 12, md: 6 }}>
                                <StyledAutocomplete
                                    freeSolo
                                    options={suppliersData || []}
                                    getOptionLabel={(option) => {
                                        if (typeof option === 'string') {
                                            return option;
                                        }
                                        if (option.inputValue) {
                                            return option.nombre;
                                        }
                                        return option.nombre || '';
                                    }}
                                    value={suppliersData?.find(s => (purchaseValues.supplier_id && Number(s.id) === Number(purchaseValues.supplier_id)) || s.nombre === purchaseValues.supplier) || null}
                                    onChange={(event, newValue) => {
                                        if (typeof newValue === 'string') {
                                            setNewSupplierName(newValue);
                                            setOpenNewSupplierModal(true);
                                        } else if (newValue && newValue.inputValue) {
                                            setNewSupplierName(newValue.inputValue);
                                            setOpenNewSupplierModal(true);
                                        } else {
                                            setPurchaseValues(prev => ({
                                                ...prev,
                                                supplier: newValue?.nombre || '',
                                                supplier_id: newValue?.id || null
                                            }));
                                        }
                                    }}
                                    filterOptions={(options, params) => {
                                        const filtered = createFilterOptions({
                                            stringify: option => option.nombre,
                                        })(options, params);

                                        const { inputValue } = params;
                                        const isExisting = options.some((option) => inputValue === option.nombre);
                                        if (inputValue !== '' && !isExisting) {
                                            filtered.push({
                                                inputValue: inputValue,
                                                nombre: `Agregar "${inputValue}"`,
                                            });
                                        }

                                        return filtered;
                                    }}
                                    renderInput={(params) => <TextFieldWithClear {...params} label="Proveedor" required onClear={() => setPurchaseValues(prev => ({ ...prev, supplier: '', supplier_id: null }))} />}
                                    renderOption={(props, option) => {
                                        const { key, ...rest } = props;
                                        return <li key={key} {...rest}>{option.nombre}</li>;
                                    }}
                                />
                            </Grid>
                        </Grid>
                        <Divider sx={{ my: 3 }}>Añadir Items</Divider>
                        <Grid container spacing={2} justifyContent="center">
                            <Grid xs={12} md={6} lg={4}>
                                <TextFieldWithClear
                                    fullWidth
                                    label="Código de Barras"
                                    type="text"
                                    name="barcode"
                                    value={barcodeInput}
                                    onChange={handleBarcodeInputChange}
                                    onKeyDown={handleBarcodeKeyDown}
                                    onClear={() => {
                                        setBarcodeInput('');
                                        setSelectedProduct(null);
                                        resetItemForm();
                                        setModalError('');
                                        // Explicitly call handleBarcodeSearch with an empty string
                                        // to trigger the reset logic in the search function.
                                        handleBarcodeSearch('');
                                    }}
                                    inputRef={barcodeInputRef}
                                />
                            </Grid>
                            <Grid xs={12} md={6} lg={4}>
                                <StyledAutocomplete
                                    options={products || []}
                                    value={selectedProduct}
                                    onChange={(e, newValue) => {
                                        handleProductSelection(newValue);
                                    }}
                                    onInputChange={(event, newInputValue) => {
                                        debouncedSetProductSearchTerm(newInputValue);
                                    }}
                                    getOptionLabel={(option) => option.name || ""}
                                    getOptionKey={(option) => option.id}
                                    isOptionEqualToValue={(option, value) => option.id === value.id}
                                    loading={isLoadingStock}
                                    filterOptions={(x) => x}
                                    renderInput={(params) => <TextFieldWithClear {...params} label="Selecciona un producto" onClear={() => setSelectedProduct(null)} InputProps={{...params.InputProps, endAdornment: (<>{isLoadingStock ? <CircularProgress size={20} /> : null}{params.InputProps.endAdornment}</>)}} />}
                                />
                            </Grid>
                            <Grid xs={6} md={3} lg={2}>
                                <TextFieldWithClear
                                    fullWidth
                                    label={isPesableProduct ? 'Cantidad (Kg)' : 'Cantidad'}
                                    type='number'
                                    name='quantity'
                                    value={itemValues.quantity || ''}
                                    onChange={handleItemInputChange}
                                    onClear={() => handleItemInputChange({ target: { name: 'quantity', value: '' } })}
                                    inputRef={quantityInputRef}
                                />
                            </Grid>
                            <Grid xs={6} md={3} lg={2}>
                                <TextFieldWithClear
                                    fullWidth
                                    label="Costo Total"
                                    type='number'
                                    name='cost'
                                    value={itemValues.cost || ''}
                                    onChange={handleItemInputChange}
                                    onClear={() => handleItemInputChange({ target: { name: 'cost', value: '' } })}
                                />
                            </Grid>
                            <Grid xs={6} md={3} lg={2}><StyledTextField fullWidth label="Costo/Unidad" type='text' name='costPerUnits' value={formatCurrency(itemValues.costPerUnits, 3) || ''} InputProps={{ readOnly: true }} /></Grid>
                            <Grid xs={12} md={2} sx={{ display: 'flex', alignItems: 'center' }}><StyledButton fullWidth variant="outlined" onClick={handleAddItem} startIcon={<PlaylistAddIcon />}>{editingItemIndex !== null ? 'Actualizar' : 'Agregar'}</StyledButton></Grid>
                        </Grid>
                        {tempItems.length > 0 && (
                            <Box sx={{ mt: 3 }}>
                                <EnhancedTable
                                    columns={itemsColumns}
                                    data={tempItems}
                                    loading={false}
                                    pagination={false}
                                    renderRow={(row, index) => (
                                        <tr key={index}>
                                            <td align="center">{row.name}</td>
                                            <td align="center">{row.totalPerUnits}</td>
                                            <td align="center">{formatCurrency(row.cost)}</td>
                                            <td align="center">
                                                <Tooltip title="Editar Item"><IconButton size='small' color='info' onClick={() => handleEditItem(index)}><EditIcon fontSize='small' /></IconButton></Tooltip>
                                                <Tooltip title="Eliminar Item"><IconButton size='small' color='warning' onClick={() => handleDeleteItem(index)}><DeleteForeverIcon fontSize='small' /></IconButton></Tooltip>
                                            </td>
                                        </tr>
                                    )}
                                />
                                <Typography variant="h6" align="right" sx={{ mt: 2 }}>Total Compra: {formatCurrency(totalCost)}</Typography>
                            </Box>
                        )}
                        {!isEditingPurchase && (
                            <Box sx={{ mt: 3 }}>
                                <Divider sx={{ mb: 2 }}>Pago inicial (opcional)</Divider>
                                <Grid container spacing={2} alignItems="center">
                                    <Grid xs={12} sm={6} md={3}>
                                        <TextFieldWithClear
                                            fullWidth
                                            label="Importe pagado"
                                            type="number"
                                            name="initial_payment_amount"
                                            value={initialPayment.amount}
                                            onChange={(event) => setInitialPayment(prev => ({ ...prev, amount: event.target.value }))}
                                            onClear={() => setInitialPayment(prev => ({ ...prev, amount: '' }))}
                                            inputProps={{ min: 0, step: '0.01' }}
                                        />
                                    </Grid>
                                    <Grid xs={12} sm={6} md={3}>
                                        <TextFieldWithClear
                                            select
                                            fullWidth
                                            label="Medio de pago"
                                            name="initial_payment_method"
                                            value={initialPayment.payment_method}
                                            onChange={(event) => setInitialPayment(prev => ({ ...prev, payment_method: event.target.value }))}
                                        >
                                            {manualPaymentMethods.map((method) => (
                                                <MenuItem key={method.value} value={method.value}>{method.label}</MenuItem>
                                            ))}
                                        </TextFieldWithClear>
                                    </Grid>
                                    <Grid xs={12} sm={6} md={2}>
                                        <StyledTextField
                                            fullWidth
                                            label="Condición resultante"
                                            value={derivedCondition}
                                            InputProps={{ readOnly: true }}
                                        />
                                    </Grid>
                                    <Grid xs={12} sm={6} md={2}>
                                        <StyledButton
                                            variant="outlined"
                                            fullWidth
                                            onClick={() => setInitialPayment(prev => ({ ...prev, amount: totalCost.toFixed(2) }))}
                                            disabled={totalCost <= 0}
                                        >
                                            Pagar total
                                        </StyledButton>
                                    </Grid>
                                    {initialPayment.payment_method === 'efectivo' && activeSession && (
                                        <Grid xs={12} md={2}>
                                            <FormControlLabel
                                                control={(
                                                    <Checkbox
                                                        checked={Boolean(initialPayment.affect_cash)}
                                                        onChange={(event) => setInitialPayment(prev => ({ ...prev, affect_cash: event.target.checked }))}
                                                    />
                                                )}
                                                label="Afectar caja"
                                            />
                                        </Grid>
                                    )}
                                </Grid>
                                {Number(initialPayment.amount) > 0 && !purchaseValues.supplier_id && (
                                    <Alert severity="info" sx={{ mt: 2 }}>
                                        Seleccione un proveedor registrado para poder registrar el pago inicial.
                                    </Alert>
                                )}
                                {initialPayment.payment_method === 'efectivo' && initialPayment.affect_cash && !activeSession && Number(initialPayment.amount) > 0 && (
                                    <Alert severity="warning" sx={{ mt: 2 }}>
                                        No hay una caja abierta. El pago se guardará sin movimiento de caja.
                                    </Alert>
                                )}
                                {initialPayment.payment_method === 'cheque' && Number(initialPayment.amount) > 0 && (
                                    <Alert severity="info" sx={{ mt: 2 }}>
                                        El cheque se registra como pago. Si rebota, anule el pago desde la cuenta corriente del proveedor.
                                    </Alert>
                                )}
                            </Box>
                        )}
                    </Box>
                </DialogContent>
                <DialogActions sx={{ p: 2, backgroundColor: 'background.dialog' }}>
                    <StyledButton variant="contained" color="primary" onClick={() => handleSavePurchase()} disabled={isSavingPurchase}>{isSavingPurchase ? <CircularProgress size={24} /> : 'Guardar Compra'}</StyledButton>
                    <StyledButton variant="outlined" color="secondary" onClick={handleClosePurchaseModal} sx={{ padding: '2px 12px', ml: 2 }}>Cancelar</StyledButton>
                </DialogActions>
            </StyledDialog>

            <StyledDialog open={duplicateDialog.open} onClose={handleCancelDuplicate} maxWidth="md" fullWidth>
                <DialogTitle sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', backgroundColor: 'background.dialog', color: 'text.primary' }}>
                    Compra duplicada detectada
                    <IconButton onClick={handleCancelDuplicate}><CloseIcon color="error" /></IconButton>
                </DialogTitle>
                <DialogContent sx={{ backgroundColor: 'background.dialog' }}>
                    <Alert severity="warning" sx={{ mb: 2 }}>
                        Ya existe una compra con los mismos datos. Revisala antes de guardar o confirmá que querés cargarla igual.
                    </Alert>
                    <Box sx={{ maxHeight: 420, overflowY: 'auto' }}>
                        {duplicateDialog.duplicates.map((duplicate) => (
                            <Paper key={duplicate.id} variant="outlined" sx={{ p: 2, mb: 2, backgroundColor: 'background.paper' }}>
                                <Typography variant="subtitle1"><strong>Compra #{duplicate.id}</strong></Typography>
                                <Typography variant="body2">
                                    Fecha: {moment.utc(duplicate.createdAt).format('DD/MM/YYYY')} · Factura: {duplicate.factura || 'S/N'} · Total: {formatCurrency(duplicate.cost)}
                                </Typography>
                                <Typography variant="body2">Proveedor: {duplicate.supplier}</Typography>
                                <Box sx={{ mt: 1 }}>
                                    {(duplicate.items || []).map((item, index) => (
                                        <Typography key={`${duplicate.id}-${item.stock_id}-${index}`} variant="body2">
                                            • {item.name} x {formatQuantity(item.quantity)} — {formatCurrency(item.line_total)}
                                        </Typography>
                                    ))}
                                </Box>
                            </Paper>
                        ))}
                    </Box>
                </DialogContent>
                <DialogActions sx={{ p: 2, backgroundColor: 'background.dialog' }}>
                    <StyledButton variant="outlined" color="secondary" onClick={handleCancelDuplicate}>Volver a revisar</StyledButton>
                    <StyledButton variant="contained" color="warning" onClick={handleConfirmDuplicate}>Guardar igual</StyledButton>
                </DialogActions>
            </StyledDialog>

            <StyledDialog open={productChangeDialog.open} onClose={handleCancelProductChange} maxWidth="sm" fullWidth>
                <DialogTitle sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', backgroundColor: 'background.dialog', color: 'text.primary' }}>
                    Confirmar cambio de producto
                    <IconButton onClick={handleCancelProductChange}><CloseIcon color="error" /></IconButton>
                </DialogTitle>
                <DialogContent sx={{ backgroundColor: 'background.dialog' }}>
                    <Alert severity="warning" sx={{ mb: 2 }}>
                        Estás cambiando los productos de esta compra. Se actualizará el stock:
                    </Alert>
                    {productChangeDialog.removed.length > 0 && (
                        <Box sx={{ mb: 2 }}>
                            <Typography variant="subtitle2" gutterBottom>Se restará del stock:</Typography>
                            {productChangeDialog.removed.map((item) => (
                                <Typography key={`removed-${item.stock_id}`} variant="body2">
                                    • {item.name}: {formatQuantity(item.quantity)}
                                </Typography>
                            ))}
                        </Box>
                    )}
                    {productChangeDialog.added.length > 0 && (
                        <Box sx={{ mb: 2 }}>
                            <Typography variant="subtitle2" gutterBottom>Se sumará al stock:</Typography>
                            {productChangeDialog.added.map((item) => (
                                <Typography key={`added-${item.stock_id}`} variant="body2">
                                    • {item.name}: {formatQuantity(item.quantity)}
                                </Typography>
                            ))}
                        </Box>
                    )}
                    <Alert severity="info">También se recalculará el costo de los productos afectados.</Alert>
                </DialogContent>
                <DialogActions sx={{ p: 2, backgroundColor: 'background.dialog' }}>
                    <StyledButton variant="outlined" color="secondary" onClick={handleCancelProductChange}>Volver</StyledButton>
                    <StyledButton variant="contained" color="primary" onClick={handleConfirmProductChange}>Confirmar y guardar</StyledButton>
                </DialogActions>
            </StyledDialog>

            <StyledDialog open={deletePaymentsDialog.open} onClose={() => setDeletePaymentsDialog({ open: false, purchase: null, payments: [] })} maxWidth="sm" fullWidth>
                <DialogTitle sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', backgroundColor: 'background.dialog', color: 'text.primary' }}>
                    Anular pagos y eliminar compra
                    <IconButton onClick={() => setDeletePaymentsDialog({ open: false, purchase: null, payments: [] })}><CloseIcon color="error" /></IconButton>
                </DialogTitle>
                <DialogContent sx={{ backgroundColor: 'background.dialog' }}>
                    <Alert severity="warning" sx={{ mb: 2 }}>
                        Esta compra tiene {deletePaymentsDialog.payments.length} pago(s) activo(s) por {formatCurrency(deletePaymentsDialog.payments.reduce((total, payment) => total + Number(payment.amount || 0), 0))}. Si continuás, se anularán y luego se eliminará la compra.
                    </Alert>
                    {deletePaymentsDialog.payments.map((payment) => {
                        const methodLabel = manualPaymentMethods.find((method) => method.value === payment.payment_method)?.label
                            || payment.payment_method
                            || 'Otro';
                        return (
                            <Typography key={`payment-${payment.id}`} variant="body2">
                                • Pago #{payment.id}: {formatCurrency(payment.amount)} - {methodLabel}
                            </Typography>
                        );
                    })}
                    <Alert severity="info" sx={{ mt: 2 }}>
                        Los pagos quedarán registrados como anulados. Si la caja asociada está cerrada, la operación será rechazada.
                    </Alert>
                </DialogContent>
                <DialogActions sx={{ p: 2, backgroundColor: 'background.dialog' }}>
                    <StyledButton variant="outlined" color="secondary" onClick={() => setDeletePaymentsDialog({ open: false, purchase: null, payments: [] })}>Cancelar</StyledButton>
                    <StyledButton variant="contained" color="error" onClick={handleConfirmVoidPaymentsAndDelete}>Anular pagos y eliminar compra</StyledButton>
                </DialogActions>
            </StyledDialog>

            <StyledDialog open={detailsModalOpen} onClose={() => setDetailsModalOpen(false)} maxWidth="lg" fullWidth>
                <DialogTitle sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', backgroundColor: 'background.dialog', color: 'text.primary' }}>
                    Detalle de la Compra #{selectedPurchase?.id}
                    <IconButton onClick={() => setDetailsModalOpen(false)}>
                        <CloseIcon color="error" />
                    </IconButton>
                </DialogTitle>
                <DialogContent sx={{ backgroundColor: 'background.dialog' }}>
                    {selectedPurchase && (
                        <Box sx={{ pt: 2 }}>
                            <Grid container spacing={2} sx={{ mb: 2 }}>
                                <Grid xs={12} sm={6}>
                                    <Typography><strong>Proveedor:</strong> {selectedPurchase.supplier_name_snapshot || selectedPurchase.supplier}</Typography>
                                    <Typography><strong>Nota / Factura Nº:</strong> {selectedPurchase.factura}</Typography>
                                    <Typography><strong>Condición:</strong> {selectedPurchase.payment_condition || 'cuenta corriente'}</Typography>
                                </Grid>
                                <Grid xs={12} sm={6} sx={{ textAlign: { sm: 'right' } }}>
                                    <Typography><strong>Fecha:</strong> {moment.utc(selectedPurchase.createdAt).format('DD/MM/YYYY')}</Typography>
                                    <Typography variant="h6" component="p" sx={{ fontWeight: 'bold', mt: 1 }}>
                                        TOTAL: {formatCurrency(selectedPurchase.cost)}
                                    </Typography>
                                </Grid>
                            </Grid>
                            <Divider sx={{ my: 2 }} />
                            <Typography variant="h6" gutterBottom>Productos</Typography>
                            <EnhancedTable
                                columns={detailColumns}
                                data={selectedPurchaseDetails}
                                pagination={false}
                                loading={false}
                            />
                        </Box>
                    )}
                </DialogContent>
                <DialogActions sx={{ p: 2, backgroundColor: 'background.dialog' }}>
                    <StyledButton variant="outlined" onClick={() => setDetailsModalOpen(false)}>Cerrar</StyledButton>
                    <StyledButton variant="contained" startIcon={<PrintIcon />} onClick={handlePrintPurchase}>Imprimir</StyledButton>
                </DialogActions>
            </StyledDialog>
            <NewSupplierModal open={openNewSupplierModal} handleClose={() => setOpenNewSupplierModal(false)} initialName={newSupplierName} onSupplierAdded={(newSupplier) => { refetchSuppliers(); setPurchaseValues(prev => ({ ...prev, supplier: newSupplier.nombre, supplier_id: newSupplier.id })); }} />
            {/* <NewProductModal open={openNewProductModal} handleClose={() => setOpenNewProductModal(false)} initialName={newProductName} onProductAdded={(newProduct) => { refetchStock(); setSelectedProduct(newProduct); setItemValues(prev => ({ ...prev, stock_id: newProduct.id })); }} /> */}
        </Box>
    );
};

export default PurchasesManager;
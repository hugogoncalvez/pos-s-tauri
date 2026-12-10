import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, useContext } from 'react';
import validator from 'validator';
import Grid from '@mui/material/Grid';
import Typography from '@mui/material/Typography';
import DeleteForeverIcon from '@mui/icons-material/DeleteForever';
import ClearIcon from '@mui/icons-material/Clear';
import { IconButton, InputAdornment, Tooltip, CircularProgress, Box, Paper, Alert, Chip, Avatar, Checkbox } from '@mui/material';
import Storefront from '@mui/icons-material/Storefront';
import { StyledButton } from '../styledComponents/ui/StyledButton';
import { StyledTextField } from '../styledComponents/ui/StyledTextField';
import { StyledAutocomplete } from '../styledComponents/ui/StyledAutocomplete';
import { motion } from "framer-motion"
import EditIcon from '@mui/icons-material/Edit';
import ShoppingCartIcon from '@mui/icons-material/ShoppingCart';
import ReceiptIcon from '@mui/icons-material/Receipt';
import LockClockIcon from '@mui/icons-material/LockClock';
import PointOfSaleIcon from '@mui/icons-material/PointOfSale';
import SyncProblemIcon from '@mui/icons-material/SyncProblem';
import { useTheme } from '@mui/material/styles'; // Importar useTheme

import { useForm } from '../hooks/useForm';
import { UseFetchQuery, UseQueryWithCache } from '../hooks/useQuery';
import { useSubmit } from '../hooks/useSubmit';
import { useDelete } from '../hooks/useDelete';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { useCashRegister } from '../hooks/useCashRegister'; // Importar useCashRegister
import { useSyncManager } from '../hooks/useSyncManager'; // Importar useSyncManager
import { confirmAction } from '../functions/ConfirmDelete';
import { debounce } from '../functions/Debounce';
import { EnhancedTable } from '../styledComponents/EnhancedTable';
import { variants } from '../styles/variants';
import { mostrarError } from '../functions/MostrarError';
import { mostrarExito } from '../functions/mostrarExito';
import { mostrarInfo } from '../functions/mostrarInfo';
import { mostrarConfirmacion } from '../functions/mostrarConfirmacion';
import { mostrarInput } from '../functions/mostrarInput'; // <-- AÑADIDO
import { mostrarCarga } from '../functions/mostrarCarga';
import { printReceipt } from '../functions/printUtils';
import Swal from 'sweetalert2'; // Import Swal for closing loading messages
import { Api } from '../api/api'; // Importar la instancia de axios
import { db, syncServerTicketsToLocal } from '../db/offlineDB'; // Importar la instancia de Dexie
import { syncService } from '../services/syncService'; // Importar el servicio de sincronización

import { AuthContext } from '../context/AuthContext';
import { CajaManager } from '../styledComponents/CajaManager';
import PesableProductModal from '../styledComponents/PesableProductModal';
import PendingTicketsModal from '../styledComponents/PendingTicketsModal';
import SummarySaleModal from '../styledComponents/SummarySaleModal';
import ManualEntryModal from '../styledComponents/ManualEntryModal';
import { ProductPresentationModal } from '../styledComponents/ProductPresentationModal';
import ProductionModal from '../styledComponents/ProductionModal';
import { applyPromotions, findStockShortages, getCompositeShortages, getRefillComponentName, isRefillableProduct } from '../functions/salesLogic';
import { getProductionQuantityNeeded } from '../functions/productionLogic';
import VentasSkeleton from '../styledComponents/skeletons/VentasSkeleton';

const DECIMAL_UNIT_NAMES = new Set([
  'kilogramo',
  'litro',
  'metro cúbico',
  'metro cubico',
  'metro lineal',
  'metro'
]);

const productAllowsDecimalQuantity = (product) => {
  const flag = product?.permite_decimales;
  if (flag !== null && flag !== undefined) {
    return flag === true || Number(flag) === 1;
  }
  const unitName = String(product?.unitName || '').trim().toLowerCase();
  return product?.tipo_venta === 'pesable' || DECIMAL_UNIT_NAMES.has(unitName);
};

const isCreditBalanceMethod = (method) => {
    const flag = method?.is_credit_balance;
    if (flag === true || Number(flag) === 1) return true;
    const name = (method?.method || method?.nombre || '').trim().toLowerCase();
    return name.includes('saldo a favor');
};

const escapeSaleHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
}[character]));

const formatSaleQuantity = (value) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? String(Number(parsed.toFixed(3))) : '0';
};

const buildCompositeStockHelp = (product, missingQuantity = 0) => {
    if (product?.product_type !== 'composite') return '';
    if (product.stock_mode === 'derived') {
        return '<p>Es un producto derivado y se producirá automáticamente en la fase 2.</p>';
    }

    const components = Array.isArray(product.components) ? product.components : [];
    if (components.length === 0) {
        return '<p>El producto compuesto no tiene una receta cargada. Cargala desde Stock → editar producto.</p>';
    }

    const quantityToProduce = Number(missingQuantity) > 0 ? Number(missingQuantity) : 1;
    const details = components.map((component) => {
        const componentData = component.component || {};
        const quantity = Number(component.quantity) || 0;
        const wastePercent = Number(component.waste_percent) || 0;
        const required = quantity * quantityToProduce * (1 + (wastePercent / 100));
        const available = Number(componentData.stock);
        const unit = componentData.unit?.abreviatura || componentData.unit?.name || '';
        const unitSuffix = unit ? ` ${unit}` : '';
        const lacking = Number.isFinite(available) && available < required;
        return `${escapeSaleHtml(componentData.name || `Producto #${component.component_stock_id}`)}: ${formatSaleQuantity(required)}${unitSuffix}${lacking ? ` (disponible ${formatSaleQuantity(available)})` : ''}`;
    }).join('<br/>');

    return `<p><strong>Producto compuesto.</strong> Podés producir stock desde Stock → editar producto → Producir.</p><p>Insumos para ${formatSaleQuantity(quantityToProduce)} unidad(es):</p><p>${details}</p>`;
};

/**
 * Calcula los totales, recargos y saldos para una venta con pagos mixtos,
 * utilizando una lógica de cálculo directo para los recargos.
 * El monto ingresado por el usuario es la base sobre la cual se calcula el recargo.
 */
const calcularTotalConRecargoDirecto = (subtotal, mixedPayments, paymentMethods) => {
  let totalPagadoAlSubtotal = 0;
  let totalRecargos = 0;
  const surchargeDetails = [];
  const paymentBreakdown = [];

  for (const payment of mixedPayments) {
    const method = paymentMethods.find(pm => pm.id === payment.payment_method_id);
    const baseAmount = parseFloat(payment.amount) || 0; // El monto ingresado es el monto base

    if (!method || baseAmount <= 0) continue;

    let surchargeAmount = 0;
    let amountWithSurcharge = baseAmount;

    if (method.surcharge_active && method.surcharge_percentage > 0) {
      const surchargeRate = parseFloat(method.surcharge_percentage) / 100;
      surchargeAmount = baseAmount * surchargeRate;
      amountWithSurcharge = baseAmount + surchargeAmount;
    }

    totalPagadoAlSubtotal += baseAmount;
    totalRecargos += surchargeAmount;

    surchargeDetails.push({
      methodName: method.method || method.nombre,
      amountEntered: baseAmount, // El monto que ingresó el usuario
      baseAmount: baseAmount,
      surchargeAmount: surchargeAmount,
      percentage: method.surcharge_percentage || 0,
    });

    paymentBreakdown.push({
      ...payment,
      methodName: method.method || method.nombre,
      baseAmount: baseAmount,
      surchargeAmount: surchargeAmount,
      finalAmount: amountWithSurcharge // El monto final a cobrar para este método
    });
  }

  const saldoPendiente = subtotal - totalPagadoAlSubtotal;
  const totalFinal = subtotal + totalRecargos;

  return {
    subtotal,
    totalRecargos,
    surchargeDetails,
    totalPagadoAlSubtotal,
    saldoPendiente,
    totalFinal,
    paymentBreakdown,
    isPaid: Math.abs(saldoPendiente) < 0.01,
    isOverpaid: saldoPendiente < -0.01
  };
};

import { useCreateSale } from '../hooks/useCreateSale';

const Ventas = () => {

  const theme = useTheme(); // Inicializar el hook useTheme
  const quoteConversionLoadedRef = useRef(false);
  const { data: businessConfig } = UseFetchQuery('businessConfig', '/business-config', true);
  const formatCurrency = (amount) => new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(amount || 0);

  const { usuario, permisos } = useContext(AuthContext);
  const queryClient = useQueryClient();

  // Hook para la mutación de ventas
  const { mutate: createSale, isLoading: isSavingSale } = useCreateSale();

  // Hook para verificar la sesión de caja activa
  const {
    activeSession, // El objeto de sesión activa o null
    isLoadingActiveSession, // Estado de carga
    refreshActiveSession: refetchSession, // Función para refrescar la sesión
  } = useCashRegister();

  const { isOnline } = useOnlineStatus();
  const { pendingSync } = useSyncManager();

  // Derivar el estado de la sesión a partir de los datos del hook
  const isSessionActive = !!activeSession; // true si hay una sesión activa, false si es null
  const activeSessionData = activeSession || null; // El objeto de sesión o null

  //console.log('[Ventas] activeSession:', activeSession);
  //console.log('[Ventas] isSessionActive:', isSessionActive);
  //console.log('[Ventas] activeSessionData:', activeSessionData);

  const [isCajaModalOpen, setIsCajaModalOpen] = useState(false);

  const handleOpenCajaModal = () => {
    setIsCajaModalOpen(true);
  };

  const handleCloseCajaModal = () => {
    setIsCajaModalOpen(false);
    refetchSession(); // Refrescar el estado de la sesión con el hook
  };
  // El useEffect para isSessionError se elimina porque useCashRegister maneja sus propios errores.


  // Estados
  const [tempTable, setTempTable] = useState(() => {
    const storedData = localStorage.getItem('tempTable');
    return storedData ? JSON.parse(storedData) : [];
  });
  const [isPresentationModalOpen, setIsPresentationModalOpen] = useState(false);
  const [productWithPresentations, setProductWithPresentations] = useState(null);
  const [isManualEntryMode, setIsManualEntryMode] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [values, handleValuesChange, resetValues, resetValuesArray, setValues] = useForm({});
  const [totalCost, setTotalCost] = useState(0);
  // MODIFIED: paymentType -> selectedSinglePaymentType
  const [selectedSinglePaymentType, setSelectedSinglePaymentType] = useState(null);
  const [selectedCustomer, setSelectedCustomer] = useState({ id: 1, name: "Consumidor Final" });
  const [ivaActivo, setIvaActivo] = useState(false);
  const [descuento, setDescuento] = useState(0);
  const [tempQuantity, setTempQuantity] = useState('');
  const [isQuantityMode, setIsQuantityMode] = useState(false);
  const [showManualEntryModal, setShowManualEntryModal] = useState(false);
  const [editingItem, setEditingItem] = useState(null);
  const [editingIndex, setEditingIndex] = useState(null);
  const [customQuantityMode, setCustomQuantityMode] = useState(false);
  const [customQuantity, setCustomQuantity] = useState('');
  const [currentTicketId, setCurrentTicketId] = useState(null);
  const [showPendingTickets, setShowPendingTickets] = useState(false);
  const [pendingTicketsModalMode, setPendingTicketsModalMode] = useState('full'); // 'full' or 'infoOnly'
  const [isSummaryModalOpen, setIsSummaryModalOpen] = useState(false);
  const [amountReceived, setAmountReceived] = useState('');
  const [summaryError, setSummaryError] = useState(''); // <-- Nuevo estado para el error del modal
  const [saleCompletedId, setSaleCompletedId] = useState(null); // <--- Nuevo estado para el ID de la venta completada
  const [quoteConversion, setQuoteConversion] = useState(null);
  const [productionRequest, setProductionRequest] = useState(null);


  const [paymentOption, setPaymentOption] = useState('single'); // 'single' or 'mixed'
  const [mixedPayments, setMixedPayments] = useState([
    { payment_method_id: null, amount: '' },
    { payment_method_id: null, amount: '' }
  ]);

  // Estados para el modal de productos pesables
  const [isPesableModalOpen, setIsPesableModalOpen] = useState(false);
  const [productToWeigh, setProductToWeigh] = useState(null);
  const [weight, setWeight] = useState('');
  const [pendingQuantity, setPendingQuantity] = useState(null);
  const [productSearchTerm, setProductSearchTerm] = useState('');
  const [isScanningBarcode, setIsScanningBarcode] = useState(false);





  // Referencias
  const inputRefCodigoBarra = useRef(null);
  const autocompleteInputRef = useRef(null);
  const amountReceivedInputRef = useRef(null);
  const weightInputRef = useRef(null); // Nueva referencia para el campo de peso
  const manualProductNameRef = useRef(null); // Referencia para el campo de nombre en el modal manual
  const confirmSaleButtonRef = useRef(null); // <-- Nueva referencia para el botón de confirmar venta
  const confirmButtonRef = useRef(null); // <-- Nueva referencia para el botón de confirmar venta

  // Hooks
  const { data: stockData, refetch: reStock, isLoading: stockLoading } = UseFetchQuery(
    ['stock', productSearchTerm], // La clave de la query incluye el término de búsqueda
    `/stock?limit=100&name=${productSearchTerm}&sellable=true`,
    !!usuario,
    0,
    { keepPreviousData: true } // Opcional: mantiene los datos anteriores mientras se cargan los nuevos
  );
  const stock = stockData || { products: [] }; // Asegurarse de que stock nunca sea undefined

  const { data: categories, isLoading: categoriesLoading } = UseQueryWithCache('categories', `/category`, !!usuario, 0, { staleTime: 1000 * 60 * 60 });
  const { data: units, isLoading: unitsLoading } = UseQueryWithCache('units', '/units', !!usuario, 0, { staleTime: 1000 * 60 * 60 });
  const { data: paymentMethods, isLoading: paymentLoading } = UseQueryWithCache('payment', '/payment', !!usuario, 0, { staleTime: 0 });
  const { data: customers, isLoading: customersLoading } = UseQueryWithCache('customers', '/customers', !!usuario, 0, { staleTime: 1000 * 60 * 60 });
  const { data: pendingTickets = [], refetch: refetchPendingTickets, isLoading: pendingTicketsLoading } = UseQueryWithCache('pendingTickets', '/pending-tickets');
  const { data: promotions, isLoading: promotionsLoading } = UseQueryWithCache('promotions', '/promotions?is_active=true',);
  const { data: combos, isLoading: combosLoading } = UseQueryWithCache('combos', '/combos?is_active=true');
  // const { isOnline } = useOnlineStatus(); // <--- AÑADIR HOOK DE ESTADO DE CONEXIÓN

  const [formValues, handleInputChange, reset, resetArray, setFormValues] = useForm()
  const { mutateAsync: deleteItem, isLoading: isDeletingTicket } = useDelete();

  const processedTempTable = useMemo(
    () => (quoteConversion ? tempTable : applyPromotions(tempTable, promotions)),
    [tempTable, promotions, quoteConversion]
  );

  const availableCreditBalance = useMemo(() => {
    const value = Number(selectedCustomer?.credit_balance);
    return Number.isFinite(value) && value > 0 ? value : 0;
  }, [selectedCustomer]);

  // Función helper para enfocar el campo de código de barras (NO es useCallback)
  const focusBarcodeInput = () => {
    setTimeout(() => {
      if (autocompleteInputRef.current) {
        autocompleteInputRef.current.blur();
      }
      setTimeout(() => {
        if (inputRefCodigoBarra.current) {
          inputRefCodigoBarra.current.focus();
        }
      }, 50);
    }, 200);
  };

  const handlePresentationModalClose = () => {
    setIsPresentationModalOpen(false);
    setProductWithPresentations(null);
    setPendingQuantity(null);
    setCustomQuantityMode(false);
    setCustomQuantity('');
    focusBarcodeInput();
  };

  // Función centralizada para limpiar el estado de la venta
  const clearSaleState = useCallback(() => {
    setTempTable([]);
    setValues({});
    setSelectedProduct(null);
    setCurrentTicketId(null);
    const defaultMethod = paymentMethods?.find(method =>
      method.method?.toLowerCase().includes('efectivo') ||
      method.nombre?.toLowerCase().includes('efectivo')
    );
    setSelectedSinglePaymentType(defaultMethod || null);
    setPaymentOption('single');
    setMixedPayments([
      { payment_method_id: null, amount: '' },
      { payment_method_id: null, amount: '' }
    ]);
    setSelectedCustomer({ id: 1, name: "Consumidor Final" });
    setDescuento(0);
    setIvaActivo(false);
    setQuoteConversion(null);
    sessionStorage.removeItem('pendingQuoteConversion');
    localStorage.removeItem('tempTable');
    setAmountReceived('');
    focusBarcodeInput();
  }, [paymentMethods, setValues, focusBarcodeInput]);

  useEffect(() => {
    if (quoteConversionLoadedRef.current) return;
    quoteConversionLoadedRef.current = true;

    const rawQuote = sessionStorage.getItem('pendingQuoteConversion');
    if (!rawQuote) return;

    let quote;
    let items;

    try {
      quote = JSON.parse(rawQuote);
      const details = Array.isArray(quote.details) ? quote.details : [];
      if (details.length === 0) {
        throw new Error('El presupuesto no tiene ítems para convertir.');
      }

      items = details.map((detail) => {
        const quantity = Number(detail.quantity);
        const baseQuantity = Number(detail.base_quantity);
        const unitPrice = Number(detail.unit_price);
        const lineTotal = Number(detail.line_total);
        const safeQuantity = Number.isFinite(quantity) && quantity > 0 ? quantity : 1;
        const safeBaseQuantity = Number.isFinite(baseQuantity) && baseQuantity > 0 ? baseQuantity : safeQuantity;
        const safeUnitPrice = Number.isFinite(unitPrice) && unitPrice >= 0 ? unitPrice : 0;
        const safeLineTotal = Number.isFinite(lineTotal) ? lineTotal : safeQuantity * safeUnitPrice;
        const hasStock = Boolean(detail.stock_id);
        const hasPresentation = Boolean(detail.presentation_id);
        const productName = detail.product_name || detail.presentation_name || 'Ítem de presupuesto';
        const isRefill = detail.is_refill === true
          || detail.is_refill === 1
          || detail.is_refill === '1'
          || detail.is_refill === 'true';
        const rawBasePrice = Number(detail.base_price);
        const safeBasePrice = Number.isFinite(rawBasePrice) && rawBasePrice >= 0
          ? rawBasePrice
          : safeUnitPrice;

        return {
          temp_id: Date.now() + Math.random(),
          stock_id: hasStock ? Number(detail.stock_id) : null,
          presentation_id: hasPresentation ? Number(detail.presentation_id) : null,
          presentation_name: hasPresentation ? detail.presentation_name || null : null,
          quantity: safeQuantity,
          price: safeUnitPrice,
          base_price: safeBasePrice,
          refill_price: isRefill ? safeUnitPrice : null,
          refill_component_id: detail.refill_component_id ? Number(detail.refill_component_id) : null,
          refill_component_name: detail.refill_component_name || null,
          is_refill: isRefill,
          is_refill_available: isRefill,
          name: hasPresentation && detail.presentation_name
            ? `${productName} (${detail.presentation_name})`
            : productName,
          description: detail.notes || '',
          unitName: detail.unit_name || null,
          cost: safeLineTotal,
          force_sale: false,
          is_manual_entry: !hasStock,
          purchase_cost: !hasStock ? (Number(detail.cost) || safeUnitPrice) : null,
          quantity_for_stock_deduction: safeBaseQuantity,
          type: hasPresentation ? 'presentation' : (hasStock ? 'product' : undefined),
        };
      });
    } catch (error) {
      sessionStorage.removeItem('pendingQuoteConversion');
      mostrarError(error.message || 'No se pudo preparar la conversión del presupuesto.', theme);
      return;
    }

    const applyQuoteConversion = (finalItems) => {
      setTempTable(finalItems);
      setSelectedCustomer({
        id: quote.customer_id || 1,
        name: quote.customer_name || 'Consumidor Final'
      });
      setDescuento(Number(quote.discount) || 0);
      setIvaActivo(false);
      setCurrentTicketId(null);
      setSelectedSinglePaymentType(null);
      setPaymentOption('single');
      setMixedPayments([
        { payment_method_id: null, amount: '' },
        { payment_method_id: null, amount: '' }
      ]);
      setAmountReceived('');
      setQuoteConversion(quote);
      focusBarcodeInput();
    };

    const stockIds = [...new Set(
      items
        .filter((item) => item.stock_id && !item.is_manual_entry)
        .map((item) => Number(item.stock_id))
    )];

    if (stockIds.length === 0) {
      applyQuoteConversion(items);
      return;
    }

    const checkStockAndApply = async () => {
      let products = [];
      try {
        const response = await Api.get('/stock?unpaginated=true');
        products = Array.isArray(response.data?.products) ? response.data.products : [];
      } catch (error) {
        console.error('No se pudo verificar el stock del presupuesto:', error);
        applyQuoteConversion(items);
        return;
      }

      const productMap = new Map(products.map((product) => [Number(product.id), product]));
      const enrichedItems = items.map((item) => {
        if (item.is_manual_entry || !item.stock_id) return item;
        const product = productMap.get(Number(item.stock_id));
        const refillAvailable = !item.presentation_id && isRefillableProduct(product);
        return {
          ...item,
          base_price: item.base_price ?? (Number(product?.price) || item.price),
          refill_price: item.is_refill
            ? item.price
            : (refillAvailable ? Number(product.refill_price) : null),
          refill_component_id: item.refill_component_id
            || (refillAvailable ? Number(product.refill_component_id) : null),
          refill_component_name: item.refill_component_name || getRefillComponentName(product),
          is_refill_available: Boolean(item.is_refill || refillAvailable),
        };
      });

      const shortages = findStockShortages(enrichedItems, products);
      const compositeShortages = getCompositeShortages(shortages);

      const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
      }[character]));
      const formatQuantity = (value) => {
        const number = Number(value);
        return Number.isFinite(number)
          ? number.toLocaleString('es-AR', { maximumFractionDigits: 3 })
          : String(value ?? '');
      };
      const formatQuantityWithUnit = (value, unit) => {
        const formatted = formatQuantity(value);
        return unit ? `${formatted} ${escapeHtml(unit)}` : formatted;
      };

      if (compositeShortages.length > 0) {
        const compositeList = compositeShortages
          .map((shortage) => (
            `<li><strong>${escapeHtml(shortage.name)}</strong>: faltan ${formatQuantityWithUnit(shortage.missing, shortage.unit)}</li>`
          ))
          .join('');

        Swal.fire({
          title: 'No se puede convertir',
          html: `
            <p>El presupuesto tiene productos compuestos sin stock:</p>
            <ul style="text-align: left; margin: 8px 0 0 16px; padding: 0;">
              ${compositeList}
            </ul>
            <p style="margin-top: 12px;">Producí los faltantes desde Stock y volvé a convertir el presupuesto.</p>
          `,
          icon: 'warning',
          confirmButtonText: 'Entendido',
        }).then(() => {
          sessionStorage.removeItem('pendingQuoteConversion');
          setQuoteConversion(null);
        });
        return;
      }

      if (shortages.length === 0) {
        applyQuoteConversion(enrichedItems);
        return;
      }

      const shortageStockIds = new Set(shortages.map((shortage) => shortage.stockId));
      const itemsWithForcedSale = enrichedItems.map((item) => (
        item.stock_id && shortageStockIds.has(Number(item.stock_id))
          ? { ...item, force_sale: true }
          : item
      ));

      const shortageList = shortages
        .map((shortage) => (
          `<li><strong>${escapeHtml(shortage.name)}</strong>: stock actual ${formatQuantityWithUnit(shortage.available, shortage.unit)}, solicitado ${formatQuantityWithUnit(shortage.requested, shortage.unit)}, faltan ${formatQuantityWithUnit(shortage.missing, shortage.unit)}${buildCompositeStockHelp(shortage.product, shortage.missing)}</li>`
        ))
        .join('');

      mostrarConfirmacion({
        title: 'Stock Insuficiente',
        html: `
          <p>Los siguientes ítems del presupuesto no tienen stock suficiente:</p>
          <ul style="text-align: left; margin: 8px 0 0 16px; padding: 0;">
            ${shortageList}
          </ul>
          <p style="margin-top: 12px;">¿Desea continuar la venta y dejar el stock en negativo?</p>
        `,
        icon: 'warning',
        confirmButtonText: 'Sí, continuar',
        cancelButtonText: 'No, cancelar'
      }, theme, () => {
        applyQuoteConversion(itemsWithForcedSale);
      }, () => {
        sessionStorage.removeItem('pendingQuoteConversion');
        setQuoteConversion(null);
        mostrarInfo('Conversión cancelada. Ajustá el stock o las cantidades del presupuesto y volvé a intentar desde Presupuestos.', theme);
      });
    };

    checkStockAndApply();
  }, [theme]);

  const handleCancelQuoteConversion = () => {
    mostrarConfirmacion(
      {
        title: 'Cancelar conversión',
        text: 'Se quitarán los ítems del presupuesto y se limpiará la venta actual.',
        confirmButtonText: 'Sí, cancelar'
      },
      theme,
      () => clearSaleState()
    );
  };

  // Nueva función para cancelar la edición de un ticket pendiente
  const handleCancelEdit = () => {
    mostrarConfirmacion(
      {
        title: '¿Cancelar Edición?',
        text: 'Se descartarán los cambios y se limpiará la venta actual.',
        confirmButtonText: 'Sí, descartar'
      },
      theme,
      () => { // onConfirm
        clearSaleState();
      }
    );
  };

  const calcularTotal = useCallback(() => {
    let subtotal = 0;
    processedTempTable.forEach(item => {
      subtotal += parseFloat(item.cost || 0);
    });

    const descuentoAplicado = descuento || 0;
    const subtotalConDescuento = subtotal - descuentoAplicado;

    let surchargeAmount = 0;
    let surchargeDetails = [];
    let saldoPendiente = 0;

    if (paymentOption === 'single' && selectedSinglePaymentType?.surcharge_active) {
      surchargeAmount = subtotalConDescuento * (parseFloat(selectedSinglePaymentType.surcharge_percentage) / 100);
    } else if (paymentOption === 'mixed' && paymentMethods) {
      const result = calcularTotalConRecargoDirecto(subtotalConDescuento, mixedPayments, paymentMethods);
      surchargeAmount = result.totalRecargos;
      surchargeDetails = result.surchargeDetails;
      saldoPendiente = result.saldoPendiente;
    }

    const impuesto = ivaActivo ? (subtotalConDescuento + surchargeAmount) * 0.21 : 0;
    const totalFinal = subtotalConDescuento + surchargeAmount + impuesto;

    return {
      subtotal,
      impuesto,
      descuento: descuentoAplicado,
      surchargeAmount,
      surchargeDetails, // <-- Importante devolver esto
      saldoPendiente,   // <-- Importante devolver esto
      totalFinal
    };
  }, [processedTempTable, ivaActivo, descuento, selectedSinglePaymentType, paymentOption, mixedPayments, paymentMethods]);

  const { subtotal, impuesto, descuento: descuentoAplicado, surchargeAmount, surchargeDetails, saldoPendiente, totalFinal } = useMemo(() => calcularTotal(), [calcularTotal]);

  const validateMixedPayments = useCallback(() => {
    const validPayments = mixedPayments.filter(p => p.payment_method_id && parseFloat(p.amount) > 0);
    if (validPayments.length === 0) {
      return 'Ingrese al menos un monto para el pago mixto.';
    }

    const subtotalConDescuento = (subtotal || 0) - (descuento || 0);
    const result = calcularTotalConRecargoDirecto(subtotalConDescuento, mixedPayments, paymentMethods);

    if (result.isOverpaid) {
      return `Se ha excedido el monto del subtotal en ${formatCurrency(Math.abs(result.saldoPendiente))}. Ajuste los montos.`;
    }

    if (result.saldoPendiente > 0.01) {
      return `Faltan ${formatCurrency(result.saldoPendiente)} para completar el pago.`;
    }

    const methodIds = validPayments.map(p => p.payment_method_id);
    if (new Set(methodIds).size !== methodIds.length) {
      return 'Los métodos de pago no pueden ser iguales.';
    }

    const hasCredito = validPayments.some(p => {
      const method = paymentMethods?.find(pm => pm.id === p.payment_method_id);
      return method?.method?.toLowerCase().includes('credito') || method?.nombre?.toLowerCase().includes('credito');
    });

    if (hasCredito && selectedCustomer.id === 1) {
      return 'No se puede otorgar crédito al Consumidor Final.';
    }

    const creditBalanceTotal = validPayments.reduce((sum, p) => {
      const method = paymentMethods?.find(pm => pm.id === p.payment_method_id);
      return isCreditBalanceMethod(method) ? sum + (parseFloat(p.amount) || 0) : sum;
    }, 0);

    if (creditBalanceTotal > 0) {
      if (Number(selectedCustomer?.id) === 1) {
        return 'No se puede aplicar saldo a favor al Consumidor Final.';
      }
      if (!isOnline) {
        return 'El saldo a favor solo puede usarse con conexión.';
      }
      if (creditBalanceTotal > availableCreditBalance + 0.001) {
        return `Saldo a favor insuficiente: disponible ${formatCurrency(availableCreditBalance)}.`;
      }
    }

    return true;
  }, [mixedPayments, subtotal, descuento, paymentMethods, selectedCustomer, availableCreditBalance, isOnline]);

  const handleSaveSale = useCallback(async () => {
    const ticketIdToDelete = currentTicketId;

    if (tempTable.length === 0) {
      mostrarError('No hay productos en la venta');
      return;
    }

    // Validaciones existentes...
    if (paymentOption === 'single' && (selectedSinglePaymentType?.method?.toLowerCase().includes('credito') || selectedSinglePaymentType?.nombre?.toLowerCase().includes('credito')) && selectedCustomer.id === 1) {
      setSummaryError('No se puede otorgar crédito al Consumidor Final. Por favor, seleccione otro cliente.');
      return;
    }

    let paymentsToSend = [];
    if (paymentOption === 'single') {
      // Lógica para pago simple
      if (selectedSinglePaymentType) {
        let amount = 0;
        const paymentMethodName = (selectedSinglePaymentType.method || selectedSinglePaymentType.nombre || '').toLowerCase();
        if (paymentMethodName.includes('credito') || paymentMethodName.includes('crédito') || paymentMethodName.includes('cuenta corriente')) {
          amount = totalFinal; // Para crédito, el monto es el total de la venta
        } else {
          amount = totalFinal; // Para otros métodos de pago (ej. efectivo), el monto registrado es el total de la venta, no el monto recibido.
        }
        paymentsToSend.push({
          payment_method_id: selectedSinglePaymentType.id,
          amount: amount
        });
      }
    } else { // mixed payment
      // Lógica para pago mixto
      paymentsToSend = mixedPayments
        .filter(p => p.payment_method_id && parseFloat(p.amount) > 0)
        .map(p => {
          const method = paymentMethods?.find(pm => pm.id === p.payment_method_id);
          const baseAmount = parseFloat(p.amount);
          const surchargeRate = method?.surcharge_active
            ? (parseFloat(method.surcharge_percentage) || 0) / 100
            : 0;
          return {
            payment_method_id: p.payment_method_id,
            amount: Number((baseAmount * (1 + surchargeRate)).toFixed(2))
          };
        });
    }

    const requestedCreditBalance = paymentsToSend.reduce((sum, payment) => {
      const method = paymentMethods?.find(pm => pm.id === payment.payment_method_id);
      return isCreditBalanceMethod(method) ? sum + (Number(payment.amount) || 0) : sum;
    }, 0);

    if (requestedCreditBalance > 0) {
      if (!isOnline) {
        setSummaryError('El saldo a favor solo puede usarse con conexión.');
        return;
      }
      if (Number(selectedCustomer?.id) === 1) {
        setSummaryError('No se puede aplicar saldo a favor al Consumidor Final.');
        return;
      }
      if (requestedCreditBalance > availableCreditBalance + 0.001) {
        setSummaryError(`Saldo a favor insuficiente: disponible ${formatCurrency(availableCreditBalance)}.`);
        return;
      }
    }

    const userId = usuario?.id;
    if (!userId) {
      mostrarError('No se pudo identificar al usuario. Por favor, inicie sesión de nuevo.', theme);
      return;
    }

    const saleData = {
      total_amount: subtotal,
      promotion_discount: descuentoAplicado,
      surcharge_amount: surchargeAmount,
      total_neto: totalFinal,
      customer_id: selectedCustomer.id,
      quote_id: quoteConversion?.id || null,
      user_id: userId,
      payments: paymentsToSend,
      tempValues: processedTempTable.map(item => ({
        id: item.id,
        stock_id: item.stock_id,
        presentation_id: item.presentation_id || null,
        presentation_name: item.presentation_name || null,
        presentation_quantity: item.presentation_id ? item.quantity : null,
        unit_name: item.unitName || item.unit_name || null,
        promotion_id: item.promotion?.id || null,
        quantity: item.quantity_for_stock_deduction || item.quantity,
        price: item.price,
        final_price: item.cost,
        purchase_cost: item.is_manual_entry ? (item.purchase_cost ?? null) : null,
        product_name: item.is_manual_entry ? item.name : null,
        force_sale: item.force_sale || false,
        is_manual_entry: item.is_manual_entry || false,
        is_refill: item.is_refill === true,
        refill_component_id: item.is_refill ? (item.refill_component_id || null) : null,
        refill_quantity: item.is_refill ? (item.quantity_for_stock_deduction || item.quantity) : null,
        type: item.type
      }))
    };

    mostrarCarga('Guardando Venta...', theme);

    createSale(saleData, {
      onSuccess: async (data) => {
        Swal.close(); // Cerrar la alerta de carga
        const convertedQuoteId = quoteConversion?.id || null;

        if (ticketIdToDelete) {
          const ticketToDeleteObject = pendingTickets.find(t => t.local_id === ticketIdToDelete);
          if (ticketToDeleteObject) {
            try {
              await syncService.deletePendingTicket(ticketToDeleteObject, isOnline);
              queryClient.invalidateQueries({ queryKey: ['pendingTickets'] });
            } catch (deleteError) {
              console.error("Error al eliminar el ticket pendiente después de la venta:", deleteError);
              mostrarError('La venta se completó, pero no se pudo eliminar el ticket pendiente.', theme);
            }
          }
        }

        clearSaleState();
        setIsSummaryModalOpen(false);
        queryClient.invalidateQueries({ queryKey: ['customers'] });
        if (convertedQuoteId) {
          queryClient.invalidateQueries({ queryKey: ['quotes'] });
        }

        if (data.source === 'api') {
          setSaleCompletedId(data.id);
        } else {
          mostrarInfo('Venta guardada localmente. Se sincronizará al recuperar la conexión.', theme);
          setSaleCompletedId(data.localId);
        }
      },
      onError: (error) => {
        Swal.close(); // Cerrar la alerta de carga
        const responseData = error.response?.data;
        const apiErrorMessage = typeof responseData === 'string'
          ? responseData
          : responseData?.error || responseData?.message;
        mostrarError(`No se pudo guardar la venta: ${apiErrorMessage || error.message || 'Error desconocido'}`, theme);
        inputRefCodigoBarra.current?.focus();
      }
    });
  }, [
    currentTicketId, tempTable, paymentOption, selectedSinglePaymentType, selectedCustomer,
    totalFinal, mixedPayments, usuario, theme, subtotal,
    descuentoAplicado, surchargeAmount, processedTempTable, isOnline, queryClient,
    quoteConversion, clearSaleState, setIsSummaryModalOpen, reStock, setSaleCompletedId,
    mostrarError, mostrarInfo, inputRefCodigoBarra, createSale, pendingTickets,
    paymentMethods, availableCreditBalance
  ]);

  const handlePrintPreview = useCallback((isThermal = true) => {
    if (tempTable.length === 0) return;

    const previewSaleData = {
      id: '',
      createdAt: new Date(),
      total_amount: subtotal,
      total_neto: totalFinal,
      surcharge_amount: surchargeAmount,
      promotion_discount: descuentoAplicado,
      sale_details: tempTable.map(item => ({
        stock: { name: item.name },
        quantity: item.quantity_for_stock_deduction || item.quantity,
        price: item.price,
        cost: item.cost,
        presentation_quantity: item.presentation_id ? item.quantity : null,
        unit_name: item.unitName || item.unit_name || null,
        line_total: item.cost,
        is_refill: item.is_refill === true,
        refill_component_name: item.refill_component_name || null
      })),
      sale_payments: paymentOption === 'single'
        ? [{ payment: { method: selectedSinglePaymentType?.method || selectedSinglePaymentType?.nombre || 'Efectivo' }, amount: totalFinal }]
        : mixedPayments.map(p => {
          const method = paymentMethods.find(pm => pm.id === p.payment_method_id);
          return { payment: { method: method?.method || method?.nombre || 'Mixto' }, amount: p.amount };
        })
    };

    printReceipt(previewSaleData, 'sale', selectedCustomer?.name || 'Consumidor Final', businessConfig, isThermal);
  }, [tempTable, subtotal, totalFinal, surchargeAmount, descuentoAplicado, paymentOption, selectedSinglePaymentType, mixedPayments, paymentMethods, selectedCustomer, businessConfig]);

  // Función para guardar/actualizar ticket pendiente
  const handleSavePendingTicket = useCallback(async (fromSummaryModal = false) => {
    if (isLoadingActiveSession) {
      mostrarInfo('Verificando estado de la sesión de caja. Por favor, espere.', theme);
      return;
    }

    if (!activeSessionData || !activeSessionData.id) {
      mostrarError('No se pudo identificar la sesión de caja activa. Asegúrese de haber iniciado una sesión de caja antes de guardar un ticket.', theme);
      return;
    }

    if (tempTable.length === 0) {
      mostrarError('No hay productos en la venta', theme);
      return;
    }

    if (fromSummaryModal) {
      setIsSummaryModalOpen(false);
    }

    const { subtotal, impuesto, descuento: descuentoAplicado, totalFinal } = calcularTotal();

    const ticket_data = {
      tempTable: [...tempTable],
      customer: selectedCustomer,
      paymentType: selectedSinglePaymentType,
      paymentOption,
      mixedPayments,
      subtotal,
      impuesto,
      descuento: descuentoAplicado,
      totalFinal,
      ivaActivo,
      usuario: { nombre: usuario.nombre } // <-- AÑADIR INFO DEL USUARIO
    };

    // Determine if it's an update or a new creation
    if (currentTicketId) { // It's an update
      mostrarCarga('Actualizando Ticket...', theme); // Show loading message
      try {
        const dataToSend = {
          name: pendingTickets.find(t => t.local_id === currentTicketId)?.data?.name || 'Ticket Actualizado', // Keep original name or default
          ticket_data,
          cash_session_id: activeSessionData.id,
          user_id: usuario.id
        };

        const response = await syncService.savePendingTicket(dataToSend, isOnline, currentTicketId); // Pass currentTicketId for update

        if (response.success) {
          if (response.synced) {
            await mostrarExito('Ticket pendiente actualizado correctamente.', theme); // Await the success message
          } else {
            await mostrarInfo('Ticket pendiente actualizado localmente. Se sincronizará al recuperar la conexión.', theme); // Await the info message
          }
          clearSaleState();
          refetchPendingTickets();
        } else {
          mostrarError('Error al actualizar el ticket pendiente localmente.', theme);
        }
      } catch (error) {
        console.error('Error al actualizar ticket pendiente:', error);
        mostrarError('Error al actualizar ticket pendiente: ' + (error.message || 'Error desconocido'), theme);
        if (fromSummaryModal) {
          setIsSummaryModalOpen(true);
        }
      } finally {
        Swal.close(); // Dismiss loading message
      }
    } else { // It's a new creation
      try {
        const result = await mostrarInput({
          title: 'Guardar Ticket Pendiente',
          inputLabel: 'Por favor, ingrese un nombre para el ticket pendiente (ej: Pedido de Ana):',
          inputValidator: (value) => {
            if (!value) {
              return '¡Necesitas escribir algo!';
            }
          }
        }, theme);

        if (result.isConfirmed && result.value) {
          const ticketName = result.value;
          const dataToSend = {
            name: ticketName.trim(),
            ticket_data,
            cash_session_id: activeSessionData.id, // <-- AÑADIR ID DE SESIÓN
            user_id: usuario.id // <-- AÑADIR ID DE USUARIO
          };

          const response = await syncService.savePendingTicket(dataToSend, isOnline); // No localId for creation

          if (response.success) {
            if (response.synced) {
              mostrarExito('Ticket guardado correctamente.', theme);
            } else {
              mostrarInfo('Ticket guardado localmente. Se sincronizará al recuperar la conexión.', theme);
            }
            clearSaleState();
            refetchPendingTickets();
          } else {
            mostrarError('Error al guardar el ticket pendiente localmente.', theme);
          }

        } else {
          if (fromSummaryModal) {
            setIsSummaryModalOpen(true);
          }
        }
      } catch (error) {
        console.error('Error al guardar ticket pendiente:', error);
        mostrarError('Error al guardar ticket pendiente: ' + (error.message || 'Error desconocido'), theme);
        if (fromSummaryModal) {
          setIsSummaryModalOpen(true);
        }
      }
    }
  }, [
    tempTable, activeSessionData, isLoadingActiveSession, theme,
    clearSaleState, refetchPendingTickets, calcularTotal,
    selectedCustomer, selectedSinglePaymentType, paymentOption, mixedPayments,
    ivaActivo, setIsSummaryModalOpen, isOnline, currentTicketId, pendingTickets, usuario.id, usuario.nombre
  ]);


  // Guardar el array en localStorage cada vez que cambie
  useEffect(() => {
    localStorage.setItem('tempTable', JSON.stringify(tempTable));
    // Recalcular el total cada vez que tempTable cambie
    setTotalCost(calcularTotal().totalFinal);
  }, [tempTable]);

  useEffect(() => {
    const applyCombosAndSetTable = () => {
      if (!combos || combos.length === 0 || !tempTable) {
        return;
      }

      let newItems = JSON.parse(JSON.stringify(tempTable));
      let comboApplied;
      let changesMade = false;

      do {
        comboApplied = false;
        for (const combo of combos) {
          const productItemsInCart = newItems.filter(item => item.type === 'product' || !item.type);
          const itemCounts = productItemsInCart.reduce((acc, item) => {
            acc[item.stock_id] = (acc[item.stock_id] || 0) + item.quantity;
            return acc;
          }, {});

          const canMakeCombo = combo.combo_items.every(
            (comboItem) => (itemCounts[comboItem.stock_id] || 0) >= comboItem.quantity
          );

          if (canMakeCombo) {
            changesMade = true;
            comboApplied = true;

            // Remove ingredients
            for (const comboItem of combo.combo_items) {
              let quantityToDeduct = comboItem.quantity;
              newItems = newItems.map(cartItem => {
                if ((cartItem.type === 'product' || !cartItem.type) && cartItem.stock_id === comboItem.stock_id && quantityToDeduct > 0) {
                  const deduction = Math.min(cartItem.quantity, quantityToDeduct);
                  cartItem.quantity -= deduction;
                  cartItem.cost = cartItem.quantity * parseFloat(cartItem.price);
                  quantityToDeduct -= deduction;
                }
                return cartItem;
              }).filter(cartItem => cartItem.quantity > 0);
            }

            // Add combo
            const existingCombo = newItems.find(item => item.type === 'combo' && item.id === combo.id);
            if (existingCombo) {
              existingCombo.quantity += 1;
              existingCombo.cost = existingCombo.quantity * parseFloat(combo.price);
            } else {
              newItems.unshift({
                temp_id: Date.now() + Math.random(),
                id: combo.id,
                name: combo.name,
                price: combo.price,
                quantity: 1,
                cost: parseFloat(combo.price),
                type: 'combo',
                description: combo.combo_items.map(ci => {
                  const num = parseFloat(ci.quantity);
                  const formattedQty = num % 1 === 0 ? num : num.toFixed(3);
                  return `${formattedQty}x ${ci.stock.name}`;
                }).join(', '),
              });
            }
            break; // Restart scan
          }
        }
      } while (comboApplied);

      if (changesMade) {
        setTempTable(currentTable => {
          if (JSON.stringify(currentTable) !== JSON.stringify(newItems)) {
            return newItems;
          }
          return currentTable;
        });
      }
    };

    const timer = setTimeout(() => {
      applyCombosAndSetTable();
    }, 500);

    return () => clearTimeout(timer);

  }, [tempTable, combos]);

  const isConfirmButtonDisabled = useCallback(() => {
    if (isSavingSale || tempTable.length === 0) {
      return true;
    }

    if (paymentOption === 'single') {
      if (!selectedSinglePaymentType) {
        return true; // Si no hay método de pago, deshabilitado
      }

      const paymentMethodName = (selectedSinglePaymentType.method || selectedSinglePaymentType.nombre || '').toLowerCase();

      if (isCreditBalanceMethod(selectedSinglePaymentType)) {
        if (!isOnline || Number(selectedCustomer?.id) === 1) {
          return true;
        }
        return totalFinal <= 0 || totalFinal > availableCreditBalance + 0.001;
      }

      // Si es crédito, la validación del cliente se hará al hacer clic.
      // Aquí, el botón debe estar habilitado.
      if (paymentMethodName.includes('credito')) {
        return false;
      }

      // Para los demás pagos (efectivo, etc.), el monto recibido debe ser suficiente
      return amountReceived === '' || parseFloat(amountReceived) < totalFinal;

    } else { // Pago Mixto
      return validateMixedPayments() !== true;
    }
  }, [
    isSavingSale,
    tempTable.length,
    paymentOption,
    selectedSinglePaymentType,
    amountReceived,
    totalFinal,
    validateMixedPayments,
    isOnline,
    selectedCustomer,
    availableCreditBalance
  ]);

  // Efecto para atajos de teclado globales (versión 7 - keydown con preventDefault inmediato)
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (!e.key) return;
      const key = typeof e.key === 'string' ? e.key.toLowerCase() : ''; // Ensure e.key is a string

      // IMPORTANTE: Capturar Alt+M ANTES de que el navegador lo procese
      if (e.altKey && key === 'm') {
        // Prevenir COMPLETAMENTE el comportamiento por defecto del navegador
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();

        // Solo procesar si estamos en el modal de resumen
        if (isSummaryModalOpen) {
          setPendingTicketsModalMode('infoOnly');
          setShowPendingTickets(true);
        }

        // Retornar false para asegurar que no se propague
        return false; // Para compatibilidad con algunos navegadores/eventos
      }

      // Atajos que solo funcionan cuando el modal de resumen está abierto
      if (isSummaryModalOpen) {
        if (e.altKey && key === 'v') {
          e.preventDefault();
          // Llamar directamente a la función de guardar venta
          handleSaveSale();
          return;
        }
        if (e.altKey && key === 'p') {
          e.preventDefault();
          if (!currentTicketId) {
            handleSavePendingTicket(true);
          } else {
            mostrarInfo('No puedes guardar un ticket pendiente que ya está siendo editado.', theme);
          }
          return;
        }
        if (e.altKey && key === 'c') {
          e.preventDefault();
          setIsSummaryModalOpen(false);
          setTimeout(() => {
            confirmAction(() => {
              setTempTable([]);
              setValues({});
              setSelectedProduct(null);
              setCurrentTicketId(null);
              const defaultMethod = paymentMethods?.find(method =>
                method.method?.toLowerCase().includes('efectivo') ||
                method.nombre?.toLowerCase().includes('efectivo')
              );
              setSelectedSinglePaymentType(defaultMethod || null);
              setPaymentOption('single');
              setMixedPayments([
                { payment_method_id: null, amount: '' },
                { payment_method_id: null, amount: '' }
              ]);
              setSelectedCustomer({ id: 1, name: "Consumidor Final" });
              setDescuento(0);
              setIvaActivo(false);
              localStorage.removeItem('tempTable');
              setAmountReceived('');
              inputRefCodigoBarra.current?.focus();
            }, () => {
              setIsSummaryModalOpen(true);
            }, theme);
          }, 300);
          return;
        }
        if (e.altKey && key === 't') {
          e.preventDefault();
          handlePrintPreview(true); // Imprimir Térmico (80mm)
          return;
        }
      }
      if (isSummaryModalOpen) return; // <--- ADD THIS LINE TO PREVENT FALL-THROUGH

      // Atajos globales (no se ejecutan si hay otros modales abiertos)
      const isAnyModalOpen = isCajaModalOpen || showManualEntryModal || showPendingTickets || isPesableModalOpen || isSummaryModalOpen || isPresentationModalOpen || Boolean(productionRequest);

      if (e.altKey && key === 'f') {
        e.preventDefault();
        if (tempTable.length > 0) {
          setIsSummaryModalOpen(true);
        } else {
          mostrarError('No hay productos en la venta para finalizar.', theme);
        }
        return;
      }

      // NEW GLOBAL Alt+P
      if (e.altKey && key === 'p') {
        e.preventDefault();
        if (tempTable.length > 0) {
          handleSavePendingTicket(false); // Pass false as it's not from SummarySaleModal
        } else {
          mostrarError('No hay productos en la venta para guardar como ticket pendiente.', theme);
        }
        return;
      }

      // El resto de atajos globales solo se activan si no hay NINGÚN modal abierto
      if (!isAnyModalOpen) {
        if (e.altKey && key === 'd') { // Alt+D for Vaciar Venta
          e.preventDefault();
          if (tempTable.length > 0) {
            mostrarConfirmacion(
              {
                title: '¿Vaciar Venta?',
                text: 'Se eliminarán todos los productos de la venta actual. ¿Estás seguro?',
                confirmButtonText: 'Sí, vaciar'
              },
              theme,
              () => { // onConfirm
                clearSaleState();
              }
            );
          } else {
            mostrarError('No hay productos en la venta para vaciar.', theme);
          }
          return;
        }
        if (e.altKey && key === 'b') { // Alt+B for Autocomplete
          e.preventDefault();
          autocompleteInputRef.current?.focus();
        }
        if (e.altKey && key === 'x') { // Alt+X for Manual Entry
          e.preventDefault();
          setShowManualEntryModal(true);
          setFormValues({ quantityPerUnits: 1 });
          setSelectedProduct(null);
        }
        if (e.altKey && key === 'c') { // Alt+C for Custom Quantity
          e.preventDefault();
          setCustomQuantityMode(true);
          setCustomQuantity('');
          setValues(prev => ({ ...prev, barcode: '' }));
          inputRefCodigoBarra.current?.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown, {
      capture: true,
      passive: false
    });

    return () => {
      document.removeEventListener('keydown', handleKeyDown, {
        capture: true,
        passive: false
      });
    };
  }, [
    tempTable, isCajaModalOpen, showManualEntryModal, showPendingTickets,
    isPesableModalOpen, isSummaryModalOpen, isPresentationModalOpen, productionRequest, handleSaveSale, handleSavePendingTicket, handlePrintPreview,
    totalFinal, paymentMethods, selectedCustomer, isConfirmButtonDisabled, isLoadingActiveSession, activeSessionData,
    currentTicketId, theme
  ]);


  useEffect(() => {
    if (isPesableModalOpen) {
      const timer = setTimeout(() => {
        weightInputRef.current?.focus();
      }, 100); // Pequeño delay para asegurar que el modal esté completamente renderizado
      return () => clearTimeout(timer);
    }
  }, [isPesableModalOpen]);

  // Efecto para manejar el monto recibido según el método de pago
  useEffect(() => {
    if (isSummaryModalOpen && paymentOption === 'single') {
      const paymentMethodName = (selectedSinglePaymentType?.method || selectedSinglePaymentType?.nombre || '').toLowerCase();

      if (isCreditBalanceMethod(selectedSinglePaymentType)) {
        setAmountReceived('0');
      } else if (paymentMethodName.includes('credito')) {
        setAmountReceived('0'); // Establecer a 0 para crédito, ya que no se recibe monto
      } else if (paymentMethodName.includes('efectivo')) {
        setAmountReceived(''); // Limpiar para efectivo, el usuario ingresará el monto
        // Enfocar el input después de un pequeño retraso para asegurar que esté renderizado y habilitado
        const timer = setTimeout(() => {
          if (amountReceivedInputRef.current) {
            amountReceivedInputRef.current.focus();
          }
        }, 100);
        return () => clearTimeout(timer);
      } else if (selectedSinglePaymentType) { // Otros métodos de pago (Tarjeta, MP, etc.)
        setAmountReceived(totalFinal.toFixed(2)); // Autocompletar con el total
      }
    }
  }, [selectedSinglePaymentType, totalFinal, isSummaryModalOpen, paymentOption]);

  // Efecto para autofocus en el campo de nombre del producto en el modal manual
  useEffect(() => {
    if (showManualEntryModal) {
      const timer = setTimeout(() => {
        manualProductNameRef.current?.focus();
      }, 100); // Pequeño delay para asegurar que el modal esté completamente renderizado
      return () => clearTimeout(timer);
    }
  }, [showManualEntryModal]);

  // Efecto para enfocar el campo de código de barras después de cerrar el modal de tickets pendientes
  useEffect(() => {
    if (!showPendingTickets && inputRefCodigoBarra.current) {
      inputRefCodigoBarra.current.focus();
    }
  }, [showPendingTickets]);

  // Efecto para refrescar tickets pendientes al abrir el modal
  useEffect(() => {
    if (showPendingTickets) {
      refetchPendingTickets();
    }
  }, [showPendingTickets, refetchPendingTickets]);

  // Set default payment method to "Efectivo" when payment methods are loaded
  useEffect(() => {
    if (paymentMethods && Array.isArray(paymentMethods) && paymentMethods.length > 0 && !selectedSinglePaymentType && paymentOption === 'single') {
      const defaultMethod = paymentMethods.find(method =>
        method.method?.toLowerCase().includes('efectivo') ||
        method.nombre?.toLowerCase().includes('efectivo')
      );
      if (defaultMethod) {
        setSelectedSinglePaymentType(defaultMethod);
      }
    }
  }, [paymentMethods]);

  // Efecto para mostrar la alerta de éxito DESPUÉS de que el modal se haya cerrado
  useEffect(() => {
    if (saleCompletedId) {
      mostrarExito(`Venta #${saleCompletedId} registrada correctamente`, theme).then(() => {
        // Pequeño retraso para asegurar que Swal haya terminado su animación de cierre
        // y liberado el control del foco antes de que intentemos moverlo.
        focusBarcodeInput();
        setSaleCompletedId(null); // Resetear el estado para futuras ventas
      });
    }
  }, [saleCompletedId]);

  // Efecto para validar la combinación de pago y cliente en tiempo real
  useEffect(() => {
    if (isSummaryModalOpen && paymentOption === 'single') {
      const paymentMethodName = (selectedSinglePaymentType?.method || selectedSinglePaymentType?.nombre || '').toLowerCase();
      if (isCreditBalanceMethod(selectedSinglePaymentType)) {
        if (!isOnline) {
          setSummaryError('El saldo a favor solo puede usarse con conexión.');
        } else if (Number(selectedCustomer?.id) === 1) {
          setSummaryError('No se puede aplicar saldo a favor al Consumidor Final. Por favor, seleccione un cliente válido.');
        } else if (totalFinal > availableCreditBalance + 0.001) {
          setSummaryError(`Saldo a favor insuficiente. Disponible: ${formatCurrency(availableCreditBalance)}.`);
        } else {
          setSummaryError('');
        }
      } else if (paymentMethodName.includes('credito') && selectedCustomer?.id === 1) {
        setSummaryError('No se puede otorgar crédito al Consumidor Final. Por favor, seleccione un cliente válido.');
      } else {
        setSummaryError(''); // Limpiar error si la combinación es válida
      }
    } else {
      setSummaryError(''); // Limpiar error si el modal está cerrado o es pago mixto
    }
  }, [isSummaryModalOpen, paymentOption, selectedSinglePaymentType, selectedCustomer, isOnline, totalFinal, availableCreditBalance]);

  const deletingItemTempTable = (temp_id) => {
    const setFocus = () => {
      setTimeout(() => {
        if (!isSummaryModalOpen) {
          focusBarcodeInput();
        }
      }, 100);
    };

    const onConfirm = () => {
      setTempTable(prevTable => prevTable.filter((item) => item.temp_id !== temp_id));
      setCurrentTicketId(null);
      setFocus();
    };

    const onCancel = () => {
      setFocus();
    };

    confirmAction(onConfirm, onCancel, '¿Estás seguro?', theme);
  };

  const setValuesForm = (item) => {
    const displayPrice = item.price;
    const displayQuantity = item.quantity;

    setFormValues({
      stock_id: item.stock_id,
      name: item.name,
      description: item.description,
      price: displayPrice,
      quantityPerUnits: displayQuantity,
      category_id: item.category_id,
      units_id: item.units_id,
      purchaseCost: item.purchase_cost ?? ''
    });
  };

  const editItemTempTable = (temp_id) => {
    const item = tempTable.find(i => i.temp_id === temp_id);
    if (!item) return;

    // If the item is a real product from stock, find it in the main list
    // and set it as the Autocomplete's value to prevent errors.
    if (item.stock_id) {
      const productFromStock = stock?.products?.find(p => p.id === item.stock_id);
      setSelectedProduct(productFromStock || null);
    } else {
      // If it's a manual entry, there's nothing to select in the Autocomplete.
      setSelectedProduct(null);
    }

    const index = tempTable.findIndex(i => i.temp_id === temp_id);

    setValuesForm(item);
    setEditingItem(item);
    setEditingIndex(index);
    setShowManualEntryModal(true);
    // DO NOT remove the item from the table anymore.
  };

  const agregar = () => {
    const { stock_id, quantityPerUnits, price, name, description } = values;

    const itemToAdd = {
      stock_id: stock_id || null,
      quantityPerUnits: parseFloat(quantityPerUnits) || 1,
      price: parseFloat(price) || 0,
      name: name || 'Producto',
      description: description || 'Descripción',
      cost: (parseFloat(quantityPerUnits) || 1) * (parseFloat(price) || 0),
    };

    setTempTable(prevTable => [...prevTable, itemToAdd]);
    setValues({});
    setSelectedProduct(null);
    setIsManualEntryMode(false);
    setCustomQuantityMode(false);
    setCustomQuantity('');

    // Return focus to barcode field
    focusBarcodeInput();
  };

  const finalizeManualEntry = (itemToFinalize, forceSale = false) => {
    setTempTable(prevTable => {
      let newTable;
      if (editingItem && editingIndex !== null) {
        // If editing, insert at the original position
        newTable = [...prevTable];
        newTable.splice(editingIndex, 1, { ...itemToFinalize, force_sale: forceSale });
      } else {
        // If adding new, prepend to the start
        newTable = [{ ...itemToFinalize, force_sale: forceSale }, ...prevTable];
      }
      return newTable;
    });

    // Reset editing state
    setEditingItem(null);
    setEditingIndex(null);
    setFormValues({});
    setSelectedProduct(null);
    setShowManualEntryModal(false);
    setCustomQuantityMode(false);
    setCustomQuantity('');
    setIsManualEntryMode(false); // Asegurar que el modo manual se desactive al agregar

    // Volver el foco al campo de código de barras
    focusBarcodeInput();
  };

  const handleManualEntrySubmit = () => {
    const { quantityPerUnits, price, purchaseCost, name, description, category_id, units_id, stock_id } = formValues;
    // Validaciones básicas
    if (!name || !price || !quantityPerUnits) {
      mostrarError('Por favor complete los campos obligatorios: Nombre, Precio y Cantidad', theme);
      return;
    }

    const isCombo = editingItem?.type === 'combo';
    const editingRefill = Boolean(editingItem?.is_refill);
    if (editingRefill && !Number.isInteger(parseFloat(quantityPerUnits))) {
      mostrarError('La cantidad de un refill debe ser entera para reingresar envases.', theme);
      return;
    }

    let itemToAdd = {
      temp_id: editingItem?.temp_id || Date.now() + Math.random(),
      id: editingItem?.id,
      stock_id: stock_id || null,
      presentation_id: editingItem?.presentation_id || null,
      presentation_name: editingItem?.presentation_name || null,
      unitName: editingItem?.unitName || editingItem?.unit_name || null,
      combo_items: editingItem?.combo_items,
      type: editingItem?.type || (editingItem?.presentation_id ? 'presentation' : (stock_id ? 'product' : undefined)),
      quantity: parseFloat(quantityPerUnits) || 1, // This is the display quantity (number of presentations or base units)
      name: name.trim(),
      description: description?.trim() || (editingItem ? editingItem.description : 'Producto manual'),
      category_id: category_id || null,
      units_id: units_id || null,
      is_manual_entry: isCombo ? false : !stock_id,
      base_price: editingItem?.base_price ?? null,
      refill_price: editingItem?.refill_price ?? null,
      refill_component_id: editingItem?.refill_component_id ?? null,
      refill_component_name: editingItem?.refill_component_name ?? null,
      is_refill_available: editingItem?.is_refill_available ?? false,
      is_refill: editingRefill,
    };

    const refillSourceProduct = stock?.products?.find(product => (
      Number(product.id) === Number(itemToAdd.stock_id)
    ));
    if (refillSourceProduct && itemToAdd.type === 'product') {
      const refillComponent = (refillSourceProduct.components || []).find(component => (
        Number(component.component_stock_id ?? component.component?.id) === Number(refillSourceProduct.refill_component_id)
      ));
      itemToAdd.base_price = itemToAdd.base_price ?? Number(refillSourceProduct.price);
      itemToAdd.refill_price = itemToAdd.refill_price ?? (
        refillSourceProduct.refill_price === null || refillSourceProduct.refill_price === undefined
          ? null
          : Number(refillSourceProduct.refill_price)
      );
      itemToAdd.refill_component_id = itemToAdd.refill_component_id || refillSourceProduct.refill_component_id || null;
      itemToAdd.refill_component_name = itemToAdd.refill_component_name || refillComponent?.component?.name || null;
      itemToAdd.is_refill_available = itemToAdd.is_refill_available || Boolean(
        refillSourceProduct.product_type === 'composite'
        && refillSourceProduct.refill_component_id
        && refillSourceProduct.refill_price !== null
        && refillSourceProduct.refill_price !== undefined
      );
    }
    if (editingRefill && Number(editingItem?.stock_id) !== Number(itemToAdd.stock_id)) {
      itemToAdd.is_refill = false;
    }

    const isPresentation = itemToAdd.presentation_id !== undefined && itemToAdd.presentation_id !== null;

    if (isPresentation) {
      if (!Number.isInteger(itemToAdd.quantity)) {
        mostrarError('La cantidad de presentaciones debe ser un número entero.', theme);
        return;
      }
      // For presentations, 'price' from the form is the price of one presentation.
      itemToAdd.price = parseFloat(price) || 0; // Price of one presentation
      itemToAdd.cost = itemToAdd.quantity * itemToAdd.price; // Total cost for X presentations
      // Calculate quantity for stock deduction based on the original presentation's base units
      const originalPresentation = stock?.products?.find(p => p.id === itemToAdd.stock_id)
        ?.presentations?.find(pres => pres.id === itemToAdd.presentation_id);
      if (originalPresentation) {
        itemToAdd.quantity_for_stock_deduction = itemToAdd.quantity * originalPresentation.quantity_in_base_units;
      } else {
        // Fallback if original presentation not found (shouldn't happen if data is consistent)
        itemToAdd.quantity_for_stock_deduction = itemToAdd.quantity;
      }
    } else {
      const stockItemForValidation = stock?.products?.find(s => s.id === itemToAdd.stock_id);
      if (stockItemForValidation && !productAllowsDecimalQuantity(stockItemForValidation) && !Number.isInteger(itemToAdd.quantity)) {
        mostrarError(`${stockItemForValidation.name} requiere una cantidad entera.`, theme);
        return;
      }
      // For base products, 'price' from the form is unit price.
      itemToAdd.price = parseFloat(price) || 0; // Unit price
      if (!itemToAdd.is_refill) {
        itemToAdd.base_price = itemToAdd.price;
      }
      itemToAdd.cost = itemToAdd.quantity * itemToAdd.price; // Total cost
      itemToAdd.quantity_for_stock_deduction = itemToAdd.quantity; // Same as display quantity
    }

    if (itemToAdd.is_manual_entry) {
      const parsedPurchaseCost = Number.parseFloat(purchaseCost);
      itemToAdd.purchase_cost = Number.isFinite(parsedPurchaseCost) && parsedPurchaseCost > 0
        ? parsedPurchaseCost
        : itemToAdd.price;
    }

    if (itemToAdd.stock_id) {
      const stockItem = stock?.products?.find(s => s.id === itemToAdd.stock_id);
      const availableStock = stockItem ? stockItem.stock : 0;

      if (availableStock < itemToAdd.quantity_for_stock_deduction) { // Use quantity_for_stock_deduction here
        // Ocultar el modal de entrada manual antes de mostrar la confirmación
        setShowManualEntryModal(false);

        setTimeout(() => {
          mostrarConfirmacion({
            title: 'Stock Insuficiente',
            html: `
              <p>Producto: <strong>${itemToAdd.name}</strong></p>
              <p>Cantidad Solicitada: <strong>${itemToAdd.quantity_for_stock_deduction}</strong></p>
              ${buildCompositeStockHelp(stockItem, itemToAdd.quantity_for_stock_deduction - availableStock)}
              <br/>
              <p>¿Desea continuar la venta y dejar el stock en negativo?</p>
            `,
            stockInfo: availableStock, // Pasar la información de stock por separado
            icon: 'warning',
            confirmButtonText: 'Sí, continuar',
            cancelButtonText: 'No, cancelar'
          }, theme, () => {
            // Forzar venta
            finalizeManualEntry(itemToAdd, true);
          }, () => {
            // Si se deniega, restaurar el ítem original si se estaba editando

            // Volver a mostrar el modal de entrada manual
            setShowManualEntryModal(true);
            setFormValues(editingItem); // Restaurar los valores del formulario
            setValues(prev => ({ ...prev, barcode: '' }));
            setTimeout(() => { inputRefCodigoBarra.current?.focus(); }, 100);
          });
        }, 300); // Pequeño retraso para asegurar que el modal se oculte completamente
      } else {
        finalizeManualEntry(itemToAdd, false);
      }
    } else {
      finalizeManualEntry(itemToAdd, false);
    }
  };

  const handleCloseManualEntryModal = () => {
    // When canceling an edit, we no longer need to modify the tempTable
    // because the original item was never removed.

    // Reset all states related to manual entry/editing
    setShowManualEntryModal(false);
    setFormValues({});
    setSelectedProduct(null);
    setEditingItem(null);
    setEditingIndex(null);
    setIsManualEntryMode(false); // Asegurar que el modo manual se desactive
    setValues(prev => ({ ...prev, barcode: '' })); // Limpiar el campo de código de barras principal

    // Volver el foco al campo de código de barras
    setTimeout(() => {
      inputRefCodigoBarra.current?.focus();
    }, 100);
  };



  // Función para cargar ticket pendiente
  const handleLoadPendingTicket = (ticket) => {
    // El ticket viene de Dexie, los datos de la venta están en ticket.data.ticket_data
    const data = ticket.data.ticket_data;

    setTempTable(data.tempTable);
    setSelectedCustomer(data.customer);
    setSelectedSinglePaymentType(data.paymentType);
    setPaymentOption(data.paymentOption || 'single');
    setMixedPayments(data.mixedPayments || [{ payment_method_id: null, amount: '' }, { payment_method_id: null, amount: '' }]);
    setIvaActivo(data.ivaActivo);
    setDescuento(data.descuento);
    setCurrentTicketId(ticket.local_id); // Usar el ID local para la gestión interna
    setQuoteConversion(null);
    sessionStorage.removeItem('pendingQuoteConversion');
    setShowPendingTickets(false);

    // Guardar en localStorage para persistencia local mientras se edita
    localStorage.setItem('tempTable', JSON.stringify(data.tempTable));
  };

  // Función para eliminar ticket pendiente
  const handleDeletePendingTicket = (ticketId) => {
    const ticketToDelete = pendingTickets.find(t => t.local_id === ticketId);
    if (!ticketToDelete) {
      mostrarError('No se pudo encontrar el ticket para eliminar.', theme);
      return;
    }

    mostrarConfirmacion(
      {
        title: '¿Estás seguro?',
        text: '¿Quieres eliminar este ticket pendiente?'
      },
      theme,
      async () => { // onConfirm
        setShowPendingTickets(false);
        mostrarCarga('Eliminando Ticket...', theme);

        try {
          const response = await syncService.deletePendingTicket(ticketToDelete, isOnline);

          if (response.success) {
            mostrarExito('Ticket eliminado correctamente.', theme);
            if (currentTicketId === ticketId) {
              clearSaleState();
            }
            queryClient.invalidateQueries({ queryKey: ['pendingTickets'] });
          } else {
            mostrarError('No se pudo eliminar el ticket.', theme);
          }
        } catch (error) {
          console.error("Error al eliminar ticket:", error);
          mostrarError('Ocurrió un error al eliminar el ticket.', theme);
        }
      }
    );
  };



  const handleSelectedPresentation = (selectedOption) => {
    const baseProduct = productWithPresentations;
    if (!baseProduct) {
      mostrarError('Error: Producto base no encontrado.', theme);
      return;
    }

    // Case 1: User chose the special "Sell by base unit" option
    if (selectedOption.id === 'base_product_sale') {
      if (selectedOption.tipo_venta === 'pesable') {
        setProductToWeigh(baseProduct); // Pass the base product itself
        setIsPesableModalOpen(true);
        setWeight('');
      } else { // It's a unitario product
        const quantityToAdd = pendingQuantity || 1;
        handleAddItemToCart(baseProduct, quantityToAdd);
      }
    }
    // Case 2: User chose a real presentation
    else {
      const fullPresentationData = baseProduct.presentations.find(p => p.id === selectedOption.id);
      if (!fullPresentationData) {
        mostrarError('Error: Datos de la presentación no encontrados.', theme);
        return;
      }

      // Whether the base product is weighable or not, a presentation has a fixed price and quantity.
      // Just add it to the cart.
      const quantityOfPresentationsToAdd = pendingQuantity || 1;
      addPresentationToCart(fullPresentationData, baseProduct, quantityOfPresentationsToAdd);
    }

    // Common cleanup for all paths
    setIsPresentationModalOpen(false);
    setProductWithPresentations(null);
    setPendingQuantity(null);
    setCustomQuantityMode(false);
    setCustomQuantity('');
    setTimeout(() => {
      inputRefCodigoBarra.current?.focus();
    }, 100);
  };

  const addPresentationToCart = (presentation, baseProduct, quantity, forceSale = false) => {
    if (!Number.isInteger(quantity) || quantity <= 0) {
      mostrarError('La cantidad de presentaciones debe ser un número entero mayor a cero.', theme);
      return;
    }
    const totalBaseUnitsForStock = quantity * presentation.quantity_in_base_units;
    const priceOfOnePresentation = presentation.price;
    const totalCostForPresentations = quantity * priceOfOnePresentation;

    const existingItemIndex = tempTable.findIndex(item =>
      item.stock_id === baseProduct.id && item.presentation_id === presentation.id
    );

    if (existingItemIndex !== -1) {
      setTempTable(prevTable => {
        const updatedTable = [...prevTable];
        const existingItem = { ...updatedTable[existingItemIndex] };
        existingItem.quantity += quantity;
        existingItem.cost += totalCostForPresentations;
        existingItem.quantity_for_stock_deduction += totalBaseUnitsForStock;
        if (forceSale) {
          existingItem.force_sale = true;
        }
        updatedTable[existingItemIndex] = existingItem;
        return updatedTable;
      });
    } else {
      const itemToAdd = {
        temp_id: Date.now() + Math.random(),
        stock_id: baseProduct.id,
        presentation_id: presentation.id,
        presentation_name: presentation.name,
        quantity: quantity,
        price: priceOfOnePresentation,
        name: `${baseProduct.name} (${presentation.name})`,
        description: baseProduct.description,
        category_id: baseProduct.category_id,
        units_id: baseProduct.units_id,
        unitName: baseProduct.unitName,
        cost: totalCostForPresentations,
        force_sale: forceSale,
        is_manual_entry: false,
        quantity_for_stock_deduction: totalBaseUnitsForStock,
        type: 'presentation'
      };
      setTempTable(prevTable => [itemToAdd, ...prevTable]);
    }

    setSelectedProduct(null);
    setCustomQuantityMode(false);
    setCustomQuantity('');
    setTimeout(() => {
      inputRefCodigoBarra.current?.focus();
    }, 100);
  };

  const addItem = (product, quantity, forceSale = false) => {
    if (!Number.isFinite(quantity) || quantity <= 0) {
      mostrarError('Ingrese una cantidad mayor a cero.', theme);
      return;
    }
    if (!productAllowsDecimalQuantity(product) && !Number.isInteger(quantity)) {
      mostrarError(`${product.name} requiere una cantidad entera.`, theme);
      return;
    }
    const existingItemIndex = tempTable.findIndex(item => (
      item.stock_id === product.id
      && item.type === 'product'
      && !item.is_refill
    ));

    if (existingItemIndex !== -1) {
      setTempTable(prevTable => {
        const updatedTable = [...prevTable];
        const existingItem = { ...updatedTable[existingItemIndex] };
        existingItem.quantity += quantity;
        existingItem.cost = existingItem.quantity * parseFloat(existingItem.price);
        existingItem.quantity_for_stock_deduction = existingItem.quantity;
        if (forceSale) {
          existingItem.force_sale = true;
        }
        updatedTable[existingItemIndex] = existingItem;
        return updatedTable;
      });
    } else {
      const refillComponent = (product.components || []).find(component => (
        Number(component.component_stock_id ?? component.component?.id) === Number(product.refill_component_id)
      ));
      const itemToAdd = {
        temp_id: Date.now() + Math.random(),
        stock_id: product.id,
        quantity: quantity,
        price: Number(product.price),
        base_price: Number(product.price),
        refill_price: product.refill_price === null || product.refill_price === undefined
          ? null
          : Number(product.refill_price),
        refill_component_id: product.refill_component_id || null,
        refill_component_name: refillComponent?.component?.name || null,
        is_refill: false,
        is_refill_available: Boolean(
          product.product_type === 'composite'
          && product.refill_component_id
          && product.refill_price !== null
          && product.refill_price !== undefined
        ),
        name: product.name,
        description: product.description,
        category_id: product.category_id,
        units_id: product.units_id,
        unitName: product.unitName,
        cost: quantity * Number(product.price),
        force_sale: forceSale,
        quantity_for_stock_deduction: quantity,
        type: 'product'
      };
      setTempTable(prevTable => [itemToAdd, ...prevTable]);
    }

    setSelectedProduct(null);
    setCustomQuantityMode(false);
    setCustomQuantity('');
    setTimeout(() => {
      inputRefCodigoBarra.current?.focus();
    }, 100);
  };

  const canOfferProduction = useCallback((product) => (
    isOnline
    && (permisos || []).some((permission) => (
      permission === 'accion_producir_producto' || permission === 'accion_editar_producto'
    ))
    && product?.product_type === 'composite'
    && product?.stock_mode !== 'derived'
  ), [isOnline, permisos]);

  const handleConfirmInsufficientStock = useCallback((product, quantity) => {
    addItem(product, quantity, true);
  }, [addItem]);

  const handleAddItemToCart = useCallback((product, quantity) => {
    if (!Number.isFinite(quantity) || quantity <= 0) {
      mostrarError('Ingrese una cantidad mayor a cero.', theme);
      return;
    }
    if (!productAllowsDecimalQuantity(product) && !Number.isInteger(quantity)) {
      mostrarError(`${product.name} requiere una cantidad entera.`, theme);
      return;
    }
    const existingItem = tempTable.find(item => item.stock_id === product.id && item.type === 'product');
    const currentQuantityInCart = existingItem ? existingItem.quantity : 0;
    const requestedQuantity = currentQuantityInCart + quantity;

    const availableStock = parseFloat(product.stock);

    if (availableStock < requestedQuantity) {
      if (canOfferProduction(product)) {
        setProductionRequest({
          mode: 'product',
          product,
          quantityToAdd: quantity,
          requestedQuantity,
          initialQuantity: getProductionQuantityNeeded(requestedQuantity, availableStock)
        });
        return;
      }

      mostrarConfirmacion({
        title: 'Stock Insuficiente',
        html: `
          <p>Producto: <strong>${escapeSaleHtml(product.name)}</strong></p>
          <p>Stock Disponible: <strong>${formatSaleQuantity(availableStock)}</strong></p>
          <p>Stock Solicitado: <strong>${formatSaleQuantity(requestedQuantity)}</strong></p>
          ${buildCompositeStockHelp(product, requestedQuantity - availableStock)}
          <br/>
          <p>¿Desea continuar la venta y dejar el stock en negativo?</p>
        `,
        icon: 'warning',
        confirmButtonText: 'Sí, continuar',
        cancelButtonText: 'No, cancelar'
      }, theme,
        () => {
          // onConfirm: agregar producto y devolver foco
          handleConfirmInsufficientStock(product, quantity);
          focusBarcodeInput();
        },
        () => {
          // onCancel: solo devolver foco
          focusBarcodeInput();
        });
    } else {
      // Stock suficiente
      addItem(product, quantity, false);
    }
  }, [tempTable, theme, addItem, handleConfirmInsufficientStock, canOfferProduction]);

  const handleAddPesableProduct = useCallback(() => {
    if (!productToWeigh || !weight || parseFloat(weight) <= 0) {
      mostrarError('Por favor, ingrese un peso válido.', theme);
      return;
    }

    const enteredWeight = parseFloat(weight);
    let itemToAdd;
    let stockItem;

    if (productToWeigh.stock_id) { // It's a presentation
      stockItem = stock?.products?.find(p => p.id === productToWeigh.stock_id);
      if (!stockItem) {
        mostrarError('Error: Producto base no encontrado para la presentación pesable.', theme);
        return;
      }

      const pricePerBaseUnitOfPresentation = productToWeigh.price / productToWeigh.quantity_in_base_units;
      const calculatedCost = enteredWeight * pricePerBaseUnitOfPresentation;

      itemToAdd = {
        temp_id: Date.now() + Math.random(),
        stock_id: productToWeigh.stock_id,
        presentation_id: productToWeigh.id,
        quantity: enteredWeight,
        price: pricePerBaseUnitOfPresentation,
        name: `${stockItem.name} (${productToWeigh.name})`,
        description: stockItem.description,
        category_id: stockItem.category_id,
        units_id: stockItem.units_id,
        cost: calculatedCost,
        force_sale: false,
        is_manual_entry: false,
        quantity_for_stock_deduction: enteredWeight,
        type: 'presentation'
      };
    } else { // It's a base product
      stockItem = productToWeigh;
      const calculatedCost = enteredWeight * stockItem.price;
      itemToAdd = {
        temp_id: Date.now() + Math.random(),
        stock_id: stockItem.id,
        quantity: enteredWeight,
        price: stockItem.price,
        name: stockItem.name,
        description: stockItem.description,
        category_id: stockItem.category_id,
        units_id: stockItem.units_id,
        cost: calculatedCost,
        force_sale: false,
        is_manual_entry: false,
        quantity_for_stock_deduction: enteredWeight,
        type: 'product'
      };
    }

    const availableStock = stockItem ? stockItem.stock : 0;

    if (availableStock < itemToAdd.quantity_for_stock_deduction) {
      if (canOfferProduction(stockItem)) {
        setIsPesableModalOpen(false);
        setProductionRequest({
          mode: 'weighable',
          product: stockItem,
          itemToAdd,
          quantityToAdd: itemToAdd.quantity_for_stock_deduction,
          requestedQuantity: itemToAdd.quantity_for_stock_deduction,
          initialQuantity: getProductionQuantityNeeded(
            itemToAdd.quantity_for_stock_deduction,
            availableStock
          )
        });
        return;
      }

      // Cerrar el modal de peso ANTES de mostrar la alerta
      setIsPesableModalOpen(false);

      setTimeout(() => {
        mostrarConfirmacion({
          title: 'Stock Insuficiente',
          html: `
              <p>Producto: <strong>${itemToAdd.name}</strong></p>
              <p>Stock Disponible: <strong>${availableStock}</strong></p>
              <p>Cantidad Solicitada: <strong>${itemToAdd.quantity_for_stock_deduction}</strong></p>
              ${buildCompositeStockHelp(stockItem, itemToAdd.quantity_for_stock_deduction - availableStock)}
              <br/>
              <p>¿Desea continuar la venta y dejar el stock en negativo?</p>
            `,
          icon: 'warning',
          confirmButtonText: 'Sí, continuar',
          cancelButtonText: 'No, corregir'
        }, theme,
          () => { // onConfirm: Forzar venta
            setTempTable(prevTable => [{ ...itemToAdd, force_sale: true }, ...prevTable]);
            setProductToWeigh(null);
            setWeight('');
            setPendingQuantity(null);
            setValues(prev => ({ ...prev, barcode: '' }));
            setTimeout(() => inputRefCodigoBarra.current?.focus(), 100);
          },
          () => { // onCancel: Volver a abrir el modal para corregir
            setIsPesableModalOpen(true);
          }
        );
      }, 300); // Delay to allow modal to close
    } else {
      setTempTable(prevTable => [itemToAdd, ...prevTable]);
      setIsPesableModalOpen(false);
      setProductToWeigh(null);
      setWeight('');
      setPendingQuantity(null);
      setValues(prev => ({ ...prev, barcode: '' }));
      setTimeout(() => {
        inputRefCodigoBarra.current?.focus();
      }, 100);
    }
  }, [productToWeigh, weight, theme, stock, setTempTable, setIsPesableModalOpen, setProductToWeigh, setWeight, setPendingQuantity, setValues, canOfferProduction]);

  const handleProductionModalClose = useCallback(() => {
    const request = productionRequest;
    setProductionRequest(null);
    if (request?.mode === 'weighable') {
      setIsPesableModalOpen(true);
      return;
    }
    focusBarcodeInput();
  }, [productionRequest, setIsPesableModalOpen]);

  const handleProductionSuccess = useCallback((data) => {
    const request = productionRequest;
    if (!request) return;
    reStock();

    if (request.mode === 'product') {
      const refreshedProduct = { ...request.product, stock: data.stock, cost: data.cost };
      const availableAfterProduction = Number(data.stock);
      const remainingQuantity = getProductionQuantityNeeded(request.requestedQuantity, availableAfterProduction);
      if (remainingQuantity > 0) {
        setProductionRequest({
          ...request,
          product: refreshedProduct,
          initialQuantity: remainingQuantity
        });
        return;
      }
      setProductionRequest(null);
      addItem(refreshedProduct, request.quantityToAdd, false);
      focusBarcodeInput();
      return;
    }

    if (request.mode === 'weighable') {
      setProductionRequest(null);
      setTempTable((prevTable) => [{ ...request.itemToAdd, force_sale: false }, ...prevTable]);
      setIsPesableModalOpen(false);
      setProductToWeigh(null);
      setWeight('');
      setPendingQuantity(null);
      setValues((prev) => ({ ...prev, barcode: '' }));
      setTimeout(() => inputRefCodigoBarra.current?.focus(), 100);
    }
  }, [productionRequest, reStock, addItem, setTempTable, setIsPesableModalOpen, setProductToWeigh, setWeight, setPendingQuantity, setValues]);

  const handleCustomQuantityEntry = (barcode) => {
    const quantity = parseFloat(barcode);
    if (!isNaN(quantity) && quantity > 0) {
      setPendingQuantity(quantity);
      setCustomQuantity(barcode);
      setValues(prevValues => ({ ...prevValues, barcode: '' }));
      inputRefCodigoBarra.current?.focus();
      return true;
    } else {
      mostrarError('Ingrese una cantidad válida para la cantidad personalizada.', theme);
      return false;
    }
  };

  const handleQuickQuantityEntry = (tempQuantityValue) => {
    const quantity = parseFloat(tempQuantityValue);
    if (!isNaN(quantity) && quantity > 0) {
      setPendingQuantity(quantity);
      setIsQuantityMode(false);
      setTempQuantity('');
      return true;
    } else {
      mostrarError('Ingrese una cantidad válida.', theme);
      return false;
    }
  };

  const handleBarcodeScanLogic = async (barcode) => {
    const validLengths = [8, 12, 13, 14];
    if (!validator.isNumeric(barcode) || !validLengths.includes(barcode.length)) {
      mostrarError(`Código de barras inválido. Debe ser numérico y tener ${validLengths.join(', ')} dígitos.`, theme);
      setValues(prev => ({ ...prev, barcode: '' }));
      inputRefCodigoBarra.current?.focus();
      return;
    }

    setIsScanningBarcode(true);
    try {
      const { data: item } = await Api.get(`/stock/barcode/${barcode}?sellable=true`);

      if (!item) {
        mostrarInfo('Producto o combo no encontrado. Presione "Alt+x" para ingresar manualmente', theme);
        setIsManualEntryMode(true);
        setValues({});
        setSelectedProduct(null);
        return; // Salir del bloque try, finally se ejecutará
      }

      const quantityToAdd = pendingQuantity || 1;

      if (item.type === 'combo') {
        const existingItemIndex = tempTable.findIndex(i => i.id === item.id && i.type === 'combo');
        if (existingItemIndex !== -1) {
          setTempTable(prevTable => {
            const updatedTable = [...prevTable];
            const existingItem = { ...updatedTable[existingItemIndex] };
            existingItem.quantity += quantityToAdd;
            existingItem.cost = existingItem.quantity * parseFloat(existingItem.price);
            updatedTable[existingItemIndex] = existingItem;
            return updatedTable;
          });
        } else {
          const itemToAdd = {
            temp_id: Date.now() + Math.random(),
            id: item.id,
            name: item.name,
            price: item.price,
            quantity: quantityToAdd,
            cost: quantityToAdd * parseFloat(item.price),
            type: 'combo',
            description: item.combo_items.map(ci => {
              const num = parseFloat(ci.quantity);
              const formattedQty = num % 1 === 0 ? num : num.toFixed(3);
              return `${formattedQty}x ${ci.stock.name}`;
            }).join(', ')
          };
          setTempTable(prevTable => [itemToAdd, ...prevTable]);
        }
      } else if (item.type === 'presentation') {
        // The backend returns the presentation and its nested base product (`item.stock`)
        // We can directly add it to the cart.
        addPresentationToCart(item, item.stock, quantityToAdd);
      } else if (item.type === 'product') {
        if (pendingQuantity && item.presentations && item.presentations.length > 0) {
          const matchingPresentation = item.presentations.find(p => parseFloat(p.quantity_in_base_units) === pendingQuantity);

          if (matchingPresentation) {
            const stockItem = stock?.products?.find(s => s.id === item.id);
            const availableStock = parseFloat(stockItem ? stockItem.stock : 0);
            const stockToDeduct = parseFloat(matchingPresentation.quantity_in_base_units);

            if (availableStock < stockToDeduct) {
              mostrarConfirmacion({
                title: 'Stock Insuficiente',
                html: `<p>Stock insuficiente para la presentación <strong>${matchingPresentation.name}</strong>.</p>${buildCompositeStockHelp(item, stockToDeduct - availableStock)}<p>¿Desea forzar la venta?</p>`,
                icon: 'warning',
                confirmButtonText: 'Sí, continuar',
                cancelButtonText: 'No, cancelar'
              }, theme, () => {
                addPresentationToCart(matchingPresentation, item, 1, true);
              });
            } else {
              addPresentationToCart(matchingPresentation, item, 1, false);
            }
            return; // Salir, finally se encargará de la limpieza
          }
        }

        if (item.tipo_venta === 'pesable') {
          setProductToWeigh(item);
          setIsPesableModalOpen(true);
          setWeight('');
        } else {
          handleAddItemToCart(item, quantityToAdd);
        }
      }
    } catch (error) {
      if (error.response && error.response.status === 404) {
        mostrarInfo('Producto o combo no encontrado. Presione "Alt+x" para ingresar manualmente', theme);
        setIsManualEntryMode(true);
        setValues({});
        setSelectedProduct(null);
      } else {
        mostrarError('Error al buscar el producto.', theme);
        console.error(error);
      }
    } finally {
      setIsScanningBarcode(false);
      setPendingQuantity(null);
      setValues(prev => ({ ...prev, barcode: '' }));
      setCustomQuantityMode(false);
      setCustomQuantity('');
      inputRefCodigoBarra.current?.focus();
    }
  };

  const handleScan = async (e) => {
    const barcode = e.target.value.trim();

    // Prevent "phantom search"
    if (e.key === 'Enter' && barcode === '') {
      e.preventDefault();
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      if (customQuantityMode && !customQuantity) {
        handleCustomQuantityEntry(barcode);
      } else if (isQuantityMode) {
        handleQuickQuantityEntry(barcode);
      } else if (!isManualEntryMode) {
        handleBarcodeScanLogic(barcode);
      }
    } else if (e.key === 'q' || e.key === 'Q') {
      e.preventDefault();
      setIsQuantityMode(true);
      setTempQuantity('');
      mostrarInfo('Modo Cantidad Rápida. Ingrese la cantidad y presione Enter.', theme);
    } else if (isQuantityMode) {
      if (e.key === 'Escape') {
        setIsQuantityMode(false);
        setTempQuantity('');
      } else if (!isNaN(parseFloat(e.key)) || e.key === '.') {
        setTempQuantity((prev) => prev + e.key);
      }
    }
  };







  const toggleRefill = useCallback((tempId, checked) => {
    const target = tempTable.find(item => item.temp_id === tempId);
    if (!target || target.type !== 'product' || !target.is_refill_available) return;

    const product = stock?.products?.find(p => Number(p.id) === Number(target.stock_id));
    const basePrice = Number(target.base_price ?? product?.price ?? target.price);
    const unitPrice = checked ? Number(target.refill_price) : basePrice;
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      mostrarError('El producto no tiene un precio refill válido.', theme);
      return;
    }
    const quantity = Number(target.quantity) || 0;

    setTempTable(prevTable => prevTable.map(item => (
      item.temp_id === tempId
        ? {
          ...item,
          is_refill: checked,
          base_price: Number.isFinite(basePrice) ? basePrice : item.base_price,
          price: unitPrice,
          cost: quantity * unitPrice
        }
        : item
    )));
  }, [stock, tempTable, theme]);

  const columns = useMemo(() => [
    {
      id: 'name',
      label: 'Producto',
      align: 'left',
      valueGetter: ({ row }) => (
        <Box>
          <Typography>{row.name}</Typography>
          {row.is_refill && (
            <Typography variant="caption" sx={{ display: 'block', color: 'info.main', fontWeight: 'bold' }}>
              Refill — trae envase
            </Typography>
          )}
          {row.promotion && (
            <Typography variant="caption" color="success.main">
              {row.promotion.name}
            </Typography>
          )}
          {(row.note || row.observaciones) && (
            <Typography variant="caption" sx={{ display: 'block', color: 'warning.main', fontWeight: 'bold' }}>
              👉 Nota: {row.note || row.observaciones}
            </Typography>
          )}
        </Box>
      ),
    },
    {
      id: 'quantity',
      label: 'Cant.',
      align: 'center',
      valueGetter: ({ row }) => {
        const num = parseFloat(row.quantity);
        if (isNaN(num)) return '';
        // Si el número es un entero, muéstralo sin decimales.
        // Si es un decimal (ej. producto pesable), muéstralo con 3 decimales.
        return num % 1 === 0 ? num : num.toFixed(3);
      },
    },
    {
      id: 'refill',
      label: 'Trae envase',
      align: 'center',
      valueGetter: ({ row }) => {
        if (!row.is_refill_available || !Number.isInteger(Number(row.quantity))) return null;
        return (
          <Tooltip title={row.is_refill ? 'El cliente trae el envase: precio sin envase' : 'Cobrar con envase'}>
            <Checkbox
              size='small'
              checked={Boolean(row.is_refill)}
              onChange={(event) => toggleRefill(row.temp_id, event.target.checked)}
            />
          </Tooltip>
        );
      },
    },
    {
      id: 'price',
      label: 'Precio Unit.',
      align: 'center',
      valueGetter: ({ row }) => formatCurrency(row.price),
    },
    {
      id: 'cost',
      label: 'Subtotal',
      align: 'center',
      valueGetter: ({ row }) => formatCurrency(row.cost),
    },
    {
      id: 'actions',
      label: 'Acciones',
      align: 'center',
      valueGetter: ({ row }) => (
        <Box sx={{ display: 'flex', gap: 1, justifyContent: 'center' }}>
          <Tooltip title="Editar">
            <IconButton color="primary" size="small" onClick={() => editItemTempTable(row.temp_id)}>
              <EditIcon />
            </IconButton>
          </Tooltip>
          <Tooltip title="Eliminar">
            <IconButton color="error" size="small" onClick={() => deletingItemTempTable(row.temp_id)}>
              <DeleteForeverIcon />
            </IconButton>
          </Tooltip>
        </Box>
      ),
    },
  ], [tempTable, toggleRefill]); // Depend on tempTable to have access to the full array for index finding

  const debouncedSetSearchTerm = useCallback(
    debounce((newValue) => {
      setProductSearchTerm(newValue);
    }, 500), // 500ms de delay
    []
  );

  const handleAutocompleteChange = useCallback((event, value, reason, details) => {
    // --- INICIO: SOLUCIÓN AL BUG DE TECLADO ---
    if (event && event.type === 'keydown' && event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      autocompleteInputRef.current?.blur();
    }
    // --- FIN: SOLUCIÓN AL BUG DE TECLADO ---

    if (reason !== 'selectOption' || !details || !details.option) {
      setValues({});
      setSelectedProduct(null);
      setTimeout(() => { inputRefCodigoBarra.current?.focus(); }, 100);
      return;
    }

    const selectedId = details.option.id;
    const product = stock?.products?.find(p => p.id === selectedId);

    if (!product) {
      mostrarError('Error: No se pudo encontrar el producto seleccionado.', theme);
      setTimeout(() => { inputRefCodigoBarra.current?.focus(); }, 100);
      return;
    }

    const hasPresentations = product.presentations && product.presentations.length > 0;
    let aModalWillOpen = false;

    if (hasPresentations) {
      const retailSaleOption = {
        id: 'base_product_sale',
        name: product.tipo_venta === 'pesable' ? `Vender por Peso (Minorista a ${product.price}/kg)` : `Vender por Unidad (a ${product.price})`,
        price: product.price,
        quantity_in_base_units: 1,
        tipo_venta: product.tipo_venta
      };
      setProductWithPresentations({ ...product, presentations: [retailSaleOption, ...product.presentations] });
      setIsPresentationModalOpen(true);
      aModalWillOpen = true;
    } else if (product.tipo_venta === 'pesable') {
      setProductToWeigh(product);
      setIsPesableModalOpen(true);
      setWeight('');
      aModalWillOpen = true;
    } else {
      const quantityToAdd = pendingQuantity || 1;
      handleAddItemToCart(product, quantityToAdd);
      setPendingQuantity(null);
    }

    setSelectedProduct(null);
    setValues({});
    if (!aModalWillOpen) {
      autocompleteInputRef.current?.blur(); // Ensure autocomplete loses focus
      setTimeout(() => inputRefCodigoBarra.current?.focus(), 100);
    }
  }, [stock, theme, pendingQuantity, handleAddItemToCart]); // Dependencias del useCallback

  if (isLoadingActiveSession) {
    return <VentasSkeleton />;
  }

  if (!isSessionActive) {
    // Si el usuario está online pero tiene sesiones locales pendientes, mostrar un mensaje para que sincronice.
    if (isOnline && pendingSync.pendingSessions > 0) {
      return (
        <Box
          sx={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: '80vh',
            textAlign: 'center',
            p: 3,
          }}
        >
          <SyncProblemIcon sx={{ fontSize: 80, color: 'info.main', mb: 2 }} />
          <Typography variant="h4" gutterBottom sx={{ color: theme.palette.text.primary }}>
            Sesión Local Pendiente
          </Typography>
          <Alert severity="info" sx={{ mb: 3, maxWidth: '500px' }}>
            Tienes una sesión de caja que fue creada sin conexión. Por favor, sincroniza los datos para continuar operando.
          </Alert>
          {/* Aquí podrías agregar un botón que lleve al usuario a la pantalla de sincronización si lo deseas */}
        </Box>
      );
    }

    // Si no, mostrar el mensaje estándar de Caja Cerrada.
    return (
      <>
        <Box
          sx={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: '80vh',
            textAlign: 'center',
            p: 3,
          }}
        >
          <LockClockIcon sx={{ fontSize: 80, color: 'warning.main', mb: 2 }} />
          <Typography variant="h4" gutterBottom sx={{ color: theme.palette.text.primary }}>
            Caja Cerrada
          </Typography>
          <Alert severity="warning" sx={{ mb: 3, maxWidth: '500px', bgcolor: 'rgba(255, 152, 0, 0.1)', border: '1px solid rgba(255, 152, 0, 0.5)' }}>
            Para poder registrar ventas, primero necesitas iniciar tu sesión de caja.
          </Alert>
          <StyledButton
            variant="contained"
            size="large"
            startIcon={<PointOfSaleIcon />}
            onClick={handleOpenCajaModal}
          >
            Abrir Caja
          </StyledButton>
        </Box>
        {isCajaModalOpen && (
          <CajaManager
            open={isCajaModalOpen}
            onClose={handleCloseCajaModal}
            userId={usuario?.id}
            onSessionCreated={() => {
              refetchSession(); // Volver a consultar el estado de la sesión
              handleCloseCajaModal(); // Cerrar el modal y refrescar de nuevo si es necesario
            }}
          />
        )}
      </>
    );
  }

  return (
    <motion.div
      initial="hidden"
      animate="enter"
      exit="exit"
      variants={variants}
      transition={{ duration: 0.5, type: "easeInOut" }}
    >
      <Box sx={(theme) => ({
        display: 'flex',
        flexDirection: 'column',
        // Altura de la ventana (100vh) menos la altura del AppBar (theme.mixins.toolbar)
        // y el padding vertical del contenedor principal (asumimos theme.spacing(3) * 2)
        height: `calc(100vh - ${theme.mixins.toolbar.minHeight}px - ${theme.spacing(1)})`,
        overflow: 'hidden' // Prevenir el scroll de la página principal
      })}>

        {/* --- Top Section (Inputs & Total) --- */}
        <Box sx={{ p: 1 }}>
          <Grid container sx={{ display: 'flex', justifyContent: 'center', alignContent: 'center', flexDirection: 'column' }}>
            {/* Indicador de ticket pendiente */}
            {currentTicketId && (
              <Box sx={{
                bgcolor: 'rgba(99, 179, 237, 0.2)', border: '1px solid #63b3ed', borderRadius: 2,
                px: 2, py: 1, mb: 2, mt: 1, display: 'flex', alignItems: 'center',
                justifyContent: 'center', maxWidth: '400px', mx: 'auto'
              }}>
                <Typography variant="body2" sx={{ color: '#63b3ed', fontWeight: 'medium' }}>
                  📝 Editando Ticket Pendiente
                </Typography>
                <Tooltip title="Cancelar Edición">
                  <IconButton onClick={handleCancelEdit} size="small" sx={{ ml: 1 }}>
                    <ClearIcon sx={{ fontSize: 18, color: '#63b3ed' }} />
                  </IconButton>
                </Tooltip>
              </Box>
            )}
            {quoteConversion && (
              <Box sx={{
                bgcolor: quoteConversion.effective_status === 'vencido' ? 'rgba(245, 158, 11, 0.15)' : 'rgba(16, 185, 129, 0.12)',
                border: '1px solid',
                borderColor: quoteConversion.effective_status === 'vencido' ? 'warning.main' : 'success.main',
                borderRadius: 2,
                px: 2,
                py: 1,
                mb: 2,
                mt: 1,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 1,
                flexWrap: 'wrap',
                maxWidth: '720px',
                mx: 'auto'
              }}>
                <Chip
                  size="small"
                  color={quoteConversion.effective_status === 'vencido' ? 'warning' : 'success'}
                  label={`Presupuesto ${quoteConversion.quote_number || ''}`}
                />
                <Typography variant="body2" sx={{ fontWeight: 'medium' }}>
                  {quoteConversion.customer_name || 'Consumidor Final'} — se convertirá en venta al confirmar
                </Typography>
                <Tooltip title="Cancelar conversión">
                  <IconButton onClick={handleCancelQuoteConversion} size="small">
                    <ClearIcon sx={{ fontSize: 18 }} />
                  </IconButton>
                </Tooltip>
              </Box>
            )}
            {/* Botones de tickets pendientes */}
            <Box sx={{ display: 'flex', justifyContent: 'center', mb: 2, gap: 1.5, flexWrap: 'wrap', alignItems: 'center' }}>
              <StyledButton
                variant="outlined" color="info" onClick={() => { setPendingTicketsModalMode('full'); setShowPendingTickets(true); }}
                startIcon={<ReceiptIcon />} size="small"
                sx={{ color: theme.palette.info.main, borderColor: theme.palette.info.main, '&:hover': { borderColor: theme.palette.info.main } }}
                title="Atajo de teclado: Alt+P"
              >
                Tickets Pendientes ({pendingTickets.length})
              </StyledButton>
            </Box>
          </Grid>
          <Grid container rowSpacing={2} columnSpacing={2} sx={{ display: 'flex', justifyContent: 'center', alignContent: 'center' }}>
            {/* Indicador de modo actual */}
            {(isManualEntryMode || isQuantityMode || customQuantityMode) && (
              <Grid sx={{ width: '100%', maxWidth: '400px', mb: 2 }}>
                <Box sx={{
                  bgcolor: isQuantityMode ? 'rgba(33, 150, 243, 0.1)' : customQuantityMode ? 'rgba(156, 39, 176, 0.1)' : 'rgba(255, 152, 0, 0.1)',
                  border: '1px solid', borderColor: isQuantityMode ? theme.palette.info.main : customQuantityMode ? theme.palette.secondary.main : theme.palette.warning.main,
                  borderRadius: 2, px: 1, py: 0.5, display: 'flex', alignItems: 'center', justifyContent: 'space-between'
                }}>
                  <Typography variant="body2" sx={{ color: isQuantityMode ? theme.palette.info.dark : customQuantityMode ? theme.palette.secondary.dark : theme.palette.warning.dark, fontWeight: 'medium', pl: 1 }}>
                    {isQuantityMode ? (<>🔢 Cantidad Rápida: {tempQuantity}</>) : customQuantityMode && !customQuantity ? (<>🔢 Ingrese cantidad</>) : customQuantityMode && customQuantity ? (<>✅ Cantidad: {customQuantity} - Escanee código</>) : (<>✏️ Entrada Manual - Presione "Alt+x"</>)}
                  </Typography>
                  {(customQuantityMode || isQuantityMode) && (
                    <Tooltip title="Cancelar modo cantidad">
                      <IconButton size="small" onClick={() => { setIsQuantityMode(false); setTempQuantity(''); setCustomQuantityMode(false); setCustomQuantity(''); setPendingQuantity(null); inputRefCodigoBarra.current?.focus(); }}>
                        <ClearIcon color="error" />
                      </IconButton>
                    </Tooltip>
                  )}
                </Box>
              </Grid>
            )}
            <Grid container spacing={2} sx={{ width: '100%', maxWidth: '900px', justifyContent: 'center' }}>
              <Grid xs={12} sm={6}>
                <StyledTextField
                  autoFocus size="small" sx={{ mb: 2, width: '100%' }}
                  disabled={isScanningBarcode}
                  InputProps={{
                    startAdornment: (<InputAdornment position="start"><IconButton size="small" onClick={() => { setValues(prev => ({ ...prev, barcode: '' })); inputRefCodigoBarra.current?.focus(); }}><ClearIcon color='error' /></IconButton></InputAdornment>),
                    endAdornment: (
                      isScanningBarcode && (
                        <InputAdornment position="end">
                          <CircularProgress size={20} />
                        </InputAdornment>
                      )
                    )
                  }}
                  onInput={(e) => { if (!isQuantityMode && (!customQuantityMode || (customQuantityMode && customQuantity))) { e.target.value = (e.target.value).toString().slice(0, 14); } }}
                  type='number' value={values?.barcode || ''} name='barcode' autoComplete='off'
                  onKeyDown={handleScan} onChange={handleValuesChange}
                  label={customQuantityMode && !customQuantity ? 'Ingrese Cantidad' : isQuantityMode ? 'Ingrese Cantidad' : 'Codigo de Barras'}
                  helperText={!isManualEntryMode && !isQuantityMode && !customQuantityMode ? 'Alt+X: entrada manual, Alt+C: cantidad personalizada' : customQuantityMode && !customQuantity ? 'Ingrese cantidad - Luego presione Enter' : customQuantityMode && customQuantity ? 'Escanee código de barras' : ''}
                  inputRef={inputRefCodigoBarra}
                />
              </Grid>
              <Grid xs={12} sm={6}>
                <StyledAutocomplete
                  value={selectedProduct}
                  isOptionEqualToValue={(option, value) => option.id === value?.id}
                  clearText='Limpiar'
                  size="small"
                  sx={{ mb: 2, width: '100%' }}
                  onChange={handleAutocompleteChange}
                  onInputChange={(event, newInputValue) => {
                    debouncedSetSearchTerm(newInputValue);
                  }}
                  options={Array.isArray(stock?.products) ? stock.products : []}
                  loading={stockLoading}
                  filterOptions={(x) => x}
                  getOptionKey={(option) => option.id}
                  getOptionLabel={(option) => option.name || ""}
                  renderInput={(params) => (
                    <StyledTextField
                      {...params}
                      label="Selecciona un producto"
                      variant="outlined"
                      size="small"
                      helperText="Alt+B: Busque y seleccione un producto del inventario"
                      inputRef={autocompleteInputRef}
                      autoComplete="off"
                      InputProps={{
                        ...params.InputProps,
                        endAdornment: (
                          <>
                            {stockLoading ? <CircularProgress color="inherit" size={20} /> : null}
                            {params.InputProps.endAdornment}
                          </>
                        ),
                      }}
                    />
                  )}
                />
              </Grid>
            </Grid>
            {/* Total Display */}
            {tempTable.length > 0 && (
              <Grid sx={{ width: '30%', maxWidth: '800px' }}>
                <Paper elevation={2} sx={{ backgroundColor: theme.palette.background.tableHeader, color: 'primary.contrastText', display: 'flex', mt: -0.5 }}>
                  <Box sx={{ display: 'flex', justifyContent: 'space-evenly', alignItems: 'center', width: '100%', m: 0, p: 0 }}>
                    <Typography variant="h6" sx={{ fontWeight: 'medium' }}>TOTAL:</Typography>
                    <Typography variant="h5" sx={{ fontWeight: 'bold' }}>{formatCurrency(totalFinal)}</Typography>
                  </Box>
                </Paper>
              </Grid>
            )}
          </Grid>
        </Box>

        {/* --- Middle Section (Scrollable Table) --- */}
        <Box sx={{ flexGrow: 1, overflowY: 'auto', minHeight: 0, px: 2 }}>
          {tempTable.length > 0 && (
            <Paper sx={{ borderRadius: 2 }}>
              <EnhancedTable
                columns={columns}
                data={processedTempTable}
                pagination={false}
              />
            </Paper>
          )}
        </Box>

        {/* --- Bottom Section (Finalize Button) --- */}
        <Box sx={{ p: 2 }}>
          {tempTable.length > 0 && (
            <Box sx={{ display: 'flex', justifyContent: 'center', gap: 2 }}> {/* Added gap for spacing */}
              <StyledButton
                variant="contained" color="success" onClick={() => setIsSummaryModalOpen(true)}
                startIcon={<ShoppingCartIcon />} size="large"
                sx={{
                  fontSize: 'clamp(0.9rem, 2vw, 1.1rem)', padding: 'clamp(8px, 2vw, 12px) clamp(16px, 4vw, 24px)',
                  borderRadius: '8px', boxShadow: '0 4px 12px rgba(76, 175, 80, 0.4)',
                  '&:hover': { boxShadow: '0 6px 16px rgba(76, 175, 80, 0.6)' }
                }}
              >
                Finalizar Venta (Alt + F)
              </StyledButton>
              <StyledButton
                variant="outlined"
                color="error"
                onClick={() => {
                  mostrarConfirmacion(
                    {
                      title: '¿Vaciar Venta?',
                      text: 'Se eliminarán todos los productos de la venta actual. ¿Estás seguro?',
                      confirmButtonText: 'Sí, vaciar'
                    },
                    theme,
                    () => { // onConfirm
                      clearSaleState();
                    }
                  );
                }}
                startIcon={<ClearIcon />}
                size="large"
                sx={{
                  fontSize: 'clamp(0.9rem, 2vw, 1.1rem)', padding: 'clamp(8px, 2vw, 12px) clamp(16px, 4vw, 24px)',
                  borderRadius: '8px',
                }}
              >
                Vaciar Venta (Alt + D)
              </StyledButton>
            </Box>
          )}
        </Box>
      </Box>

      {/* --- Modals Section (fuera del layout principal) --- */}
      <>
        {/* Modal de Resumen de la Venta */}
        <SummarySaleModal
          isSummaryModalOpen={isSummaryModalOpen}
          onClose={() => {
            setIsSummaryModalOpen(false);
            setTimeout(() => {
              inputRefCodigoBarra.current?.focus();
            }, 100);
          }}
          tempTable={tempTable}
          selectedCustomer={selectedCustomer}
          setSelectedCustomer={setSelectedCustomer}
          paymentOption={paymentOption}
          setPaymentOption={setPaymentOption}
          selectedSinglePaymentType={selectedSinglePaymentType}
          setSelectedSinglePaymentType={setSelectedSinglePaymentType}
          mixedPayments={mixedPayments}
          setMixedPayments={setMixedPayments}
          ivaActivo={ivaActivo}
          setIvaActivo={setIvaActivo}
          descuento={descuento}
          setDescuento={setDescuento}
          amountReceived={amountReceived}
          setAmountReceived={setAmountReceived}
          handleSaveSale={handleSaveSale}
          handleSavePendingTicket={handleSavePendingTicket}
          setShowPendingTickets={() => {
            setPendingTicketsModalMode('infoOnly');
            setShowPendingTickets(true);
          }}
          pendingTickets={pendingTickets}
          calcularTotal={calcularTotal}
          validateMixedPayments={validateMixedPayments}
          isConfirmButtonDisabled={isConfirmButtonDisabled}
          summaryError={summaryError} // <-- Pasar el error
          loadingSale={isSavingSale} // <--- REEMPLAZAR AQUÍ
          paymentMethods={paymentMethods}
          customers={customers}
          paymentLoading={paymentLoading}
          customersLoading={customersLoading}
          amountReceivedInputRef={amountReceivedInputRef} // <--- Pasar el ref
          inputRefCodigoBarra={inputRefCodigoBarra}
          setCurrentTicketId={setCurrentTicketId}
          setTempTable={setTempTable}
          setValues={setValues}
          setSelectedProduct={setSelectedProduct}
          confirmButtonRef={confirmButtonRef} // <-- Pasar el ref al modal
          currentTicketId={currentTicketId}
          businessConfig={businessConfig}
          handlePrintPreview={handlePrintPreview}
        />

        {/* Modal para entrada manual de productos */}
        <ManualEntryModal
          showManualEntryModal={showManualEntryModal}
          handleCloseManualEntryModal={handleCloseManualEntryModal}
          editingItem={editingItem}
          formValues={formValues}
          handleInputChange={handleInputChange}
          manualProductNameRef={manualProductNameRef}


          handleManualEntrySubmit={handleManualEntrySubmit}
        />

        {/* Modal para tickets pendientes */}
        <PendingTicketsModal
          showPendingTickets={showPendingTickets}
          setShowPendingTickets={setShowPendingTickets}
          pendingTickets={pendingTickets}
          handleLoadPendingTicket={pendingTicketsModalMode === 'full' ? handleLoadPendingTicket : null}
          handleDeletePendingTicket={handleDeletePendingTicket}
          allowLoading={pendingTicketsModalMode === 'full'}
        />

        <PesableProductModal
          isPesableModalOpen={isPesableModalOpen}
          onClose={() => {
            setIsPesableModalOpen(false);
            setProductToWeigh(null);
            setWeight('');
            setTimeout(() => {
              inputRefCodigoBarra.current?.focus();
            }, 100);
          }}
          handleAddPesableProduct={handleAddPesableProduct}
          product={productToWeigh}
          weight={weight}
          setWeight={setWeight}
          weightInputRef={weightInputRef}
        />

        <ProductPresentationModal
          open={isPresentationModalOpen}
          onClose={handlePresentationModalClose}
          product={productWithPresentations}
          onSelectPresentation={handleSelectedPresentation}
        />

        <ProductionModal
          open={Boolean(productionRequest)}
          onClose={handleProductionModalClose}
          product={productionRequest?.product}
          initialQuantity={productionRequest?.initialQuantity}
          minQuantity={productionRequest?.initialQuantity}
          onProduced={handleProductionSuccess}
        />
      </>
    </motion.div >
  );
};

export default Ventas;
import React, { useMemo, useCallback, useEffect, useRef, useState } from 'react';
import { useTheme } from '@mui/material/styles';
import validator from 'validator';

import Grid from '@mui/material/Grid';
import {
    Autocomplete,
    Alert,
    Box,
    Typography,
    Divider,
    IconButton,
    InputAdornment,
    Tooltip,
    CircularProgress,
    DialogContent,
    DialogActions,
    Paper,
    Checkbox,
    FormControlLabel
} from '@mui/material';
import {
    Clear as ClearIcon,
    Edit as EditIcon,
    DeleteForever as DeleteForeverIcon,
    Autorenew as AutorenewIcon,
    HelpOutline as HelpOutlineIcon
} from '@mui/icons-material';
import { createFilterOptions } from '@mui/material/Autocomplete';

import { StyledAutocomplete } from './ui/StyledAutocomplete';
import { StyledButton } from './ui/StyledButton';
import { StyledTextField } from './ui/StyledTextField';
import { EnhancedTable } from './EnhancedTable';
import { StyledTableRow, StyledTableCell } from '../styles/styles';
import { TextFieldWithClear } from './ui/TextFieldWithClear';

import { useForm } from '../hooks/useForm';
import { UseFetchQuery, UseQueryWithCache } from '../hooks/useQuery';
import { Api } from '../api/api.js';
import { produceStock } from '../services/productionService';
import { mostrarExito } from '../functions/mostrarExito';
import { mostrarConfirmacion } from '../functions/mostrarConfirmacion';
import { isProductFormDirty } from '../functions/productFormLogic';

const tipoVentaOptions = [
    { value: 'unitario', label: 'Unitario' },
    { value: 'pesable', label: 'Pesable' }
];

const DECIMAL_UNIT_NAMES = new Set([
    'kilogramo',
    'litro',
    'metro cúbico',
    'metro cubico',
    'metro lineal',
    'metro'
]);

const allowsDecimalForForm = (values, unitsData) => {
    const flag = values?.permite_decimales;
    if (flag !== null && flag !== undefined) {
        return flag === true || Number(flag) === 1;
    }
    if (values?.tipo_venta === 'pesable') return true;
    const unitName = String(unitsData?.find(u => u.id === values?.units_id)?.name || '')
        .trim()
        .toLowerCase();
    return DECIMAL_UNIT_NAMES.has(unitName);
};

const formatRecipeQuantity = (value) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? String(Number(parsed.toFixed(3))) : '0';
};

const getComponentUnitLabel = (item) => (
    item?.unitAbbreviation
    || item?.unit?.abreviatura
    || item?.unit?.name
    || ''
);

export const ProductModalContent = React.memo(({
    product,
    newSupplier,
    newCategory,
    onSaveProduct,
    onCancel,
    barcodeInputRef,
    setNewSupplierName,
    setSupplierDialogOpen,
    setNewCategoryName,
    setCategoryDialogOpen,
    formatCurrency,
    updating,
    guardando,
    onProduced
}) => {
    const theme = useTheme();

    // --- Estados para el formulario principal de producto ---
    const [values, handleInputChange, resetForm, , setValues] = useForm(product || {});
    const [barcodeError, setBarcodeError] = useState('');
    const [barcodeWarning, setBarcodeWarning] = useState('');
    const [barcodeSuccess, setBarcodeSuccess] = useState('');
    const [productModalError, setProductModalError] = useState('');
    const productModalErrorRef = useRef(null);
    const [productionError, setProductionError] = useState('');
    const [productionSuccess, setProductionSuccess] = useState('');
    const [isBarcodeValidated, setIsBarcodeValidated] = useState(true);

    // --- Estados para la gestión de presentaciones ---
    const [presentations, setPresentations] = useState(product?.presentations || []);
    const [presentationValues, handlePresentationInputChange, resetPresentationForm, , setPresentationValues] = useForm();
    const [editingPresentationIndex, setEditingPresentationIndex] = useState(null);
    const [isGeneratingBarcode, setIsGeneratingBarcode] = useState(false);
    const [nextPresentationBarcodeSequential, setNextPresentationBarcodeSequential] = useState(1);

    // --- Estados para receta y producción ---
    const [components, setComponents] = useState(product?.components || []);
    const [componentValues, handleComponentInputChange, resetComponentForm, , setComponentValues] = useForm({ waste_percent: 0 });
    const [editingComponentIndex, setEditingComponentIndex] = useState(null);
    const [produceQuantity, setProduceQuantity] = useState('');
    const [isProducing, setIsProducing] = useState(false);

    // Si la validacion falla, llevar el aviso a la vista: el formulario es
    // largo y el error quedaba arriba, fuera de pantalla al pie del modal.
    useEffect(() => {
        if (productModalError && productModalErrorRef.current) {
            productModalErrorRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
    }, [productModalError]);

    const isComposite = values?.product_type === 'composite';
    const isSellable = values?.is_sellable === undefined || values?.is_sellable === null
        ? true
        : (values.is_sellable === true || Number(values.is_sellable) === 1);
    const isPurchasable = values?.is_purchasable === undefined || values?.is_purchasable === null
        ? true
        : (values.is_purchasable === true || Number(values.is_purchasable) === 1);

    // --- Queries de datos ---
    const { data: categoriesData, isLoading: isLoadingCategories } = UseQueryWithCache('categories', '/category', true, 0, { keepPreviousData: true });
    const { data: unitsData, isLoading: isLoadingUnits } = UseQueryWithCache('units', '/units', true, 0, { keepPreviousData: true });
    const { data: suppliersData, isLoading: isLoadingSuppliers } = UseQueryWithCache('suppliers', '/suppliers', true, 0, { keepPreviousData: true });
    const { data: componentStockData, isLoading: isLoadingComponentStocks } = UseFetchQuery(
        ['component-stock-options'],
        '/stock?unpaginated=true',
        isComposite,
        0,
        { keepPreviousData: true }
    );

    const componentOptions = useMemo(() => {
        const products = Array.isArray(componentStockData?.products) ? componentStockData.products : [];
        const currentComponents = components.map(component => component.component).filter(Boolean);
        const optionsById = new Map();
        [...products, ...currentComponents].forEach(item => {
            if (!item?.id) return;
            if (Number(item.id) === Number(values?.id)) return;
            if (item.product_type === 'composite') return;
            optionsById.set(Number(item.id), item);
        });
        return [...optionsById.values()];
    }, [componentStockData, components, values?.id]);

    // Valores por defecto en el ALTA de productos (el negocio no vende al peso):
    // tipo de venta "Unitario" y unidad de medida "Unidad".
    // Solo se aplica con el formulario vacío (apertura o reseteo) para no pisar
    // lo que el usuario cargue ni los datos al editar un producto existente.
    useEffect(() => {
        if (product?.id) return; // edición: no tocar
        if (values?.name || values?.price) return; // el usuario ya empezó a cargar: no imponer
        const updates = {};
        if (!values?.tipo_venta) {
            updates.tipo_venta = 'unitario';
        }
        if (!values?.units_id && Array.isArray(unitsData) && unitsData.length > 0) {
            const unidad = unitsData.find(u => String(u?.name || '').trim().toLowerCase() === 'unidad')
                || unitsData.find(u => String(u?.name || '').trim().toLowerCase().includes('unid'));
            if (unidad) {
                updates.units_id = unidad.id;
            }
        }
        if (Object.keys(updates).length > 0) {
            setValues(prev => ({ ...(prev || {}), ...updates }));
        }
    }, [product?.id, unitsData, values?.name, values?.price, values?.tipo_venta, values?.units_id, setValues]);

    const [barcodeToCheck, setBarcodeToCheck] = useState(null);

    // Query para verificar si un código de barras ya existe (en el modal)
    const { data: barcodeCheckData, isFetching: isCheckingBarcode, error: barcodeCheckError } = UseFetchQuery(
        ['checkBarcode', barcodeToCheck],
        async () => {
            if (!barcodeToCheck) {
                return null;
            }
            try {
                const res = await Api.get(`/stock/product-by-barcode/${barcodeToCheck}`);
                return res.data;
            } catch (err) {
                if (err.response && err.response.status === 404) {
                    return null; // No se encontró el producto
                }
                throw err;
            }
        },
        !!barcodeToCheck, // Habilitación dinámica para cualquier código
        0,
        {
            retry: 1,
            retryDelay: 1000
        }
    );

    // Efecto para manejar los resultados de la verificación del código de barras.
    // Solo informa el resultado: nunca sobrescribe ni limpia los datos que el
    // usuario ya cargó en el formulario.
    useEffect(() => {
        if (barcodeCheckData === undefined) return; // Todavía no hay resultado

        if (barcodeCheckData === null) {
            // Producto no encontrado, el código de barras está disponible
            setBarcodeError('');
            setBarcodeSuccess('Código de barras disponible.');
        } else if (updating && barcodeCheckData.id === values.id) {
            // Es el mismo producto que se está editando
            setBarcodeError('');
            setBarcodeSuccess('Código de barras válido para este producto.');
        } else {
            // Producto, presentación o combo encontrado: el código de barras ya está en uso
            setBarcodeSuccess('');
            if (barcodeCheckData.type === 'presentation') {
                const presentationName = barcodeCheckData.name ? ` "${barcodeCheckData.name}"` : '';
                const productName = barcodeCheckData.stock?.name ? ` del producto "${barcodeCheckData.stock.name}"` : '';
                setBarcodeError(`Código de barras ya en uso por la presentación${presentationName}${productName}.`);
            } else if (barcodeCheckData.type === 'combo') {
                setBarcodeError('Código de barras ya en uso por un combo. Los combos no se pueden editar desde aquí.');
            } else {
                const productName = barcodeCheckData.name ? ` "${barcodeCheckData.name}"` : '';
                setBarcodeError(`Código de barras ya en uso por otro producto${productName}.`);
            }
        }
        setIsBarcodeValidated(true);
    }, [barcodeCheckData, values.id, updating]);

    // Efecto para manejar errores en la verificación del código de barras
    useEffect(() => {
        console.info('barcodeCheckError changed:', barcodeCheckError);
        if (barcodeCheckError) {
            if (barcodeCheckError.response && barcodeCheckError.response.status === 404) {
                // No hacer nada, ya que barcodeCheckData manejará el caso de "no encontrado"
            } else {
                setBarcodeError('Error al verificar el código de barras.');
                setBarcodeSuccess(''); // Limpiar cualquier mensaje de éxito
                setIsBarcodeValidated(true);
            }
        }
    }, [barcodeCheckError]);

    // Helper functions...
    const calculateEAN13CheckDigitValidation = useCallback((ean13) => {
        if (!ean13 || ean13.length !== 12 || !/^\d+$/.test(ean13)) return null;
        let sum = 0;
        for (let i = 0; i < 12; i++) {
            const digit = parseInt(ean13[i], 10);
            sum += i % 2 === 0 ? digit : digit * 3;
        }
        return (10 - (sum % 10)) % 10;
    }, []);

    const calculateEAN8CheckDigitValidation = useCallback((ean8) => {
        if (!ean8 || ean8.length !== 7 || !/^\d+$/.test(ean8)) return null;
        let sum = 0;
        for (let i = 0; i < 7; i++) {
            const digit = parseInt(ean8[i], 10);
            sum += i % 2 === 0 ? digit * 3 : digit;
        }
        return (10 - (sum % 10)) % 10;
    }, []);

    const calculateUPCACheckDigitValidation = useCallback((upc) => {
        if (!upc || upc.length !== 11 || !/^\d+$/.test(upc)) return null;
        let sum = 0;
        for (let i = 0; i < 11; i++) {
            const digit = parseInt(upc[i], 10);
            sum += i % 2 === 0 ? digit * 3 : digit;
        }
        return (10 - (sum % 10)) % 10;
    }, []);

    // Note: EAN-14 (GTIN-14) uses the same algorithm as EAN-13 but with a different length.
    const calculateEAN14CheckDigitValidation = useCallback((ean14) => {
        if (!ean14 || ean14.length !== 13 || !/^\d+$/.test(ean14)) return null;
        let sum = 0;
        for (let i = 0; i < 13; i++) {
            const digit = parseInt(ean14[i], 10);
            sum += i % 2 === 0 ? digit * 3 : digit;
        }
        return (10 - (sum % 10)) % 10;
    }, []);






    const calculateEAN13CheckDigit = useCallback((barcode) => {
        if (barcode.length !== 12) throw new Error("Input must be 12 digits");
        let sum = 0;
        for (let i = 0; i < 12; i++) {
            sum += parseInt(barcode[i]) * (i % 2 === 0 ? 1 : 3);
        }
        return ((10 - (sum % 10)) % 10).toString();
    }, []);

    const getNextSequentialBarcodeNumber = useCallback((existingBarcodes, prefix) => {
        let maxSequential = 0;
        existingBarcodes.forEach(b => {
            if (b && b.startsWith(prefix) && b.length === 13) {
                const sequentialPart = b.substring(prefix.length, b.length - 1);
                const num = parseInt(sequentialPart, 10);
                if (!isNaN(num) && num > maxSequential) maxSequential = num;
            }
        });
        return maxSequential + 1;
    }, []);

    const checkBarcode = useCallback((barcode) => {
        console.info('checkBarcode called with:', barcode);
        if (barcode) {
            setBarcodeError('');
            setBarcodeSuccess(''); // Clear success message when a new barcode is being checked
            setProductModalError('');
            setIsBarcodeValidated(false);
        }
        setBarcodeToCheck(barcode);
    }, []);

    const handleLocalInputChange = useCallback((e) => {
        if (productModalError) setProductModalError('');
        handleInputChange(e);
    }, [handleInputChange, productModalError]);

    const handleBarcodeChange = useCallback((e) => {
        console.info('handleBarcodeChange called with:', e.target.value);
        const newBarcode = e.target.value.toString().slice(0, 18);
        //console.log('handleBarcodeChange - newBarcode:', newBarcode);
        let error = "";
        let warning = "";
        setProductModalError('');
        setBarcodeWarning(''); // Reset warning

        if (newBarcode.length > 0) {
            if (!/^\d+$/.test(newBarcode)) {
                error = "Solo puede contener dígitos numéricos.";
            } else {
                let isValidFormat = false;
                let hasIncorrectCheckDigit = false;

                if (newBarcode.length === 8) {
                    if (calculateEAN8CheckDigitValidation(newBarcode.substring(0, 7)) === parseInt(newBarcode[7], 10)) isValidFormat = true;
                    else hasIncorrectCheckDigit = true;
                } else if (newBarcode.length === 12) {
                    if (calculateUPCACheckDigitValidation(newBarcode.substring(0, 11)) === parseInt(newBarcode[11], 10)) isValidFormat = true;
                    else hasIncorrectCheckDigit = true;
                } else if (newBarcode.length === 13) {
                    if (calculateEAN13CheckDigitValidation(newBarcode.substring(0, 12)) === parseInt(newBarcode[12], 10)) isValidFormat = true;
                    else hasIncorrectCheckDigit = true;
                } else if (newBarcode.length === 14) {
                    if (calculateEAN14CheckDigitValidation(newBarcode.substring(0, 13)) === parseInt(newBarcode[13], 10)) isValidFormat = true;
                    else hasIncorrectCheckDigit = true;
                }

                if (hasIncorrectCheckDigit) {
                    warning = "Dígito de control inválido para el formato.";
                } else if (!isValidFormat) {
                    warning = "Formato no estándar. Recomendados: EAN-8, UPC-A(12), EAN-13, EAN-14.";
                }
            }
        } else { // newBarcode is empty
            setBarcodeError('');
            setBarcodeWarning('');
            setBarcodeSuccess('');
        }

        setBarcodeError(error);
        setBarcodeWarning(warning);
        handleLocalInputChange({ target: { name: 'barcode', value: newBarcode } });

        const validLength = [8, 12, 13, 14].includes(newBarcode.length);

        if (!error && newBarcode && validLength) {
            checkBarcode(newBarcode);
        } else if (!newBarcode) {
            checkBarcode(null);
        } else {
            // Formato no estándar o inválido: invalidar cualquier resultado previo
            // para no mostrar un "disponible" de un código anterior.
            setBarcodeSuccess('');
            setBarcodeToCheck(null);
        }
    }, [handleLocalInputChange, calculateEAN8CheckDigitValidation, calculateEAN13CheckDigitValidation, calculateUPCACheckDigitValidation, calculateEAN14CheckDigitValidation, checkBarcode]);


    const handleBarcodeScan = useCallback((e) => {
        console.info('handleBarcodeScan called with key:', e.key, 'and value:', e.target.value);
        if (e.key === 'Enter') {
            e.preventDefault();
            const barcode = e.target.value.trim();
            if (barcode) {
                console.info('Calling checkBarcode from handleBarcodeScan with:', barcode);
                checkBarcode(barcode);
            }
        }
    }, [checkBarcode]);

    const handleBarcodeBlur = useCallback((e) => {
        const barcode = e.target.value.trim();
        if (barcode) {
            console.info('Calling checkBarcode from handleBarcodeBlur with:', barcode);
            checkBarcode(barcode);
        }
    }, [checkBarcode]);

    const handleGenerateBarcode = useCallback(async () => {
        setIsGeneratingBarcode(true);
        setProductModalError('');
        const prefix = '201';
        let currentSequential = nextPresentationBarcodeSequential;
        let generatedBarcode = '';
        let isGloballyUnique = false;
        let attempts = 0;
        const MAX_ATTEMPTS = 100;

        while (!isGloballyUnique && attempts < MAX_ATTEMPTS) {
            attempts++;
            const sequentialPart = currentSequential.toString().padStart(9, '0');
            const barcodeWithoutCheckDigit = prefix + sequentialPart;
            const checkDigit = calculateEAN13CheckDigit(barcodeWithoutCheckDigit);
            generatedBarcode = barcodeWithoutCheckDigit + checkDigit;
            const isLocallyUnique = !presentations.some(p => p.barcode === generatedBarcode);

            if (isLocallyUnique) {
                try {
                    const { data } = await Api.get(`/barcodes/validate/${generatedBarcode}`);
                    if (!data.exists) {
                        isGloballyUnique = true;
                    } else {
                        currentSequential++;
                    }
                } catch (error) {
                    console.error("Error al validar el código de barras con el backend:", error);
                    setProductModalError('Error al validar el código de barras con el servidor.');
                    setIsGeneratingBarcode(false);
                    return;
                }
            } else {
                currentSequential++;
            }
        }

        if (isGloballyUnique) {
            setPresentationValues(prev => ({ ...prev, barcode: generatedBarcode }));
            setNextPresentationBarcodeSequential(currentSequential + 1);
        } else {
            setProductModalError('No se pudo generar un código de barras único.');
        }
        setIsGeneratingBarcode(false);
    }, [nextPresentationBarcodeSequential, presentations, calculateEAN13CheckDigit]);

    const handleAddPresentation = useCallback(() => {
        const { name, quantity_in_base_units, price } = presentationValues;
        const nameTrimmed = typeof name === 'string' ? name.trim() : '';
        const quantity = Number(quantity_in_base_units);
        const priceNumber = Number(price);
        const quantityIsValid = quantity_in_base_units !== '' && quantity_in_base_units !== null
            && quantity_in_base_units !== undefined && Number.isFinite(quantity) && quantity > 0;
        const priceIsValid = price !== '' && price !== null && price !== undefined
            && Number.isFinite(priceNumber) && priceNumber >= 0;
        if (!nameTrimmed || !quantityIsValid || !priceIsValid) {
            setProductModalError('Completa los campos Nombre, Cantidad (mayor a 0) y Precio (mayor o igual a 0) de la presentación.');
            return;
        }
        const newPresentation = { ...presentationValues, name: nameTrimmed };
        if (editingPresentationIndex !== null) {
            const updatedPresentations = [...presentations];
            updatedPresentations[editingPresentationIndex] = newPresentation;
            setPresentations(updatedPresentations);
            setEditingPresentationIndex(null);
        } else {
            setPresentations([...presentations, newPresentation]);
        }
        resetPresentationForm();
        setProductModalError('');
        if (values?.tipo_venta === 'pesable') {
            handlePresentationInputChange({ target: { name: 'quantity_in_base_units', value: 1 } });
        }
    }, [presentationValues, editingPresentationIndex, presentations, resetPresentationForm, values?.tipo_venta]);

    const handleEditPresentation = useCallback((index) => {
        const presentationToEdit = presentations[index];
        if (presentationToEdit) {
            setPresentationValues({
                id: presentationToEdit.id,
                name: presentationToEdit.name,
                quantity_in_base_units: parseFloat(presentationToEdit.quantity_in_base_units),
                price: parseFloat(presentationToEdit.price),
                barcode: presentationToEdit.barcode,
            });
            setEditingPresentationIndex(index);
        }
    }, [presentations]);

    const handleDeletePresentation = useCallback((index) => {
        mostrarConfirmacion(
            {
                title: '¿Estás seguro?',
                text: '¡No podrás revertir esto!',
                icon: 'warning',
                confirmButtonText: 'Sí, eliminar',
                cancelButtonText: 'Cancelar',
            },
            theme,
            () => { // onConfirm
                setPresentations(prev => prev.filter((_, i) => i !== index));
                if (editingPresentationIndex === index) {
                    setEditingPresentationIndex(null);
                    resetPresentationForm();
                } else if (editingPresentationIndex !== null && editingPresentationIndex > index) {
                    setEditingPresentationIndex(editingPresentationIndex - 1);
                }
                mostrarExito('Presentación eliminada correctamente.', theme);
            }
            // onCancel is not needed here as no action is taken
        );
    }, [editingPresentationIndex, resetPresentationForm, theme]);

    const handleAddComponent = useCallback(() => {
        const componentStockId = Number(componentValues.component_stock_id);
        const quantity = Number(componentValues.quantity);
        const wastePercent = componentValues.waste_percent === '' || componentValues.waste_percent === undefined || componentValues.waste_percent === null
            ? 0
            : Number(componentValues.waste_percent);

        if (!Number.isInteger(componentStockId) || componentStockId <= 0) {
            setProductModalError('Selecciona un insumo para la receta.');
            return;
        }
        if (!Number.isFinite(quantity) || quantity <= 0) {
            setProductModalError('La cantidad del insumo debe ser mayor a cero.');
            return;
        }
        if (!Number.isFinite(wastePercent) || wastePercent < 0 || wastePercent > 100) {
            setProductModalError('La merma debe estar entre 0 y 100.');
            return;
        }
        if (components.some((component, index) => (
            Number(component.component_stock_id) === componentStockId
            && index !== editingComponentIndex
        ))) {
            setProductModalError('Ese insumo ya está en la receta.');
            return;
        }

        const selectedComponent = componentOptions.find(option => Number(option.id) === componentStockId);
        const newComponent = {
            component_stock_id: componentStockId,
            quantity,
            waste_percent: Number(wastePercent.toFixed(2)),
            component: selectedComponent
        };

        if (editingComponentIndex !== null) {
            const previousComponent = components[editingComponentIndex];
            if (
                previousComponent
                && Number(previousComponent.component_stock_id) !== componentStockId
                && Number(previousComponent.component_stock_id) === Number(values?.refill_component_id)
            ) {
                setValues(prev => ({ ...prev, refill_component_id: '', refill_price: '' }));
            }
            setComponents(prev => prev.map((component, index) => (
                index === editingComponentIndex ? { ...component, ...newComponent } : component
            )));
        } else {
            setComponents(prev => [...prev, newComponent]);
        }
        setEditingComponentIndex(null);
        resetComponentForm();
        setProductModalError('');
    }, [componentValues, components, componentOptions, editingComponentIndex, resetComponentForm, setValues, values?.refill_component_id]);

    const handleEditComponent = useCallback((index) => {
        const component = components[index];
        if (!component) return;
        setComponentValues({
            component_stock_id: Number(component.component_stock_id),
            quantity: Number(component.quantity),
            waste_percent: Number(component.waste_percent) || 0
        });
        setEditingComponentIndex(index);
    }, [components, setComponentValues]);

    const handleDeleteComponent = useCallback((index) => {
        const componentToDelete = components[index];
        if (
            componentToDelete
            && Number(componentToDelete.component_stock_id) === Number(values?.refill_component_id)
        ) {
            setValues(prev => ({ ...prev, refill_component_id: '', refill_price: '' }));
        }
        setComponents(prev => prev.filter((_, componentIndex) => componentIndex !== index));
        setEditingComponentIndex(null);
        resetComponentForm();
    }, [components, resetComponentForm, setValues, values?.refill_component_id]);

    const recipeDirty = useMemo(() => {
        const normalize = (list) => list
            .map(component => ({
                component_stock_id: Number(component.component_stock_id),
                quantity: Number(Number(component.quantity || 0).toFixed(3)),
                waste_percent: Number(Number(component.waste_percent || 0).toFixed(2))
            }))
            .sort((a, b) => a.component_stock_id - b.component_stock_id);
        return JSON.stringify(normalize(components)) !== JSON.stringify(normalize(product?.components || []));
    }, [components, product?.components]);

    const hasUnsavedChanges = useMemo(() => isProductFormDirty({
        values,
        product,
        presentations,
        components
    }), [values, product, presentations, components]);

    const handleProduce = useCallback(async () => {
        if (!product?.id) {
            setProductModalError('Guarda el producto antes de registrar una producción.');
            return;
        }
        const quantity = Number(produceQuantity);
        if (!Number.isFinite(quantity) || quantity <= 0) {
            setProductModalError('La cantidad a producir debe ser mayor a cero.');
            return;
        }
        if (components.length === 0) {
            setProductModalError('Carga al menos un insumo antes de producir.');
            return;
        }

        const hadUnsavedChanges = hasUnsavedChanges;
        setIsProducing(true);
        setProductionError('');
        setProductionSuccess('');
        try {
            const data = await produceStock(product.id, quantity);
            const successMessage = `Producción registrada. Stock actual: ${formatRecipeQuantity(data.stock)}.`;
            setValues(prev => ({ ...prev, stock: data.stock, cost: data.cost }));
            setProductionSuccess(hadUnsavedChanges
                ? `${successMessage} Hay cambios sin guardar en el formulario.`
                : successMessage);
            mostrarExito(successMessage, theme);
            setProduceQuantity('');
            if (onProduced) onProduced({ stockId: product.id, stock: data.stock, cost: data.cost });
            if (!hadUnsavedChanges && onCancel) onCancel();
        } catch (error) {
            setProductionError(error.response?.data?.message || 'Error al registrar la producción.');
        } finally {
            setIsProducing(false);
        }
    }, [product?.id, produceQuantity, components.length, hasUnsavedChanges, onProduced, onCancel, setValues, theme]);

    const componentColumns = useMemo(() => [
        { id: 'name', label: 'Insumo', align: 'left', valueGetter: ({ row }) => row.component?.name || '' },
        {
            id: 'refill',
            label: 'Refill',
            align: 'center',
            valueGetter: ({ row }) => {
                if (!isSellable) return null;
                return (
                    <Tooltip title='Usar este insumo como envase/refill'>
                        <Checkbox
                            size='small'
                            checked={Number(values?.refill_component_id) === Number(row.component_stock_id)}
                            onChange={(event) => handleLocalInputChange({
                                target: {
                                    name: 'refill_component_id',
                                    value: event.target.checked ? row.component_stock_id : ''
                                }
                            })}
                        />
                    </Tooltip>
                );
            }
        },
        { id: 'quantity', label: 'Cantidad', align: 'right', valueGetter: ({ row }) => formatRecipeQuantity(row.quantity) },
        { id: 'unit', label: 'Unidad', align: 'left', valueGetter: ({ row }) => getComponentUnitLabel(row.component) },
        { id: 'waste_percent', label: 'Merma %', align: 'right', valueGetter: ({ row }) => `${Number(row.waste_percent) || 0}%` },
        {
            id: 'cost',
            label: 'Costo insumo',
            align: 'right',
            valueGetter: ({ row }) => formatCurrency(
                (Number(row.component?.cost) || 0)
                * (Number(row.quantity) || 0)
                * (1 + ((Number(row.waste_percent) || 0) / 100))
            )
        },
        { id: 'actions', label: 'Acciones', align: 'center' },
    ], [formatCurrency, handleLocalInputChange, isSellable, values?.refill_component_id]);

    const renderComponentRow = useCallback((row, index) => (
        <StyledTableRow hover role="checkbox" tabIndex={-1} key={row.id || index}>
            {componentColumns.map((column) => {
                if (column.id === 'actions') {
                    return (
                        <StyledTableCell key={column.id} align={column.align || 'center'}>
                            <Tooltip title='Editar Insumo'>
                                <IconButton size='small' color='info' onClick={() => handleEditComponent(index)}><EditIcon fontSize='small' /></IconButton>
                            </Tooltip>
                            <Tooltip title='Eliminar Insumo'>
                                <IconButton size='small' color='warning' onClick={() => handleDeleteComponent(index)}><DeleteForeverIcon fontSize='small' /></IconButton>
                            </Tooltip>
                        </StyledTableCell>
                    );
                }
                const value = column.valueGetter ? column.valueGetter({ row }) : row[column.id];
                return <StyledTableCell key={column.id} align={column.align || 'center'}>{value ?? ''}</StyledTableCell>;
            })}
        </StyledTableRow>
    ), [componentColumns, handleEditComponent, handleDeleteComponent]);

    const handleSaveProduct = useCallback(async () => {

        if (barcodeError && barcodeError !== 'Verificando...') {
            setProductModalError('Corrige el error del código de barras antes de guardar.');
            return;
        }

        // Asegurar que el código de barras cargado fue verificado (también para
        // formatos no estándar, que no se consultan al tipear). Al editar, el
        // código original del producto ya se considera válido.
        const barcode = (values?.barcode || '').toString().trim();
        const isOriginalBarcode = updating && product?.barcode === barcode;
        if (barcode && !isOriginalBarcode && (barcodeToCheck !== barcode || isCheckingBarcode || barcodeCheckData === undefined)) {
            checkBarcode(barcode);
            setProductModalError('Verificando código de barras, por favor espera.');
            return;
        }
        if (isCheckingBarcode) {
            setProductModalError('Verificando código de barras, por favor espera.');
            return;
        }


        const isCompositeProduct = values?.product_type === 'composite';
        if (isCompositeProduct && components.length === 0) {
            setProductModalError('Agrega al menos un insumo a la receta con el boton "Agregar" antes de guardar.');
            return;
        }

        const refillComponentId = values?.refill_component_id
            ? Number(values.refill_component_id)
            : null;
        const usesRefill = Boolean(isCompositeProduct && isSellable && refillComponentId);
        if (usesRefill) {
            const refillComponent = components.find(component => (
                Number(component.component_stock_id) === refillComponentId
            ));
            if (!refillComponent) {
                setProductModalError('El insumo refill debe formar parte de la receta.');
                return;
            }
            const refillPriceValue = values?.refill_price;
            if (
                refillPriceValue === undefined
                || refillPriceValue === null
                || String(refillPriceValue).trim() === ''
                || !Number.isFinite(Number(refillPriceValue))
                || Number(refillPriceValue) < 0
            ) {
                setProductModalError('Ingresa un precio refill válido (sin envase).');
                return;
            }
        }

        const finalValues = {
            ...values,
            product_type: isCompositeProduct ? 'composite' : 'simple',
            stock_mode: isCompositeProduct && values?.stock_mode === 'derived' ? 'derived' : 'stocked',
            price: isSellable ? values?.price : (values?.price === '' || values?.price === undefined ? null : values.price),
            cost: values?.cost === '' || values?.cost === undefined ? null : values.cost,
            tipo_venta: values?.tipo_venta || (isSellable ? '' : 'unitario'),
            presentations: isCompositeProduct ? [] : presentations,
            components: isCompositeProduct ? components : [],
            refill_component_id: usesRefill ? refillComponentId : null,
            refill_price: usesRefill ? Number(values.refill_price) : null
        };
        // Los campos numéricos opcionales vacíos deben viajar como NULL, no como ''
        // (MySQL/TiDB rechaza '' en columnas DECIMAL).
        if (finalValues.cost === '') finalValues.cost = null;
        if (finalValues.supplier_id === '') finalValues.supplier_id = null;
        // No enviar timestamps: si viajan, Sequelize conserva el updatedAt viejo
        // y la columna "Actualizado" no refleja la edición.
        delete finalValues.createdAt;
        delete finalValues.updatedAt;
        const camposRequeridos = {
            name: finalValues.name,
            stock: finalValues.stock,
            category_id: finalValues.category_id,
            units_id: finalValues.units_id,
            min_stock: finalValues.min_stock,
            ...(isSellable ? { price: finalValues.price, tipo_venta: finalValues.tipo_venta } : {})
        };
        const camposValidos = Object.values(camposRequeridos).every(campo => campo !== undefined && campo !== null && !validator.isEmpty(campo.toString(), { ignore_whitespace: true }));

        if (!camposValidos) {
            setProductModalError('Por favor, comprueba los campos del producto. Todos los campos marcados con * son requeridos.');
            return;
        }

        onSaveProduct(finalValues);
    }, [barcodeError, isCheckingBarcode, values, presentations, components, onSaveProduct, isBarcodeValidated, isSellable, barcodeToCheck, barcodeCheckData, checkBarcode, product, updating]);

    useEffect(() => {
        if (product) {
            setValues(product);
            setPresentations(product.presentations || []);
            setComponents(product.components || []);
            const existingPresentationBarcodes = (product.presentations || []).map(p => p.barcode).filter(Boolean);
            const nextSeq = getNextSequentialBarcodeNumber(existingPresentationBarcodes, '201');
            setNextPresentationBarcodeSequential(nextSeq);
        } else {
            resetForm();
            setPresentations([]);
            setComponents([]);
            setNextPresentationBarcodeSequential(1);
        }
        setBarcodeError('');
        setBarcodeWarning('');
        setProductModalError('');
        setProductionError('');
        setProductionSuccess('');
        resetPresentationForm();
        resetComponentForm();
        setEditingPresentationIndex(null);
        setEditingComponentIndex(null);
        setProduceQuantity('');
        setIsBarcodeValidated(true);
    }, [product]);

    // Al crear un proveedor o categoría desde el formulario, seleccionarlo automáticamente.
    useEffect(() => {
        if (!newSupplier?.id) return;
        setValues(prev => ({ ...(prev || {}), supplier_id: newSupplier.id }));
    }, [newSupplier, setValues]);

    useEffect(() => {
        if (!newCategory?.id) return;
        setValues(prev => ({ ...(prev || {}), category_id: newCategory.id }));
    }, [newCategory, setValues]);

    useEffect(() => {
        if (values?.tipo_venta === 'pesable') {
            handlePresentationInputChange({ target: { name: 'quantity_in_base_units', value: 1 } });
        }
    }, [values?.tipo_venta]);

    useEffect(() => {
        if (barcodeInputRef.current) {
            barcodeInputRef.current.focus();
        }
    }, [barcodeInputRef]);

    const presentationsColumns = useMemo(() => [
        { id: 'name', label: 'Nombre', align: 'left' },
        { id: 'quantity_in_base_units', label: 'Cant. Base', align: 'right', valueGetter: ({ row }) => (parseFloat(row.quantity_in_base_units) % 1 === 0 ? parseFloat(row.quantity_in_base_units) : parseFloat(row.quantity_in_base_units).toFixed(2)) },
        { id: 'price', label: 'Precio', align: 'right', valueGetter: ({ row }) => formatCurrency(row.price) },
        { id: 'barcode', label: 'Código', align: 'left' },
        { id: 'actions', label: 'Acciones', align: 'center' },
    ], [formatCurrency]);

    const renderPresentationRow = useCallback((row, index) => (
        <StyledTableRow hover role="checkbox" tabIndex={-1} key={row.id || index}>
            {presentationsColumns.map((column) => {
                if (column.id === 'actions') {
                    return (
                        <StyledTableCell key={column.id} align={column.align || 'center'}>
                            <Tooltip title='Editar Presentación'>
                                <IconButton size='small' color='info' onClick={() => handleEditPresentation(index)}><EditIcon fontSize='small' /></IconButton>
                            </Tooltip>
                            <Tooltip title='Eliminar Presentación'>
                                <IconButton size='small' color='warning' onClick={() => handleDeletePresentation(index)}><DeleteForeverIcon fontSize='small' /></IconButton>
                            </Tooltip>
                        </StyledTableCell>
                    );
                }
                const value = column.valueGetter ? column.valueGetter({ row }) : row[column.id];
                return <StyledTableCell key={column.id} align={column.align || 'center'}>{value ?? ''}</StyledTableCell>;
            })}
        </StyledTableRow>
    ), [presentationsColumns, handleEditPresentation, handleDeletePresentation]);

    return (
        <>
            <DialogContent>
                {productModalError && <Alert ref={productModalErrorRef} severity="error" sx={{ mb: 2 }}>{productModalError}</Alert>}
                <Box
                    sx={{
                        display: 'grid',
                        gridTemplateColumns: {
                            xs: '1fr',
                            sm: '1fr 1fr',
                            md: '1fr 1fr 1fr',
                            lg: '1fr 1fr 1fr 1fr'
                        },
                        gap: 2,
                        mt: 0,
                    }}
                >
                    <TextFieldWithClear
                        inputRef={barcodeInputRef}
                        autoFocus
                        label='Código de Barras'
                        name='barcode'
                        value={values?.barcode || ''}
                        onChange={handleBarcodeChange}
                        onKeyDown={handleBarcodeScan}
                        onBlur={handleBarcodeBlur}
                        inputProps={{ maxLength: 18, inputMode: 'numeric', pattern: '[0-9]*' }}
                        onInput={(e) => { e.target.value = e.target.value.toString().slice(0, 18); }}
                        error={!!barcodeError}
                        helperText={barcodeError || barcodeWarning || barcodeSuccess || (isCheckingBarcode ? 'Verificando...' : '')}
                        onClear={!isCheckingBarcode ? () => handleBarcodeChange({ target: { value: '' } }) : undefined}
                        InputProps={{
                            startAdornment: isCheckingBarcode ? (
                                <InputAdornment position="start">
                                    <CircularProgress size={20} />
                                </InputAdornment>
                            ) : undefined
                        }}
                    />
                    <TextFieldWithClear
                        label='Nombre'
                        name='name'
                        value={values?.name || ''}
                        onChange={handleLocalInputChange}
                        required
                        onClear={() => handleLocalInputChange({ target: { name: 'name', value: '' } })}
                    />
                    <Box sx={{ gridColumn: { xs: '1', sm: '1 / 3', md: '3 / 4', lg: '3 / 5' } }}>
                        <TextFieldWithClear
                            label='Descripción'
                            name='description'
                            value={values?.description || ''}
                            onChange={handleLocalInputChange}
                            onClear={() => handleLocalInputChange({ target: { name: 'description', value: '' } })}
                        />
                    </Box>
                    <Paper
                        variant="outlined"
                        sx={{
                            gridColumn: '1 / -1',
                            display: 'flex',
                            flexWrap: 'wrap',
                            alignItems: 'center',
                            columnGap: 2,
                            px: 2,
                            py: 0.5
                        }}
                    >
                        <Typography variant="subtitle2" color="text.secondary">
                            Tipo y disponibilidad
                        </Typography>
                        <FormControlLabel
                            control={
                                <Checkbox
                                    checked={isSellable}
                                    onChange={(e) => handleLocalInputChange({ target: { name: 'is_sellable', value: e.target.checked } })}
                                />
                            }
                            label='Disponible para venta'
                        />
                        <FormControlLabel
                            control={
                                <Checkbox
                                    checked={isPurchasable}
                                    onChange={(e) => handleLocalInputChange({ target: { name: 'is_purchasable', value: e.target.checked } })}
                                />
                            }
                            label='Disponible para compra'
                        />
                        <FormControlLabel
                            control={
                                <Checkbox
                                    checked={isComposite}
                                    onChange={(e) => {
                                        const composite = e.target.checked;
                                        setValues(prev => ({
                                            ...prev,
                                            product_type: composite ? 'composite' : 'simple',
                                            stock_mode: 'stocked'
                                        }));
                                        setProductModalError('');
                                    }}
                                />
                            }
                            label='Producto compuesto (con receta)'
                        />
                    </Paper>
                    {!isSellable && (
                        <Alert severity="info" sx={{ gridColumn: '1 / -1' }}>
                            Marcado como insumo: no aparecerá en Ventas ni requiere precio de venta. Se puede usar en recetas{isPurchasable ? ' y compras' : ''}.
                        </Alert>
                    )}
                    <StyledAutocomplete
                        options={Array.isArray(categoriesData) ? categoriesData : []}
                        getOptionLabel={(option) => {
                            if (typeof option === 'string') return option;
                            if (option.inputValue) return option.inputValue;
                            return option.name || '';
                        }}
                        isOptionEqualToValue={(option, value) => option.id === value.id}
                        onChange={(event, newValue) => {
                            if (productModalError) setProductModalError('');
                            if (typeof newValue === 'string') {
                                setNewCategoryName(newValue);
                                setCategoryDialogOpen(true);
                            } else if (newValue && newValue.inputValue) {
                                setNewCategoryName(newValue.inputValue);
                                setCategoryDialogOpen(true);
                            } else {
                                handleLocalInputChange({ target: { name: 'category_id', value: newValue ? newValue.id : '' } });
                            }
                        }}
                        value={categoriesData?.find(option => option.id === values?.category_id) || null}
                        filterOptions={(options, params) => {
                            const filter = createFilterOptions({
                                stringify: option => option.name,
                            });
                            const filtered = filter(options, params);
                            const { inputValue } = params;
                            const isExisting = options.some((option) => inputValue === option.name);
                            if (inputValue !== '' && !isExisting) {
                                filtered.push({
                                    inputValue: inputValue,
                                    name: `Agregar "${inputValue}"`,
                                });
                            }
                            return filtered;
                        }}
                        selectOnFocus
                        clearOnBlur
                        handleHomeEndKeys
                        freeSolo
                        renderOption={(props, option) => {
                            const { key, ...rest } = props;
                            return <li key={key} {...rest}>{option.name}</li>;
                        }}
                        renderInput={(params) => (
                            <TextFieldWithClear
                                {...params}
                                label="Categoría"
                                name='category_id'
                                required
                                onClear={() => handleLocalInputChange({ target: { name: 'category_id', value: '' } })}
                            />
                        )}
                    />
                    <TextFieldWithClear
                        label='Stock'
                        name='stock'
                        type='number'
                        value={values?.stock ?? ''}
                        onChange={handleLocalInputChange}
                        required
                        onClear={() => handleLocalInputChange({ target: { name: 'stock', value: '' } })}
                    />
                    {isSellable && (
                        <Autocomplete
                            options={tipoVentaOptions}
                            getOptionLabel={(option) => option.label}
                            value={tipoVentaOptions.find(option => option.value === values?.tipo_venta) || null}
                            onChange={(event, newValue) => handleLocalInputChange({ target: { name: 'tipo_venta', value: newValue ? newValue.value : '' } })}
                            isOptionEqualToValue={(option, value) => option.value === value.value}
                            renderInput={(params) => (
                                <TextFieldWithClear
                                    {...params}
                                    label="Tipo de Venta"
                                    name='tipo_venta'
                                    required
                                    onClear={() => handleLocalInputChange({ target: { name: 'tipo_venta', value: '' } })}
                                />
                            )}
                        />
                    )}
                    <Box sx={{ display: 'flex', alignItems: 'center' }}>
                        <FormControlLabel
                            control={
                                <Checkbox
                                    checked={allowsDecimalForForm(values, unitsData)}
                                    onChange={(e) => handleLocalInputChange({ target: { name: 'permite_decimales', value: e.target.checked } })}
                                />
                            }
                            label='Permite decimales'
                        />
                    </Box>
                    <Autocomplete
                        options={unitsData || []}
                        getOptionLabel={(option) => option.name || ''}
                        value={unitsData?.find(option => option.id === values?.units_id) || null}
                        onChange={(event, newValue) => handleLocalInputChange({ target: { name: 'units_id', value: newValue ? newValue.id : '' } })}
                        isOptionEqualToValue={(option, value) => option.id === value.id}
                        renderInput={(params) => (
                            <TextFieldWithClear
                                {...params}
                                label="Unidad de medida"
                                name='units_id'
                                required
                                onClear={() => handleLocalInputChange({ target: { name: 'units_id', value: '' } })}
                            />
                        )}
                    />
                    <StyledAutocomplete
                        options={Array.isArray(suppliersData) ? suppliersData : []}
                        getOptionLabel={(option) => {
                            if (typeof option === 'string') return option;
                            if (option.inputValue) return option.nombre;
                            return option.nombre || '';
                        }}
                        isOptionEqualToValue={(option, value) => option.id === value.id}
                        onChange={(event, newValue) => {
                            if (productModalError) setProductModalError('');
                            if (typeof newValue === 'string') {
                                setNewSupplierName(newValue);
                                setSupplierDialogOpen(true);
                            } else if (newValue && newValue.inputValue) {
                                setNewSupplierName(newValue.inputValue);
                                setSupplierDialogOpen(true);
                            } else {
                                handleLocalInputChange({ target: { name: 'supplier_id', value: newValue ? newValue.id : null } });
                            }
                        }}
                        value={suppliersData?.find(s => s.id === values?.supplier_id) || null}
                        filterOptions={(options, params) => {
                            const filter = createFilterOptions({
                                stringify: option => option.nombre,
                            });
                            const filtered = filter(options, params);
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
                        selectOnFocus
                        clearOnBlur
                        handleHomeEndKeys
                        freeSolo
                        renderOption={(props, option) => {
                            const { key, ...rest } = props;
                            return <li key={key} {...rest}>{option.nombre}</li>;
                        }}
                        renderInput={(params) => (
                            <TextFieldWithClear
                                {...params}
                                label="Proveedor"
                                onClear={() => handleLocalInputChange({ target: { name: 'supplier_id', value: '' } })}
                            />
                        )}
                    />
                    <TextFieldWithClear
                        label='Precio de Compra (opcional)'
                        name='cost'
                        type='number'
                        value={values?.cost ?? ''}
                        onChange={handleLocalInputChange}
                        onClear={() => handleLocalInputChange({ target: { name: 'cost', value: '' } })}
                    />
                    {isSellable && (
                        <TextFieldWithClear
                            label={isComposite && values?.refill_component_id ? 'Precio de Venta (con envase)' : 'Precio de Venta'}
                            name='price'
                            type='number'
                            value={values?.price || ''}
                            onChange={handleLocalInputChange}
                            required
                            onClear={() => handleLocalInputChange({ target: { name: 'price', value: '' } })}
                        />
                    )}
                    {isComposite && isSellable && values?.refill_component_id && (
                        <TextFieldWithClear
                            label='Precio refill (sin envase)'
                            name='refill_price'
                            type='number'
                            value={values?.refill_price ?? ''}
                            onChange={handleLocalInputChange}
                            required
                            onClear={() => handleLocalInputChange({ target: { name: 'refill_price', value: '' } })}
                        />
                    )}
                    <TextFieldWithClear
                        label='Stock mínimo'
                        name='min_stock'
                        type='number'
                        value={values?.min_stock ?? ''}
                        onChange={handleLocalInputChange}
                        required
                        onClear={() => handleLocalInputChange({ target: { name: 'min_stock', value: '' } })}
                    />
                    {isComposite && (
                        <TextFieldWithClear
                            label='Costo extra por unidad'
                            name='extra_cost'
                            type='number'
                            value={values?.extra_cost ?? ''}
                            onChange={handleLocalInputChange}
                            onClear={() => handleLocalInputChange({ target: { name: 'extra_cost', value: '' } })}
                        />
                    )}
                    {isComposite && values?.stock_mode === 'derived' && (
                        <Alert severity="info" sx={{ gridColumn: '1 / -1' }}>
                            Los productos derivados se producirán automáticamente al vender. La producción avanzada estará disponible en la fase 2.
                        </Alert>
                    )}
                </Box>

                {!isComposite && isSellable && (
                    <>
                        <Divider sx={{ my: 3 }} />

                        {/* Sección de Presentaciones */}
                        <Typography color={theme.palette.text.titlePrimary} variant="h6" gutterBottom>Presentaciones de Venta</Typography>
                        <Box
                    sx={{
                        display: 'grid',
                        gridTemplateColumns: {
                            xs: '1fr',
                            sm: '1fr 1fr',
                            md: '1fr 1fr 1fr 1fr auto'
                        },
                        gap: 2,
                        alignItems: 'center'
                    }}
                >
                    <TextFieldWithClear
                        label='Nombre Presentación'
                        name='name'
                        value={presentationValues?.name || ''}
                        onChange={handlePresentationInputChange}
                        required
                        onClear={() => handlePresentationInputChange({ target: { name: 'name', value: '' } })}
                    />
                    <TextFieldWithClear
                        label='Cantidad en Unidades Base'
                        name='quantity_in_base_units'
                        type='number'
                        value={presentationValues?.quantity_in_base_units ?? ''}
                        onChange={handlePresentationInputChange}
                        disabled={values?.tipo_venta === 'pesable'}
                        required
                        onClear={() => handlePresentationInputChange({ target: { name: 'quantity_in_base_units', value: '' } })}
                        InputProps={{
                            endAdornment: (
                                values?.tipo_venta === 'pesable' && (
                                    <InputAdornment position="end">
                                        <Tooltip title="Para pesables, la cantidad es siempre 1 (ej: 1 horma). El stock se descuenta por peso en la venta.">
                                            <IconButton tabIndex={-1} sx={{ color: theme.palette.info.main }}>
                                                <HelpOutlineIcon />
                                            </IconButton>
                                        </Tooltip>
                                    </InputAdornment>
                                )
                            )
                        }}
                    />
                    <TextFieldWithClear
                        label='Precio Presentación'
                        name='price'
                        type='number'
                        value={presentationValues?.price ?? ''}
                        onChange={handlePresentationInputChange}
                        required
                        onClear={() => handlePresentationInputChange({ target: { name: 'price', value: '' } })}
                    />
                    <TextFieldWithClear
                        label='Código de Barras (Presentación)'
                        name='barcode'
                        value={presentationValues?.barcode || ''}
                        onChange={handlePresentationInputChange}
                        onInput={(e) => { e.target.value = e.target.value.toString().slice(0, 13); }}
                        inputProps={{ maxLength: 13, readOnly: true }}
                        onClear={() => handlePresentationInputChange({ target: { name: 'barcode', value: '' } })}
                        InputProps={{
                            readOnly: true, // Add this line
                            endAdornment: (
                                <InputAdornment position="end">
                                    <Tooltip title="Generar Código de Barras">
                                        <IconButton
                                            onClick={handleGenerateBarcode}
                                            disabled={isGeneratingBarcode}
                                        >
                                            {isGeneratingBarcode ? <CircularProgress size={24} /> : <AutorenewIcon />}
                                        </IconButton>
                                    </Tooltip>
                                </InputAdornment>
                            )
                        }}
                    />
                    <StyledButton variant="contained" onClick={handleAddPresentation}>
                        {editingPresentationIndex !== null ? 'Actualizar' : 'Agregar'}
                    </StyledButton>
                </Box>

                {presentations.length > 0 && (
                    <Box sx={{ mt: 3 }}>
                        <Typography variant="subtitle1" gutterBottom>Presentaciones Agregadas:</Typography>
                        <EnhancedTable
                            columns={presentationsColumns}
                            data={presentations}
                            loading={false}
                            pagination={false}
                            renderRow={renderPresentationRow}
                        />
                    </Box>
                )}
                    </>
                )}

                {isComposite && (
                    <>
                        <Divider sx={{ my: 3 }} />
                        <Typography color={theme.palette.text.titlePrimary} variant="h6" gutterBottom>Receta / Insumos</Typography>
                        <Alert severity="info" sx={{ mb: 2 }}>
                            Define cuántos insumos consume producir una unidad de {values?.name || 'este producto'}. La producción descuenta los insumos y suma stock terminado.
                        </Alert>
                        {product?.id && recipeDirty && (
                            <Alert severity="warning" sx={{ mb: 2 }}>
                                Guarda los cambios de la receta antes de producir.
                            </Alert>
                        )}
                        <Box
                            sx={{
                                display: 'grid',
                                gridTemplateColumns: {
                                    xs: '1fr',
                                    md: '2fr 1fr 1fr auto'
                                },
                                gap: 2,
                                alignItems: 'center'
                            }}
                        >
                            <Autocomplete
                                options={componentOptions}
                                loading={isLoadingComponentStocks}
                                getOptionLabel={(option) => {
                                    const unit = getComponentUnitLabel(option);
                                    return `${option?.name || ''}${unit ? ` (${unit})` : ''}`;
                                }}
                                value={componentOptions.find(option => Number(option.id) === Number(componentValues.component_stock_id)) || null}
                                onChange={(event, newValue) => handleComponentInputChange({
                                    target: {
                                        name: 'component_stock_id',
                                        value: newValue ? newValue.id : ''
                                    }
                                })}
                                isOptionEqualToValue={(option, value) => Number(option.id) === Number(value.id)}
                                renderOption={(props, option) => {
                                    const { key, ...rest } = props;
                                    return (
                                        <li key={key} {...rest}>
                                            {option.name} — stock {formatRecipeQuantity(option.stock)} {getComponentUnitLabel(option)}
                                        </li>
                                    );
                                }}
                                renderInput={(params) => (
                                    <TextFieldWithClear
                                        {...params}
                                        label="Insumo"
                                        name='component_stock_id'
                                        onClear={() => handleComponentInputChange({ target: { name: 'component_stock_id', value: '' } })}
                                    />
                                )}
                            />
                            <TextFieldWithClear
                                label='Cantidad por unidad'
                                name='quantity'
                                type='number'
                                value={componentValues?.quantity ?? ''}
                                onChange={handleComponentInputChange}
                                onClear={() => handleComponentInputChange({ target: { name: 'quantity', value: '' } })}
                            />
                            <TextFieldWithClear
                                label='Merma %'
                                name='waste_percent'
                                type='number'
                                value={componentValues?.waste_percent ?? ''}
                                onChange={handleComponentInputChange}
                                onClear={() => handleComponentInputChange({ target: { name: 'waste_percent', value: '' } })}
                            />
                            <StyledButton variant="contained" onClick={handleAddComponent}>
                                {editingComponentIndex !== null ? 'Actualizar' : 'Agregar'}
                            </StyledButton>
                        </Box>

                        {components.length > 0 ? (
                            <Box sx={{ mt: 3 }}>
                                <Typography variant="subtitle1" gutterBottom>Insumos de la receta:</Typography>
                                <EnhancedTable
                                    columns={componentColumns}
                                    data={components}
                                    loading={false}
                                    pagination={false}
                                    renderRow={renderComponentRow}
                                />
                            </Box>
                        ) : (
                            <Alert severity="warning" sx={{ mt: 2 }}>
                                Agrega al menos un insumo para poder guardar el producto compuesto.
                            </Alert>
                        )}

                        {product?.id && values?.stock_mode !== 'derived' && (
                            <>
                                <Divider sx={{ my: 3 }} />
                                <Typography color={theme.palette.text.titlePrimary} variant="h6" gutterBottom>Producción</Typography>
                                <Typography variant="body2" sx={{ mb: 2 }}>
                                    Stock terminado actual: {formatRecipeQuantity(values?.stock)}
                                </Typography>
                                <Box
                                    sx={{
                                        display: 'grid',
                                        gridTemplateColumns: { xs: '1fr', sm: '1fr auto' },
                                        gap: 2,
                                        alignItems: 'center',
                                        maxWidth: 520
                                    }}
                                >
                                    <TextFieldWithClear
                                        label='Cantidad a producir'
                                        name='produce_quantity'
                                        type='number'
                                        value={produceQuantity}
                                        onChange={(e) => {
                                            setProduceQuantity(e.target.value);
                                            setProductionError('');
                                            setProductionSuccess('');
                                        }}
                                        onClear={() => {
                                            setProduceQuantity('');
                                            setProductionError('');
                                            setProductionSuccess('');
                                        }}
                                    />
                                    <StyledButton
                                        variant="contained"
                                        onClick={handleProduce}
                                        disabled={isProducing || components.length === 0 || recipeDirty}
                                    >
                                        {isProducing ? <CircularProgress size={24} color="inherit" /> : 'Producir'}
                                    </StyledButton>
                                </Box>
                                {productionError && (
                                    <Alert severity="error" sx={{ mt: 2 }}>{productionError}</Alert>
                                )}
                                {productionSuccess && (
                                    <Alert severity="success" sx={{ mt: 2 }}>{productionSuccess}</Alert>
                                )}
                            </>
                        )}
                    </>
                )}
            </DialogContent>
            <DialogActions>
                <Grid container justifyContent="flex-end" sx={{ mt: 2, p: 2 }}>
                    <StyledButton
                        variant="outlined"
                        color="secondary"
                        onClick={onCancel}
                        disabled={guardando}
                        sx={{ padding: '2px 12px', mr: 2 }}
                    >
                        {updating ? 'Cerrar' : 'Cancelar'}
                    </StyledButton>
                    <StyledButton
                        variant="contained"
                        disabled={guardando}
                        onClick={handleSaveProduct}
                    >
                        {guardando ? (
                            <CircularProgress size={24} color="inherit" />
                        ) : (
                            updating ? 'Actualizar Producto' : 'Guardar Producto'
                        )}
                    </StyledButton>
                </Grid>
            </DialogActions>
        </>
    );
});
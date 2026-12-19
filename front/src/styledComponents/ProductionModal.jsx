import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import {
    Alert,
    Box,
    CircularProgress,
    DialogActions,
    DialogContent,
    DialogTitle,
    IconButton,
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableRow,
    Typography
} from '@mui/material';
import ClearIcon from '@mui/icons-material/Clear';
import BuildIcon from '@mui/icons-material/Build';
import { StyledDialog } from './ui/StyledDialog';
import { StyledButton } from './ui/StyledButton';
import { TextFieldWithClear } from './ui/TextFieldWithClear';
import { produceStock } from '../services/productionService';
import {
    allowsDecimalProductionQuantity,
    buildProductionRequirements
} from '../functions/productionLogic';

const formatQuantity = (value) => {
    if (value === null || value === undefined || value === '') return '—';
    const number = Number(value);
    return Number.isFinite(number)
        ? Number(number.toFixed(3)).toLocaleString('es-AR', { maximumFractionDigits: 3 })
        : '—';
};

const ProductionModal = ({
    open,
    onClose,
    product,
    initialQuantity = '',
    minQuantity = 0,
    onProduced
}) => {
    const [quantity, setQuantity] = useState('');
    const [isProducing, setIsProducing] = useState(false);
    const [error, setError] = useState('');
    const isProducingRef = useRef(false);

    useEffect(() => {
        if (!open) return;
        const suggested = Number(initialQuantity);
        setQuantity(Number.isFinite(suggested) && suggested > 0 ? String(Number(suggested.toFixed(3))) : '');
        setError('');
        setIsProducing(false);
        isProducingRef.current = false;
    }, [open, initialQuantity, product?.id]);

    const components = useMemo(() => product?.components || [], [product?.components]);
    const requirements = useMemo(
        () => buildProductionRequirements(components, quantity),
        [components, quantity]
    );
    const missingComponents = useMemo(
        () => requirements.filter((requirement) => requirement.missing > 0),
        [requirements]
    );

    const quantityNumber = Number(quantity);
    const minimumQuantity = Number(minQuantity) || 0;
    const allowsDecimals = allowsDecimalProductionQuantity(product);
    const quantityIsValid = Number.isFinite(quantityNumber)
        && quantityNumber > 0
        && quantityNumber >= minimumQuantity
        && (allowsDecimals || Number.isInteger(quantityNumber));
    const canSubmit = quantityIsValid && components.length > 0 && !isProducing;

    const productUnit = product?.unitAbbreviation
        || product?.unitName
        || product?.unit?.abreviatura
        || product?.unit?.name
        || '';

    const handleProduce = useCallback(async () => {
        if (isProducingRef.current) return;
        if (!product?.id) {
            setError('Guarda el producto antes de registrar una producción.');
            return;
        }
        if (!quantityIsValid) {
            if (minimumQuantity > 0 && Number(quantity) < minimumQuantity) {
                setError(`La cantidad debe ser al menos ${formatQuantity(minimumQuantity)} para cubrir la venta.`);
            } else if (!allowsDecimals && !Number.isInteger(Number(quantity))) {
                setError('La cantidad a producir debe ser un número entero.');
            } else {
                setError('La cantidad a producir debe ser mayor a cero.');
            }
            return;
        }

        setIsProducing(true);
        isProducingRef.current = true;
        setError('');
        try {
            const data = await produceStock(product.id, quantityNumber);
            if (onProduced) {
                onProduced(data);
            } else if (onClose) {
                onClose();
            }
        } catch (productionError) {
            const message = productionError.response?.status === 403
                ? 'No tenés permiso para producir stock.'
                : productionError.response?.data?.message || 'Error al registrar la producción.';
            setError(message);
        } finally {
            isProducingRef.current = false;
            setIsProducing(false);
        }
    }, [product?.id, quantity, quantityNumber, quantityIsValid, minimumQuantity, allowsDecimals, onProduced, onClose]);

    const handleKeyDown = (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            if (canSubmit) {
                handleProduce();
            }
        }
    };

    return (
        <StyledDialog
            open={open}
            onClose={isProducing ? undefined : onClose}
            aria-labelledby="production-dialog-title"
            maxWidth="sm"
            fullWidth
        >
            <DialogTitle
                id="production-dialog-title"
                sx={{
                    backgroundColor: 'background.dialog',
                    color: 'text.primary',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between'
                }}
            >
                <Box sx={{ display: 'flex', alignItems: 'center' }}>
                    <BuildIcon sx={{ mr: 1, color: 'info.main' }} />
                    Producir stock
                </Box>
                <IconButton
                    aria-label="close"
                    onClick={onClose}
                    disabled={isProducing}
                    sx={{ color: 'inherit' }}
                >
                    <ClearIcon />
                </IconButton>
            </DialogTitle>
            <DialogContent sx={{ backgroundColor: 'background.dialog', color: 'text.primary' }}>
                <Typography variant="body1" sx={{ mb: 1 }}>
                    Producto: <Typography component="span" variant="body1" fontWeight="bold">{product?.name}</Typography>
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                    Stock actual: {formatQuantity(product?.stock)}{productUnit ? ` ${productUnit}` : ''}
                    {minimumQuantity > 0 ? ` · Faltante para cubrir la venta: ${formatQuantity(minimumQuantity)}${productUnit ? ` ${productUnit}` : ''}` : ''}
                </Typography>

                {components.length === 0 && (
                    <Alert severity="warning" sx={{ mb: 2 }}>
                        El producto no tiene una receta cargada. Cargala desde Stock → editar producto.
                    </Alert>
                )}

                {components.length > 0 && (
                    <>
                        <Typography variant="subtitle2" sx={{ mb: 1 }}>
                            Insumos necesarios
                        </Typography>
                        <Box sx={{ overflowX: 'auto', mb: 2 }}>
                            <Table size="small">
                                <TableHead>
                                    <TableRow>
                                        <TableCell>Insumo</TableCell>
                                        <TableCell align="right">Requerido</TableCell>
                                        <TableCell align="right">Disponible</TableCell>
                                        <TableCell align="right">Faltante</TableCell>
                                    </TableRow>
                                </TableHead>
                                <TableBody>
                                    {requirements.map((requirement) => (
                                        <TableRow key={`${requirement.id}-${requirement.name}`}>
                                            <TableCell>{requirement.name}</TableCell>
                                            <TableCell align="right">
                                                {formatQuantity(requirement.required)}{requirement.unit ? ` ${requirement.unit}` : ''}
                                            </TableCell>
                                            <TableCell align="right">
                                                {formatQuantity(requirement.available)}{requirement.unit ? ` ${requirement.unit}` : ''}
                                            </TableCell>
                                            <TableCell
                                                align="right"
                                                sx={{
                                                    color: requirement.missing > 0 ? 'error.main' : 'success.main',
                                                    fontWeight: 600
                                                }}
                                            >
                                                {requirement.missing > 0 ? formatQuantity(requirement.missing) : 'OK'}
                                            </TableCell>
                                        </TableRow>
                                    ))}
                                </TableBody>
                            </Table>
                        </Box>
                        {missingComponents.length > 0 && (
                            <Alert severity="warning" sx={{ mb: 2 }}>
                                Faltan insumos para producir esta cantidad. La producción podría fallar.
                            </Alert>
                        )}
                    </>
                )}

                <TextFieldWithClear
                    label="Cantidad a producir"
                    name="production_quantity"
                    type="number"
                    value={quantity}
                    onChange={(event) => {
                        setQuantity(event.target.value);
                        setError('');
                    }}
                    onClear={() => {
                        setQuantity('');
                        setError('');
                    }}
                    onKeyDown={handleKeyDown}
                    fullWidth
                    autoFocus
                    helperText={minimumQuantity > 0
                        ? `Mínimo para cubrir la venta: ${formatQuantity(minimumQuantity)}`
                        : (allowsDecimals ? 'Admite cantidades decimales.' : 'Solo cantidades enteras.')}
                    sx={{ mt: 1 }}
                />

                {error && (
                    <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>
                )}
            </DialogContent>
            <DialogActions sx={{ backgroundColor: 'background.dialog', color: 'text.primary', gap: 1 }}>
                <StyledButton
                    variant="outlined"
                    color="error"
                    onClick={onClose}
                    disabled={isProducing}
                    startIcon={<ClearIcon />}
                >
                    Cancelar
                </StyledButton>
                <StyledButton
                    variant="contained"
                    onClick={handleProduce}
                    disabled={!canSubmit}
                    startIcon={isProducing ? undefined : <BuildIcon />}
                >
                    {isProducing ? <CircularProgress size={24} color="inherit" /> : 'Producir'}
                </StyledButton>
            </DialogActions>
        </StyledDialog>
    );
};

ProductionModal.propTypes = {
    open: PropTypes.bool,
    onClose: PropTypes.func,
    product: PropTypes.shape({
        id: PropTypes.oneOfType([PropTypes.number, PropTypes.string]),
        name: PropTypes.string,
        stock: PropTypes.oneOfType([PropTypes.number, PropTypes.string]),
        unitAbbreviation: PropTypes.string,
        unitName: PropTypes.string,
        unit: PropTypes.shape({
            abreviatura: PropTypes.string,
            name: PropTypes.string
        }),
        components: PropTypes.arrayOf(PropTypes.shape({
            id: PropTypes.oneOfType([PropTypes.number, PropTypes.string]),
            name: PropTypes.string,
            unit: PropTypes.string,
            quantity: PropTypes.oneOfType([PropTypes.number, PropTypes.string]),
            waste_percentage: PropTypes.oneOfType([PropTypes.number, PropTypes.string])
        }))
    }),
    initialQuantity: PropTypes.oneOfType([PropTypes.number, PropTypes.string]),
    minQuantity: PropTypes.oneOfType([PropTypes.number, PropTypes.string]),
    onProduced: PropTypes.func
};

export default ProductionModal;

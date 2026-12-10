import { useState, useEffect, useMemo } from 'react';
import {
    DialogTitle,
    DialogContent,
    DialogActions,
    Box,
    Typography,
    Alert,
    InputAdornment,
    IconButton,
    CircularProgress,
    Autocomplete
} from '@mui/material';
import { Clear as ClearIcon, Close as CloseIcon } from '@mui/icons-material';
import PropTypes from 'prop-types';
import { StyledDialog } from './ui/StyledDialog';
import { StyledTextField } from './ui/StyledTextField';
import { StyledButton } from './ui/StyledButton';
import { useForm } from '../hooks/useForm';
import { UseFetchQuery } from '../hooks/useQuery';
import { mostrarCarga } from '../functions/mostrarCarga';
import Swal from 'sweetalert2';

const FALLBACK_CASH_METHOD = { id: 'fallback-cash', method: 'Efectivo' };

const CashMovementModal = ({
    open,
    onClose,
    onSave,
    activeSessionId,
    userName,
    isSaving, // Nueva prop para el estado de carga
    theme // <-- Nueva prop
}) => {
    const [formValues, handleInputChange, reset, , setValues] = useForm({
        amount: '',
        type: 'ingreso',
        description: '',
        payment_method_id: '',
    });
    const { amount, type, description, payment_method_id } = formValues;
    const [error, setError] = useState('');

    const { data: paymentMethodsData, isLoading: isLoadingPaymentMethods } = UseFetchQuery(
        ['paymentMethods'],
        '/payment',
        open,
        0,
        {
            select: (data) => (Array.isArray(data) ? data : []).filter(method => (
                method.active
                && String(method.method || '').trim().toLowerCase() !== 'credito'
                && String(method.method || '').trim().toLowerCase() !== 'mixto'
            ))
        }
    );

    const paymentMethods = useMemo(() => {
        const methods = Array.isArray(paymentMethodsData) ? [...paymentMethodsData] : [];
        methods.sort((a, b) => {
            const aIsCash = String(a.method || '').toLowerCase().includes('efectivo') ? 0 : 1;
            const bIsCash = String(b.method || '').toLowerCase().includes('efectivo') ? 0 : 1;
            return aIsCash - bIsCash || String(a.method || '').localeCompare(String(b.method || ''));
        });

        return methods.length > 0 ? methods : [FALLBACK_CASH_METHOD];
    }, [paymentMethodsData]);

    const selectedPaymentMethod = useMemo(() => (
        paymentMethods.find(method => String(method.id) === String(payment_method_id)) || null
    ), [paymentMethods, payment_method_id]);

    useEffect(() => {
        if (open) {
            reset();
            setError('');
        }
    }, [open, reset]);

    useEffect(() => {
        if (!open || isLoadingPaymentMethods) return;

        const currentMethodExists = paymentMethods.some(method => (
            String(method.id) === String(payment_method_id)
        ));

        if (currentMethodExists) return;

        const defaultMethod = paymentMethods.find(method => (
            String(method.method || '').toLowerCase().includes('efectivo')
        )) || paymentMethods[0];

        if (defaultMethod) {
            setValues(prevValues => ({ ...prevValues, payment_method_id: defaultMethod.id }));
        }
    }, [open, isLoadingPaymentMethods, paymentMethods, payment_method_id, setValues]);

    const handleSave = async () => { // Added async
        if (isSaving) return; // Evitar múltiples envíos

        const parsedAmount = parseFloat(amount);
        if (isNaN(parsedAmount) || parsedAmount <= 0) {
            setError('Por favor, ingrese un monto válido y mayor que cero.');
            return;
        }

        if (!payment_method_id) {
            setError('Por favor, seleccione un método de pago.');
            return;
        }

        const numericPaymentMethodId = Number(payment_method_id);

        mostrarCarga('Registrando movimiento...', theme); // Mostrar carga

        const payload = {
            cash_session_id: activeSessionId,
            amount: parseFloat(amount),
            type,
            description: description.trim() || null, // Send null if description is empty
            payment_method_id: Number.isInteger(numericPaymentMethodId) && numericPaymentMethodId > 0
                ? numericPaymentMethodId
                : null
        };
        try {
            await onSave(payload); // Await the onSave call
            Swal.close(); // Cerrar carga en éxito
            onClose(); // Close the modal on success
        } catch {
            Swal.close(); // Cerrar carga en error
            // El error es manejado por el componente padre que pasa onSave
        }
    };

    return (
        <StyledDialog open={open} onClose={onClose} PaperProps={{ sx: { width: 'clamp(400px, 70vw, 550px)', margin: 'auto' } }}>
            <DialogTitle sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', backgroundColor: 'background.dialog' }}>
                Registrar Movimiento de Caja
                <IconButton onClick={onClose} sx={{ color: 'error.main' }}>
                    <CloseIcon />
                </IconButton>
            </DialogTitle>
            <DialogContent sx={{ backgroundColor: 'background.dialog' }}>
                <Box sx={{ p: 2 }}>
                    {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
                    <Typography variant="body2" color="textSecondary" sx={{ mb: 2, textAlign: 'center' }}>
                        Usuario: <strong>{userName}</strong> | ID de Sesión: <strong>{activeSessionId}</strong>
                    </Typography>
                    <Box
                        sx={{
                            display: 'grid',
                            gridTemplateColumns: {
                                xs: '1fr',
                                sm: '1fr 1fr'
                            },
                            gap: 2,
                        }}
                    >
                        <StyledTextField
                            label="Monto"
                            type="number"
                            name="amount"
                            fullWidth
                            value={amount}
                            onChange={handleInputChange}
                            variant="outlined"
                            inputProps={{ step: "0.01" }}
                            InputProps={{
                                startAdornment: (
                                    <InputAdornment position="start">
                                        <IconButton onClick={() => reset('amount')} size="small">
                                            <ClearIcon color="error" />
                                        </IconButton>
                                    </InputAdornment>
                                )
                            }}
                        />
                        <Autocomplete
                            options={[{ value: 'ingreso', label: 'Ingreso' }, { value: 'egreso', label: 'Egreso' }]}
                            getOptionLabel={(option) => option.label}
                            value={type === 'ingreso' ? { value: 'ingreso', label: 'Ingreso' } : { value: 'egreso', label: 'Egreso' }}
                            onChange={(event, newValue) => {
                                handleInputChange({ target: { name: 'type', value: newValue ? newValue.value : '' } });
                            }}
                            isOptionEqualToValue={(option, value) => option.value === value.value} // <-- FIX
                            fullWidth
                            renderInput={(params) => (
                                <StyledTextField
                                    {...params}
                                    label="Tipo de Movimiento"
                                    variant="outlined"
                                />
                            )}
                        />
                        <Autocomplete
                            options={paymentMethods}
                            getOptionLabel={(option) => option.method || ''}
                            value={selectedPaymentMethod}
                            onChange={(event, newValue) => {
                                handleInputChange({ target: { name: 'payment_method_id', value: newValue ? newValue.id : '' } });
                            }}
                            isOptionEqualToValue={(option, value) => String(option.id) === String(value.id)}
                            fullWidth
                            disableClearable
                            loading={isLoadingPaymentMethods}
                            loadingText="Cargando métodos de pago..."
                            renderInput={(params) => (
                                <StyledTextField
                                    {...params}
                                    label="Método de Pago"
                                    variant="outlined"
                                />
                            )}
                        />
                        <Box sx={{ gridColumn: '1 / -1' }}>
                            <StyledTextField
                                label="Descripción"
                                name="description"
                                fullWidth
                                multiline
                                rows={3}
                                value={description}
                                onChange={handleInputChange}
                                variant="outlined"
                            />
                        </Box>
                    </Box>
                </Box>
            </DialogContent>
            <DialogActions sx={{ p: 2, borderTop: (theme) => `1px solid ${theme.palette.divider}`, backgroundColor: 'background.dialog' }}>
                <StyledButton variant='outlined' onClick={onClose} disabled={isSaving}>
                    Cancelar
                </StyledButton>
                <StyledButton onClick={handleSave} variant="contained" disabled={isSaving}>
                    {isSaving ? <CircularProgress size={24} color="inherit" /> : 'Guardar Movimiento'}
                </StyledButton>
            </DialogActions>
        </StyledDialog>
    );
};

CashMovementModal.propTypes = {
    open: PropTypes.bool.isRequired,
    onClose: PropTypes.func.isRequired,
    onSave: PropTypes.func.isRequired,
    activeSessionId: PropTypes.oneOfType([PropTypes.string, PropTypes.number]),
    userName: PropTypes.string,
    isSaving: PropTypes.bool, // Definir la nueva prop
    theme: PropTypes.object.isRequired // <-- Nueva propType
};

export default CashMovementModal;

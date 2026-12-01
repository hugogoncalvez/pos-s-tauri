import { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Chip,
  CircularProgress,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControlLabel,
  Grid,
  Paper,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
  useTheme,
} from '@mui/material';
import {
  Add,
  AttachMoney,
  Block,
  CheckCircle,
  Edit,
  Event,
  Payments,
  Save,
  Undo,
  Warning,
} from '@mui/icons-material';
import Swal from 'sweetalert2';
import { StyledButton as Button } from '../styledComponents/ui/StyledButton';
import { StyledTextField } from '../styledComponents/ui/StyledTextField';
import { StyledDialog } from '../styledComponents/ui/StyledDialog';
import { UseFetchQuery } from '../hooks/useQuery';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { Api } from '../api/api';
import { formatCurrency } from '../functions/formatCurrency';
import { mostrarCarga } from '../functions/mostrarCarga';
import { mostrarExito } from '../functions/mostrarExito';
import { mostrarError } from '../functions/MostrarError';
import { mostrarConfirmacion } from '../functions/mostrarConfirmacion';

const ESTADOS = {
  al_dia: { label: 'Al día', color: 'success', Icon: CheckCircle },
  por_vencer: { label: 'Por vencer', color: 'warning', Icon: Warning },
  vence_hoy: { label: 'Vence hoy', color: 'warning', Icon: Warning },
  ultimo_dia: { label: 'Último día', color: 'error', Icon: Warning },
  bloqueado: { label: 'Bloqueado', color: 'error', Icon: Block },
};

const getToday = () => new Date().toLocaleDateString('en-CA', {
  timeZone: 'America/Argentina/Buenos_Aires'
});

const getNextPeriodo = () => {
  const [year, month] = getToday().split('-').map(Number);
  const next = new Date(year, month, 1);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`;
};

const Abono = () => {
  const theme = useTheme();
  const { isOnline } = useOnlineStatus();
  const { data, isLoading, refetch } = UseFetchQuery('abono', '/abono', isOnline);

  const [configForm, setConfigForm] = useState({
    monto_mensual: '',
    dia_vencimiento: 10,
    dias_aviso: 2,
    bloqueo_activo: false,
  });

  const [pagoModalOpen, setPagoModalOpen] = useState(false);
  const [pagoEditando, setPagoEditando] = useState(null);
  const [pagoForm, setPagoForm] = useState({
    monto: '',
    pagado: false,
    fecha_pago: '',
    metodo_pago: '',
    notas: '',
  });

  const [crearModalOpen, setCrearModalOpen] = useState(false);
  const [crearForm, setCrearForm] = useState({
    periodo: '',
    monto: '',
    notas: '',
  });

  useEffect(() => {
    if (data?.config) {
      setConfigForm({
        monto_mensual: data.config.monto_mensual ?? '',
        dia_vencimiento: data.config.dia_vencimiento ?? 10,
        dias_aviso: data.config.dias_aviso ?? 2,
        bloqueo_activo: Boolean(data.config.bloqueo_activo),
      });
    }
  }, [data?.config]);

  const handleChangeConfig = (e) => {
    const { name, value, checked, type } = e.target;
    setConfigForm((prev) => ({
      ...prev,
      [name]: type === 'checkbox' ? checked : value,
    }));
  };

  const handleSaveConfig = async (e) => {
    e.preventDefault();
    mostrarCarga('Guardando configuración...', theme);
    try {
      await Api.put('/abono/config', {
        monto_mensual: Number(configForm.monto_mensual) || 0,
        dia_vencimiento: Number(configForm.dia_vencimiento) || 10,
        dias_aviso: Number(configForm.dias_aviso) || 0,
        bloqueo_activo: configForm.bloqueo_activo,
      });
      Swal.close();
      mostrarExito('Configuración del abono guardada.', theme);
      refetch();
    } catch (error) {
      Swal.close();
      mostrarError(
        error.response?.data?.error || 'Error al guardar la configuración.',
        theme
      );
    }
  };

  const abrirPagoModal = (pago, marcarPagado) => {
    setPagoEditando(pago);
    setPagoForm({
      monto: pago.monto ?? '',
      pagado: Boolean(marcarPagado),
      fecha_pago: pago.fecha_pago || (marcarPagado ? getToday() : ''),
      metodo_pago: pago.metodo_pago || '',
      notas: pago.notas || '',
    });
    setPagoModalOpen(true);
  };

  const handleChangePago = (e) => {
    const { name, value, checked, type } = e.target;
    setPagoForm((prev) => {
      const next = {
        ...prev,
        [name]: type === 'checkbox' ? checked : value,
      };
      if (name === 'pagado' && checked && !prev.fecha_pago) {
        next.fecha_pago = getToday();
      }
      return next;
    });
  };

  const handleSavePago = async () => {
    if (!pagoEditando) return;
    mostrarCarga('Guardando registro...', theme);
    try {
      await Api.put(`/abono/pagos/${pagoEditando.id}`, {
        monto: Number(pagoForm.monto) || 0,
        pagado: pagoForm.pagado,
        fecha_pago: pagoForm.pagado ? (pagoForm.fecha_pago || getToday()) : null,
        metodo_pago: pagoForm.metodo_pago || null,
        notas: pagoForm.notas || null,
      });
      Swal.close();
      setPagoModalOpen(false);
      mostrarExito('Registro actualizado.', theme);
      refetch();
    } catch (error) {
      Swal.close();
      mostrarError(
        error.response?.data?.error || 'Error al actualizar el registro.',
        theme
      );
    }
  };

  const handleMarcarImpago = (pago) => {
    mostrarConfirmacion({
      title: '¿Marcar como impago?',
      html: `El período <strong>${pago.periodo}</strong> volverá a figurar como pendiente.`,
      confirmButtonText: 'Sí, marcar impago',
    }, theme, async () => {
      mostrarCarga('Actualizando...', theme);
      try {
        await Api.put(`/abono/pagos/${pago.id}`, { pagado: false });
        Swal.close();
        mostrarExito('Registro marcado como impago.', theme);
        refetch();
      } catch (error) {
        Swal.close();
        mostrarError(
          error.response?.data?.error || 'Error al actualizar el registro.',
          theme
        );
      }
    });
  };

  const abrirCrearModal = () => {
    const nextPeriodo = getNextPeriodo();
    const periodoInicio = data?.periodoInicio || '2026-12';
    setCrearForm({
      periodo: nextPeriodo < periodoInicio ? periodoInicio : nextPeriodo,
      monto: data?.config?.monto_mensual ?? '',
      notas: '',
    });
    setCrearModalOpen(true);
  };

  const handleCrearPeriodo = async () => {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(crearForm.periodo)) {
      mostrarError('El período debe tener el formato YYYY-MM.', theme);
      return;
    }

    mostrarCarga('Creando período...', theme);
    try {
      await Api.post('/abono/pagos', {
        periodo: crearForm.periodo,
        monto: Number(crearForm.monto) || 0,
        notas: crearForm.notas || null,
      });
      Swal.close();
      setCrearModalOpen(false);
      mostrarExito('Período creado correctamente.', theme);
      refetch();
    } catch (error) {
      Swal.close();
      mostrarError(
        error.response?.data?.error || 'Error al crear el período.',
        theme
      );
    }
  };

  if (!isOnline) {
    return (
      <Box sx={{ p: 'clamp(1rem, 3vw, 3rem)', maxWidth: '1400px', margin: '0 auto' }}>
        <Alert severity="info">
          La gestión del abono requiere conexión a internet.
        </Alert>
      </Box>
    );
  }

  if (isLoading) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', p: 5 }}>
        <CircularProgress />
      </Box>
    );
  }

  if (!data) {
    return (
      <Box sx={{ p: 'clamp(1rem, 3vw, 3rem)', maxWidth: '1400px', margin: '0 auto' }}>
        <Alert severity="error">
          No se pudo cargar la información del abono.
        </Alert>
      </Box>
    );
  }

  const estado = data.estado;
  const estadoInfo = ESTADOS[estado?.estado] || ESTADOS.al_dia;
  const EstadoIcon = estadoInfo.Icon;
  const pagos = data.pagos || [];

  return (
    <Box sx={{ p: 'clamp(1rem, 3vw, 3rem)', maxWidth: '1400px', margin: '0 auto' }}>
      <Paper sx={{
        p: 'clamp(1.5rem, 3vw, 2.5rem)',
        mb: 4,
        background: theme.palette.background.componentHeaderBackground,
        color: theme.palette.primary.contrastText,
        borderRadius: '24px',
        boxShadow: theme.shadows[10],
        position: 'relative',
        overflow: 'hidden',
      }}>
        <Box sx={{ position: 'relative', zIndex: 1 }}>
          <Typography variant="h4" sx={{ fontSize: 'clamp(1.8rem, 3vw, 2.5rem)', fontWeight: 800, mb: 1, letterSpacing: '-0.5px' }}>
            Control de Abono
          </Typography>
          <Typography variant="subtitle1" sx={{ opacity: 0.9, fontSize: 'clamp(0.9rem, 1.5vw, 1.1rem)' }}>
            Gestión exclusiva del administrador del sistema para {data.config.cliente_nombre}.
          </Typography>
        </Box>
        <Payments sx={{ position: 'absolute', right: -20, top: -20, fontSize: '15rem', opacity: 0.1, transform: 'rotate(-15deg)' }} />
      </Paper>

      <Paper sx={{
        p: 'clamp(1.25rem, 2.5vw, 2rem)',
        mb: 4,
        borderRadius: '24px',
        borderLeft: `8px solid ${theme.palette[estadoInfo.color].main}`,
      }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap', mb: 2 }}>
          <EstadoIcon sx={{ fontSize: 'clamp(2.5rem, 5vw, 3.5rem)', color: theme.palette[estadoInfo.color].main }} />
          <Box sx={{ flexGrow: 1, minWidth: '220px' }}>
            <Typography variant="h6" sx={{ fontWeight: 700 }}>
              Estado actual
            </Typography>
            <Typography color="text.secondary">
              {estado?.mensaje}
            </Typography>
          </Box>
          <Chip label={estadoInfo.label} color={estadoInfo.color} />
          <Chip
            label={data.config.bloqueo_activo ? 'Bloqueo activo' : 'Bloqueo desactivado'}
            color={data.config.bloqueo_activo ? 'error' : 'default'}
            variant="outlined"
          />
          <Chip label={`Control desde ${data.periodoInicio}`} variant="outlined" />
        </Box>

        <Divider sx={{ mb: 2 }} />

        <Grid container spacing={2}>
          <Grid item xs={12} sm={6} md={3}>
            <Typography variant="caption" color="text.secondary">Período</Typography>
            <Typography variant="h6">{estado?.periodo || '-'}</Typography>
          </Grid>
          <Grid item xs={12} sm={6} md={3}>
            <Typography variant="caption" color="text.secondary">Vencimiento</Typography>
            <Typography variant="h6">{estado?.fechaVencimiento || '-'}</Typography>
          </Grid>
          <Grid item xs={12} sm={6} md={3}>
            <Typography variant="caption" color="text.secondary">Monto</Typography>
            <Typography variant="h6">{formatCurrency(estado?.monto)}</Typography>
          </Grid>
          <Grid item xs={12} sm={6} md={3}>
            <Typography variant="caption" color="text.secondary">Días restantes</Typography>
            <Typography variant="h6">{estado?.diasRestantes ?? '-'}</Typography>
          </Grid>
        </Grid>
      </Paper>

      <Paper sx={{ p: 'clamp(1.25rem, 2.5vw, 2rem)', mb: 4, borderRadius: '24px' }}>
        <Typography variant="h6" sx={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 1, mb: 2 }}>
          <AttachMoney /> Configuración
        </Typography>

        <form onSubmit={handleSaveConfig}>
          <Grid container spacing={2}>
            <Grid item xs={12} sm={6} md={3}>
              <StyledTextField
                label="Monto mensual"
                name="monto_mensual"
                type="number"
                value={configForm.monto_mensual}
                onChange={handleChangeConfig}
                inputProps={{ min: 0, step: '0.01' }}
              />
            </Grid>
            <Grid item xs={12} sm={6} md={3}>
              <StyledTextField
                label="Día de vencimiento"
                name="dia_vencimiento"
                type="number"
                value={configForm.dia_vencimiento}
                onChange={handleChangeConfig}
                inputProps={{ min: 1, max: 28 }}
                helperText="Entre 1 y 28"
              />
            </Grid>
            <Grid item xs={12} sm={6} md={3}>
              <StyledTextField
                label="Días de aviso"
                name="dias_aviso"
                type="number"
                value={configForm.dias_aviso}
                onChange={handleChangeConfig}
                inputProps={{ min: 0, max: 10 }}
                helperText="Días previos al vencimiento"
              />
            </Grid>
            <Grid item xs={12} sm={6} md={3} sx={{ display: 'flex', alignItems: 'center' }}>
              <FormControlLabel
                control={(
                  <Switch
                    checked={configForm.bloqueo_activo}
                    onChange={handleChangeConfig}
                    name="bloqueo_activo"
                    color="error"
                  />
                )}
                label="Bloqueo activo"
              />
            </Grid>
          </Grid>

          {!configForm.bloqueo_activo && (
            <Alert severity="warning" sx={{ mt: 2 }}>
              El bloqueo está desactivado: no se mostrarán avisos ni se bloqueará el acceso al iniciar sesión.
            </Alert>
          )}

          <Box sx={{ display: 'flex', justifyContent: 'flex-end', mt: 3 }}>
            <Button type="submit" variant="contained" startIcon={<Save />}>
              Guardar configuración
            </Button>
          </Box>
        </form>
      </Paper>

      <Paper sx={{ p: 'clamp(1.25rem, 2.5vw, 2rem)', borderRadius: '24px' }}>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 2, mb: 2 }}>
          <Typography variant="h6" sx={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 1 }}>
            <Event /> Historial de períodos
          </Typography>
          <Button variant="outlined" startIcon={<Add />} onClick={abrirCrearModal}>
            Agregar período
          </Button>
        </Box>

        <TableContainer>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Período</TableCell>
                <TableCell>Vencimiento</TableCell>
                <TableCell align="right">Monto</TableCell>
                <TableCell>Estado</TableCell>
                <TableCell>Fecha de pago</TableCell>
                <TableCell>Método</TableCell>
                <TableCell>Notas</TableCell>
                <TableCell align="right">Acciones</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {pagos.map((pago) => (
                <TableRow key={pago.id} hover>
                  <TableCell>{pago.periodo}</TableCell>
                  <TableCell>{pago.fecha_vencimiento}</TableCell>
                  <TableCell align="right">{formatCurrency(pago.monto)}</TableCell>
                  <TableCell>
                    <Chip
                      size="small"
                      label={pago.pagado ? 'Pagado' : 'Pendiente'}
                      color={pago.pagado ? 'success' : 'warning'}
                    />
                  </TableCell>
                  <TableCell>{pago.fecha_pago || '-'}</TableCell>
                  <TableCell>{pago.metodo_pago || '-'}</TableCell>
                  <TableCell sx={{ maxWidth: 200, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {pago.notas || '-'}
                  </TableCell>
                  <TableCell align="right">
                    <Box sx={{ display: 'flex', gap: 1, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                      {!pago.pagado && (
                        <Button
                          size="small"
                          variant="contained"
                          color="success"
                          startIcon={<CheckCircle />}
                          onClick={() => abrirPagoModal(pago, true)}
                        >
                          Registrar pago
                        </Button>
                      )}
                      <Button
                        size="small"
                        variant="outlined"
                        startIcon={<Edit />}
                        onClick={() => abrirPagoModal(pago, Boolean(pago.pagado))}
                      >
                        Editar
                      </Button>
                      {pago.pagado && (
                        <Button
                          size="small"
                          variant="outlined"
                          color="error"
                          startIcon={<Undo />}
                          onClick={() => handleMarcarImpago(pago)}
                        >
                          Marcar impago
                        </Button>
                      )}
                    </Box>
                  </TableCell>
                </TableRow>
              ))}
              {pagos.length === 0 && (
                <TableRow>
                  <TableCell colSpan={8} align="center">
                    No hay períodos registrados.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </TableContainer>
      </Paper>

      <StyledDialog open={pagoModalOpen} onClose={() => setPagoModalOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>{pagoForm.pagado ? 'Registrar / editar pago' : 'Editar período'}</DialogTitle>
        <DialogContent>
          <Grid container spacing={2} sx={{ mt: 0.5 }}>
            <Grid item xs={12}>
              <StyledTextField label="Período" value={pagoEditando?.periodo || ''} disabled />
            </Grid>
            <Grid item xs={12} sm={6}>
              <StyledTextField
                label="Monto"
                name="monto"
                type="number"
                value={pagoForm.monto}
                onChange={handleChangePago}
                inputProps={{ min: 0, step: '0.01' }}
              />
            </Grid>
            <Grid item xs={12} sm={6} sx={{ display: 'flex', alignItems: 'center' }}>
              <FormControlLabel
                control={(
                  <Switch
                    checked={pagoForm.pagado}
                    onChange={handleChangePago}
                    name="pagado"
                    color="success"
                  />
                )}
                label="Pagado"
              />
            </Grid>
            {pagoForm.pagado && (
              <Grid item xs={12} sm={6}>
                <StyledTextField
                  label="Fecha de pago"
                  name="fecha_pago"
                  type="date"
                  value={pagoForm.fecha_pago}
                  onChange={handleChangePago}
                  slotProps={{ inputLabel: { shrink: true } }}
                />
              </Grid>
            )}
            <Grid item xs={12} sm={6}>
              <StyledTextField
                label="Método de pago"
                name="metodo_pago"
                value={pagoForm.metodo_pago}
                onChange={handleChangePago}
                placeholder="Efectivo, transferencia..."
              />
            </Grid>
            <Grid item xs={12}>
              <StyledTextField
                label="Notas"
                name="notas"
                value={pagoForm.notas}
                onChange={handleChangePago}
                multiline
                rows={3}
              />
            </Grid>
          </Grid>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPagoModalOpen(false)}>Cancelar</Button>
          <Button variant="contained" onClick={handleSavePago} startIcon={<Save />}>
            Guardar
          </Button>
        </DialogActions>
      </StyledDialog>

      <StyledDialog open={crearModalOpen} onClose={() => setCrearModalOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Agregar período</DialogTitle>
        <DialogContent>
          <Grid container spacing={2} sx={{ mt: 0.5 }}>
            <Grid item xs={12} sm={6}>
              <StyledTextField
                label="Período"
                name="periodo"
                value={crearForm.periodo}
                onChange={(e) => setCrearForm((prev) => ({ ...prev, periodo: e.target.value }))}
                placeholder="YYYY-MM"
                helperText={`Control desde ${data.periodoInicio}. Ejemplo: 2026-12`}
              />
            </Grid>
            <Grid item xs={12} sm={6}>
              <StyledTextField
                label="Monto"
                name="monto"
                type="number"
                value={crearForm.monto}
                onChange={(e) => setCrearForm((prev) => ({ ...prev, monto: e.target.value }))}
                inputProps={{ min: 0, step: '0.01' }}
              />
            </Grid>
            <Grid item xs={12}>
              <StyledTextField
                label="Notas"
                name="notas"
                value={crearForm.notas}
                onChange={(e) => setCrearForm((prev) => ({ ...prev, notas: e.target.value }))}
                multiline
                rows={2}
              />
            </Grid>
          </Grid>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCrearModalOpen(false)}>Cancelar</Button>
          <Button variant="contained" onClick={handleCrearPeriodo} startIcon={<Add />}>
            Crear período
          </Button>
        </DialogActions>
      </StyledDialog>
    </Box>
  );
};

export default Abono;

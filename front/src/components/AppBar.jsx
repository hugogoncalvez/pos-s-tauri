import { useContext, useState, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import AppBar from '@mui/material/AppBar';
import Box from '@mui/material/Box';
import Toolbar from '@mui/material/Toolbar';
import IconButton from '@mui/material/IconButton';
import HomeIcon from '@mui/icons-material/Home';
import AccountBalanceWalletIcon from '@mui/icons-material/AccountBalanceWallet';
import HistoryIcon from '@mui/icons-material/History';
import Brightness4Icon from '@mui/icons-material/Brightness4';
import Brightness7Icon from '@mui/icons-material/Brightness7';
import { Typography, useMediaQuery, Tooltip, Button, Popper, Paper, MenuList, MenuItem, ClickAwayListener, Grow } from '@mui/material';
import SyncIcon from '@mui/icons-material/Sync';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import CurrencyExchangeIcon from '@mui/icons-material/CurrencyExchange';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import { useTheme } from '@mui/material/styles';
import { CssBaseline } from '@mui/material';

import { AuthContext } from '../context/AuthContext';
import { ColorModeContext } from '../context/ThemeContextProvider';
import { usePermissions } from '../hooks/usePermissions';
import { useCashRegister } from '../hooks/useCashRegister';
import { useIsTauri } from '../hooks/useIsTauri';
import { UseFetchQuery } from '../hooks/useQuery';
import CashMovementModal from '../styledComponents/CashMovementModal';
import { mostrarConfirmacion } from '../functions/mostrarConfirmacion';

export default function DenseAppBar({ connectionStatus = 'online', pendingSyncCount, onSyncClick }) {
  const isOnline = connectionStatus !== 'offline';
  const navigate = useNavigate();
  const location = useLocation();
  const theme = useTheme();
  const isDesktopUp = useMediaQuery(theme.breakpoints.up('desktop'));
  const { logout, logoutAndExit, usuario } = useContext(AuthContext);
  const { SetColorMode, mode } = useContext(ColorModeContext);
  const { tienePermiso } = usePermissions();
  const { isTauri } = useIsTauri();
  const { activeSession, createCashMovement, isSavingMovement, userName } = useCashRegister();
  const { data: businessConfig } = UseFetchQuery('businessConfig', '/business-config', true);

  const [openPopper, setOpenPopper] = useState(false);
  const anchorRef = useRef(null);
  const [isCashMovementModalOpen, setIsCashMovementModalOpen] = useState(false);

  const handleToggle = () => {
    setOpenPopper((prevOpen) => !prevOpen);
  };

  const handleClose = (event) => {
    if (anchorRef.current && anchorRef.current.contains(event.target)) {
      return;
    }
    setOpenPopper(false);
  };

  const handleLogout = async (event) => {
    handleClose(event);
    if (activeSession && tienePermiso('accion_cerrar_caja_propia')) {
      const result = await mostrarConfirmacion(
        {
          title: '¡Sesión de Caja Activa!',
          text: 'Hay una sesión de caja abierta. ¿Estás seguro de que quieres cerrar la sesión?',
          icon: 'warning',
          confirmButtonText: 'Sí, cerrar sesión',
          cancelButtonText: 'No, cancelar',
        },
        theme
      );
      if (result.isConfirmed) {
        logout();
      }
    } else {
      logout();
    }
  };

  const handleLogoutAndExit = async (event) => {
    handleClose(event);
    //console.log(`[AppBar] handleLogoutAndExit: Valor de activeSession: ${JSON.stringify(activeSession)}`);
    if (activeSession && tienePermiso('accion_cerrar_caja_propia')) {
      const result = await mostrarConfirmacion(
        {
          title: '¡Sesión de Caja Activa!',
          text: 'Hay una sesión de caja abierta. ¿Estás seguro de que quieres cerrar la aplicación? Se cerrará tu sesión actual.',
          icon: 'warning',
          confirmButtonText: 'Sí, cerrar y salir',
          cancelButtonText: 'No, cancelar',
        },
        theme
      );
      if (result.isConfirmed) {
        logoutAndExit();
      }
    } else {
      logoutAndExit();
    }
  };

  const handleOpenCashMovementModal = () => setIsCashMovementModalOpen(true);
  const handleCloseCashMovementModal = () => setIsCashMovementModalOpen(false);

  const goHome = () => {
    navigate('/');
  };

  const goToCashManagement = () => {
    if (tienePermiso('ver_vista_caja_admin')) {
      navigate('/admin-cajas');
    } else {
      navigate('/mi-caja');
    }
  };

  return (
    <>
      <CssBaseline />

      <AppBar position="fixed" enableColorOnDark sx={{
        paddingY: 0,
        minHeight: isDesktopUp ? 80 : 56,
        zIndex: (theme) => theme.zIndex.drawer + 1
      }}>
        <Toolbar variant="dense" sx={{
          justifyContent: 'space-between',
          paddingY: 0,
          marginY: 0,
          minHeight: isDesktopUp ? 80 : 56,
        }}>

          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
            {location.pathname !== '/' && (
              <IconButton size='small' onClick={() => navigate(-1)} edge="start" color="inherit" aria-label="regresar">
                <ArrowBackIcon />
              </IconButton>
            )}
            <Box 
              onClick={goHome} 
              sx={{ 
                display: 'flex', 
                alignItems: 'center', 
                gap: 1.2, 
                cursor: 'pointer',
                transition: 'transform 0.2s',
                '&:hover': { transform: 'scale(1.02)' }
              }}
            >
              {businessConfig?.logo && (
                <Box
                  component="img"
                  src={businessConfig.logo}
                  alt="Logo"
                  sx={{
                    height: 'calc(clamp(35px, 5vh, 50px) + 6px)',
                    width: 'auto',
                    padding: '3px',
                    backgroundColor: '#fff',
                    boxSizing: 'border-box',
                    borderRadius: '10px',
                    objectFit: 'contain',
                    display: 'block',
                    flexShrink: 0,
                    filter: theme.palette.mode === 'dark' ? 'drop-shadow(0px 0px 4px rgba(255,255,255,0.1))' : 'none'
                  }}
                />
              )}
              <Typography
                variant="h6"
                noWrap
                sx={{
                  fontWeight: 800,
                  fontSize: 'clamp(1rem, 2vw, 1.35rem)',
                  letterSpacing: '-0.5px',
                  color: 'inherit',
                  display: { xs: businessConfig?.logo ? 'none' : 'block', sm: 'block' }
                }}
              >
                {businessConfig?.name || 'Sistema POS'}
              </Typography>
            </Box>
          </Box>

          <Box component={'div'} sx={{ display: 'flex', alignItems: 'center' }}>
            {usuario && (
              <Box sx={{ display: 'flex', alignItems: 'center', mr: 2 }}>
                <Tooltip title={
                  connectionStatus === 'online' ? 'Online' :
                  connectionStatus === 'degraded' ? 'Conexión inestable' : 'Offline'
                }>
                  <Box
                    sx={{
                      width: 12,
                      height: 12,
                      borderRadius: '50%',
                      backgroundColor:
                        connectionStatus === 'online' ? theme.palette.success.main :
                        connectionStatus === 'degraded' ? theme.palette.warning.main :
                        theme.palette.error.main,
                      border: `1px solid ${theme.palette.background.paper}`,
                      mr: 1,
                      // Animación de pulso cuando está degradado
                      animation: connectionStatus === 'degraded' ? 'pulse 1.5s ease-in-out infinite' : 'none',
                      '@keyframes pulse': {
                        '0%': { opacity: 1, transform: 'scale(1)' },
                        '50%': { opacity: 0.5, transform: 'scale(1.3)' },
                        '100%': { opacity: 1, transform: 'scale(1)' },
                      },
                    }}
                  />
                </Tooltip>
                <Typography variant="subtitle1" sx={{ display: 'inline-block' }}>
                  {usuario.nombre}
                </Typography>
              </Box>
            )}

            {pendingSyncCount > 0 && (
              <Button
                color="warning"
                variant="contained"
                size="small"
                startIcon={<SyncIcon />}
                onClick={onSyncClick}
                disabled={!isOnline}
                sx={{
                  mr: 2,
                  color: 'white',
                  '&:hover': { color: 'warning.main' },
                  '&.Mui-disabled': {
                    backgroundColor: theme.palette.grey[500],
                    color: theme.palette.action.disabled,
                  },
                }}
              >
                {isOnline ? `Sincronizar (${pendingSyncCount})` : `${pendingSyncCount} Pendientes`}
              </Button>)}

            <Tooltip title="Inicio">
              <IconButton
                size='small'
                onClick={goHome}
                edge="start"
                color="inherit"
                aria-label="inicio"
              >
                <HomeIcon />
              </IconButton>
            </Tooltip>

            {(tienePermiso('ver_vista_caja_admin') || tienePermiso('ver_mi_caja')) && (
              <Tooltip title={tienePermiso('ver_vista_caja_admin') ? "Administración de Cajas" : "Mi Caja"}>
                <IconButton
                  size='small'
                  onClick={goToCashManagement}
                  edge="start"
                  color="inherit"
                  aria-label="gestión de caja"
                >
                  <AccountBalanceWalletIcon />
                </IconButton>
              </Tooltip>
            )}
            {tienePermiso('ver_historial_ventas') && (
              <Tooltip title="Historial de Ventas">
                <IconButton
                  size='small'
                  onClick={() => navigate('/historial-ventas')}
                  edge="start"
                  color="inherit"
                  aria-label="historial de ventas"
                >
                  <HistoryIcon />
                </IconButton>
              </Tooltip>
            )}
            {tienePermiso('accion_registrar_movimiento_caja') && activeSession && (
              <Tooltip title="Registrar Movimiento de Caja">
                <IconButton
                  size='small'
                  onClick={handleOpenCashMovementModal}
                  edge="start"
                  color="inherit"
                  aria-label="registrar movimiento de caja"
                >
                  <CurrencyExchangeIcon />
                </IconButton>
              </Tooltip>
            )}

            <Tooltip title={mode === 'dark' ? 'Modo Claro' : 'Modo Oscuro'}>
              <IconButton sx={{ ml: 1 }} onClick={SetColorMode.toggleColorMode} color="inherit">
                {mode === 'dark' ? <Brightness7Icon /> : <Brightness4Icon />}
              </IconButton>
            </Tooltip>

            {isTauri && (
              <div>
                <Tooltip title="Opciones">
                  <IconButton
                    ref={anchorRef}
                    size="large"
                    aria-controls={openPopper ? 'menu-appbar' : undefined}
                    aria-haspopup="true"
                    onClick={handleToggle}
                    color="inherit"
                  >
                    <MoreVertIcon />
                  </IconButton>
                </Tooltip>
                <Popper
                  sx={{ zIndex: 1500 }}
                  open={openPopper}
                  anchorEl={anchorRef.current}
                  role={undefined}
                  placement="bottom-end"
                  transition
                  disablePortal
                >
                  {({ TransitionProps, placement }) => (
                    <Grow
                      {...TransitionProps}
                      style={{
                        transformOrigin: placement === 'bottom-end' ? 'center top' : 'center bottom',
                      }}
                    >
                      <Paper>
                        <ClickAwayListener onClickAway={handleClose}>
                          <MenuList
                            autoFocusItem={openPopper}
                            id="menu-appbar"
                          >
                            <MenuItem onClick={handleLogout}>Cerrar Sesión</MenuItem>
                            <MenuItem onClick={handleLogoutAndExit}>Cerrar Sesión y Salir</MenuItem>
                          </MenuList>
                        </ClickAwayListener>
                      </Paper>
                    </Grow>
                  )}
                </Popper>
              </div>
            )}
          </Box>
        </Toolbar>
      </AppBar>
      <CashMovementModal
        open={isCashMovementModalOpen}
        onClose={handleCloseCashMovementModal}
        onSave={createCashMovement}
        activeSessionId={activeSession?.id}
        userName={userName}
        isSaving={isSavingMovement}
        theme={theme}
      />
    </>
  );
}

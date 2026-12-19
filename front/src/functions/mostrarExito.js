import Swal from "sweetalert2";

export const mostrarExito = (mensaje, theme) => {
    return Swal.fire({
        // Toast no bloqueante: una alerta modal con backdrop impedia abrir
        // otro modal durante el tiempo que quedaba visible.
        toast: true,
        position: 'top-end',
        icon: 'success',
        title: mensaje,
        background: theme.palette.background.paper,
        color: theme.palette.text.primary,
        timer: 2000,
        timerProgressBar: true,
        showConfirmButton: false,
        didOpen: () => {
            // Solución para que el Swal se muestre por encima de los modales de MUI
            const swalContainer = document.querySelector('.swal2-container');
            if (swalContainer) {
                swalContainer.style.zIndex = '1400'; // z-index de Dialog es 1300
            }
        }
    });
};
import { Op } from 'sequelize';
import AbonoConfigModel from '../Models/AbonoConfigModel.js';
import AbonoPagoModel from '../Models/AbonoPagoModel.js';

const TIMEZONE = 'America/Argentina/Buenos_Aires';
const PERIODO_INICIO = process.env.ABONO_PERIODO_INICIO || '2026-12';

const getSuperAdminId = () => {
    const id = parseInt(process.env.SUPERADMIN_USER_ID || '1', 10);
    return Number.isNaN(id) ? 1 : id;
};

const getToday = () => new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
}).format(new Date());

const getPeriodoActual = () => getToday().slice(0, 7);

const getPeriodoControl = (periodoActual = getPeriodoActual()) => (
    periodoActual < PERIODO_INICIO ? PERIODO_INICIO : periodoActual
);

const getDueDate = (periodo, dia) => `${periodo}-${String(dia).padStart(2, '0')}`;

const diffDays = (fechaA, fechaB) => {
    const a = Date.parse(`${fechaA}T00:00:00Z`);
    const b = Date.parse(`${fechaB}T00:00:00Z`);
    if (Number.isNaN(a) || Number.isNaN(b)) return 0;
    return Math.round((a - b) / 86400000);
};

const formatMonto = (monto) => {
    const value = Number(monto) || 0;
    return new Intl.NumberFormat('es-AR', {
        style: 'currency',
        currency: 'ARS'
    }).format(value);
};

const getConfig = async () => {
    const [config] = await AbonoConfigModel.findOrCreate({
        where: { id: 1 },
        defaults: {
            id: 1,
            cliente_nombre: 'Poli24',
            dia_vencimiento: 10,
            monto_mensual: 0,
            bloqueo_activo: false,
            dias_aviso: 2
        }
    });
    return config;
};

const ensurePeriodo = async (config, periodo) => {
    const [pago] = await AbonoPagoModel.findOrCreate({
        where: { periodo },
        defaults: {
            periodo,
            fecha_vencimiento: getDueDate(periodo, config.dia_vencimiento),
            monto: config.monto_mensual,
            pagado: false
        }
    });
    return pago;
};

const getEstado = async (config) => {
    const today = getToday();
    const periodoControl = getPeriodoControl();
    const actual = await ensurePeriodo(config, periodoControl);

    const pendiente = await AbonoPagoModel.findOne({
        where: {
            pagado: false,
            periodo: {
                [Op.gte]: PERIODO_INICIO,
                [Op.lte]: periodoControl
            }
        },
        order: [['periodo', 'ASC']]
    });

    if (!pendiente) {
        return {
            estado: 'al_dia',
            periodo: actual.periodo,
            fechaVencimiento: actual.fecha_vencimiento,
            diasRestantes: diffDays(actual.fecha_vencimiento, today),
            monto: Number(actual.monto),
            aviso: false,
            mensaje: 'El abono del sistema está al día.'
        };
    }

    const fechaVencimiento = pendiente.fecha_vencimiento;
    const dias = diffDays(fechaVencimiento, today);
    const monto = Number(pendiente.monto);

    let estado;
    let aviso = false;
    let mensaje;

    if (dias > Number(config.dias_aviso)) {
        estado = 'al_dia';
        mensaje = 'El abono del sistema está al día.';
    } else if (dias > 0) {
        estado = 'por_vencer';
        aviso = true;
        mensaje = `El abono del sistema vence el ${fechaVencimiento} (faltan ${dias} días). Monto: ${formatMonto(monto)}.`;
    } else if (dias === 0) {
        estado = 'vence_hoy';
        aviso = true;
        mensaje = `El abono del sistema vence hoy (${fechaVencimiento}). Monto: ${formatMonto(monto)}.`;
    } else if (dias === -1) {
        estado = 'ultimo_dia';
        aviso = true;
        mensaje = `El abono del sistema venció el ${fechaVencimiento}. Hoy es el último día para regularizar; mañana se bloquea el acceso. Monto: ${formatMonto(monto)}.`;
    } else {
        estado = 'bloqueado';
        mensaje = `El abono del sistema está vencido desde el ${fechaVencimiento}. El acceso está bloqueado. Contacte a Hugo Goncalvez al 3764-941490.`;
    }

    return {
        estado,
        periodo: pendiente.periodo,
        fechaVencimiento,
        diasRestantes: dias,
        monto,
        aviso,
        mensaje
    };
};

const getAbono = async () => {
    const config = await getConfig();
    const estado = await getEstado(config);
    const pagos = await AbonoPagoModel.findAll({
        order: [['periodo', 'DESC']]
    });

    return {
        config: config.toJSON(),
        periodoInicio: PERIODO_INICIO,
        estado,
        pagos: pagos.map((pago) => pago.toJSON())
    };
};

const updateConfig = async (data) => {
    const config = await getConfig();
    const previousMonto = Number(config.monto_mensual);
    const previousDia = Number(config.dia_vencimiento);
    const updates = {};

    if (data.cliente_nombre !== undefined) {
        updates.cliente_nombre = String(data.cliente_nombre).trim() || 'Poli24';
    }
    if (data.dia_vencimiento !== undefined) {
        const dia = parseInt(data.dia_vencimiento, 10);
        if (dia >= 1 && dia <= 28) updates.dia_vencimiento = dia;
    }
    if (data.monto_mensual !== undefined) {
        const monto = Number(data.monto_mensual);
        if (!Number.isNaN(monto) && monto >= 0) updates.monto_mensual = monto;
    }
    if (data.bloqueo_activo !== undefined) {
        updates.bloqueo_activo = data.bloqueo_activo === true
            || data.bloqueo_activo === 1
            || data.bloqueo_activo === '1'
            || data.bloqueo_activo === 'true';
    }
    if (data.dias_aviso !== undefined) {
        const dias = parseInt(data.dias_aviso, 10);
        if (dias >= 0 && dias <= 10) updates.dias_aviso = dias;
    }

    await config.update(updates);

    const periodoControl = getPeriodoControl();
    const actual = await AbonoPagoModel.findOne({ where: { periodo: periodoControl } });

    if (actual && !actual.pagado) {
        const cambios = {};

        if (updates.monto_mensual !== undefined && Number(actual.monto) === previousMonto) {
            cambios.monto = updates.monto_mensual;
        }

        if (updates.dia_vencimiento !== undefined
            && actual.fecha_vencimiento === getDueDate(periodoControl, previousDia)) {
            cambios.fecha_vencimiento = getDueDate(periodoControl, updates.dia_vencimiento);
        }

        if (Object.keys(cambios).length > 0) {
            await actual.update(cambios);
        }
    }

    return config;
};

const createPago = async (data) => {
    const periodo = String(data.periodo || '').trim();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodo)) {
        throw new Error('El período debe tener el formato YYYY-MM.');
    }

    if (periodo < PERIODO_INICIO) {
        throw new Error(`El control del abono comienza en el período ${PERIODO_INICIO}.`);
    }

    const existing = await AbonoPagoModel.findOne({ where: { periodo } });
    if (existing) {
        throw new Error(`Ya existe un registro para el período ${periodo}.`);
    }

    const config = await getConfig();
    const monto = data.monto !== undefined ? Number(data.monto) : Number(config.monto_mensual);

    return AbonoPagoModel.create({
        periodo,
        fecha_vencimiento: getDueDate(periodo, config.dia_vencimiento),
        monto: Number.isNaN(monto) ? 0 : monto,
        pagado: false,
        notas: data.notas || null
    });
};

const updatePago = async (id, data, usuarioId) => {
    const pago = await AbonoPagoModel.findByPk(id);
    if (!pago) {
        throw new Error('Registro de abono no encontrado.');
    }

    const updates = {};

    if (data.monto !== undefined) {
        const monto = Number(data.monto);
        if (!Number.isNaN(monto) && monto >= 0) updates.monto = monto;
    }
    if (data.notas !== undefined) {
        updates.notas = data.notas || null;
    }
    if (data.metodo_pago !== undefined) {
        updates.metodo_pago = data.metodo_pago || null;
    }
    if (data.pagado !== undefined) {
        updates.pagado = Boolean(data.pagado);
        if (updates.pagado) {
            updates.fecha_pago = data.fecha_pago || getToday();
            updates.registrado_por = usuarioId || null;
        } else {
            updates.fecha_pago = null;
            updates.metodo_pago = null;
            updates.registrado_por = null;
        }
    } else if (data.fecha_pago !== undefined) {
        updates.fecha_pago = data.fecha_pago || null;
    }

    await pago.update(updates);
    return pago;
};

const checkLogin = async (usuarioId) => {
    if (Number(usuarioId) === getSuperAdminId()) {
        return { permitido: true, abono: null };
    }

    try {
        const config = await getConfig();
        if (!config.bloqueo_activo) {
            return { permitido: true, abono: null };
        }

        const estado = await getEstado(config);
        if (estado.estado === 'bloqueado') {
            return { permitido: false, abono: estado };
        }

        return { permitido: true, abono: estado.aviso ? estado : null };
    } catch (error) {
        console.error('[Abono] Error al verificar el abono en el login. Se permite el acceso:', error.message);
        return { permitido: true, abono: null };
    }
};

export default {
    getConfig,
    getEstado,
    getAbono,
    updateConfig,
    createPago,
    updatePago,
    checkLogin,
    getToday,
    getPeriodoActual,
    getPeriodoControl,
    PERIODO_INICIO,
    diffDays
};

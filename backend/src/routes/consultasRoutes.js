const express = require('express');
const { consultar } = require('../controllers/consultasController');
const { entero, texto, opciones, fecha, filtros, paginar } = require('../services/consultas/parametros');
const { motores } = require('../services/consultas/motores');
const { catalogos } = require('../services/consultas/catalogos');
const { operaciones } = require('../services/consultas/operaciones');
const { auditoria } = require('../services/consultas/auditoria');

const porFecha = { desde: fecha, hasta: fecha };
const filtroInventario = { id_sucursal: entero, q: texto, disponibilidad: opciones('agotado', 'bajo', 'disponible') };
const filtroVentas = { folio: entero, id_sucursal: entero, id_cliente: entero, cliente: texto, ...porFecha };
const filtroAuditoria = { tipo: texto, folio: entero, id_sucursal: entero, ...porFecha };

function consultasRoutes(dependencias) {
    const motor = motores(dependencias);
    const catalogo = catalogos(motor.mysql);
    const operacion = operaciones(motor.postgres, catalogo);
    const router = express.Router();

    function listar(ruta, reglas, ejecutar) {
        router.get(ruta, consultar(query => paginar(ruta, query, reglas), ejecutar));
    }

    listar('/categorias', {}, catalogo.categorias);
    listar('/clientes', { q: texto, vista: opciones('selector') }, catalogo.clientes);
    listar('/productos', { q: texto, id_categoria: entero }, catalogo.productos);
    router.get('/sucursales', consultar(query => filtros(query, {}), operacion.sucursales));
    listar('/inventario', filtroInventario, operacion.inventario);
    router.get('/inventario/resumen', consultar(query => filtros(query, filtroInventario), operacion.resumenInventario));
    listar('/ventas', filtroVentas, operacion.ventas);
    router.get('/ventas/:id_sucursal/:id_venta', consultar((query, params) => {
        filtros(query, {});
        return filtros(params, { id_sucursal: entero, id_venta: entero });
    }, operacion.detalleVenta));
    router.get('/resumen', consultar(query => filtros(query, {}), operacion.resumen));
    listar('/auditoria', filtroAuditoria, auditoria(motor.mongo));
    return router;
}

module.exports = { consultasRoutes };

// Sistema de Ventas e Inventarios
// Inicialización de MongoDB
//CREACION DE COLECCIONES E INDICES

const database = db.getSiblingDB('ventas_eventos');

const colecciones = [
    'eventos_ventas',
    'auditoria',
    'cambios_inventario',
    'simulaciones',
    'errores_sistema'
];

colecciones.forEach((nombre) => {
    if (!database.getCollectionNames().includes(nombre)) {
        database.createCollection(nombre);
        print(`Colección creada: ${nombre}`);
    } else {
        print(`Colección existente: ${nombre}`);
    }
});

for (const nombre of ['eventos_ventas', 'auditoria', 'cambios_inventario']) {
    const coleccion = database.getCollection(nombre);
    coleccion.createIndex({ id_evento: 1 }, { unique: true, name: 'ux_id_evento' });
    coleccion.createIndex({ id_venta: 1, id_sucursal: 1 }, { name: 'ix_venta_sucursal' });
}

print('Inicialización de MongoDB finalizada');

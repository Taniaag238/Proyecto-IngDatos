const test = require('node:test');
const assert = require('node:assert/strict');

process.env.API_LAN_ENABLED = '1';
process.env.API_LAN_ALLOWED_IPS =
    '192.168.3.101,192.168.3.102,192.168.3.103';
process.env.API_METRICS_ADDRESS = '192.168.3.101';
process.env.NEXO_SERVIR_FRONTEND = '1';
process.env.PORT = '3000';

const {
    clienteAutorizado,
    accesoNavegador
} = require('../src/middlewares/accesoNavegador');

function solicitud(ip, destino = '192.168.3.101') {
    return {
        socket: {
            remoteAddress: ip,
            localAddress: destino
        }
    };
}

test('PC1 tiene acceso local', () => {
    assert.equal(
        clienteAutorizado(solicitud('127.0.0.1')), true
    );
});

test('PC1 tiene acceso mediante LAN', () => {
    assert.equal(
        clienteAutorizado(solicitud('192.168.3.101')), true
    );
});

test('PC2 tiene acceso mediante LAN', () => {
    assert.equal(
        clienteAutorizado(solicitud('192.168.3.102')), true
    );
});

test('PC3 tiene acceso mediante LAN', () => {
    assert.equal(
        clienteAutorizado(solicitud('192.168.3.103')), true
    );
});

test('Una computadora desconocida queda bloqueada', () => {
    assert.equal(
        clienteAutorizado(solicitud('192.168.3.104')), false
    );
});

test('Bloquea conexiones por otra interfaz', () => {
    assert.equal(
        clienteAutorizado(
            solicitud('192.168.3.102', '192.168.1.10')
        ), false
    );
});

test('Reconoce direcciones IPv4 mapeadas en IPv6', () => {
    assert.equal(
        clienteAutorizado(
            solicitud('::ffff:192.168.3.102')
        ), true
    );
});

test('Bloquea escrituras LAN con origen externo', () => {
    const req = {
        ...solicitud('192.168.3.102'),
        method: 'POST',
        path: '/api/ventas',
        get: header => ({
            Host: '192.168.3.101:3000',
            Origin: 'https://externo.example'
        })[header]
    };

    const res = {
        status(code) {
            assert.equal(code, 403);
            return this;
        },
        json(body) {
            assert.equal(
                body.codigo, 'ORIGEN_NO_AUTORIZADO'
            );
        }
    };

    accesoNavegador(req, res, () => {
        assert.fail('La escritura externa fue permitida');
    });
});

test('Desactivar LAN conserva solamente el acceso local', () => {
    process.env.API_LAN_ENABLED = '0';

    try {
        assert.equal(
            clienteAutorizado(solicitud('192.168.3.102')),
            false
        );

        assert.equal(
            clienteAutorizado(solicitud('127.0.0.1')),
            true
        );
    } finally {
        process.env.API_LAN_ENABLED = '1';
    }
});
//CONFIGURACION DE REPLICA, SHARDDING, DISTRIBUCION Y PERMISOS

const env = process.env;
const settings = {
    replicaLab: env.MONGO_RS_HOSTS,
    configLab: env.MONGO_CONFIG_HOSTS,
    shardA: env.MONGO_SHARD_A_HOSTS,
    shardB: env.MONGO_SHARD_B_HOSTS
};
const name = 'ventas_eventos';
const events = ['eventos_ventas', 'auditoria', 'cambios_inventario'];
const collections = [...events, 'simulaciones', 'errores_sistema'];
const publisherRole = 'ventasPublisher';
const wc = { w: 'majority', wtimeout: 10000 };
const passwords = {
    labAdmin: env.MONGO_ADMIN_PASSWORD, ventasApp: env.MONGO_APP_PASSWORD,
    ventasLoader: env.MONGO_LOADER_PASSWORD, ventasDiag: env.MONGO_DIAG_PASSWORD
};

function connect(hosts, user, options = '') {
    const auth = user ? `${user}:${encodeURIComponent(passwords[user])}@` : '';
    return new Mongo(`mongodb://${auth}${hosts}/?authSource=admin&serverSelectionTimeoutMS=4000&connectTimeoutMS=3000&w=majority&wTimeoutMS=10000${options}`);
}

function assertOk(result) {
    if (!result.ok) {
        throw Object.assign(new Error(result.errmsg || 'MongoDB command failed'), {
            code: result.code, codeName: result.codeName
        });
    }
    return result;
}

function local(user, options = '') {
    return connect(`127.0.0.1:${env.LAB_PORT}`, user, `&directConnection=true${options}`);
}

function wait(label, check) {
    const deadline = Date.now() + 90000;
    while (Date.now() < deadline) {
        try { const result = check(); if (result) return result; }
        catch (error) { if (![6, 7, 89, 91, 94, 10107, 13435].includes(error.code) && !/timed out|ECONNREFUSED|server selection/i.test(error.message)) throw error; }
        sleep(1000);
    }
    throw new Error(`Timeout: ${label}`);
}

function getAdmin(connection) { return connection.getDB('admin'); }

function ensureAdmin() {
    try { assertOk(getAdmin(local('labAdmin')).runCommand({ connectionStatus: 1 })); return; }
    catch (error) { if (error.code !== 18) throw error; }
    const admin = getAdmin(local());
    wait('writable bootstrap node', () => {
        const hello = admin.runCommand({ hello: 1 });
        return hello.isWritablePrimary || hello.msg === 'isdbgrid';
    });
    admin.createUser({ user: 'labAdmin', pwd: passwords.labAdmin, roles: ['root'], mechanisms: ['SCRAM-SHA-256'] }, wc);
}

function ensureMonitor(admin) {
    if (env.LAB_CREATE_MONITOR === '1' && !admin.getUser('ventasMonitor')) {
        admin.createUser({
            user: 'ventasMonitor', pwd: env.MONGO_MONITOR_PASSWORD,
            roles: [{ role: 'clusterMonitor', db: 'admin' }],
            mechanisms: ['SCRAM-SHA-256']
        }, wc);
    }
}

function replicaConnection(set) {
    return connect(settings[set], 'labAdmin', `&replicaSet=${set}`);
}

function healthy(state) {
    return state.members.length === 3 &&
        state.members.filter(m => m.health === 1 && m.state === 1).length === 1 &&
        state.members.filter(m => m.health === 1 && m.state === 2).length === 2;
}

function initializeSet(set) {
    const hosts = settings[set].split(',');
    if (hosts.length !== 3 || new Set(hosts).size !== 3) throw new Error(`Expected three distinct members for ${set}`);
    const localAdmin = wait('local server', () => {
        const admin = getAdmin(local());
        assertOk(admin.runCommand({ hello: 1 }));
        return admin;
    });
    const hello = assertOk(localAdmin.runCommand({ hello: 1 }));
    if (!hello.setName) {
        const config = { _id: set, members: hosts.map((host, _id) => ({ _id, host, priority: _id === 0 ? 2 : 1 })) };
        if (set === 'configLab') config.configsvr = true;
        assertOk(localAdmin.runCommand({ replSetInitiate: config }));
        wait('initial primary', () => localAdmin.runCommand({ hello: 1 }).isWritablePrimary);
    }
    try {
        assertOk(getAdmin(replicaConnection(set)).runCommand({ connectionStatus: 1 }));
    } catch (error) {
        if (error.code !== 18) throw error;
        ensureAdmin();
    }
    const primary = wait(`writable ${set}`, () => {
        const admin = getAdmin(replicaConnection(set));
        return assertOk(admin.runCommand({ hello: 1 })).isWritablePrimary && admin;
    });
    const actual = assertOk(primary.runCommand({ replSetGetConfig: 1 })).config;
    if (actual._id !== set || actual.members.map(x => x.host).sort().join(',') !== hosts.sort().join(',')) {
        throw new Error(`Existing configuration differs for ${set}`);
    }
    wait(`healthy ${set}`, () => {
        return healthy(assertOk(primary.runCommand({ replSetGetStatus: 1 })));
    });
    ensureMonitor(primary);
    print(`${set}: 1 PRIMARY, 2 SECONDARY`);
}

function validateIds(target, collection) {
    const col = target.getCollection(collection);
    const invalid = col.aggregate([
        { $match: { $expr: { $or: [
            { $ne: [{ $type: '$id_evento' }, 'string'] }, { $eq: ['$id_evento', ''] }
        ] } } }, { $limit: 1 }
    ]).hasNext();
    const duplicate = col.aggregate([
        { $group: { _id: '$id_evento', n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }, { $limit: 1 }
    ]).hasNext();
    if (invalid || duplicate) throw new Error(`Invalid or duplicate id_evento in ${collection}`);
}

function publisherPrivileges(legacy = false) {
    return collections.map(collection => ({
        resource: { db: name, collection },
        actions: events.includes(collection) || (collection === 'simulaciones' && !legacy)
            ? ['find', 'insert', 'update'] : ['insert']
    }));
}

function privilegeKey(privileges) {
    return privileges.map(({ resource, actions }) => JSON.stringify([
        Object.entries(resource).sort(), [...actions].sort()
    ])).sort().join('\n');
}

function publisherPermissions(connection, action) {
    const admin = getAdmin(connection);
    if (assertOk(admin.runCommand({ hello: 1 })).msg !== 'isdbgrid') throw new Error('Expected Mongos');
    const role = assertOk(admin.runCommand({ rolesInfo: publisherRole, showPrivileges: true })).roles[0];
    const user = assertOk(admin.runCommand({ usersInfo: 'ventasApp', showPrivileges: true })).users[0];
    const publisher = local('ventasApp');
    const effective = assertOk(getAdmin(publisher).runCommand({ connectionStatus: 1, showPrivileges: true })).authInfo;
    printjson({
        role: role && { role: role.role, db: role.db, roles: role.roles, privileges: role.privileges },
        user: user && { user: user.user, db: user.db, roles: user.roles, privileges: user.inheritedPrivileges },
        effective
    });
    if (action === 'publisher-inspect') return;

    const desired = privilegeKey(publisherPrivileges());
    const previous = privilegeKey(publisherPrivileges(true));
    if (!role || role.roles.length || user?.roles.length !== 1 ||
        user.roles[0].role !== publisherRole || user.roles[0].db !== 'admin' ||
        effective.authenticatedUsers.length !== 1 || effective.authenticatedUsers[0].user !== 'ventasApp' ||
        effective.authenticatedUsers[0].db !== 'admin') {
        throw new Error('Unexpected publisher role or user assignment');
    }
    const current = privilegeKey(role.privileges);
    const assigned = privilegeKey(user.inheritedPrivileges);
    const observed = privilegeKey(effective.authenticatedUserPrivileges);
    if (action === 'publisher-update') {
        if (current === desired && assigned === desired && observed === desired) {
            print('Publisher role already current');
            return;
        }
        if (current !== previous || assigned !== previous || observed !== previous) {
            throw new Error('Unexpected publisher privileges; review before updating');
        }
        const result = assertOk(admin.runCommand({ updateRole: publisherRole, privileges: publisherPrivileges(), writeConcern: wc }));
        if (result.writeConcernError) throw new Error('Publisher update majority confirmation failed; inspect before retrying');
        print('Publisher role updated');
        return;
    }

    if (current !== desired || assigned !== desired || observed !== desired) {
        throw new Error('Publisher privileges differ from expected');
    }
    const target = publisher.getDB(name);
    const filter = { _id: new ObjectId() };
    target.simulaciones.countDocuments({}, { maxTimeMS: 10000 });
    target.simulaciones.find(filter).limit(1).maxTimeMS(10000).toArray();
    const id = env.LAB_SUMMARY_ID;
    const summary = target.simulaciones.findOne(id ? { _id: new ObjectId(id) } : filter);
    if (id && !summary) throw new Error('Expected simulation summary was not found');
    // Explain checks authorization for the enclosed command without writing documents.
    const explain = command => assertOk(target.runCommand({ explain: command, verbosity: 'queryPlanner' }));
    explain({ update: 'simulaciones', updates: [
        { q: filter, u: { $setOnInsert: { fecha: new Date() } }, upsert: true }
    ] });
    expectUnauthorized(() => explain({ delete: 'simulaciones', deletes: [{ q: filter, limit: 1 }] }), 'publisher delete of simulations');
    expectUnauthorized(() => target.errores_sistema.findOne(filter), 'publisher read of errors');
    expectUnauthorized(() => assertOk(getAdmin(publisher).runCommand({ listShards: 1 })), 'publisher listShards');
    print('Publisher permissions verified');
}

function prepareDatabase(connection) {
    db = connection.getDB(name);
    for (const collection of events) validateIds(db, collection);
    load('/schema/init.js');
    const admin = getAdmin(connection);
    if (!admin.getRole(publisherRole)) {
        admin.createRole({ role: publisherRole, roles: [], privileges: publisherPrivileges() }, wc);
    }
    const roles = {
        ventasApp: [{ role: publisherRole, db: 'admin' }],
        ventasLoader: [{ role: 'readWrite', db: name }],
        ventasDiag: [{ role: 'clusterMonitor', db: 'admin' }, { role: 'read', db: name }]
    };
    for (const [user, grants] of Object.entries(roles)) {
        if (!admin.getUser(user)) {
            admin.createUser({ user, pwd: passwords[user], roles: grants, mechanisms: ['SCRAM-SHA-256'] }, wc);
        }
    }
    verifyDatabase(connection);
    print('Collections and indexes ready for application');
}

function verifyDatabase(connection) {
    const target = connection.getDB(name);
    const existing = target.getCollectionNames();
    for (const collection of collections) {
        if (!existing.includes(collection)) throw new Error(`Missing collection: ${collection}`);
        const col = target.getCollection(collection);
        if (events.includes(collection)) {
            validateIds(target, collection);
            const indexes = col.getIndexes();
            const index = indexes.find(entry => entry.name === 'ux_id_evento');
            if (!index?.unique || JSON.stringify(index.key) !== '{"id_evento":1}' ||
                index.sparse || index.partialFilterExpression || (index.collation && index.collation.locale !== 'simple')) {
                throw new Error(`Missing unique event index in ${collection}`);
            }
            if (JSON.stringify(indexes.find(entry => entry.name === 'ix_venta_sucursal')?.key) !==
                '{"id_venta":1,"id_sucursal":1}') throw new Error(`Missing sale index in ${collection}`);
        }
        print(`${collection}: ${col.countDocuments({})}`);
    }
}

function setupSharding(connection) {
    const admin = getAdmin(connection);
    for (const id of ['shardA', 'shardB']) {
        const existing = assertOk(admin.runCommand({ listShards: 1 })).shards.find(shard => shard._id === id);
        if (!existing) assertOk(admin.runCommand({ addShard: `${id}/${settings[id]}`, name: id }));
        else if (existing.host.split('/')[0] !== id ||
            existing.host.split('/')[1].split(',').sort().join(',') !== settings[id].split(',').sort().join(',')) {
            throw new Error(`Existing shard differs: ${id}`);
        }
    }
    prepareDatabase(connection);
    ensureMonitor(admin);
    const metadata = connection.getDB('config').collections;
    for (const collection of events) {
        const ns = `${name}.${collection}`;
        const current = metadata.findOne({ _id: ns });
        if (!current || current.unsplittable) {
            assertOk(admin.runCommand({ shardCollection: ns, key: { id_evento: 1 }, unique: true }));
        }
        else if (JSON.stringify(current.key) !== '{"id_evento":1}' || !current.unique) {
            throw new Error(`Existing shard key differs: ${ns}`);
        }
    }
}

function logicalFingerprint(collection) {
    const hash = require('crypto').createHash('sha256');
    const key = events.includes(collection.getName()) ? { id_evento: 1 } : { _id: 1 };
    for (const doc of collection.find().sort(key)) hash.update(EJSON.stringify(doc, { relaxed: false }) + '\n');
    return hash.digest('hex');
}

function auditRouter(connection) {
    const admin = getAdmin(connection);
    if (assertOk(admin.runCommand({ hello: 1 })).msg !== 'isdbgrid') throw new Error('Expected Mongos');
    const shards = assertOk(admin.runCommand({ listShards: 1 })).shards;
    for (const id of ['shardA', 'shardB']) {
        const expected = settings[id].split(',').sort().join(',');
        const shard = shards.find(shard => shard._id === id);
        const host = shard && shard.host;
        const [set, hosts, extra] = typeof host === 'string' ? host.split('/') : [];
        if (shards.length !== 2 || set !== id || !hosts || extra !== undefined ||
            hosts.split(',').sort().join(',') !== expected) {
            throw new Error(`Unexpected shard membership: ${id}`);
        }
    }
    verifyDatabase(connection);
    distribution(connection, false);
    const target = connection.getDB(name);
    const config = connection.getDB('config');
    for (const collection of collections) {
        const col = target.getCollection(collection);
        const meta = config.collections.findOne({ _id: `${name}.${collection}` });
        if (!events.includes(collection)) {
            if (meta && !meta.unsplittable) throw new Error(`Unexpected sharding: ${collection}`);
            const owner = meta ? config.chunks.findOne({ uuid: meta.uuid })?.shard :
                config.databases.findOne({ _id: name })?.primary;
            if (!shards.some(shard => shard._id === owner)) throw new Error(`Unknown owner: ${collection}`);
            printjson({ collection, owner, count: col.countDocuments({}), sha256: logicalFingerprint(col) });
            continue;
        }
        if (meta?.unsplittable || JSON.stringify(meta?.key) !== '{"id_evento":1}' || !meta.unique) {
            throw new Error(`Unexpected shard key: ${collection}`);
        }
        const chunks = config.chunks.find({ uuid: meta.uuid }, { _id: 0, min: 1, max: 1, shard: 1 })
            .sort({ min: 1 }).toArray();
        if (new Set(chunks.map(chunk => chunk.shard)).size !== 2) throw new Error(`Missing chunk owner: ${collection}`);
        printjson({ collection, chunks });
        function routedTo(filter) {
            const { queryPlanner } = col.find(filter).explain('queryPlanner');
            return (queryPlanner.winningPlan.shards || []).map(shard => shard.shardName).sort();
        }
        const samples = ['shardA', 'shardB'].map(shard => {
            for (const { min, max } of chunks.filter(chunk => chunk.shard === shard)) {
                const range = {};
                if (typeof min.id_evento === 'string') range.$gte = min.id_evento;
                if (typeof max.id_evento === 'string') range.$lt = max.id_evento;
                const sample = col.find(Object.keys(range).length ? { id_evento: range } : {})
                    .sort({ id_evento: 1 }).limit(1).toArray()[0];
                if (sample && routedTo({ id_evento: sample.id_evento }).join(',') === shard) return { shard, sample };
            }
            throw new Error(`No document targets ${shard} in ${collection}`);
        });
        const directed = samples.map(({ shard, sample }) => ({ id_evento: sample.id_evento, shard }));
        const { id_venta, id_sucursal } = samples[0].sample;
        const query = { id_venta, id_sucursal };
        const scatter = routedTo(query);
        if (scatter.join(',') !== 'shardA,shardB') {
            throw new Error(`Unexpected query routing: ${collection}`);
        }
        printjson({ collection, directed, scatter, query,
            matchingIds: col.find(query).sort({ id_evento: 1 }).toArray().map(doc => doc.id_evento) });
    }
    publisherPermissions(connection, 'publisher-verify');
    verifyPermissions();
}

function expectUnauthorized(operation, label) {
    try { operation(); }
    catch (error) { if (error.code === 13) return; throw error; }
    throw new Error(`Unexpected permission: ${label}`);
}

function verifyPermissions() {
    const filter = { id_evento: `permission-probe:${UUID()}` };
    const update = { $set: { tipo: 'PERMISSION_PROBE' } };
    const publisher = local('ventasApp');
    const loader = local('ventasLoader');
    const diag = local('ventasDiag');
    const eventsFor = client => client.getDB(name).getCollection(events[0]);
    for (const client of [publisher, loader, diag]) eventsFor(client).findOne(filter);
    for (const client of [publisher, loader]) {
        if (eventsFor(client).updateOne(filter, update, { writeConcern: wc }).matchedCount !== 0) {
            throw new Error('Permission probe unexpectedly matched a document');
        }
        expectUnauthorized(() => assertOk(getAdmin(client).runCommand({ listShards: 1 })), 'listShards');
    }
    assertOk(getAdmin(diag).runCommand({ serverStatus: 1 }));
    expectUnauthorized(() => eventsFor(diag).updateOne(filter, update), 'diagnostic update');
    expectUnauthorized(() => local().getDB(name).getCollection(events[0]).findOne(filter), 'anonymous read');
    print('Permissions verified');
}

function distribution(connection, move) {
    const admin = getAdmin(connection);
    const config = connection.getDB('config');
    const target = connection.getDB(name);

    function owned(ns) {
        const result = admin.aggregate([{ $shardedDataDistribution: {} }, { $match: { ns } }],
            { readConcern: { level: 'local' } }).toArray()[0];
        return result?.shards || [];
    }

    for (const collection of events) {
        const ns = `${name}.${collection}`;
        const col = target.getCollection(collection);
        validateIds(target, collection);
        const count = col.countDocuments({});
        if (count < 2) throw new Error(`Load ${collection} before checking distribution`);
        const before = logicalFingerprint(col);
        if (move && owned(ns).filter(s => s.numOwnedDocuments > 0).length < 2) {
            const midpoint = col.find({}, { id_evento: 1 }).sort({ id_evento: 1 }).skip(Math.floor(count / 2)).limit(1).next();
            const key = { id_evento: midpoint.id_evento };
            const metadata = config.collections.findOne({ _id: ns });
            if (!metadata) throw new Error(`Missing shard metadata: ${ns}`);
            if (!config.chunks.findOne({ uuid: metadata.uuid, min: key })) {
                assertOk(admin.runCommand({ split: ns, middle: key }));
            }
            const chunk = config.chunks.findOne({ uuid: metadata.uuid, min: key });
            if (!chunk) throw new Error(`Split not observed: ${ns}`);
            assertOk(admin.runCommand({ moveChunk: ns, find: key, to: chunk.shard === 'shardA' ? 'shardB' : 'shardA', _waitForDelete: true }));
        }
        const distribution = wait(ns, () => {
            const stats = owned(ns);
            return stats.filter(s => s.numOwnedDocuments > 0).length === 2 &&
                stats.every(s => Number(s.numOrphanedDocs) === 0) &&
                stats.reduce((total, s) => total + Number(s.numOwnedDocuments), 0) === count && stats;
        });
        const hash = logicalFingerprint(col);
        if (before !== hash || col.countDocuments({}) !== count) throw new Error(`Logical data changed: ${ns}`);
        printjson({ ns, count, sha256: hash, distribution });
    }
}

try {
    const action = env.LAB_ACTION;
    if (action === 'init-set') initializeSet(env.LAB_SET);
    else if (action === 'init-router') { ensureAdmin(); setupSharding(local('labAdmin')); }
    else {
        const majorityReads = ['audit', 'snapshot', 'distribute', 'distribution'].includes(action);
        const connection = env.LAB_SET === 'router'
            ? local('labAdmin', majorityReads ? '&readConcernLevel=majority' : '')
            : replicaConnection(env.LAB_SET);
        if (['publisher-inspect', 'publisher-update', 'publisher-verify'].includes(action)) {
            if (env.LAB_SET !== 'router') throw new Error('Publisher actions require a router');
            publisherPermissions(connection, action);
        }
        else if (action === 'prepare') prepareDatabase(connection);
        else if (action === 'verify') verifyDatabase(connection);
        else if (action === 'snapshot') {
            const target = connection.getDB(name);
            for (const name of collections) {
                const col = target.getCollection(name);
                print(`${name}|${col.countDocuments({})}|${logicalFingerprint(col)}`);
            }
        }
        else if (action === 'distribute') distribution(connection, true);
        else if (action === 'distribution') distribution(connection, false);
        else if (action === 'audit') auditRouter(connection);
        else if (action === 'primary') print(assertOk(getAdmin(connection).runCommand({ hello: 1 })).primary);
        else if (action === 'status' || action === 'health') {
            const admin = getAdmin(connection);
            const getStatus = () => assertOk(admin.runCommand({ replSetGetStatus: 1 }));
            const state = action === 'health' ? wait(`healthy ${env.LAB_SET}`, () => {
                const status = getStatus();
                return healthy(status) && status;
            }) : getStatus();
            printjson(state.members.map(m => ({ name: m.name, role: m.stateStr, health: m.health, optimeDate: m.optimeDate })));
            const options = assertOk(admin.runCommand({ getCmdLineOpts: 1 })).parsed;
            if (action === 'health' && !options.security?.keyFile) throw new Error('Missing keyFile');
            printjson({ keyFile: options.security?.keyFile, cacheGB: options.storage?.wiredTiger?.engineConfig?.cacheSizeGB });
        } else throw new Error('Unknown action');
    }
} catch (error) {
    // Avoid printing a connection string or command containing credentials.
    print(`MongoDB laboratory command failed: ${error.codeName || error.code || error.message.split('\n')[0]}`);
    quit(1);
}

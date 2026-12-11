import React, { useEffect, useState } from 'react';
import {
    LayoutDashboard, ShoppingCart, History as HistoryIcon, Boxes, Package, Users, Store, Activity, Zap, FileText, Menu, Database
} from 'lucide-react';
import { Badge } from './components/ui.jsx';
import { demo } from './services/mode.js';
import Home from './pages/Home.jsx';
import Sales from './pages/Sales.jsx';
import History from './pages/History.jsx';
import Inventory from './pages/Inventory.jsx';
import Products from './pages/Products.jsx';
import Customers from './pages/Customers.jsx';
import Branches from './pages/Branches.jsx';
import Simulator from './pages/Simulator.jsx';
import Monitoring from './pages/Monitoring.jsx';
import Audit from './pages/Audit.jsx';

const nav = [
    ['Inicio', LayoutDashboard, Home], ['Ventas', ShoppingCart, Sales], ['Historial', HistoryIcon, History],
    ['Inventario', Boxes, Inventory], ['Productos', Package, Products], ['Clientes', Users, Customers],
    ['Sucursales', Store, Branches], ['Simulador', Zap, Simulator], ['Monitoreo', Activity, Monitoring], ['Auditoría', FileText, Audit]
];

const getPage = () => nav.find(([name]) => encodeURIComponent(name) === location.hash.slice(1))?.[0] ?? 'Inicio';

export default function App() {
    const [page, setPage] = useState(getPage);
    const [menu, setMenu] = useState(false);
    const [branch, setBranch] = useState(0);
    const [, , Page] = nav.find(([name]) => name === page);
    useEffect(() => {
        const onHash = () => setPage(getPage());
        window.addEventListener('hashchange', onHash);
        return () => window.removeEventListener('hashchange', onHash);
    }, []);

    function go(name, id = 0) {
        setBranch(id);
        setPage(name);
        location.hash = encodeURIComponent(name);
        setMenu(false);
    }

    return <div className="shell">
        <aside className={menu ? 'open' : ''}>
            <div className="brand"><div className="logo"><Database size={24}/></div>
                <div><b>nexo.</b><small>Ventas e inventarios</small></div>
            </div>
            {[['GENERAL', nav.slice(0, 3)], ['GESTIÓN', nav.slice(3, 7)], ['SISTEMA', nav.slice(7)]].map(([label, items]) =>
                <section key={label}><div className="nav-label">{label}</div>{items.map(([name, Icon]) =>
                    <button key={name} className={'nav ' + (page === name ? 'active' : '')} onClick={() => go(name)}
                        aria-current={page === name ? 'page' : undefined}><Icon size={18}/>{name}</button>
                )}</section>
            )}
            <footer>Ingeniería de Datos<br/>Proyecto 2026</footer>
        </aside>
        {menu && <button className="overlay" aria-label="Cerrar menú" onClick={() => setMenu(false)}/>}
        <main>
            <header><div className="crumb">
                <button className="mobile icon" aria-label="Abrir menú" onClick={() => setMenu(!menu)}><Menu/></button>
                {' Sistema / '}<b>{page}</b>
            </div><div className="header-right"><Badge tone="neutral">{demo ? 'Modo demo' : 'Modo API'}</Badge><span className="avatar">AD</span></div></header>
            <div className="content">
                {demo && <div className="demo-note">Datos de demostración · Sin conexión a las bases de datos · Los cambios se reinician al recargar.</div>}
                <Page key={page + '/' + branch} go={go} initialBranch={branch}/>
            </div>
        </main>
    </div>;
}

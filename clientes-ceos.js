// ============================================
// CAMPOS 8 E 9 — VISUALIZAÇÃO DE CLIENTES E KML CEOS
// Arquivo novo, carregado depois de script.js.
// Usa as globais do script.js: map, supabaseClient, escapeHtml, showToast, usuarioEhAdm, XLSX, JSZip.
//
// 8. Clientes: planilha (ID, CLIENTE, CEP, COORDENADAS) ou KML/KMZ → public.clientes_mapa
//    Aparecem como casinhas roxas (só o contorno, translúcidas).
//    Igual ao IBGE: só aparecem os clientes do CEP do logradouro escolhido no roteiro (passos 1 e 2).
// 9. KML CEOS: KML/KMZ de polígonos → public.ceos_poligonos, desenhados com a cor do próprio KML.
// Cada upload APAGA a base anterior e grava a nova (funções substituir_clientes / substituir_ceos).
// Os checkboxes no cabeçalho do mapa ligam/desligam cada camada.
// ============================================
(function camadasClientesCeos() {
    if (typeof map === 'undefined' || typeof L === 'undefined') {
        console.error('[CLIENTES/CEOS] mapa não encontrado: carregue este arquivo depois de script.js');
        return;
    }

    const $ = (id) => document.getElementById(id);
    const esc = (v) => (typeof escapeHtml === 'function'
        ? escapeHtml(String(v == null ? '' : v))
        : String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
    const toast = (titulo, msg, tipo = 'info', ms = 5000) => {
        if (typeof showToast === 'function') showToast(titulo, msg, tipo, ms);
        else console.log(`[${tipo}] ${titulo}: ${msg}`);
    };
    // Pega o client do Supabase de forma tolerante: variável global do supabase-config.js,
    // window.supabaseClient ou, em último caso, cria um novo com a URL/chave do supabase-config.js.
    let _sbProprio = null;
    function sb() {
        if (typeof supabaseClient !== 'undefined' && supabaseClient) return supabaseClient;
        if (window.supabaseClient) return window.supabaseClient;
        if (_sbProprio) return _sbProprio;
        try {
            if (window.supabase && typeof window.supabase.createClient === 'function' &&
                typeof SUPABASE_URL !== 'undefined' && typeof SUPABASE_ANON_KEY !== 'undefined') {
                _sbProprio = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
                console.warn('[CLIENTES/CEOS] supabaseClient global não encontrado; criei um client próprio.');
                return _sbProprio;
            }
        } catch (e) { console.error('[CLIENTES/CEOS] falha ao criar client:', e); }
        return null;
    }
    const temSupabase = () => !!sb();
    const ehAdm = () => (typeof usuarioEhAdm === 'function' ? usuarioEhAdm() : false);

    // ---------- Panes: polígonos ficam ABAIXO dos surveys e casinhas ----------
    map.createPane('ceosPane');
    map.getPane('ceosPane').style.zIndex = 350;              // overlayPane (linhas dos surveys) é 400
    map.createPane('clientesPolyPane');
    map.getPane('clientesPolyPane').style.zIndex = 360;
    map.getPane('clientesPolyPane').style.pointerEvents = 'none';
    map.createPane('clientesPane');
    map.getPane('clientesPane').style.zIndex = 590;          // markerPane (surveys/IBGE) é 600

    const camadaClientes = L.layerGroup();
    const camadaCeos = L.featureGroup();
    let qtdClientes = 0;        // clientes exibidos (do CEP do roteiro)
    let totalClientes = 0;      // clientes na base inteira
    let cepClientes = '';       // CEP que está sendo exibido
    let seqClientes = 0;        // descarta respostas antigas quando o usuário troca de logradouro
    let qtdCeos = 0;
    let visClientes = localStorage.getItem('clientesVisivel') !== '0';
    let visCeos = localStorage.getItem('ceosVisivel') !== '0';

    // ============================================
    // CHECKBOXES NO CABEÇALHO DO MAPA
    // ============================================
    function aplicarVisibilidade() {
        if (visClientes) camadaClientes.addTo(map); else map.removeLayer(camadaClientes);
        if (visCeos) camadaCeos.addTo(map); else map.removeLayer(camadaCeos);
        if ($('chkClientes')) $('chkClientes').checked = visClientes;
        if ($('chkCeos')) $('chkCeos').checked = visCeos;
    }
    function atualizarContadores() {
        if ($('qtdClientes')) $('qtdClientes').textContent = qtdClientes.toLocaleString('pt-BR');
        const chip = $('chkClientes')?.closest('label');
        if (chip) {
            chip.title = cepClientes
                ? `Clientes do CEP ${cepClientes.replace(/^(\d{5})(\d{3})$/, '$1-$2')} • ${totalClientes.toLocaleString('pt-BR')} na base`
                : `Escolha um logradouro (passos 1 e 2) para ver os clientes do CEP • ${totalClientes.toLocaleString('pt-BR')} na base`;
        }
        if ($('qtdCeos')) $('qtdCeos').textContent = qtdCeos.toLocaleString('pt-BR');
    }

    $('chkClientes')?.addEventListener('change', (e) => {
        visClientes = e.target.checked;
        localStorage.setItem('clientesVisivel', visClientes ? '1' : '0');
        aplicarVisibilidade();
    });
    $('chkCeos')?.addEventListener('change', (e) => {
        visCeos = e.target.checked;
        localStorage.setItem('ceosVisivel', visCeos ? '1' : '0');
        aplicarVisibilidade();
    });
    // o clique no checkbox não deve acionar o clique do cabeçalho do card
    $('mapLayers')?.addEventListener('click', (e) => e.stopPropagation());

    // ============================================
    // LEITURA DO BANCO (paginada, 1000 por vez)
    // ============================================
    async function buscarTudo(tabela, colunas, filtro) {
        const out = [];
        for (let de = 0; ; de += 1000) {
            let q = sb().from(tabela).select(colunas);
            if (filtro) q = filtro(q);
            const { data, error } = await q.order('id', { ascending: true }).range(de, de + 999);
            if (error) throw error;
            out.push(...(data || []));
            if (!data || data.length < 1000) break;
        }
        return out;
    }

    // Mostra o erro de leitura na tela (antes ficava só no console)
    function avisoLeitura(oque, err) {
        const msg = (err && (err.message || err.details)) || String(err);
        const semPermissao = (err && err.code === '42501') || /permission denied/i.test(msg);
        toast('Erro ao carregar ' + oque,
            semPermissao
                ? 'Sem permissão de leitura no Supabase. Rode o SQL corrige_permissao_leitura.sql (GRANT SELECT).'
                : msg,
            'error', 10000);
    }

    // ============================================
    // CLIENTES — DESENHO
    // ============================================
    const CASA_PATH = 'M16 1 L1 15 L1 17 L5 17 L5 33 L12 33 L12 24 L20 24 L20 33 L27 33 L27 17 L31 17 L31 15 Z';
    const svgCliente = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 34"><path d="${CASA_PATH}" fill="none" stroke="#9333ea" stroke-width="2.4" stroke-linejoin="round"/></svg>`;
    const iconeCliente = L.divIcon({
        className: 'cliente-marker',
        html: svgCliente,
        iconSize: [20, 22], iconAnchor: [10, 22], popupAnchor: [0, -20], tooltipAnchor: [0, -18]
    });

    function desenharClientes(linhas) {
        camadaClientes.clearLayers();
        linhas.forEach(c => {
            if (c.latitude == null || c.longitude == null) return;
            const titulo = [c.id_cliente, c.cliente].filter(v => v != null && v !== '').join(' — ');
            const m = L.marker([c.latitude, c.longitude], {
                icon: iconeCliente, pane: 'clientesPane', zIndexOffset: -2000, keyboard: false
            });
            m.bindTooltip(esc(titulo || 'Cliente'), { direction: 'top' });
            m.bindPopup(
                `<strong>Cliente</strong><br>` +
                `<b>ID:</b> ${esc(c.id_cliente || '-')}<br>` +
                `<b>Cliente:</b> ${esc(c.cliente || '-')}<br>` +
                `<b>CEP:</b> ${esc(c.cep ? String(c.cep).replace(/^(\d{5})(\d{3})$/, '$1-$2') : '-')}<br>` +
                `<small>${Number(c.latitude).toFixed(7)}, ${Number(c.longitude).toFixed(7)}</small>`
            );
            camadaClientes.addLayer(m);
            if (Array.isArray(c.poligono) && c.poligono.length) {
                camadaClientes.addLayer(L.polygon(c.poligono, {
                    pane: 'clientesPolyPane', interactive: false,
                    color: '#9333ea', weight: 1.5, opacity: 0.7, dashArray: '4 4', fill: false
                }));
            }
        });
        qtdClientes = linhas.length;
        atualizarContadores();
    }

    // CEP do logradouro selecionado no roteiro (mesma regra do IBGE: 8 dígitos)
    function cepDoRoteiro() {
        const l = (typeof enderecoBaseSelecionado !== 'undefined') ? enderecoBaseSelecionado : null;
        const d = String((l && l.cep) || '').replace(/\D/g, '');
        return d ? d.padStart(8, '0') : '';
    }

    async function contarTotalClientes() {
        try {
            const { count, error } = await sb().from('clientes_mapa').select('id', { count: 'exact', head: true });
            if (!error) totalClientes = count || 0;
        } catch (e) { /* só informativo */ }
    }

    // Busca só os clientes do CEP do roteiro. Sem logradouro escolhido, a camada fica vazia (igual ao IBGE).
    async function carregarClientes() {
        if (!temSupabase()) return;
        const seq = ++seqClientes;
        const cep8 = cepDoRoteiro();
        try {
            if (cep8.length !== 8) {
                cepClientes = '';
                desenharClientes([]);
                return;
            }
            const linhas = await buscarTudo('clientes_mapa', 'id, id_cliente, cliente, cep, latitude, longitude, poligono',
                (q) => q.eq('cep', cep8));
            if (seq !== seqClientes) return;     // o usuário já escolheu outro logradouro
            cepClientes = cep8;
            desenharClientes(linhas);
        } catch (err) {
            console.error('[CLIENTES] não foi possível carregar:', err);
            avisoLeitura('clientes', err);
        }
    }

    // ============================================
    // CEOS — DESENHO
    // ============================================
    function desenharCeos(linhas) {
        camadaCeos.clearLayers();
        linhas.forEach(p => {
            if (!Array.isArray(p.geometria) || !p.geometria.length) return;
            const poly = L.polygon(p.geometria, {
                pane: 'ceosPane',
                color: p.cor_linha || '#1f2937',
                weight: 1.5,
                opacity: 0.9,
                fillColor: p.cor_preenchimento || '#22c55e',
                fillOpacity: p.opacidade_preenchimento != null ? Math.min(0.5, Number(p.opacidade_preenchimento)) : 0.3
                // bubblingMouseEvents (padrão true): o clique continua chegando no mapa,
                // então os modos de clique no mapa (IA, espacialização...) seguem funcionando
            });
            poly.bindTooltip(esc(p.nome || 'CEOS').replace(/\r?\n/g, '<br>'), { sticky: true });
            camadaCeos.addLayer(poly);
        });
        qtdCeos = linhas.length;
        atualizarContadores();
    }

    async function carregarCeos() {
        if (!temSupabase()) return;
        try {
            const linhas = await buscarTudo('ceos_poligonos', 'id, nome, cor_preenchimento, opacidade_preenchimento, cor_linha, geometria');
            desenharCeos(linhas);
        } catch (err) {
            console.error('[CEOS] não foi possível carregar:', err);
            avisoLeitura('polígonos CEOS', err);
        }
    }

    // ============================================
    // LEITURA DE KML / KMZ
    // ============================================
    // Lê o arquivo e devolve o texto do KML (no KMZ, pega o doc.kml ou o primeiro .kml)
    async function lerTextoKml(file) {
        if (/\.kmz$/i.test(file.name)) {
            if (typeof JSZip === 'undefined') throw new Error('JSZip não carregado. Recarregue a página (Ctrl+F5).');
            const zip = await JSZip.loadAsync(await file.arrayBuffer());
            const kmls = Object.values(zip.files).filter(f => !f.dir && /\.kml$/i.test(f.name));
            if (!kmls.length) throw new Error('O KMZ não contém nenhum arquivo .kml.');
            const doc = kmls.find(f => /(^|\/)doc\.kml$/i.test(f.name)) || kmls[0];
            return doc.async('string');
        }
        return file.text();
    }

    const filhos = (el, nome) => (el ? Array.from(el.children).filter(c => c.localName === nome) : []);
    const filho = (el, nome) => filhos(el, nome)[0] || null;
    const descendentes = (el, nome) => (el ? Array.from(el.getElementsByTagNameNS('*', nome)) : []);
    const textoDe = (el) => (el ? el.textContent.trim() : '');

    // KML guarda cor como aabbggrr
    function corKml(txt) {
        const t = String(txt || '').trim().replace(/^#/, '');
        if (!/^[0-9a-f]{8}$/i.test(t)) return null;
        return { hex: '#' + t.slice(6, 8) + t.slice(4, 6) + t.slice(2, 4), alfa: parseInt(t.slice(0, 2), 16) / 255 };
    }

    // "lng,lat,alt lng,lat,alt ..." → [[lat,lng], ...]
    function lerCoordenadas(txt) {
        return String(txt || '').trim().split(/\s+/).map(par => {
            const [lng, lat] = par.split(',').map(Number);
            return (isFinite(lat) && isFinite(lng)) ? [+lat.toFixed(7), +lng.toFixed(7)] : null;
        }).filter(Boolean);
    }

    function lerEstilo(styleEl) {
        if (!styleEl) return null;
        const poly = filho(styleEl, 'PolyStyle');
        const line = filho(styleEl, 'LineStyle');
        const fill = corKml(textoDe(filho(poly, 'color')));
        const stroke = corKml(textoDe(filho(line, 'color')));
        const semFill = textoDe(filho(poly, 'fill')) === '0';
        return {
            cor_preenchimento: fill ? fill.hex : null,
            opacidade_preenchimento: semFill ? 0 : (fill ? +fill.alfa.toFixed(2) : null),
            cor_linha: stroke ? stroke.hex : null
        };
    }

    function parseKml(texto) {
        const tentar = (t) => {
            const d = new DOMParser().parseFromString(t, 'application/xml');
            return d.getElementsByTagName('parsererror').length ? null : d;
        };
        // KMLs do Google Earth costumam usar "xsi:schemaLocation" sem declarar o prefixo xsi,
        // o que o leitor de XML do navegador rejeita. Corrige e, se ainda falhar, remove atributos com prefixo.
        let xml = tentar(texto);
        if (!xml && /xsi:/.test(texto) && !/xmlns:xsi=/.test(texto)) {
            xml = tentar(texto.replace(/<kml\b/, '<kml xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"'));
        }
        if (!xml) xml = tentar(texto.replace(/\s(?!xmlns:)[A-Za-z_][\w.-]*:[\w.-]+\s*=\s*("[^"]*"|'[^']*')/g, ''));
        if (!xml) throw new Error('Arquivo KML inválido.');

        // estilos compartilhados (<Style id> e <StyleMap id> → par "normal")
        const estilos = {};
        descendentes(xml, 'Style').forEach(s => { if (s.getAttribute('id')) estilos['#' + s.getAttribute('id')] = lerEstilo(s); });
        descendentes(xml, 'StyleMap').forEach(sm => {
            const par = filhos(sm, 'Pair').find(p => textoDe(filho(p, 'key')) === 'normal') || filhos(sm, 'Pair')[0];
            const url = textoDe(filho(par, 'styleUrl'));
            if (sm.getAttribute('id') && estilos[url]) estilos['#' + sm.getAttribute('id')] = estilos[url];
        });

        return descendentes(xml, 'Placemark').map(pm => {
            const extra = {};
            descendentes(pm, 'Data').forEach(d => { extra[(d.getAttribute('name') || '').toUpperCase()] = textoDe(filho(d, 'value')); });
            descendentes(pm, 'SimpleData').forEach(d => { extra[(d.getAttribute('name') || '').toUpperCase()] = textoDe(d); });

            const poligonos = descendentes(pm, 'Polygon').map(pg => {
                const externo = lerCoordenadas(textoDe(descendentes(filho(pg, 'outerBoundaryIs'), 'coordinates')[0]));
                const furos = filhos(pg, 'innerBoundaryIs')
                    .map(ib => lerCoordenadas(textoDe(descendentes(ib, 'coordinates')[0])))
                    .filter(r => r.length >= 3);
                return externo.length >= 3 ? [externo, ...furos] : null;
            }).filter(Boolean);

            const pontoEl = descendentes(pm, 'Point')[0];
            const ponto = pontoEl ? lerCoordenadas(textoDe(descendentes(pontoEl, 'coordinates')[0]))[0] || null : null;

            const estilo = lerEstilo(filho(pm, 'Style')) || estilos[textoDe(filho(pm, 'styleUrl'))] || null;

            return { nome: textoDe(filho(pm, 'name')), extra, poligonos, ponto, estilo };
        });
    }

    // Centro de um anel (média dos vértices; suficiente para posicionar a casinha)
    function centroDoAnel(anel) {
        const pts = anel.length > 1 && anel[0][0] === anel[anel.length - 1][0] && anel[0][1] === anel[anel.length - 1][1]
            ? anel.slice(0, -1) : anel;
        const s = pts.reduce((a, p) => [a[0] + p[0], a[1] + p[1]], [0, 0]);
        return [+(s[0] / pts.length).toFixed(7), +(s[1] / pts.length).toFixed(7)];
    }

    // ============================================
    // CLIENTES — LEITURA DA PLANILHA
    // ============================================
    const semAcento = (v) => String(v == null ? '' : v).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const normCab = (h) => semAcento(h).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    const ALIAS_CLIENTE = {
        id_cliente: ['id', 'id_cliente', 'codigo', 'cod', 'cod_cliente'],
        cliente: ['cliente', 'nome', 'nome_cliente', 'descricao', 'endereco'],
        cep: ['cep', 'cep_cliente', 'codigo_postal'],
        coordenadas: ['coordenadas', 'coordenada', 'coordendas', 'coordenas', 'coord', 'coords', 'lat_long', 'latlong', 'lat_lng', 'latitude_longitude'],
        latitude: ['latitude', 'lat'],
        longitude: ['longitude', 'lng', 'lon', 'long']
    };
    const campoCliente = {};
    Object.entries(ALIAS_CLIENTE).forEach(([campo, nomes]) => nomes.forEach(n => { if (!(n in campoCliente)) campoCliente[n] = campo; }));

    const numero = (v) => {
        if (typeof v === 'number') return isFinite(v) ? v : null;
        const n = parseFloat(String(v == null ? '' : v).trim().replace(/\s/g, '').replace(',', '.'));
        return isNaN(n) ? null : n;
    };

    // "-16.0854465,-47.9690715" | "-16.0854465, -47.9690715" | "-16,0854465;-47,9690715" | "-16,0854465 -47,9690715"
    function lerParCoordenadas(txt) {
        const s = String(txt == null ? '' : txt).trim();
        if (!s) return null;
        const partes = s.includes('.')
            ? s.split(/[\s,;]+/)
            : s.split(/[\s;]+/).map(p => p.replace(',', '.'));
        const nums = partes.filter(Boolean).map(Number).filter(n => isFinite(n));
        if (nums.length !== 2) return null;
        return nums;
    }

    function validarLatLng(lat, lng) {
        if (lat == null || lng == null) return null;
        // planilha com a ordem trocada (longitude, latitude): no Brasil a latitude fica entre -34 e 6
        if (Math.abs(lat) > 34 && Math.abs(lng) <= 34) [lat, lng] = [lng, lat];
        if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
        return [+lat.toFixed(7), +lng.toFixed(7)];
    }

    const normCep = (v) => {
        const d = String(v == null ? '' : v).replace(/\D/g, '');
        return d ? d.padStart(8, '0').slice(-8) : null;
    };

    async function lerPlanilhaClientes(file) {
        if (typeof XLSX === 'undefined') throw new Error('Leitor de planilhas (SheetJS) não carregado. Recarregue (Ctrl+F5).');
        let wb;
        if (/\.(csv|txt)$/i.test(file.name)) {
            const texto = await file.text();
            const primeira = texto.split(/\r?\n/)[0] || '';
            const sep = primeira.includes(';') ? ';' : (primeira.includes('\t') ? '\t' : ',');
            wb = XLSX.read(texto, { type: 'string', FS: sep });
        } else {
            wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
        }
        const ws = wb.Sheets[wb.SheetNames[0]];
        const linhas = XLSX.utils.sheet_to_json(ws, { defval: '', raw: true });
        if (!linhas.length) throw new Error('A planilha está vazia.');

        const cabecalhos = Object.keys(linhas[0]).map(normCab);
        const temCoord = cabecalhos.some(h => campoCliente[h] === 'coordenadas') ||
            (cabecalhos.some(h => campoCliente[h] === 'latitude') && cabecalhos.some(h => campoCliente[h] === 'longitude'));
        if (!temCoord) throw new Error('Coluna COORDENADAS não encontrada (ou LATITUDE e LONGITUDE separadas).');

        const validos = [];
        const invalidas = [];
        linhas.forEach((lin, i) => {
            const r = {};
            Object.keys(lin).forEach(k => {
                const campo = campoCliente[normCab(k)];
                if (campo && !(campo in r)) r[campo] = lin[k];
            });
            let par = null;
            if (r.coordenadas !== undefined && String(r.coordenadas).trim()) {
                const nums = lerParCoordenadas(r.coordenadas);
                if (nums) par = validarLatLng(nums[0], nums[1]);
            } else {
                par = validarLatLng(numero(r.latitude), numero(r.longitude));
            }
            const id = String(r.id_cliente == null ? '' : r.id_cliente).trim();
            const nome = String(r.cliente == null ? '' : r.cliente).trim();
            if (!id && !nome && !par) return;              // linha totalmente vazia
            if (!par) { invalidas.push(i + 2); return; }   // +2 = cabeçalho + base 1 (número da linha no Excel)
            validos.push({ id_cliente: id || null, cliente: nome || null, cep: normCep(r.cep), latitude: par[0], longitude: par[1], poligono: null });
        });
        return { validos, invalidas };
    }

    async function lerKmlClientes(file) {
        const pms = parseKml(await lerTextoKml(file));
        const validos = [];
        let semGeo = 0;
        pms.forEach((pm, i) => {
            let pos = pm.ponto;
            if (!pos && pm.poligonos.length) pos = centroDoAnel(pm.poligonos[0][0]);
            if (!pos) { semGeo++; return; }
            const id = pm.extra.ID || pm.extra.ID_CLIENTE || pm.extra.CODIGO || String(i + 1);
            const nome = pm.extra.CLIENTE || pm.extra.NOME || pm.nome || null;
            validos.push({
                id_cliente: id, cliente: nome, cep: normCep(pm.extra.CEP), latitude: pos[0], longitude: pos[1],
                poligono: pm.poligonos.length ? pm.poligonos.map(p => p[0]) : null   // só o contorno externo
            });
        });
        return { validos, invalidas: [], semGeo };
    }

    // ============================================
    // UPLOAD — 8. CLIENTES
    // ============================================
    $('clientesUploadBtn')?.addEventListener('click', async () => {
        const btn = $('clientesUploadBtn');
        const status = $('clientesStatus');
        const file = $('clientesFile').files[0];
        if (!ehAdm()) { toast('Sem permissão', 'Apenas administradores podem importar clientes.', 'error'); return; }
        if (!file) { toast('Nenhum arquivo', 'Selecione um .xlsx, .csv, .kml ou .kmz.', 'warning'); return; }
        if (!temSupabase()) { toast('Erro', 'Supabase não carregado. Recarregue com Ctrl+F5 e, se continuar, me mande o console (F12).', 'error', 8000); console.error('[CLIENTES/CEOS] sem client:', { supabaseClient: typeof supabaseClient, windowSupabase: typeof window.supabase, windowClient: !!window.supabaseClient }); return; }

        btn.disabled = true;
        status.textContent = 'Lendo arquivo...';
        try {
            const ehKml = /\.(kml|kmz)$/i.test(file.name);
            const { validos, invalidas, semGeo } = ehKml ? await lerKmlClientes(file) : await lerPlanilhaClientes(file);
            if (!validos.length) {
                status.textContent = 'Nenhum cliente com coordenada válida encontrado no arquivo.';
                toast('Sem registros', 'Confira as colunas ID, CLIENTE e COORDENADAS.', 'warning', 6000);
                return;
            }
            const semCep = validos.filter(v => !v.cep).length;
            const avisoCep = semCep ? `\n\nAtenção: ${semCep} cliente(s) estão SEM CEP e não vão aparecer no mapa (o mapa mostra só os clientes do CEP do roteiro).` : '';
            if (!confirm(`Isso APAGA os ${totalClientes} cliente(s) atuais e grava ${validos.length} novo(s). Continuar?${avisoCep}`)) {
                status.textContent = 'Importação cancelada.';
                return;
            }
            status.textContent = `Gravando ${validos.length} cliente(s)...`;
            const { data: gravados, error } = await sb().rpc('substituir_clientes', { p_dados: validos });
            if (error) throw error;

            let msg = `${gravados} cliente(s) gravado(s).`;
            if (invalidas.length) msg += ` ${invalidas.length} linha(s) com coordenada inválida ignorada(s): ${invalidas.slice(0, 15).join(', ')}${invalidas.length > 15 ? '...' : ''}.`;
            if (semGeo) msg += ` ${semGeo} item(ns) do KML sem ponto/polígono ignorado(s).`;
            if (semCep) msg += ` ${semCep} cliente(s) sem CEP (não aparecem no mapa).`;
            status.textContent = msg;
            toast('Clientes importados', `${gravados} cliente(s) no mapa.`, 'success');
            $('clientesFile').value = '';

            await contarTotalClientes();
            await carregarClientes();
            visClientes = true;
            localStorage.setItem('clientesVisivel', '1');
            aplicarVisibilidade();
            if (cepClientes) centralizar(camadaClientes);
            else toast('Clientes', 'Escolha um logradouro nos passos 1 e 2 para ver os clientes do CEP no mapa.', 'info', 6000);
        } catch (err) {
            console.error('[CLIENTES] erro na importação:', err);
            status.textContent = 'Erro: ' + (err.message || err);
            toast('Erro na importação', err.message || String(err), 'error', 8000);
        } finally {
            btn.disabled = false;
        }
    });

    // ============================================
    // UPLOAD — 9. KML CEOS
    // ============================================
    $('ceosUploadBtn')?.addEventListener('click', async () => {
        const btn = $('ceosUploadBtn');
        const status = $('ceosStatus');
        const file = $('ceosFile').files[0];
        if (!ehAdm()) { toast('Sem permissão', 'Apenas administradores podem importar o KML CEOS.', 'error'); return; }
        if (!file) { toast('Nenhum arquivo', 'Selecione um arquivo .kml ou .kmz.', 'warning'); return; }
        if (!temSupabase()) { toast('Erro', 'Supabase não carregado. Recarregue com Ctrl+F5 e, se continuar, me mande o console (F12).', 'error', 8000); console.error('[CLIENTES/CEOS] sem client:', { supabaseClient: typeof supabaseClient, windowSupabase: typeof window.supabase, windowClient: !!window.supabaseClient }); return; }

        btn.disabled = true;
        status.textContent = 'Lendo KML...';
        try {
            const pms = parseKml(await lerTextoKml(file));
            const linhas = pms.filter(pm => pm.poligonos.length).map(pm => ({
                nome: pm.nome || null,
                cor_preenchimento: pm.estilo?.cor_preenchimento || null,
                opacidade_preenchimento: pm.estilo?.opacidade_preenchimento ?? null,
                cor_linha: pm.estilo?.cor_linha || null,
                geometria: pm.poligonos
            }));
            if (!linhas.length) {
                status.textContent = 'Nenhum polígono encontrado no arquivo.';
                toast('Sem polígonos', 'O KML não tem <Polygon>.', 'warning', 6000);
                return;
            }
            if (!confirm(`Isso APAGA os ${qtdCeos} polígono(s) CEOS atuais e grava ${linhas.length} novo(s). Continuar?`)) {
                status.textContent = 'Importação cancelada.';
                return;
            }
            status.textContent = `Gravando ${linhas.length} polígono(s)...`;
            const { data: gravados, error } = await sb().rpc('substituir_ceos', { p_dados: linhas });
            if (error) throw error;

            const ignorados = pms.length - linhas.length;
            status.textContent = `${gravados} polígono(s) gravado(s).` + (ignorados ? ` ${ignorados} item(ns) sem polígono ignorado(s).` : '');
            toast('KML CEOS importado', `${gravados} polígono(s) no mapa.`, 'success');
            $('ceosFile').value = '';

            await carregarCeos();
            visCeos = true;
            localStorage.setItem('ceosVisivel', '1');
            aplicarVisibilidade();
            centralizar(camadaCeos);
        } catch (err) {
            console.error('[CEOS] erro na importação:', err);
            status.textContent = 'Erro: ' + (err.message || err);
            toast('Erro na importação', err.message || String(err), 'error', 8000);
        } finally {
            btn.disabled = false;
        }
    });

    // ============================================
    // CENTRALIZAR NO MAPA
    // ============================================
    function centralizar(camada) {
        const bounds = L.latLngBounds([]);
        camada.eachLayer(l => {
            if (l.getBounds) bounds.extend(l.getBounds());
            else if (l.getLatLng) bounds.extend(l.getLatLng());
        });
        if (bounds.isValid()) map.fitBounds(bounds, { padding: [30, 30], maxZoom: 17 });
        else toast('Nada para mostrar', 'Essa camada ainda não tem dados.', 'warning');
    }
    $('clientesCentralizarBtn')?.addEventListener('click', () => {
        if (!visClientes) { visClientes = true; localStorage.setItem('clientesVisivel', '1'); aplicarVisibilidade(); }
        if (!cepClientes) { toast('Clientes', 'Escolha um logradouro nos passos 1 e 2 para ver os clientes do CEP.', 'warning'); return; }
        centralizar(camadaClientes);
    });
    $('ceosCentralizarBtn')?.addEventListener('click', () => {
        if (!visCeos) { visCeos = true; localStorage.setItem('ceosVisivel', '1'); aplicarVisibilidade(); }
        centralizar(camadaCeos);
    });

    // ============================================
    // PERMISSÕES E INICIALIZAÇÃO
    // ============================================
    function aplicarPermissoesClientesCeos() {
        const adm = ehAdm();
        ['clientesPanel', 'navClientesBtn', 'ceosPanel', 'navCeosBtn'].forEach(id => {
            if ($(id)) $(id).style.display = adm ? '' : 'none';
        });
    }

    function iniciarClientesCeos() {
        aplicarPermissoesClientesCeos();
        atualizarContadores();
        aplicarVisibilidade();
        contarTotalClientes().then(atualizarContadores);
        carregarClientes();
        carregarCeos();
    }

    // Gancho: sempre que o script.js recalcula o IBGE (logradouro escolhido, trocado ou limpo),
    // recarrega também os clientes do novo CEP. Não altera o script.js: só "embrulha" a função global.
    if (typeof window.atualizarCamadaIbge === 'function') {
        const original = window.atualizarCamadaIbge;
        window.atualizarCamadaIbge = function () {
            carregarClientes();
            return original.apply(this, arguments);
        };
    } else {
        console.warn('[CLIENTES] atualizarCamadaIbge não encontrada: o filtro por CEP não acompanhará a troca de logradouro.');
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciarClientesCeos);
    else iniciarClientesCeos();
})();

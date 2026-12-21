// ============================================
// CAMPOS 8 E 9 — VISUALIZAÇÃO DE CLIENTES E KML CEOS
// Arquivo novo, carregado depois de script.js.
// Usa as globais do script.js: map, supabaseClient, escapeHtml, showToast, usuarioEhAdm, XLSX, JSZip.
//
// 8. Clientes: planilha (ID, CLIENTE, CEP, COORDENADAS) ou KML/KMZ → public.clientes_mapa
//    Aparecem como casinhas roxas (só o contorno, translúcidas).
//    Igual ao IBGE: só aparecem os clientes do CEP do logradouro escolhido no roteiro (passos 1 e 2).
// 9. KML CEOS: KML/KMZ de polígonos → public.ceos_poligonos, desenhados com a cor do próprio KML.
// Cada upload APAGA a base anterior e grava a nova (clientes: lotes clientes_lote_* / CEOS: substituir_ceos).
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
    map.getPane('clientesPane').style.pointerEvents = 'none';

    // ============================================
    // CAMADA DE CASINHAS EM CANVAS (OTIMIZADA)
    // Em vez de 1 marcador HTML por cliente (pesado com milhares), desenha todas as casinhas
    // num único <canvas>, só as que estão na área visível, num único traço (1 stroke por quadro).
    // Clique e "hover" são calculados pela distância ao ponto mais próximo.
    // ============================================
    const CamadaCasasCanvas = L.Layer.extend({
        options: { pane: 'clientesPane', padding: 0.25, cor: '#9333ea' },
        initialize(opts) {
            L.setOptions(this, opts);
            this._dados = [];
            this._vx = []; this._vy = []; this._vi = [];   // pontos desenhados (coordenadas de layer) → índice em _dados
            this._tam = 7;
            this._raf = null;
        },
        setDados(dados) {
            this._dados = dados || [];
            this._fecharDica();
            if (this._map) this._redesenhar();
            return this;
        },
        getDados() { return this._dados; },
        onAdd(map) {
            this._canvas = L.DomUtil.create('canvas', 'clientes-canvas leaflet-zoom-hide');
            this._canvas.style.pointerEvents = 'none';
            this._canvas.style.position = 'absolute';
            this.getPane().appendChild(this._canvas);
            map.on('moveend zoomend resize viewreset', this._redesenhar, this);
            map.on('click', this._aoClicar, this);
            map.on('mousemove', this._aoMover, this);
            map.on('mouseout', this._fecharDica, this);
            this._redesenhar();
        },
        onRemove(map) {
            map.off('moveend zoomend resize viewreset', this._redesenhar, this);
            map.off('click', this._aoClicar, this);
            map.off('mousemove', this._aoMover, this);
            map.off('mouseout', this._fecharDica, this);
            this._fecharDica();
            L.DomUtil.remove(this._canvas);
            this._canvas = null;
        },
        _redesenhar() {
            const map = this._map;
            if (!map || !this._canvas) return;
            const size = map.getSize();
            const p = this.options.padding;
            const min = map.containerPointToLayerPoint([-size.x * p, -size.y * p]).round();
            const w = Math.round(size.x * (1 + 2 * p));
            const h = Math.round(size.y * (1 + 2 * p));
            const dpr = window.devicePixelRatio || 1;
            const cv = this._canvas;
            cv.width = w * dpr; cv.height = h * dpr;
            cv.style.width = w + 'px'; cv.style.height = h + 'px';
            L.DomUtil.setPosition(cv, min);
            const ctx = cv.getContext('2d');
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.clearRect(0, 0, w, h);

            const z = map.getZoom();
            let s = z >= 17 ? 9 : z >= 15 ? 7 : z >= 13 ? 5 : 3;
            this._tam = s;
            const llb = L.latLngBounds(map.layerPointToLatLng(min), map.layerPointToLatLng(min.add([w, h])));
            const sul = llb.getSouth(), norte = llb.getNorth(), oeste = llb.getWest(), leste = llb.getEast();

            // 1) só os pontos dentro da área visível (+ margem) são projetados
            const vx = [], vy = [], vi = [];
            const d = this._dados;
            for (let i = 0; i < d.length; i++) {
                const c = d[i];
                const lat = c.latitude, lng = c.longitude;
                if (lat < sul || lat > norte || lng < oeste || lng > leste) continue;   // fora da tela: nem projeta
                const lp = map.latLngToLayerPoint([lat, lng]);
                vx.push(lp.x); vy.push(lp.y); vi.push(i);
            }
            // 2) desenho em lotes: um único path gigante deixa o canvas MUITO lento (segundos);
            //    lotes de 250 desenham 30 mil casinhas em poucos ms. Com muitos pontos na tela, vira bolinha.
            const bolinha = s <= 3 || vx.length > 8000;
            if (bolinha && s > 3) { s = 3; this._tam = 3; }
            ctx.strokeStyle = this.options.cor;
            ctx.globalAlpha = 0.75;
            ctx.lineWidth = s >= 7 ? 1.8 : 1.3;
            ctx.lineJoin = 'round';
            const LOTE = 250;
            for (let ini = 0; ini < vx.length; ini += LOTE) {
                ctx.beginPath();
                const fim = Math.min(ini + LOTE, vx.length);
                for (let k = ini; k < fim; k++) {
                    const x = vx[k] - min.x, y = vy[k] - min.y;
                    if (bolinha) { ctx.moveTo(x + s, y); ctx.arc(x, y, s, 0, Math.PI * 2); continue; }
                    // casinha (só contorno), com a base no ponto
                    ctx.moveTo(x, y - 2 * s);
                    ctx.lineTo(x + s, y - 1.1 * s);
                    ctx.lineTo(x + 0.75 * s, y - 1.1 * s);
                    ctx.lineTo(x + 0.75 * s, y);
                    ctx.lineTo(x - 0.75 * s, y);
                    ctx.lineTo(x - 0.75 * s, y - 1.1 * s);
                    ctx.lineTo(x - s, y - 1.1 * s);
                    ctx.closePath();
                }
                ctx.stroke();
            }
            this._vx = vx; this._vy = vy; this._vi = vi;
        },
        _maisProximo(lp) {
            const s = this._tam;
            const lim = (s + 6) * (s + 6);
            let melhor = -1, dMin = lim;
            const cx = lp.x, cy = lp.y + (s > 3 ? s : 0);   // a casinha é desenhada ACIMA do ponto: compara o mouse com o centro dela
            for (let k = 0; k < this._vx.length; k++) {
                const dx = this._vx[k] - cx, dy = this._vy[k] - cy;
                const d2 = dx * dx + dy * dy;
                if (d2 <= dMin) { dMin = d2; melhor = this._vi[k]; }
            }
            return melhor >= 0 ? this._dados[melhor] : null;
        },
        _aoClicar(e) {
            if (typeof _modoIA !== 'undefined' && _modoIA) return;   // modo da IA ativo: o clique é dele
            const c = this._maisProximo(e.layerPoint);
            if (!c) return;
            this._fecharDica();
            L.popup({ offset: [0, -this._tam * 1.5] }).setLatLng([c.latitude, c.longitude]).setContent(popupCliente(c)).openOn(this._map);
        },
        _aoMover(e) {
            this._ultimoPonto = e.layerPoint;          // guarda sempre a posição mais recente do mouse
            if (this._raf) return;                     // e processa no máximo 1x por quadro
            this._raf = requestAnimationFrame(() => {
                this._raf = null;
                if (!this._map || !this._ultimoPonto) return;
                const c = this._maisProximo(this._ultimoPonto);
                const cont = this._map.getContainer();
                if (!c) { this._fecharDica(); return; }
                if (!(typeof _modoIA !== 'undefined' && _modoIA)) { cont.style.cursor = 'pointer'; this._cursor = true; }
                if (this._dicaDe === c) return;
                this._dicaDe = c;
                if (!this._dica) this._dica = L.tooltip({ direction: 'top', className: 'cliente-dica' });
                this._dica.setLatLng([c.latitude, c.longitude]).setContent(esc(tituloCliente(c)));
                this._dica.options.offset = [0, -this._tam * 2];
                if (!this._map.hasLayer(this._dica)) this._dica.addTo(this._map);
            });
        },
        _fecharDica() {
            if (this._dica && this._map && this._map.hasLayer(this._dica)) this._map.removeLayer(this._dica);
            this._dicaDe = null;
            if (this._cursor && this._map) { this._map.getContainer().style.cursor = ''; this._cursor = false; }
        }
    });

    const casasClientes = new CamadaCasasCanvas();
    const poligonosClientes = L.layerGroup();
    const camadaClientes = L.layerGroup([casasClientes, poligonosClientes]);
    const camadaCeos = L.featureGroup();
    let qtdClientes = 0;        // clientes exibidos (do CEP do roteiro ou das CEOS escolhidas)
    let totalClientes = 0;      // clientes na base inteira
    let cepClientes = '';       // CEP que está sendo exibido
    let seqClientes = 0;        // descarta respostas antigas quando o usuário troca de logradouro
    let qtdCeos = 0;
    let visClientes = localStorage.getItem('clientesVisivel') !== '0';
    let visCeos = localStorage.getItem('ceosVisivel') !== '0';

    // ---------- Modo CEOS (chat da IA) ----------
    let ceosLista = [];         // { id, nome, cor, poly, bbox, geometria, estiloOriginal }
    let versaoCeos = 0;         // muda a cada recarga dos polígonos (invalida o cruzamento cliente × CEOS)
    let cacheTodos = null;      // todos os clientes (carregado só no modo CEOS)
    let modoCeos = null;        // { sel: Set<id>, fora: bool, painel, qtdEl }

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
            chip.title = modoCeos
                ? `Modo CEOS (chat da IA) • ${totalClientes.toLocaleString('pt-BR')} na base`
                : cepClientes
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
    const fmtCep = (c) => (c ? String(c).replace(/^(\d{5})(\d{3})$/, '$1-$2') : '-');
    const tituloCliente = (c) => [c.id_cliente, c.cliente].filter(v => v != null && v !== '').join(' — ') || 'Cliente';
    function popupCliente(c) {
        const nomesCeos = (c._ceos && c._ceos.length)
            ? c._ceos.map(id => (ceosLista.find(x => x.id === id) || {}).nome || '').filter(Boolean).map(n => esc(n).replace(/\r?\n/g, ' ')).join('<br>')
            : (c._ceos ? 'Fora de CEOS' : '');
        return `<strong>Cliente</strong><br>` +
            `<b>ID:</b> ${esc(c.id_cliente || '-')}<br>` +
            `<b>Cliente:</b> ${esc(c.cliente || '-')}<br>` +
            `<b>CEP:</b> ${esc(fmtCep(c.cep))}<br>` +
            (nomesCeos ? `<b>CEOS:</b> ${nomesCeos}<br>` : '') +
            `<small>${Number(c.latitude).toFixed(7)}, ${Number(c.longitude).toFixed(7)}</small>`;
    }

    function desenharClientes(linhas, opcoes = {}) {
        const validos = linhas.filter(c => c.latitude != null && c.longitude != null);
        casasClientes.setDados(validos);
        poligonosClientes.clearLayers();
        // contorno tracejado dos clientes vindos de KML com polígono (só em volumes pequenos, para não pesar)
        if (opcoes.poligonos !== false && validos.length <= 2000) {
            validos.forEach(c => {
                if (Array.isArray(c.poligono) && c.poligono.length) {
                    poligonosClientes.addLayer(L.polygon(c.poligono, {
                        pane: 'clientesPolyPane', interactive: false,
                        color: '#9333ea', weight: 1.5, opacity: 0.7, dashArray: '4 4', fill: false
                    }));
                }
            });
        }
        qtdClientes = validos.length;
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
        if (modoCeos) return;                    // modo CEOS ignora o CEP do roteiro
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
        ceosLista = [];
        versaoCeos++;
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
            ceosLista.push({
                id: p.id, nome: p.nome || ('CEOS ' + p.id), geometria: p.geometria, poly,
                cor: /^#[0-9a-f]{6}$/i.test(p.cor_preenchimento || '') ? p.cor_preenchimento : '#22c55e',
                bbox: bboxGeometria(p.geometria),
                estiloOriginal: { weight: poly.options.weight, opacity: poly.options.opacity, fillOpacity: poly.options.fillOpacity }
            });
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
    // MODO CEOS (CHAT DA IA)
    // Ignora o CEP do roteiro e mostra os clientes das CEOS marcadas (e/ou os "fora de CEOS").
    // Todos os clientes são baixados uma vez (só as colunas leves, em páginas paralelas) e
    // cruzados com os polígonos no navegador (bbox + ponto-no-polígono), o que é instantâneo
    // mesmo com dezenas de milhares de pontos. O desenho usa a camada em canvas acima.
    // ============================================
    function bboxGeometria(geo) {
        let s = 90, n = -90, o = 180, l = -180;
        (geo || []).forEach(poly => (poly[0] || []).forEach(([lat, lng]) => {
            if (lat < s) s = lat; if (lat > n) n = lat; if (lng < o) o = lng; if (lng > l) l = lng;
        }));
        return { s, n, o, l };
    }
    function pontoNoAnel(lat, lng, anel) {
        let dentro = false;
        for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) {
            const yi = anel[i][0], xi = anel[i][1], yj = anel[j][0], xj = anel[j][1];
            if (((yi > lat) !== (yj > lat)) && (lng < (xj - xi) * (lat - yi) / (yj - yi) + xi)) dentro = !dentro;
        }
        return dentro;
    }
    function pontoNaCeos(lat, lng, c) {
        const b = c.bbox;
        if (lat < b.s || lat > b.n || lng < b.o || lng > b.l) return false;
        return c.geometria.some(poly => pontoNoAnel(lat, lng, poly[0]) && !poly.slice(1).some(furo => pontoNoAnel(lat, lng, furo)));
    }

    async function carregarTodosClientes() {
        if (cacheTodos) return cacheTodos;
        await contarTotalClientes();
        const colunas = 'id, id_cliente, cliente, cep, latitude, longitude';
        const PAG = 1000, PARALELO = 4;
        const paginas = Math.max(1, Math.ceil(totalClientes / PAG));
        const out = new Array(paginas);
        for (let i = 0; i < paginas; i += PARALELO) {
            const lote = [];
            for (let k = i; k < Math.min(i + PARALELO, paginas); k++) {
                lote.push(sb().from('clientes_mapa').select(colunas).order('id', { ascending: true })
                    .range(k * PAG, k * PAG + PAG - 1)
                    .then(({ data, error }) => { if (error) throw error; out[k] = data || []; }));
            }
            await Promise.all(lote);
            if (modoCeos && modoCeos.statusEl) modoCeos.statusEl.textContent = `Carregando clientes... ${Math.min((i + PARALELO) * PAG, totalClientes).toLocaleString('pt-BR')} de ${totalClientes.toLocaleString('pt-BR')}`;
        }
        cacheTodos = out.flat().filter(c => c.latitude != null && c.longitude != null);
        cacheTodos._versaoCeos = -1;
        return cacheTodos;
    }

    // Cruza cada cliente com as CEOS (só refaz se os polígonos mudaram)
    function cruzarClientesCeos() {
        if (!cacheTodos || cacheTodos._versaoCeos === versaoCeos) return;
        for (let i = 0; i < cacheTodos.length; i++) {
            const c = cacheTodos[i];
            const ids = [];
            for (let k = 0; k < ceosLista.length; k++) if (pontoNaCeos(c.latitude, c.longitude, ceosLista[k])) ids.push(ceosLista[k].id);
            c._ceos = ids;
        }
        cacheTodos._versaoCeos = versaoCeos;
    }

    function contagemPorCeos() {
        const cont = new Map(ceosLista.map(c => [c.id, 0]));
        let fora = 0;
        cacheTodos.forEach(c => { if (!c._ceos.length) fora++; else c._ceos.forEach(id => cont.set(id, (cont.get(id) || 0) + 1)); });
        return { cont, fora };
    }

    function salvarSelecaoCeos() {
        if (!modoCeos) return;
        localStorage.setItem('ceosSelecao', JSON.stringify({ sel: [...modoCeos.sel], fora: modoCeos.fora }));
    }

    function destacarCeosSelecionadas() {
        ceosLista.forEach(c => {
            const o = c.estiloOriginal;
            if (!modoCeos) { c.poly.setStyle(o); return; }
            const on = modoCeos.sel.has(c.id);
            c.poly.setStyle(on
                ? { weight: 3, opacity: 1, fillOpacity: o.fillOpacity }
                : { weight: 1, opacity: 0.35, fillOpacity: Math.min(0.08, o.fillOpacity) });
        });
    }

    function aplicarFiltroCeos() {
        if (!modoCeos || !cacheTodos) return;
        const { sel, fora } = modoCeos;
        const pts = cacheTodos.filter(c => (c._ceos.length ? c._ceos.some(id => sel.has(id)) : fora));
        desenharClientes(pts, { poligonos: false });
        destacarCeosSelecionadas();
        if (modoCeos.qtdEl) modoCeos.qtdEl.textContent = pts.length.toLocaleString('pt-BR');
        salvarSelecaoCeos();
    }

    function desativarPainelCeos(painel) {
        if (!painel) return;
        painel.classList.add('ceos-painel-encerrado');
        painel.querySelectorAll('input, button').forEach(el => { el.disabled = true; });
    }

    function marcarBotaoCeos(ativo) {
        document.querySelectorAll('#iaModes .ia-mode[data-modo="ceos"]').forEach(b => b.classList.toggle('ceos-ativo', ativo));
    }

    async function iniciarModoCeos() {
        if (typeof abrirChatIA === 'function') abrirChatIA();
        const falar = (html) => (typeof escreverMensagemIA === 'function' ? escreverMensagemIA(html, 300) : toast('CEOS', html));
        if (!temSupabase()) { falar('Não consegui conectar ao Supabase. Recarregue a página (Ctrl+F5).'); return; }
        if (!ceosLista.length) await carregarCeos();
        if (!ceosLista.length) { falar('Ainda não há polígonos CEOS. Importe o KML no <strong>campo 9</strong> e tente de novo.'); return; }
        if (typeof iaMensagemInterativa !== 'function') return;

        // se já havia um painel CEOS aberto, ele é substituído por este
        const anterior = modoCeos;
        if (anterior) desativarPainelCeos(anterior.painel);

        let salvo = {};
        try { salvo = JSON.parse(localStorage.getItem('ceosSelecao') || '{}'); } catch (e) { salvo = {}; }
        const idsValidos = new Set(ceosLista.map(c => c.id));
        modoCeos = {
            sel: anterior ? anterior.sel : new Set((salvo.sel || []).filter(id => idsValidos.has(id))),
            fora: anterior ? anterior.fora : !!salvo.fora
        };
        marcarBotaoCeos(true);
        visClientes = true;
        localStorage.setItem('clientesVisivel', '1');
        aplicarVisibilidade();

        const painel = iaMensagemInterativa(`
            <div class="ia-card-title">🗺️ Visualizar por CEOS</div>
            <small>O CEP do roteiro é ignorado. Marque as CEOS que quer ver no mapa.</small>
            <div class="ceos-status" data-status>Carregando clientes...</div>`);
        modoCeos.painel = painel;
        modoCeos.statusEl = painel.querySelector('[data-status]');

        try {
            await carregarTodosClientes();
            cruzarClientesCeos();
        } catch (err) {
            console.error('[CEOS] erro ao carregar clientes:', err);
            modoCeos.statusEl.textContent = 'Erro ao carregar os clientes: ' + (err.message || err);
            avisoLeitura('clientes', err);
            return;
        }
        if (!modoCeos || modoCeos.painel !== painel) return;   // usuário encerrou/reabriu no meio

        const { cont, fora } = contagemPorCeos();
        const ordenadas = [...ceosLista].sort((a, b) => String(a.nome).localeCompare(String(b.nome), 'pt', { numeric: true }));
        const itens = ordenadas.map(c => `
            <label class="ceos-item">
                <input type="checkbox" data-id="${c.id}" ${modoCeos.sel.has(c.id) ? 'checked' : ''}>
                <span class="ceos-cor" style="background:${c.cor}"></span>
                <span class="ceos-nome">${esc(c.nome).replace(/\r?\n/g, ' · ')}</span>
                <span class="ceos-qtd">${(cont.get(c.id) || 0).toLocaleString('pt-BR')}</span>
            </label>`).join('');

        painel.innerHTML = `
            <div class="ia-card-title">🗺️ Visualizar por CEOS</div>
            <small>O CEP do roteiro é ignorado. Marque as CEOS que quer ver no mapa.</small>
            <div class="ia-stats">
                <span class="ia-stat">Na base <strong>${cacheTodos.length.toLocaleString('pt-BR')}</strong></span>
                <span class="ia-stat ia-stat-destaque">No mapa <strong data-qtd>0</strong></span>
            </div>
            <label class="ceos-item ceos-todas"><input type="checkbox" data-todas> <strong>Todas as CEOS</strong></label>
            <div class="ceos-lista">${itens}</div>
            <label class="ceos-item ceos-fora">
                <input type="checkbox" data-fora ${modoCeos.fora ? 'checked' : ''}>
                <span class="ceos-cor ceos-cor-fora"></span>
                <span class="ceos-nome">Fora de CEOS</span>
                <span class="ceos-qtd">${fora.toLocaleString('pt-BR')}</span>
            </label>
            <div class="ia-msg-actions">
                <button class="ia-btn ia-btn-secondary" data-acao="centralizar" type="button">🎯 Centralizar</button>
                <button class="ia-btn ia-btn-secondary" data-acao="encerrar" type="button">Voltar ao CEP</button>
            </div>`;
        modoCeos.qtdEl = painel.querySelector('[data-qtd]');
        if (typeof iaChatBody !== 'undefined' && iaChatBody) iaChatBody.scrollTop = iaChatBody.scrollHeight;

        const chkTodas = painel.querySelector('[data-todas]');
        const chkItens = [...painel.querySelectorAll('input[data-id]')];
        const sincTodas = () => { chkTodas.checked = chkItens.length > 0 && chkItens.every(i => i.checked); };
        sincTodas();

        let agendado = null;
        const reaplicar = () => {           // agrupa vários cliques seguidos num redesenho só
            if (agendado) return;
            agendado = requestAnimationFrame(() => { agendado = null; aplicarFiltroCeos(); });
        };
        chkItens.forEach(inp => inp.addEventListener('change', () => {
            const id = Number(inp.dataset.id);
            if (inp.checked) modoCeos.sel.add(id); else modoCeos.sel.delete(id);
            sincTodas();
            reaplicar();
        }));
        chkTodas.addEventListener('change', () => {
            chkItens.forEach(inp => {
                inp.checked = chkTodas.checked;
                const id = Number(inp.dataset.id);
                if (chkTodas.checked) modoCeos.sel.add(id); else modoCeos.sel.delete(id);
            });
            reaplicar();
        });
        painel.querySelector('[data-fora]').addEventListener('change', (e) => { modoCeos.fora = e.target.checked; reaplicar(); });
        painel.querySelector('[data-acao="centralizar"]').addEventListener('click', () => centralizarClientesVisiveis());
        painel.querySelector('[data-acao="encerrar"]').addEventListener('click', () => {
            if (typeof escreverMensagemUser === 'function') escreverMensagemUser('Voltar ao CEP');
            encerrarModoCeos();
        });

        aplicarFiltroCeos();
        if (!modoCeos.sel.size && !modoCeos.fora) {
            falar('Marque uma ou mais CEOS (ou <strong>Fora de CEOS</strong>) para mostrar os clientes no mapa.');
        }
    }

    function encerrarModoCeos(silencioso) {
        if (!modoCeos) return;
        desativarPainelCeos(modoCeos.painel);
        modoCeos = null;
        marcarBotaoCeos(false);
        destacarCeosSelecionadas();
        cepClientes = '';
        desenharClientes([]);
        carregarClientes();
        if (!silencioso && typeof escreverMensagemIA === 'function') {
            escreverMensagemIA('Voltei para a visualização por <strong>CEP do roteiro</strong>: só aparecem os clientes do CEP do logradouro escolhido.', 300);
        }
    }

    function centralizarClientesVisiveis() {
        const d = casasClientes.getDados();
        if (!d.length) { toast('Nada para mostrar', 'Nenhum cliente visível no momento.', 'warning'); return; }
        let s = 90, n = -90, o = 180, l = -180;
        d.forEach(c => { if (c.latitude < s) s = c.latitude; if (c.latitude > n) n = c.latitude; if (c.longitude < o) o = c.longitude; if (c.longitude > l) l = c.longitude; });
        map.fitBounds([[s, o], [n, l]], { padding: [30, 30], maxZoom: 17 });
    }

    // "CEOS", "ver ceos", "modo ceos", "ceo", "ceso"... (tolera erros de digitação, igual ao IBGE)
    function intencaoCeos(txt) {
        const n = String(txt || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
        if (!n) return false;
        if (n.replace(/\s/g, '').includes('ceos')) return true;
        const dist = typeof _distEdicao === 'function' ? _distEdicao : null;
        return !!dist && n.split(' ').some(t => t.length >= 3 && t.length <= 5 && t !== 'caso' && dist(t, 'ceos') <= 1);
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

    // Envia os clientes em lotes (o Supabase corta chamadas da API que passam de ~8 s).
    // 1) inicia um lote  2) manda pedaços de 5 mil para o rascunho  3) publica: troca a base de uma vez.
    // Se falhar antes do passo 3, a base atual não é tocada.
    async function enviarClientesEmLotes(validos, progresso) {
        const TAM = 5000;
        const { data: lote, error: e1 } = await sb().rpc('clientes_lote_iniciar');
        if (e1) {
            if (/clientes_lote_iniciar|function .* does not exist|PGRST202/i.test((e1.message || '') + (e1.code || ''))) {
                throw new Error('Rode o SQL clientes_upload_lotes.sql no Supabase antes de importar.');
            }
            throw e1;
        }
        let enviados = 0;
        for (let i = 0; i < validos.length; i += TAM) {
            const pedaco = validos.slice(i, i + TAM);
            let tentativa = 0;
            for (;;) {
                const { error } = await sb().rpc('clientes_lote_inserir', { p_lote: lote, p_dados: pedaco });
                if (!error) break;
                if (++tentativa >= 3) throw error;              // até 3 tentativas por lote (rede instável)
                await new Promise(r => setTimeout(r, 1500 * tentativa));
            }
            enviados += pedaco.length;
            progresso(`Enviando... ${enviados.toLocaleString('pt-BR')} de ${validos.length.toLocaleString('pt-BR')} cliente(s)`);
        }
        progresso('Publicando a nova base de clientes...');
        const { data: gravados, error: e3 } = await sb().rpc('clientes_lote_publicar', { p_lote: lote });
        if (e3) throw e3;
        return gravados;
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
            const gravados = await enviarClientesEmLotes(validos, (txt) => { status.textContent = txt; });

            let msg = `${gravados} cliente(s) gravado(s).`;
            if (invalidas.length) msg += ` ${invalidas.length} linha(s) com coordenada inválida ignorada(s): ${invalidas.slice(0, 15).join(', ')}${invalidas.length > 15 ? '...' : ''}.`;
            if (semGeo) msg += ` ${semGeo} item(ns) do KML sem ponto/polígono ignorado(s).`;
            if (semCep) msg += ` ${semCep} cliente(s) sem CEP (não aparecem no mapa).`;
            status.textContent = msg;
            toast('Clientes importados', `${gravados} cliente(s) no mapa.`, 'success');
            $('clientesFile').value = '';

            cacheTodos = null;                       // a base mudou: o modo CEOS recarrega tudo
            await contarTotalClientes();
            atualizarResumoBases();
            if (modoCeos) { await iniciarModoCeos(); return; }
            await carregarClientes();
            visClientes = true;
            localStorage.setItem('clientesVisivel', '1');
            aplicarVisibilidade();
            if (cepClientes) centralizarClientesVisiveis();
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

            if (modoCeos) {
                encerrarModoCeos(true);
                if (typeof escreverMensagemIA === 'function') escreverMensagemIA('Os polígonos CEOS foram substituídos. Clique em <strong>CEOS</strong> de novo para escolher as novas.', 300);
            }
            await carregarCeos();
            atualizarResumoBases();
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
        if (!cepClientes && !modoCeos) { toast('Clientes', 'Escolha um logradouro nos passos 1 e 2 (ou use o modo CEOS no chat da IA).', 'warning'); return; }
        centralizarClientesVisiveis();
    });
    $('ceosCentralizarBtn')?.addEventListener('click', () => {
        if (!visCeos) { visCeos = true; localStorage.setItem('ceosVisivel', '1'); aplicarVisibilidade(); }
        centralizar(camadaCeos);
    });

    // ============================================
    // RESUMO DAS BASES (painéis 8 e 9 + dica no cabeçalho do card)
    // "Base atual: 56.000 clientes • 1.200 sem CEP • importada em 21/12/2026 16:40"
    // Usa o histórico importacoes_log (melhorias_dados.sql); sem ele, cai para a data do registro mais novo.
    // ============================================
    const fmtData = (iso) => (iso
        ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
        : '');
    const fmtN = (n) => Number(n || 0).toLocaleString('pt-BR');

    async function ultimaImportacao(tipo, tabela) {
        try {
            const { data, error } = await sb().from('importacoes_log').select('registros, sem_cep, criado_em')
                .eq('tipo', tipo).order('criado_em', { ascending: false }).limit(1);
            if (!error && data && data.length) return data[0];
        } catch (e) { /* tabela de histórico ainda não criada */ }
        try {
            const { data, error } = await sb().from(tabela).select('criado_em').order('criado_em', { ascending: false }).limit(1);
            if (!error && data && data.length) return { criado_em: data[0].criado_em };
        } catch (e) { /* sem acesso */ }
        return null;
    }

    async function atualizarResumoBases() {
        if (!temSupabase()) return;
        try {
            await contarTotalClientes();
            let semCep = null;
            try {
                const { count, error } = await sb().from('clientes_mapa').select('id', { count: 'exact', head: true }).is('cep', null);
                if (!error) semCep = count;
            } catch (e) { /* informativo */ }
            const [impC, impO] = await Promise.all([
                ultimaImportacao('clientes', 'clientes_mapa'),
                ultimaImportacao('ceos', 'ceos_poligonos')
            ]);

            if ($('clientesResumo')) {
                $('clientesResumo').textContent = totalClientes
                    ? `Base atual: ${fmtN(totalClientes)} cliente(s)` +
                      (semCep ? ` • ${fmtN(semCep)} sem CEP (não aparecem no filtro por CEP)` : '') +
                      (impC && impC.criado_em ? ` • importada em ${fmtData(impC.criado_em)}` : '')
                    : 'Base atual: nenhum cliente importado.';
            }
            if ($('clientesHint')) $('clientesHint').textContent = totalClientes ? `${fmtN(totalClientes)} clientes` : 'xlsx • kml';

            if ($('ceosResumo')) {
                $('ceosResumo').textContent = qtdCeos
                    ? `Base atual: ${fmtN(qtdCeos)} polígono(s)` + (impO && impO.criado_em ? ` • importada em ${fmtData(impO.criado_em)}` : '')
                    : 'Base atual: nenhum polígono importado.';
            }
            if ($('ceosHint')) $('ceosHint').textContent = qtdCeos ? `${fmtN(qtdCeos)} polígonos` : 'kml • kmz';
            atualizarContadores();
        } catch (err) {
            console.warn('[RESUMO] não foi possível montar o resumo das bases:', err);
        }
    }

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
        carregarCeos().then(atualizarResumoBases);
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

    // Gancho no chat da IA: botão "CEOS" (data-modo="ceos") e comando digitado "CEOS".
    // Também sem alterar o script.js: embrulha executarModoIA e processarComandoChatIA.
    if (typeof NOMES_MODO_IA === 'object' && NOMES_MODO_IA) NOMES_MODO_IA.ceos = 'Visualizar por CEOS';
    if (typeof window.executarModoIA === 'function') {
        const originalModo = window.executarModoIA;
        window.executarModoIA = function (modo) {
            const r = originalModo.apply(this, arguments);   // encerra marcações de outros modos, como sempre
            if (modo === 'ceos') iniciarModoCeos();
            return r;
        };
    }
    if (typeof window.processarComandoChatIA === 'function') {
        const originalCmd = window.processarComandoChatIA;
        window.processarComandoChatIA = function (txt) {
            if (intencaoCeos(txt)) {
                if (typeof escreverMensagemUser === 'function') escreverMensagemUser(txt);
                iniciarModoCeos();
                return;
            }
            return originalCmd.apply(this, arguments);
        };
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciarClientesCeos);
    else iniciarClientesCeos();
})();

// ============================================
// CAMPOS 8 E 9 — VISUALIZAÇÃO DE CLIENTES E KML CEOS
// Arquivo novo, carregado depois de script.js.
// Usa as globais do script.js: map, supabaseClient, escapeHtml, showToast, usuarioEhAdm, XLSX, JSZip.
//
// 7. Clientes: planilha (ID, CLIENTE, CEP, COORDENADAS) ou KML/KMZ → public.clientes_mapa
//    Aparecem como casinhas roxas (só o contorno, translúcidas).
//    Igual ao IBGE: só aparecem os clientes do CEP do logradouro escolhido no roteiro (passos 1 e 2).
// 8. KML CEOS: KML/KMZ de polígonos → public.ceos_poligonos, desenhados com a cor do próprio KML.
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
    // [NOVO] "Carimbo" da casinha: o mesmo desenho do IBGE (houseSVG do script.js), pintado de roxo.
    //  normal = roxo (o canvas aplica a transparência); marcada = amarela, igual à marcação do IBGE.
    const _CASA_PATH = 'M16 1 L1 15 L1 17 L5 17 L5 33 L12 33 L12 24 L20 24 L20 33 L27 33 L27 17 L31 17 L31 15 Z';
    const _carimbos = {};
    function carimboCasa(w, h, marcada, dpr) {
        const chave = [w, h, marcada ? 1 : 0, dpr].join('|');
        if (_carimbos[chave]) return _carimbos[chave];
        const cv = document.createElement('canvas');
        cv.width = Math.ceil(w * dpr); cv.height = Math.ceil(h * dpr);
        const ctx = cv.getContext('2d');
        ctx.scale(cv.width / 32, cv.height / 42);             // viewBox do houseSVG: 32 x 42
        const corpo = new Path2D(_CASA_PATH);
        ctx.fillStyle = marcada ? '#facc15' : '#a855f7';
        ctx.strokeStyle = marcada ? '#b45309' : '#581c87';
        ctx.lineWidth = 1.6; ctx.lineJoin = 'round';
        ctx.fill(corpo); ctx.stroke(corpo);
        ctx.fillRect(7, 5, 4, 7); ctx.strokeRect(7, 5, 4, 7);   // chaminé
        ctx.fillStyle = 'rgba(0,0,0,0.25)';
        ctx.beginPath(); ctx.ellipse(16, 41, 9, 1.2, 0, 0, Math.PI * 2); ctx.fill();   // sombra
        _carimbos[chave] = cv;
        return cv;
    }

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
            // [ALTERADO] mesma casinha do IBGE (14x18 px no zoom alto), menor ao afastar
            let s = z >= 17 ? 9 : z >= 15 ? 7 : z >= 13 ? 5 : 3;   // s = metade da altura da casinha
            this._tam = s;
            const llb = L.latLngBounds(map.layerPointToLatLng(min), map.layerPointToLatLng(min.add([w, h])));
            const sul = llb.getSouth(), norte = llb.getNorth(), oeste = llb.getWest(), leste = llb.getEast();

            // 1) só os pontos dentro da área visível (+ margem) são projetados
            const vx = [], vy = [], vi = [];
            const d = this._dados;
            for (let i = 0; i < d.length; i++) {
                const c = d[i];
                if (c._usado) continue;                      // [NOVO] já virou survey: some do mapa (igual ao IBGE)
                const lat = c.latitude, lng = c.longitude;
                if (lat < sul || lat > norte || lng < oeste || lng > leste) continue;   // fora da tela: nem projeta
                const lp = map.latLngToLayerPoint([lat, lng]);
                vx.push(lp.x); vy.push(lp.y); vi.push(i);
            }
            // 2) [ALTERADO] cada casinha é um "carimbo" pronto (mesmo desenho da casinha do IBGE, em roxo
            //    translúcido); carimbar milhares de imagens no canvas leva poucos ms.
            //    Com muitos pontos na tela (ou zoom muito afastado), vira bolinha.
            const bolinha = s <= 3 || vx.length > 8000;
            if (bolinha && s > 3) { s = 3; this._tam = 3; }
            if (bolinha) {
                ctx.fillStyle = this.options.cor;
                ctx.globalAlpha = 0.55;
                const LOTE = 250;
                for (let ini = 0; ini < vx.length; ini += LOTE) {
                    ctx.beginPath();
                    const fim = Math.min(ini + LOTE, vx.length);
                    for (let k = ini; k < fim; k++) {
                        const x = vx[k] - min.x, y = vy[k] - min.y;
                        ctx.moveTo(x + s, y); ctx.arc(x, y, s, 0, Math.PI * 2);
                    }
                    ctx.fill();
                }
            } else {
                const hh = 2 * s, ww = Math.round(hh * 14 / 18);
                const normal = carimboCasa(ww, hh, false, dpr), marcada = carimboCasa(ww, hh, true, dpr);
                const marcadas = [];
                ctx.globalAlpha = 0.6;
                for (let k = 0; k < vx.length; k++) {
                    if (d[vi[k]]._marcado) { marcadas.push(k); continue; }
                    ctx.drawImage(normal, vx[k] - min.x - ww / 2, vy[k] - min.y - hh, ww, hh);
                }
                ctx.globalAlpha = 1;                          // marcadas (amarelas) por cima, sem transparência
                marcadas.forEach(k => ctx.drawImage(marcada, vx[k] - min.x - ww / 2, vy[k] - min.y - hh, ww, hh));
            }
            ctx.globalAlpha = 1;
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
            if (selCli) return;   // [NOVO] marcação de clientes: o clique é tratado em iniciarCadastroClientes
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
                if (!(typeof _modoIA !== 'undefined' && _modoIA) || (_modoIA === 'clientes' && selCli && !selCli.modoLinha)) { cont.style.cursor = 'pointer'; this._cursor = true; }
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

    // ---------- [NOVO] Cadastro de clientes (chat da IA, igual ao "Verificar IBGE") ----------
    let selCli = null;          // marcação em andamento: { sel: Set<cliente>, modoLinha, ... }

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
        if (selCli && !opcoes.manterMarcacao) encerrarCadastroClientes(true);   // [NOVO] trocou o que está no mapa
        marcarUsados(validos);                                                  // [NOVO] já cadastrados somem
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
        if (!ceosLista.length) { falar('Ainda não há polígonos CEOS. Importe o KML no <strong>campo 8</strong> e tente de novo.'); return; }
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
    // [NOVO] CADASTRAR CLIENTES (chat da IA) — igual ao "Verificar IBGE", mas com as casinhas roxas.
    // Marca clicando ou passando uma linha e cria os surveys conforme o roteiro selecionado,
    // aproveitando as coordenadas do cliente. Fachada: a do IBGE mais próxima (até 15 m) ou "SN".
    // ============================================
    const chaveCliente = (c) => 'cli_' + c.id;

    function marcarUsados(lista) {
        const usadas = new Set((typeof surveysMemoria !== 'undefined' ? surveysMemoria : [])
            .filter(s => s && s._clienteChave).map(s => s._clienteChave));
        (lista || casasClientes.getDados()).forEach(c => { c._usado = usadas.has(chaveCliente(c)); });
    }
    function atualizarUsados() {
        marcarUsados();
        if (selCli) [...selCli.sel].filter(c => c._usado).forEach(c => { selCli.sel.delete(c); c._marcado = false; });
        casasClientes.setDados(casasClientes.getDados());
        if (selCli) selCli.atualizar();
    }
    const clientesLivres = () => casasClientes.getDados().filter(c => !c._usado);

    function fachadaIbgeProxima(c) {
        const grupos = (typeof _ibgeGrupos !== 'undefined' && Array.isArray(_ibgeGrupos)) ? _ibgeGrupos : [];
        let melhor = null, dmin = 15;
        grupos.forEach(g => {
            const d = Math.hypot((g.lat - c.latitude) * 110540, (g.lng - c.longitude) * 111320 * Math.cos(c.latitude * Math.PI / 180));
            if (d <= dmin) { dmin = d; melhor = g; }
        });
        return melhor ? String(melhor.fachada == null ? '' : melhor.fachada).trim() : '';
    }

    function encerrarCadastroClientes(silencioso) {
        const S = selCli;
        if (!S) return;
        selCli = null;
        if (S.onDomClick) map.getContainer().removeEventListener('click', S.onDomClick, true);
        if (S.modoLinha) map.getContainer().style.cursor = '';
        if (S.linhas) map.removeLayer(S.linhas);
        S.painelEl && S.painelEl.remove();
        S.perguntaEl && S.perguntaEl.remove();
        S.zonaEl && S.zonaEl.remove();
        casasClientes.getDados().forEach(c => { c._marcado = false; });
        casasClientes.setDados(casasClientes.getDados());
        if (typeof _modoIA !== 'undefined' && _modoIA === 'clientes' && typeof definirModoIA === 'function') definirModoIA(null);
        if (!silencioso && typeof escreverMensagemIA === 'function') {
            escreverMensagemIA('Tudo bem! As casinhas roxas dos clientes continuam no mapa só para consulta.', 300);
        }
    }

    async function iniciarCadastroClientes() {
        if (typeof abrirChatIA === 'function') abrirChatIA();
        const falar = (html) => (typeof escreverMensagemIA === 'function' ? escreverMensagemIA(html, 300) : toast('Clientes', html));
        encerrarCadastroClientes(true);
        const l = (typeof enderecoBaseSelecionado !== 'undefined') ? enderecoBaseSelecionado : null;
        if (!l || !l.rua) { falar('Para cadastrar clientes, primeiro escolha o logradouro nos passos <strong>1 e 2</strong>. Os surveys seguem esse roteiro.'); return; }
        if (!temSupabase()) { falar('Não consegui conectar ao Supabase. Recarregue a página (Ctrl+F5).'); return; }
        const nomeRua = [l.tipo, l.rua].filter(Boolean).join(' ');

        if (!modoCeos) {
            if (typeof iaMensagemInterativa === 'function') iaMensagemInterativa(`🔎 Buscando os seus clientes do CEP de <strong>${esc(nomeRua)}</strong>...`);
            await carregarClientes();
        }
        marcarUsados();
        const total = casasClientes.getDados().length;
        if (!total) {
            const cep = cepDoRoteiro();
            falar(modoCeos
                ? 'Nenhum cliente aparece no mapa com as CEOS marcadas. Marque uma CEOS no painel do modo CEOS.'
                : `Não há clientes do seu login no CEP <strong>${esc(fmtCep(cep) || 'não informado')}</strong>. Confira se a planilha importada no <strong>campo 7</strong> tem esse CEP.`);
            return;
        }
        const livres = clientesLivres();
        if (!livres.length) { falar(`Todos os <strong>${total}</strong> cliente(s) deste CEP já foram cadastrados.`); return; }

        visClientes = true;
        localStorage.setItem('clientesVisivel', '1');
        aplicarVisibilidade();
        casasClientes.setDados(casasClientes.getDados());
        map.fitBounds(L.latLngBounds(livres.map(c => [c.latitude, c.longitude])), { padding: [50, 50], maxZoom: 19 });

        const S = { sel: new Set(), modoLinha: false, pendente: null, linhas: L.layerGroup().addTo(map) };
        selCli = S;
        // O clique é capturado no container do mapa ANTES das casinhas do IBGE (que ficam por cima e
        // "engoliriam" o clique). Só é consumido quando acerta uma casinha roxa.
        S.onDomClick = (ev) => {
            if (ev.target && ev.target.closest && ev.target.closest('.leaflet-control')) return;   // botões do mapa
            if (S.modoLinha) {   // passando linha: o ponto vale mesmo em cima de uma casinha do IBGE
                ev.stopPropagation(); ev.preventDefault();
                S.onMapClick({ latlng: map.mouseEventToLatLng(ev) });
                return;
            }
            if (!casasClientes._map) return;
            const c = casasClientes._maisProximo(map.mouseEventToLayerPoint(ev));
            if (!c || c._usado) return;
            ev.stopPropagation(); ev.preventDefault();
            S.alternar(c);
        };
        map.getContainer().addEventListener('click', S.onDomClick, true);
        S.atualizar = () => { if (S.contadorEl) S.contadorEl.textContent = `${S.sel.size} de ${clientesLivres().length}`; };
        const marcar = (c, on) => { if (on) S.sel.add(c); else S.sel.delete(c); c._marcado = !!on; };
        const redesenhar = () => casasClientes.setDados(casasClientes.getDados());
        S.alternar = (c) => { marcar(c, !S.sel.has(c)); redesenhar(); S.atualizar(); };

        // clientes por onde a linha passa (em pixels, a partir do centro da casinha), na ordem da linha
        const porLinha = (a, b) => {
            const pa = map.latLngToContainerPoint(a), pb = map.latLngToContainerPoint(b);
            const dx = pb.x - pa.x, dy = pb.y - pa.y, len2 = dx * dx + dy * dy;
            const meio = casasClientes._tam || 9;
            const achados = [];
            clientesLivres().forEach(c => {
                const p = map.latLngToContainerPoint([c.latitude, c.longitude]);
                const cx = p.x, cy = p.y - meio;
                let t = len2 ? ((cx - pa.x) * dx + (cy - pa.y) * dy) / len2 : 0;
                t = Math.max(0, Math.min(1, t));
                if (Math.hypot(cx - (pa.x + t * dx), cy - (pa.y + t * dy)) <= 12) achados.push({ c, t });
            });
            return achados.sort((x, y) => x.t - y.t).map(x => x.c);
        };
        const ativarLinha = (on) => {
            if (S.modoLinha === on) return;
            S.modoLinha = on;
            map.getContainer().style.cursor = on ? 'crosshair' : '';   // os cliques chegam por S.onDomClick
            if (!on && S.pendente) { S.linhas.removeLayer(S.marcaPend); S.pendente = null; S.marcaPend = null; }
            if (S.btnLinha) S.btnLinha.textContent = on ? 'Cancelar linha' : '✏️ Passar linha';
            if (on) toast('Passar linha', 'Clique no início e no fim da linha, passando por cima das casinhas roxas.', 'info', 4500);
        };
        S.onMapClick = (e) => {
            const ll = e.latlng;
            const ponto = () => L.circleMarker(ll, { radius: 5, color: '#f59e0b', fillColor: '#f59e0b', fillOpacity: 1 });
            if (!S.pendente) { S.pendente = ll; S.marcaPend = ponto().addTo(S.linhas); return; }
            const a = S.pendente, b = ll;
            S.pendente = null; S.marcaPend = null;
            L.polyline([a, b], { color: '#f59e0b', weight: 3, dashArray: '6 6' }).addTo(S.linhas);
            ponto().addTo(S.linhas);
            const achados = porLinha(a, b);
            achados.forEach(c => marcar(c, true));
            ativarLinha(false);
            redesenhar(); S.atualizar();
            if (!achados.length) { falar('A linha não passou por nenhuma casinha roxa. Aproxime o zoom e passe por cima delas.'); return; }
            perguntar(`A linha passou por <strong>${achados.length}</strong> cliente(s).`);
        };

        const perguntar = (intro) => {
            if (!S.sel.size) { toast('Nada marcado', 'Marque ao menos uma casinha roxa.', 'warning'); return; }
            S.perguntaEl && S.perguntaEl.remove();
            S.perguntaEl = iaMensagemInterativa(`
                ${intro ? intro + '<br>' : ''}Total marcado: <strong>${S.sel.size}</strong> cliente(s).<br>
                Deseja <strong>cadastrar ${S.sel.size} survey(s)</strong> conforme o roteiro selecionado (<strong>${esc(nomeRua)}</strong>), aproveitando as <strong>coordenadas</strong> de cada cliente?
                <div class="ia-msg-actions" style="margin-top:8px;">
                    <button class="ia-btn ia-btn-success" data-acao="sim" type="button">Sim, cadastrar</button>
                    <button class="ia-btn ia-btn-secondary" data-acao="nao" type="button">Continuar marcando</button>
                </div>`);
            S.perguntaEl.querySelector('[data-acao="sim"]').addEventListener('click', () => {
                S.perguntaEl.remove(); S.perguntaEl = null;
                escreverMensagemUser('Sim, cadastrar');
                S.zonaEl = pedirZonaIA(
                    `Qual a <strong>zona</strong> dos <strong>${S.sel.size} survey(s)</strong> que vou cadastrar?`,
                    (zona) => { S.zonaEl = null; cadastrarMarcados(zona); },
                    () => { S.zonaEl = null; falar('Cadastro cancelado. Os clientes continuam marcados; clique em <strong>Cadastrar marcados</strong> quando quiser.'); }
                );
            });
            S.perguntaEl.querySelector('[data-acao="nao"]').addEventListener('click', () => {
                S.perguntaEl.remove(); S.perguntaEl = null;
                escreverMensagemUser('Continuar marcando');
            });
        };

        const cadastrarMarcados = (zona) => {
            const base = Date.now();
            let criados = 0, comFachada = 0;
            [...S.sel].forEach(c => {
                const fach = fachadaIbgeProxima(c);
                if (fach) comFachada++;
                surveysMemoria.push({
                    _id: 'cli_' + (++_surveyIdSeq),
                    _ia: true,
                    _cliente: true,
                    _clienteChave: chaveCliente(c),   // vínculo: a casinha roxa some depois de cadastrada
                    logradouro: { ...l },
                    numero: fach || 'SN',
                    pisos: null,
                    zona: zona || null,
                    observacoes: null,
                    imovel: null,
                    tipoImovel: null,
                    complementos: [],
                    latitude: +Number(c.latitude).toFixed(8),
                    longitude: +Number(c.longitude).toFixed(8),
                    created_at: new Date(base + criados).toISOString()
                });
                criados++;
            });
            encerrarCadastroClientes(true);
            renderizarSurveys();
            if (typeof expandirCard === 'function') expandirCard('listPanel');
            falar(`✅ Pronto! Criei <strong>${criados} survey(s)</strong> a partir dos clientes, com as coordenadas de cada um.` +
                `<br>Fachada: <strong>${comFachada}</strong> vieram do IBGE mais próximo (até 15 m)` +
                (criados - comFachada ? ` e <strong>${criados - comFachada}</strong> ${criados - comFachada === 1 ? 'ficou' : 'ficaram'} como <strong>SN</strong>` : '') + '.' +
                `<br><br>Eles aparecem na lista com <strong>fundo verde</strong> e a etiqueta <strong>🤖 IA</strong>.`);
            // libera a IA para um novo ciclo (igual ao cadastro pelo IBGE)
            try { _iaCorte = surveysMemoria.length; _iaJaDisparou = false; _iaMeta = 0; } catch (e) { /* versão antiga do script.js */ }
        };

        if (typeof definirModoIA === 'function') definirModoIA('clientes');
        S.painelEl = iaMensagemInterativa(`
            <div class="ia-card-title">🟣 Cadastrar clientes</div>
            <strong>${esc(nomeRua)}</strong>
            <small>${modoCeos ? 'Clientes das CEOS marcadas no modo CEOS.' : 'Clientes do CEP ' + esc(fmtCep(cepDoRoteiro())) + ' (só os que o seu login importou).'}</small>
            <div class="ia-stats">
                <span class="ia-stat">Disponíveis <strong>${livres.length}</strong></span>
                <span class="ia-stat ia-stat-destaque">Marcados <strong data-contador></strong></span>
            </div>
            <ol class="ia-passos">
                <li>Clique nas casinhas roxas do mapa, ou use <strong>Passar linha</strong> para marcar todas por onde a linha passar.</li>
                <li>Clique em <strong>Cadastrar marcados</strong>. A fachada vem do IBGE mais próximo; sem IBGE por perto, fica <strong>SN</strong>.</li>
            </ol>
            <div class="ia-msg-actions">
                <button class="ia-btn ia-btn-secondary" data-acao="linha" type="button">✏️ Passar linha</button>
                <button class="ia-btn ia-btn-secondary" data-acao="todas" type="button">Marcar todos</button>
                <button class="ia-btn ia-btn-secondary" data-acao="limpar" type="button">Limpar</button>
            </div>
            <div class="ia-msg-actions">
                <button class="ia-btn ia-btn-success" data-acao="cadastrar" type="button">Cadastrar marcados</button>
                <button class="ia-btn ia-btn-secondary" data-acao="encerrar" type="button">Encerrar</button>
            </div>`);
        S.contadorEl = S.painelEl.querySelector('[data-contador]');
        S.btnLinha = S.painelEl.querySelector('[data-acao="linha"]');
        const bt = (a) => S.painelEl.querySelector(`[data-acao="${a}"]`);
        S.btnLinha.addEventListener('click', () => ativarLinha(!S.modoLinha));
        bt('todas').addEventListener('click', () => {
            ativarLinha(false);
            clientesLivres().forEach(c => marcar(c, true));
            redesenhar(); S.atualizar();
            perguntar('Marquei todos os clientes.');
        });
        bt('limpar').addEventListener('click', () => { [...S.sel].forEach(c => marcar(c, false)); redesenhar(); S.atualizar(); });
        bt('cadastrar').addEventListener('click', () => perguntar(''));
        bt('encerrar').addEventListener('click', () => { escreverMensagemUser('Encerrar'); encerrarCadastroClientes(); });
        S.atualizar();
    }

    // "clientes", "cadastrar clientes", "cliente"...
    function intencaoClientes(txt) {
        const n = String(txt || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
        return /client/.test(n);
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
        await (typeof garantirXLSX === 'function' ? garantirXLSX() : Promise.resolve());   // [NOVO] carrega o leitor só agora
        if (typeof XLSX === 'undefined') throw new Error('Leitor de planilhas (SheetJS) não carregado. Verifique a internet e tente de novo.');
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
    // UPLOAD — 7. CLIENTES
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
    // UPLOAD — 8. KML CEOS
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
    // RESUMO DAS BASES (painéis 7 e 8 + dica no cabeçalho do card)
    // "Base atual: 56.000 clientes • 1.200 sem CEP • importada em 21/12/2026 16:40"
    // Usa o histórico importacoes_log (melhorias_dados.sql); sem ele, cai para a data do registro mais novo.
    // ============================================
    const fmtData = (iso) => (iso
        ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
        : '');
    const fmtN = (n) => Number(n || 0).toLocaleString('pt-BR');

    async function ultimaImportacao(tipo, tabela) {
        try {
            let q = sb().from('importacoes_log').select('registros, sem_cep, criado_em').eq('tipo', tipo);
            const uid = (typeof usuarioAtual !== 'undefined' && usuarioAtual && usuarioAtual.id) || null;
            if (uid) q = q.eq('usuario_id', uid);   // [NOVO] cada login vê a data da SUA última importação
            const { data, error } = await q.order('criado_em', { ascending: false }).limit(1);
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
        document.querySelectorAll('#iaModes .ia-mode[data-modo="clientes"]').forEach(b => { b.style.display = adm ? '' : 'none'; });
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
    if (typeof NOMES_MODO_IA === 'object' && NOMES_MODO_IA) {
        NOMES_MODO_IA.ceos = 'Visualizar por CEOS';
        NOMES_MODO_IA.clientes = 'Cadastrar clientes';   // [NOVO]
    }
    if (typeof window.executarModoIA === 'function') {
        const originalModo = window.executarModoIA;
        window.executarModoIA = function (modo) {
            if (modo !== 'clientes') encerrarCadastroClientes(true);   // [NOVO] um modo por vez
            const r = originalModo.apply(this, arguments);   // encerra marcações de outros modos, como sempre
            if (modo === 'ceos') iniciarModoCeos();
            else if (modo === 'clientes') iniciarCadastroClientes();   // [NOVO]
            return r;
        };
    }
    if (typeof window.processarComandoChatIA === 'function') {
        const originalCmd = window.processarComandoChatIA;
        window.processarComandoChatIA = function (txt) {
            if (intencaoCeos(txt)) {
                if (typeof escreverMensagemUser === 'function') escreverMensagemUser(txt);
                window.executarModoIA('ceos');
                return;
            }
            if (intencaoClientes(txt) && ehAdm()) {   // [NOVO]
                if (typeof escreverMensagemUser === 'function') escreverMensagemUser(txt);
                window.executarModoIA('clientes');
                return;
            }
            return originalCmd.apply(this, arguments);
        };
    }
    // [NOVO] cadastrou, removeu ou limpou surveys: atualiza quais clientes já foram usados
    if (typeof window.renderizarSurveys === 'function') {
        const originalRender = window.renderizarSurveys;
        window.renderizarSurveys = function () {
            const r = originalRender.apply(this, arguments);
            try { atualizarUsados(); } catch (e) { console.warn('[CLIENTES] usados:', e); }
            return r;
        };
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciarClientesCeos);
    else iniciarClientesCeos();
})();

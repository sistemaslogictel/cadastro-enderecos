// ============================================
// PAINEL 6 — TROCAR A BASE IBGE INTEIRA (CSV grande / CNEFE 2022)
// Arquivo novo, carregado depois de script.js. Não altera o importador antigo do painel 6.
//
// - Lê o CSV em partes de 4 MB (não carrega 150 MB de uma vez, não trava o navegador).
// - "Analisar arquivo": conta as linhas e lista os municípios do arquivo, para escolher quais importar
//   (o estado inteiro pode não caber no banco).
// - "Trocar base IBGE": envia em lotes para um lote novo (invisível no mapa até terminar),
//   publica de uma vez e apaga a base antiga em pedaços (SQL: ibge_troca_base.sql).
// Aceita as colunas do CNEFE (CEP, NOM_TIPO_SEGLOGR, NOM_TITULO_SEGLOGR, NOM_SEGLOGR, NUM_ENDERECO,
// DSC_MODIFICADOR, NOM_COMP_ELEM1..5, VAL_COMP_ELEM1..5, DSC_LOCALIDADE, LATITUDE, LONGITUDE, COD_MUNICIPIO)
// e as mesmas colunas da planilha do painel 6 (logradouro, cep, numero_fachada, latitude, longitude...).
// ============================================
(function trocaBaseIbge() {
    const $ = (id) => document.getElementById(id);
    if (!$('ibgeTrocaAnalisar')) return;

    const toast = (t, m, tipo = 'info', ms = 5000) => (typeof showToast === 'function' ? showToast(t, m, tipo, ms) : console.log(t, m));
    function sb() {
        if (typeof supabaseClient !== 'undefined' && supabaseClient) return supabaseClient;
        return window.supabaseClient || null;
    }
    const fmtN = (n) => Number(n || 0).toLocaleString('pt-BR');
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const TAM_PARTE = 4 * 1024 * 1024;   // leitura do arquivo
    const TAM_LOTE = 4000;               // linhas por chamada ao banco
    const BYTES_POR_LINHA_BANCO = 260;   // estimativa de espaço por linha (dados + índices)

    // ---------- mapeamento de colunas ----------
    const semAcento = (v) => String(v == null ? '' : v).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const normCab = (h) => semAcento(h).replace(/^\uFEFF/, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    const ALIAS = {
        municipio: ['cod_municipio', 'cod_mun', 'codigo_municipio', 'cd_mun'],
        cep: ['cep'],
        bairro: ['bairro', 'dsc_localidade', 'localidade'],
        tipo: ['tipo', 'tipo_logradouro', 'tipo_lograd', 'nom_tipo_seglogr'],
        titulo: ['nom_titulo_seglogr', 'titulo_logradouro'],
        logradouro: ['logradouro', 'rua', 'nome_logradouro', 'nome_do_logradouro', 'nom_seglogr'],
        numero: ['numero_fachada', 'numero', 'num_fachada', 'fachada', 'num_endereco'],
        modificador: ['dsc_modificador'],
        latitude: ['latitude', 'lat'],
        longitude: ['longitude', 'lng', 'lon', 'long'],
        qtd_andares: ['qtd_andares', 'andares', 'qtde_andares', 'pavimentos']
    };
    for (let i = 1; i <= 5; i++) {
        ALIAS['tipo_complemento' + i] = ['tipo_complemento' + i, 'tipo_complemento_' + i, 'nom_comp_elem' + i];
        ALIAS['complemento' + i] = ['complemento' + i, 'complemento_' + i, 'val_comp_elem' + i];
    }
    function mapearColunas(cabecalho) {
        const idx = {};
        const norm = cabecalho.map(normCab);
        Object.entries(ALIAS).forEach(([campo, nomes]) => {
            for (const n of nomes) { const i = norm.indexOf(n); if (i >= 0) { idx[campo] = i; break; } }
        });
        return idx;
    }

    // ---------- leitura do CSV em partes ----------
    async function detectarCodificacao(file) {
        const bytes = new Uint8Array(await file.slice(0, Math.min(file.size, 1 << 20)).arrayBuffer());
        let fim = bytes.length;
        if (file.size > bytes.length) { const nl = bytes.lastIndexOf(10); if (nl > 0) fim = nl; }   // não corta caractere no meio
        try { new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, fim)); return 'utf-8'; }
        catch (e) { return 'windows-1252'; }   // arquivos do IBGE às vezes vêm em Latin-1
    }

    function dividirLinha(linha, sep) {
        if (linha.indexOf('"') < 0) return linha.split(sep);
        const out = []; let cur = ''; let aspas = false;
        for (let i = 0; i < linha.length; i++) {
            const ch = linha[i];
            if (aspas) {
                if (ch === '"') { if (linha[i + 1] === '"') { cur += '"'; i++; } else aspas = false; }
                else cur += ch;
            } else if (ch === '"') aspas = true;
            else if (ch === sep) { out.push(cur); cur = ''; }
            else cur += ch;
        }
        out.push(cur);
        return out;
    }

    // Percorre o arquivo e chama aoLer(campos) para cada linha de dados. Retorna { cabecalho, sep }.
    const ehPlanilha = (file) => /\.(xlsx|xlsm|xls)$/i.test(file.name || '');
    let cachePlanilha = null;   // { file, linhas } para não ler o Excel duas vezes (análise e envio)
    async function linhasPlanilha(file) {
        if (cachePlanilha && cachePlanilha.file === file) return cachePlanilha.linhas;
        await (typeof garantirXLSX === 'function' ? garantirXLSX() : Promise.resolve());   // [NOVO] carrega o leitor só agora
        if (typeof XLSX === 'undefined') throw new Error('Leitor de planilhas (SheetJS) não carregado. Verifique a internet e tente de novo.');
        const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', dense: true });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const linhas = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '', blankrows: false });
        cachePlanilha = { file, linhas };
        return linhas;
    }

    // Excel (.xlsx): lê a primeira aba inteira e entrega as linhas no mesmo formato do CSV.
    async function percorrerPlanilha(file, aoLer, aoProgresso, cancelado) {
        const linhas = await linhasPlanilha(file);
        const cabecalho = (linhas[0] || []).map(v => String(v == null ? '' : v));
        for (let k = 1; k < linhas.length; k++) {
            if (cancelado && cancelado()) break;
            const r = aoLer(linhas[k], cabecalho, null);
            if (r && typeof r.then === 'function') await r;
            if (k % 20000 === 0) { if (aoProgresso) aoProgresso(k / linhas.length); await new Promise(res => setTimeout(res, 0)); }
        }
        if (aoProgresso) aoProgresso(1);
        return { cabecalho, sep: null };
    }

    async function percorrerArquivo(file, aoLer, aoProgresso, cancelado) {
        if (ehPlanilha(file)) return percorrerPlanilha(file, aoLer, aoProgresso, cancelado);
        const dec = new TextDecoder(await detectarCodificacao(file));
        let resto = '';
        let cabecalho = null, sep = ';';
        for (let pos = 0; pos < file.size; pos += TAM_PARTE) {
            if (cancelado && cancelado()) break;
            const fimArquivo = pos + TAM_PARTE >= file.size;
            const texto = resto + dec.decode(await file.slice(pos, pos + TAM_PARTE).arrayBuffer(), { stream: !fimArquivo });
            const linhas = texto.split('\n');
            resto = fimArquivo ? '' : linhas.pop();
            for (let k = 0; k < linhas.length; k++) {
                let l = linhas[k];
                if (l.endsWith('\r')) l = l.slice(0, -1);
                if (!l) continue;
                if (!cabecalho) {
                    l = l.replace(/^\uFEFF/, '');
                    sep = (l.split(';').length >= l.split(',').length) ? ';' : ',';
                    if (l.split('\t').length > l.split(sep).length) sep = '\t';
                    cabecalho = dividirLinha(l, sep);
                    continue;
                }
                const r = aoLer(dividirLinha(l, sep), cabecalho, sep);
                if (r && typeof r.then === 'function') await r;   // permite esperar o envio de um lote
            }
            if (aoProgresso) aoProgresso(Math.min(1, (pos + TAM_PARTE) / file.size));
            await new Promise(r => setTimeout(r, 0));   // devolve o controle para a tela
        }
        return { cabecalho, sep };
    }

    const txt = (v) => (v == null ? '' : String(v).trim());
    const num = (v) => { const n = parseFloat(txt(v).replace(',', '.')); return isNaN(n) ? null : n; };

    // O CNEFE em Excel às vezes vem com a coordenada sem o separador decimal (-17762357 = -17,762357).
    // Se o valor passar do limite (90 lat / 180 lng), divide por 10 até caber (máx. 9 vezes).
    // "-16.051.253" (Excel pt-BR com separador de milhar) vira -16051253 e depois -16.051253
    const numCoord = (v) => ((String(v).match(/\./g) || []).length > 1 ? num(String(v).replace(/\./g, '')) : num(v));
    function coord(v, limite) {
        if (v == null) return null;
        if (Math.abs(v) > limite && Math.abs(v / 1e6) <= limite) return v / 1e6;   // CNEFE: 6 casas decimais
        let k = 0;
        while (Math.abs(v) > limite && k < 9) { v /= 10; k++; }
        return v;
    }

    function montarLinha(c, idx) {
        const g = (k) => (idx[k] != null ? txt(c[idx[k]]) : '');
        const nome = [g('titulo'), g('logradouro')].filter(Boolean).join(' ');
        if (!nome) return null;
        let lat = coord(numCoord(g('latitude')), 90), lng = coord(numCoord(g('longitude')), 180);
        if (lat == null || lng == null || Math.abs(lat) > 90 || Math.abs(lng) > 180) { lat = null; lng = null; }
        let cep = g('cep').replace(/\D/g, '');
        if (cep && cep.length < 8) cep = cep.padStart(8, '0');
        const n = g('numero'), mod = g('modificador');
        const numero = (!n || n === '0') ? (mod || 'SN') : (mod && mod.toUpperCase() !== 'SN' ? `${n} ${mod}` : n);
        const andares = parseInt(g('qtd_andares'), 10);
        const r = {
            qtd_andares: isNaN(andares) ? null : andares,
            cep: cep || null,
            bairro: g('bairro') || null,
            tipo: g('tipo') || null,
            logradouro: nome,
            numero_fachada: numero || null,
            latitude: lat != null ? +lat.toFixed(8) : null,
            longitude: lng != null ? +lng.toFixed(8) : null,
            origem: 'IBGE'
        };
        for (let i = 1; i <= 5; i++) {
            r['tipo_complemento' + i] = g('tipo_complemento' + i) || null;
            r['complemento' + i] = g('complemento' + i) || null;
        }
        return r;
    }

    // ---------- nomes dos municípios (API pública do IBGE; se falhar, mostra só o código) ----------
    const nomesMunicipios = {};
    async function buscarNomesMunicipios(codigos) {
        const ufs = [...new Set(codigos.map(c => String(c).slice(0, 2)).filter(u => /^\d{2}$/.test(u)))];
        await Promise.all(ufs.map(async uf => {
            try {
                const r = await fetch(`https://servicodados.ibge.gov.br/api/v1/localidades/estados/${uf}/municipios`);
                if (!r.ok) return;
                (await r.json()).forEach(m => { nomesMunicipios[String(m.id)] = m.nome; });
            } catch (e) { /* sem internet ou API fora: segue com o código */ }
        }));
    }

    // ---------- estado ----------
    let analise = null;        // { file, idx, porMunicipio: Map, total, validas, semCoord }
    let enviando = false;
    let cancelar = false;

    const status = (t) => { $('ibgeTrocaStatus').textContent = t; };
    function barra(fracao) {
        const wrap = $('ibgeTrocaBarra');
        if (fracao == null) { wrap.hidden = true; return; }
        wrap.hidden = false;
        $('ibgeTrocaProgresso').style.width = (Math.max(0, Math.min(1, fracao)) * 100).toFixed(1) + '%';
    }
    const municipiosMarcados = () => [...document.querySelectorAll('#ibgeTrocaMunicipios input[data-mun]:checked')].map(i => i.dataset.mun);

    function atualizarEstimativa() {
        if (!analise) return;
        const sel = municipiosMarcados();
        const linhas = analise.idx.municipio == null
            ? analise.validas
            : sel.reduce((s, m) => s + (analise.porMunicipio.get(m) || 0), 0);
        const mb = linhas * BYTES_POR_LINHA_BANCO / 1024 / 1024;
        const el = $('ibgeTrocaEstimativa');
        if (el) {
            el.textContent = `Selecionado: ${fmtN(linhas)} linha(s) • ≈ ${fmtN(Math.round(mb))} MB no banco`;
            el.classList.toggle('ibge-troca-alerta', mb > 350);
            if (mb > 350) el.textContent += ' — atenção: o plano gratuito do Supabase tem 500 MB no total. Escolha menos municípios.';
        }
        $('ibgeTrocaEnviar').disabled = enviando || linhas === 0;
    }

    function renderMunicipios() {
        const box = $('ibgeTrocaMunicipios');
        if (!analise || analise.idx.municipio == null) { box.innerHTML = ''; return; }
        const lista = [...analise.porMunicipio.entries()].sort((a, b) =>
            String(nomesMunicipios[a[0]] || a[0]).localeCompare(String(nomesMunicipios[b[0]] || b[0]), 'pt'));
        box.innerHTML = `
            <label class="ibge-mun-item ibge-mun-todos"><input type="checkbox" data-todos> <strong>Todos os municípios (${fmtN(lista.length)})</strong></label>
            <input type="search" class="ibge-mun-busca" placeholder="Filtrar município..." data-busca>
            <div class="ibge-mun-lista">${lista.map(([cod, n]) => `
                <label class="ibge-mun-item" data-nome="${esc(semAcento(nomesMunicipios[cod] || cod).toLowerCase())}">
                    <input type="checkbox" data-mun="${esc(cod)}">
                    <span>${esc(nomesMunicipios[cod] || 'Município ' + cod)} <small>${esc(cod)}</small></span>
                    <em>${fmtN(n)}</em>
                </label>`).join('')}</div>
            <div class="ibge-troca-estimativa" id="ibgeTrocaEstimativa"></div>`;
        const todos = box.querySelector('[data-todos]');
        const itens = [...box.querySelectorAll('input[data-mun]')];
        todos.addEventListener('change', () => {
            itens.forEach(i => { if (i.closest('label').style.display !== 'none') i.checked = todos.checked; });
            atualizarEstimativa();
        });
        itens.forEach(i => i.addEventListener('change', () => { todos.checked = itens.every(x => x.checked); atualizarEstimativa(); }));
        box.querySelector('[data-busca]').addEventListener('input', (e) => {
            const q = semAcento(e.target.value).toLowerCase().trim();
            box.querySelectorAll('.ibge-mun-lista .ibge-mun-item').forEach(l => {
                l.style.display = !q || l.dataset.nome.includes(q) || l.querySelector('small').textContent.includes(q) ? '' : 'none';
            });
        });
        atualizarEstimativa();
    }

    // ---------- 1) analisar ----------
    $('ibgeTrocaAnalisar').addEventListener('click', async () => {
        if (typeof usuarioEhATR === 'function' && !usuarioEhATR()) { toast('Sem permissão', 'Apenas usuários ATR podem trocar a base IBGE.', 'error'); return; }
        const file = $('ibgeTrocaFile').files[0];
        if (!file) { toast('Nenhum arquivo', 'Selecione o arquivo .csv ou .xlsx.', 'warning'); return; }
        if (enviando) return;
        $('ibgeTrocaAnalisar').disabled = true;
        $('ibgeTrocaEnviar').disabled = true;
        $('ibgeTrocaMunicipios').innerHTML = '';
        analise = null;
        const t0 = performance.now();
        try {
            let idx = null, total = 0, validas = 0, semCoord = 0;
            const porMunicipio = new Map();
            status('Analisando o arquivo...');
            await percorrerArquivo(file, (c, cab) => {
                if (!idx) {
                    idx = mapearColunas(cab);
                    if (idx.logradouro == null) throw Object.assign(new Error('sem_logradouro'), { cab });
                }
                total++;
                if (!txt(c[idx.logradouro])) return;
                validas++;
                if (idx.latitude == null || num(c[idx.latitude]) == null) semCoord++;
                if (idx.municipio != null) {
                    const m = txt(c[idx.municipio]);
                    porMunicipio.set(m, (porMunicipio.get(m) || 0) + 1);
                }
            }, (f) => { barra(f); status(`Analisando o arquivo... ${Math.round(f * 100)}%`); });

            analise = { file, idx, porMunicipio, total, validas, semCoord };
            if (idx && idx.municipio != null) await buscarNomesMunicipios([...porMunicipio.keys()]);
            barra(null);
            status(`${fmtN(total)} linha(s) lidas em ${((performance.now() - t0) / 1000).toFixed(1)} s • ${fmtN(validas)} com logradouro` +
                (semCoord ? ` • ${fmtN(semCoord)} sem coordenada (não aparecem no mapa)` : '') +
                (idx && idx.municipio != null ? ` • ${fmtN(porMunicipio.size)} município(s). Marque quais importar.` : '.'));
            renderMunicipios();
            if (!idx || idx.municipio == null) atualizarEstimativa();
        } catch (err) {
            barra(null);
            if (err.message === 'sem_logradouro') {
                const cols = (err.cab || []).join(', ');
                status(`Este arquivo não tem coluna de logradouro (colunas: ${cols}). ` +
                    'A base IBGE precisa de CEP, logradouro e número da fachada para cruzar com o roteiro. ' +
                    'Use o CSV completo do CNEFE 2022 (com NOM_SEGLOGR, NUM_ENDERECO, CEP...).');
                toast('Arquivo sem endereços', 'Esse CSV só tem coordenadas. Use o CNEFE completo.', 'warning', 8000);
            } else {
                console.error('[IBGE troca] erro na análise:', err);
                status('Erro ao ler o arquivo: ' + (err.message || err));
            }
        } finally {
            $('ibgeTrocaAnalisar').disabled = false;
        }
    });

    // ---------- 2) trocar a base ----------
    async function rpc(nome, args, tentativas = 3) {
        for (let t = 1; ; t++) {
            const { data, error } = await sb().rpc(nome, args);
            if (!error) return data;
            if (/function .* does not exist|PGRST202/i.test((error.message || '') + (error.code || ''))) {
                throw new Error('Rode o SQL ibge_troca_base.sql no Supabase antes de trocar a base.');
            }
            if (t >= tentativas) throw error;
            await new Promise(r => setTimeout(r, 1500 * t));
        }
    }

    async function limparAntigos(prefixo) {
        let total = 0;
        for (;;) {
            const n = await rpc('ibge_limpar_antigos', { p_limite: 20000 });
            total += n || 0;
            status(`${prefixo} Removendo a base antiga... ${fmtN(total)} linha(s) apagadas`);
            if (!n) break;
        }
        return total;
    }

    const avisoSaida = (e) => { e.preventDefault(); e.returnValue = ''; };

    $('ibgeTrocaEnviar').addEventListener('click', async () => {
        if (!analise || enviando) return;
        if (!sb()) { toast('Erro', 'Supabase não carregado.', 'error'); return; }
        const usaMunicipio = analise.idx.municipio != null;
        const sel = new Set(municipiosMarcados());
        if (usaMunicipio && !sel.size) { toast('Escolha os municípios', 'Marque ao menos um município.', 'warning'); return; }
        const previstas = usaMunicipio ? [...sel].reduce((s, m) => s + (analise.porMunicipio.get(m) || 0), 0) : analise.validas;
        const nomesSel = usaMunicipio ? [...sel].map(m => nomesMunicipios[m] || m) : [];
        if (!confirm(`Isso SUBSTITUI toda a base IBGE atual por ${fmtN(previstas)} linha(s)` +
            (usaMunicipio ? ` de ${sel.size} município(s)` : '') + '.\n\nA base atual continua no mapa até o envio terminar. Continuar?')) return;

        enviando = true; cancelar = false;
        $('ibgeTrocaEnviar').disabled = true; $('ibgeTrocaAnalisar').disabled = true;
        $('ibgeTrocaCancelar').hidden = false;
        window.addEventListener('beforeunload', avisoSaida);
        const t0 = performance.now();
        let enviados = 0;
        try {
            const lote = await rpc('ibge_lote_iniciar', {});
            let buffer = [];
            const idx = analise.idx;
            const enviarBuffer = async () => {
                if (!buffer.length) return;
                const parte = buffer; buffer = [];
                enviados += await rpc('ibge_lote_inserir', { p_lote: lote, p_dados: parte }) || 0;
            };
            await percorrerArquivo(analise.file, (c) => {
                if (cancelar) return;
                if (usaMunicipio && !sel.has(txt(c[idx.municipio]))) return;
                const r = montarLinha(c, idx);
                if (!r) return;
                buffer.push(r);
                if (buffer.length >= TAM_LOTE) {
                    return enviarBuffer().then(() => {
                        const seg = (performance.now() - t0) / 1000;
                        const resta = enviados ? (previstas - enviados) * seg / enviados : 0;
                        barra(enviados / Math.max(1, previstas));
                        status(`Enviando... ${fmtN(enviados)} de ${fmtN(previstas)} linha(s)` +
                            (enviados > TAM_LOTE ? ` • faltam ~${Math.max(1, Math.round(resta / 60))} min` : ''));
                    });
                }
            }, null, () => cancelar);

            if (cancelar) {
                status('Cancelado. Descartando o que foi enviado...');
                await limparAntigos('Cancelado.');
                status('Importação cancelada. A base IBGE anterior foi mantida.');
                toast('Cancelado', 'A base IBGE anterior foi mantida.', 'info');
                return;
            }
            await enviarBuffer();
            if (!enviados) throw new Error('Nenhuma linha válida foi enviada.');

            status('Publicando a nova base...');
            const publicadas = await rpc('ibge_lote_publicar', { p_lote: lote, p_municipios: nomesSel.join(', ').slice(0, 2000) || null });
            barra(1);
            await limparAntigos('Nova base publicada.');
            barra(null);
            const min = ((performance.now() - t0) / 60000).toFixed(1);
            status(`Base IBGE trocada: ${fmtN(publicadas)} linha(s) em ${min} min.`);
            toast('Base IBGE trocada', `${fmtN(publicadas)} linha(s) na nova base.`, 'success', 6000);
            $('ibgeTrocaFile').value = '';
            if (typeof atualizarCamadaIbge === 'function') atualizarCamadaIbge();
            atualizarResumoIbge();
        } catch (err) {
            console.error('[IBGE troca] erro:', err);
            barra(null);
            status('Erro: ' + (err.message || err) + ' — a base anterior continua valendo. O que foi enviado será descartado na próxima troca.');
            toast('Erro ao trocar a base IBGE', err.message || String(err), 'error', 9000);
        } finally {
            enviando = false;
            window.removeEventListener('beforeunload', avisoSaida);
            $('ibgeTrocaCancelar').hidden = true;
            $('ibgeTrocaAnalisar').disabled = false;
            atualizarEstimativa();
        }
    });

    $('ibgeTrocaCancelar').addEventListener('click', () => {
        if (!enviando) return;
        if (confirm('Cancelar a troca? A base IBGE atual será mantida.')) cancelar = true;
    });

    // ---------- resumo da base atual ----------
    async function atualizarResumoIbge() {
        const el = $('ibgeResumo');
        if (!el || !sb()) return;
        try {
            const { data, error } = await sb().from('ibge_base_ativa').select('registros, municipios, publicado_em').eq('id', 1).limit(1);
            if (error || !data || !data.length || !data[0].registros) {
                el.textContent = 'Base atual: importada pela planilha (sem troca completa registrada).';
                return;
            }
            const b = data[0];
            const quando = b.publicado_em ? new Date(b.publicado_em).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
            el.textContent = `Base atual: ${fmtN(b.registros)} linha(s)` +
                (b.municipios ? ` • ${b.municipios.length > 120 ? b.municipios.slice(0, 120) + '…' : b.municipios}` : '') +
                (quando ? ` • trocada em ${quando}` : '');
        } catch (e) { el.textContent = ''; }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', atualizarResumoIbge);
    else atualizarResumoIbge();
})();

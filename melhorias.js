// ============================================
// [NOVO] MELHORIAS GERAIS (v.29)
// 1. Rascunho automático: a lista de surveys é salva neste navegador (IndexedDB) a cada mudança.
//    Recarregar, fechar a aba ou cair no logout das 19h não perde mais nada: ao entrar,
//    aparece "Recuperar N surveys". O rascunho é de cada login e é limpo quando o ZIP é exportado.
// 10. Atalhos: Ctrl+Z desfaz a última mudança na lista (cadastro, lote da IA, remoção);
//     Ctrl+Enter salva o survey ("Adicionar ao Survey").
// 12. Barra de status no rodapé do mapa: surveys na lista, rascunho, conexão e hora do logout.
// Não mexe na geração do ZIP: só guarda/restaura a mesma lista (surveysMemoria) que já existe.
// ============================================
(function melhorias() {
    const login = (sessionStorage.getItem('usuarioLogado') || '').trim().toUpperCase();
    if (!login) return;
    const toast = (t, m, tipo = 'info', ms = 4000) => (typeof showToast === 'function' ? showToast(t, m, tipo, ms) : null);

    // ---------------- IndexedDB ----------------
    const DB = 'cadastroSurveyRascunho', STORE = 'rascunhos';
    let dbP = null;
    const abrirDb = () => dbP || (dbP = new Promise((ok, erro) => {
        if (!window.indexedDB) { erro(new Error('IndexedDB indisponível')); return; }
        const r = indexedDB.open(DB, 1);
        r.onupgradeneeded = () => r.result.createObjectStore(STORE);
        r.onsuccess = () => ok(r.result);
        r.onerror = () => erro(r.error);
    }));
    const idb = async (modo, fn) => {
        const db = await abrirDb();
        return new Promise((ok, erro) => {
            const tx = db.transaction(STORE, modo);
            const req = fn(tx.objectStore(STORE));
            tx.oncomplete = () => ok(req && req.result);
            tx.onerror = () => erro(tx.error);
        });
    };
    const lerRascunho = () => idb('readonly', st => st.get(login));
    const gravarRascunho = (lista) => lista.length
        ? idb('readwrite', st => st.put({ surveys: lista, salvoEm: Date.now(), seq: _surveyIdSeq }, login))
        : idb('readwrite', st => st.delete(login));

    // ---------------- estado ----------------
    let decidido = false;          // enquanto há rascunho esperando "Recuperar/Descartar", não sobrescreve
    let pendente = null;           // rascunho encontrado ao entrar
    let ultimoSalvo = null;
    let timerSalvar = null;
    const pilhaDesfazer = [];      // fotos das listas anteriores (para o Ctrl+Z)
    let ultimaLista = surveysMemoria.slice();
    let restaurando = false;

    function salvarDepois() {
        if (!decidido) return;
        clearTimeout(timerSalvar);
        timerSalvar = setTimeout(async () => {
            try { await gravarRascunho(surveysMemoria.slice()); ultimoSalvo = surveysMemoria.length ? Date.now() : null; }
            catch (e) { console.warn('[rascunho] não salvou:', e); ultimoSalvo = -1; }
            atualizarStatus();
        }, 400);
    }

    // Toda mudança na lista passa por renderizarSurveys(): é o gancho para salvar e guardar o "desfazer".
    // Depois de exportar o ZIP a lista fica vazia: não deixa o Ctrl+Z trazer de volta (evita subir o mesmo survey 2x no Netwin).
    let exportando = false;
    document.getElementById('exportBtn')?.addEventListener('click', () => { exportando = true; setTimeout(() => { exportando = false; }, 15000); }, true);
    const renderOriginal = window.renderizarSurveys;
    window.renderizarSurveys = function () {
        const r = renderOriginal.apply(this, arguments);
        if (surveysMemoria !== ultimaLista || surveysMemoria.length !== ultimaLista.length || !mesmaLista(surveysMemoria, ultimaLista)) {
            if (!restaurando) {
                pilhaDesfazer.push(ultimaLista);
                if (pilhaDesfazer.length > 30) pilhaDesfazer.shift();
            }
            ultimaLista = surveysMemoria.slice();
        } else {
            ultimaLista = surveysMemoria.slice();   // edição de um survey (mesmos itens): atualiza a referência
        }
        if (exportando && !surveysMemoria.length) { pilhaDesfazer.length = 0; exportando = false; }
        salvarDepois();
        atualizarStatus();
        return r;
    };
    function mesmaLista(a, b) {
        if (a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
        return true;
    }

    function aplicarLista(lista) {
        restaurando = true;
        try {
            surveysMemoria = lista;
            const maior = lista.reduce((m, s) => Math.max(m, parseInt(String(s._id || '').replace(/\D/g, ''), 10) || 0), 0);
            _surveyIdSeq = Math.max(_surveyIdSeq, maior);
            window.renderizarSurveys();
        } finally { restaurando = false; }
    }

    // ---------------- Ctrl+Z / Ctrl+Enter ----------------
    function campoDeTexto(el) {
        if (!el) return false;
        const tag = (el.tagName || '').toLowerCase();
        return tag === 'textarea' || tag === 'select' || el.isContentEditable ||
            (tag === 'input' && !/^(checkbox|radio|button|submit|file)$/i.test(el.type || ''));
    }
    function desfazer() {
        if (!pilhaDesfazer.length) { toast('Nada para desfazer', 'A lista de surveys não mudou desde que a página abriu.', 'info', 2500); return; }
        const anterior = pilhaDesfazer.pop();
        const antes = surveysMemoria.length;
        restaurando = true;
        try { surveysMemoria = anterior.slice(); window.renderizarSurveys(); } finally { restaurando = false; }
        ultimaLista = surveysMemoria.slice();
        const dif = surveysMemoria.length - antes;
        toast('Desfeito', dif < 0 ? `${-dif} survey(s) retirado(s) da lista.` : dif > 0 ? `${dif} survey(s) de volta na lista.` : 'A lista voltou ao estado anterior.', 'success', 2500);
    }
    document.addEventListener('keydown', (e) => {
        if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
        const alvo = e._alvoOriginal || e.target;
        const k = (e.key || '').toLowerCase();
        if (k === 'z' && !e.shiftKey) {
            if (campoDeTexto(alvo) || campoDeTexto(document.activeElement)) return;   // dentro de um campo, o Ctrl+Z é do campo
            if (document.querySelector('.multiuc-overlay[style*="flex"]')) return;
            e.preventDefault();
            desfazer();
        } else if (k === 'enter') {
            const btn = document.getElementById('addBtn');
            if (!btn) return;
            e.preventDefault();
            btn.click();
        }
    });

    // ---------------- recuperar rascunho ----------------
    function mostrarAvisoRascunho(r) {
        const qtd = r.surveys.length;
        const quando = new Date(r.salvoEm).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
        const box = document.createElement('div');
        box.className = 'rascunho-aviso';
        box.innerHTML = '<div class="rascunho-txt"><strong></strong><span></span></div>' +
            '<div class="rascunho-bt"><button type="button" data-a="rec" class="btn-primary">Recuperar</button>' +
            '<button type="button" data-a="desc">Descartar</button></div>';
        box.querySelector('strong').textContent = `Você tem ${qtd} survey(s) não exportado(s)`;
        box.querySelector('span').textContent = `Salvos neste navegador em ${quando}. Recuperar coloca de volta na lista (junto com os que já estiverem nela).`;
        box.querySelector('[data-a="rec"]').addEventListener('click', () => {
            decidido = true; pendente = null; box.remove();
            aplicarLista(r.surveys.concat(surveysMemoria));
            if (typeof expandirCard === 'function') expandirCard('listPanel');
            toast('Rascunho recuperado', `${qtd} survey(s) de volta na lista.`, 'success', 4000);
        });
        box.querySelector('[data-a="desc"]').addEventListener('click', () => {
            if (!confirm(`Descartar ${qtd} survey(s) não exportado(s)? Isso não pode ser desfeito.`)) return;
            decidido = true; pendente = null; box.remove();
            salvarDepois();
            atualizarStatus();
        });
        const alvo = document.getElementById('panel2') || document.body;
        alvo.insertBefore(box, alvo.firstChild);
    }
    (async () => {
        try {
            const r = await lerRascunho();
            if (r && Array.isArray(r.surveys) && r.surveys.length) { pendente = r; mostrarAvisoRascunho(r); }
            else decidido = true;
        } catch (e) { console.warn('[rascunho] indisponível:', e); decidido = true; }
        salvarDepois();
        atualizarStatus();
    })();

    // ---------------- barra de status (12) ----------------
    let barra = null;
    function criarBarra() {
        const mapa = document.getElementById('map');
        if (!mapa || barra) return;
        barra = document.createElement('div');
        barra.className = 'status-mapa';
        barra.id = 'statusMapa';
        mapa.parentElement.appendChild(barra);
    }
    function atualizarStatus() {
        criarBarra();
        if (!barra) return;
        const partes = [];
        const n = surveysMemoria.length;
        partes.push(`<span class="st-item"><b>${n}</b> survey(s) na lista</span>`);
        if (pendente) partes.push('<span class="st-item st-alerta">rascunho esperando: Recuperar ou Descartar</span>');
        else if (ultimoSalvo === -1) partes.push('<span class="st-item st-alerta">rascunho NÃO salvo neste navegador</span>');
        else if (n && ultimoSalvo) partes.push(`<span class="st-item st-ok">rascunho salvo ${new Date(ultimoSalvo).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span>`);
        partes.push(navigator.onLine ? '<span class="st-item st-ok">online</span>' : '<span class="st-item st-alerta">sem internet</span>');
        if (typeof proximoCorteLogout === 'function') {
            const falta = Math.max(0, proximoCorteLogout().getTime() - Date.now());
            const h = Math.floor(falta / 3600000), m = Math.floor((falta % 3600000) / 60000);
            partes.push(`<span class="st-item${falta < 30 * 60000 ? ' st-alerta' : ''}">logout em ${h ? h + 'h' : ''}${String(m).padStart(h ? 2 : 1, '0')}min</span>`);
        }
        barra.innerHTML = partes.join('<span class="st-sep">•</span>');
    }
    window.addEventListener('online', atualizarStatus);
    window.addEventListener('offline', atualizarStatus);
    setInterval(atualizarStatus, 30000);
    atualizarStatus();
})();

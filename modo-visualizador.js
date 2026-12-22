// ============================================
// [NOVO] MODO VISUALIZADOR: Clássico / Duas janelas
// • Clássico: tudo como sempre.
// • Duas janelas:
//   - Esta janela: IA (esquerda) + Mapa (direita), meio a meio. Os botões 5 a 9 do topo
//     abrem uma gaveta com esses painéis por cima do mapa.
//   - Segunda janela: à esquerda os painéis 1, 2 e 4 (sanfona: abrir um recolhe os outros);
//     à direita o painel 3, compacto para caber inteiro. Cada lado com sua própria rolagem.
//   É a MESMA página (mesmo JavaScript), por isso tudo que se faz numa janela aparece na outra
//   na hora, igual ao chat em pop-up. Dá para levar cada janela para um monitor.
//   Fechar a janela do formulário volta para o Clássico.
// Carregado por último (depois do ia-popup.js, que faz as buscas por id olharem nas duas janelas).
// ============================================
(function modoVisualizador() {
    const btn = document.getElementById('modoVisBtn');
    const menu = document.getElementById('modoVisMenu');
    const colLeft = document.querySelector('.col-left');
    const layout = document.querySelector('.layout-2col');
    const chat = document.getElementById('iaChat');
    if (!btn || !menu || !colLeft || !layout) return;

    const toast = (t, m, tipo = 'info', ms = 5000) => (typeof showToast === 'function' ? showToast(t, m, tipo, ms) : console.log(t, m));
    let jan = null;              // janela do formulário
    let doc2 = null;
    let movidos = [];            // janelas/avisos que foram para a janela do formulário
    let obsCorpo = null, obsTema = null;
    let chatEstadoAntes = null;
    const dialogosOriginais = {};
    let guardados = [];          // [elemento, marcador] para devolver cada painel ao lugar de origem
    let gaveta = null;           // gaveta dos painéis 5 a 9 nesta janela
    let obsSanfona = null;       // 1, 2 e 4: abrir um recolhe os outros
    const IDS_ESQ = ['panel1', 'resultsPanel', 'listPanel'];
    const IDS_DIR = ['formPanel'];
    const IDS_GAVETA = ['secaoFerramentas', 'uploadPanel', 'ibgePanel', 'clientesPanel', 'ceosPanel', 'loginsPanel'];
    const getLocal = (id) => (window.__getElementByIdOriginal || document.getElementById.bind(document))(id);
    function moverPara(destino, ids) {
        ids.forEach(id => {
            const el = getLocal(id) || (doc2 && doc2.getElementById(id));
            if (!el || el.parentNode === destino) return;
            const marca = el.ownerDocument.createComment('mv:' + id);
            el.parentNode.insertBefore(marca, el);
            guardados.push([el, marca]);
            destino.appendChild(el);
        });
    }
    function criarGaveta() {
        if (gaveta) return gaveta;
        gaveta = document.createElement('aside');
        gaveta.className = 'mv-gaveta';
        gaveta.id = 'mvGaveta';
        gaveta.hidden = true;
        gaveta.innerHTML = '<div class="mv-gaveta-topo"><strong>Ferramentas (5 a 9)</strong><button type="button" class="mv-gaveta-fechar" title="Fechar">✕</button></div><div class="mv-gaveta-corpo"></div>';
        gaveta.querySelector('.mv-gaveta-fechar').addEventListener('click', () => { gaveta.hidden = true; });
        document.body.appendChild(gaveta);
        return gaveta;
    }

    // ---------- menu ----------
    function marcarMenu() {
        menu.querySelectorAll('[data-modo-vis]').forEach(b => b.classList.toggle('ativo', b.dataset.modoVis === (jan ? 'duas' : 'classico')));
        btn.classList.toggle('ativo', !!jan);
    }
    btn.addEventListener('click', (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; marcarMenu(); });
    document.addEventListener('click', (e) => { if (!menu.hidden && !e.target.closest('#modoVisMenu')) menu.hidden = true; });
    menu.querySelectorAll('[data-modo-vis]').forEach(b => b.addEventListener('click', () => {
        menu.hidden = true;
        if (b.dataset.modoVis === 'duas') abrirDuasJanelas(); else { localStorage.setItem('modoVisualizador', 'classico'); voltarClassico(); }
    }));

    // ---------- utilitários ----------
    function copiarEstilos(destino) {
        [...document.styleSheets].forEach(ss => {
            try {
                const st = destino.createElement('style');
                st.textContent = [...ss.cssRules].map(r => r.cssText).join('\n');
                destino.head.appendChild(st);
            } catch (e) {
                if (!ss.href) return;
                const link = destino.createElement('link');
                link.rel = 'stylesheet'; link.href = ss.href;
                destino.head.appendChild(link);
            }
        });
    }
    const copiarTema = () => { if (doc2) [...document.documentElement.attributes].forEach(a => doc2.documentElement.setAttribute(a.name, a.value)); };
    const ajustarMapa = () => { if (typeof map !== 'undefined' && map) setTimeout(() => map.invalidateSize(), 60); };
    function posicionarChat() {
        if (!chat || !document.body.classList.contains('modo-duas-janelas')) return;
        const h = document.querySelector('.app-header');
        chat.style.top = ((h ? h.getBoundingClientRect().bottom : 60) + 12) + 'px';
    }

    // ---------- duas janelas ----------
    function abrirDuasJanelas(automatico) {
        automatico = automatico === true;
        if (jan && !jan.closed) { jan.focus(); return; }
        const w = Math.min(1300, screen.availWidth || 1300), h = screen.availHeight || 900;
        jan = window.open('', 'cadastroSurveyFormulario', `width=${w},height=${h},left=0,top=0`);
        if (!jan) {
            if (!automatico) toast('Janela bloqueada', 'O navegador bloqueou a segunda janela. Permita pop-ups para este site e tente de novo.', 'warning', 8000);
            mostrarReabrir();
            return;
        }
        localStorage.setItem('modoVisualizador', 'duas');   // [NOVO] lembra a escolha
        if (botaoReabrir) { botaoReabrir.remove(); botaoReabrir = null; }
        doc2 = jan.document;
        doc2.open();
        doc2.write('<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Cadastro do survey • LOGICTEL</title></head>' +
            '<body class="janela-formulario"><header class="jf-topo"><strong>LOGICTEL</strong><span>Cadastro do survey</span>' +
            '<small>O mapa e a IA estão na outra janela. Fechar esta janela volta para o modo Clássico.</small></header>' +
            '<main class="jf-main"><div class="jf-col" id="jfEsq"></div><div class="jf-col" id="jfDir"></div></main></body></html>');
        doc2.close();
        copiarEstilos(doc2);
        copiarTema();
        obsTema = new MutationObserver(copiarTema);
        obsTema.observe(document.documentElement, { attributes: true });

        window.__docsExtras = (window.__docsExtras || []).filter(d => d !== doc2).concat(doc2);
        // painéis 1, 2 e 4 à esquerda; 3 à direita (na outra janela). 5 a 9 na gaveta desta janela.
        moverPara(doc2.getElementById('jfEsq'), IDS_ESQ);
        moverPara(doc2.getElementById('jfDir'), IDS_DIR);
        moverPara(criarGaveta().querySelector('.mv-gaveta-corpo'), IDS_GAVETA);
        if (typeof expandirCard === 'function') expandirCard('formPanel');
        ligarSanfona();

        // esta janela: mapa e IA meio a meio
        document.body.classList.add('modo-duas-janelas');
        if (chat) { chatEstadoAntes = chat.dataset.state; if (!chat.classList.contains('ia-chat-pip')) chat.dataset.state = 'open'; }
        posicionarChat();
        ajustarMapa();

        // teclas (Ctrl+B, Esc...) e cliques fora da busca funcionam também na janela do formulário
        doc2.addEventListener('keydown', (e) => {
            const ev = new KeyboardEvent('keydown', { key: e.key, code: e.code, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, bubbles: true, cancelable: true });
            ev._alvoOriginal = e.target;   // atalhos (Ctrl+Z) sabem se o foco estava num campo da janela do formulário
            document.dispatchEvent(ev);
            if (ev.defaultPrevented) e.preventDefault();
        });
        doc2.addEventListener('click', (e) => {
            if (!e.target.closest || e.target.closest('.search-box')) return;
            const sug = doc2.getElementById('suggestions');
            if (sug) sug.style.display = 'none';
        });
        // avisos (toasts) aparecem na janela que está em uso
        const levarAvisos = (paraDoc) => {
            const tc = document.getElementById('toastContainer');
            if (tc && tc.ownerDocument !== paraDoc) paraDoc.body.appendChild(tc);
        };
        jan.addEventListener('focus', () => levarAvisos(doc2));
        window.addEventListener('focus', aoFocarPrincipal);
        // janelas de edição (ex.: UCs, trocar roteiro) abertas a partir do formulário vão junto com ele
        obsCorpo = new MutationObserver((muts) => {
            if (!doc2 || !doc2.hasFocus()) return;
            muts.forEach(m => m.addedNodes.forEach(n => {
                if (n.nodeType !== 1) return;
                const ehJanela = n.classList.contains('multiuc-overlay') || (n.style && n.style.position === 'fixed' && /inset/.test(n.style.cssText));
                if (ehJanela) { doc2.body.appendChild(n); movidos.push(n); }
            }));
        });
        obsCorpo.observe(document.body, { childList: true });
        // a janela de UCs é criada uma vez e reaproveitada: se já existe, vai também
        document.querySelectorAll('.multiuc-overlay').forEach(n => { if (n.ownerDocument === document) { doc2.body.appendChild(n); movidos.push(n); } });

        // [CORREÇÃO v.29f] confirmações ("Remover este survey?") e alertas abertos a partir da janela do
        // formulário apareciam na OUTRA janela (às vezes em outro monitor) e a tela parecia travada.
        // Agora aparecem na janela que está em uso.
        ['confirm', 'alert', 'prompt'].forEach(nome => {
            const orig = dialogosOriginais[nome] || (dialogosOriginais[nome] = window[nome]);
            window[nome] = function () {
                const alvo = (jan && !jan.closed && doc2 && doc2.hasFocus()) ? jan : window;
                return (alvo === window ? orig : alvo[nome]).apply(alvo, arguments);
            };
        });

        jan.addEventListener('pagehide', devolver, { once: true });
        window.addEventListener('beforeunload', fecharJanela);
        marcarMenu();
        jan.focus();
    }
    // Sanfona da coluna esquerda (1, 2 e 4): quando um abre, os outros recolhem.
    function ligarSanfona() {
        const corpo = (id) => { const p = doc2 && doc2.getElementById(id); return p ? p.querySelector('.card-body') : null; };
        const abertos = () => IDS_ESQ.filter(id => { const c = corpo(id); return c && !c.classList.contains('collapsed'); });
        const recolher = (id) => { if (typeof recolherCard === 'function') recolherCard(id); };
        // começa com um só aberto: o 1 (ou o que já estava aberto primeiro)
        const ab = abertos();
        const manter = ab.length ? ab[0] : 'panel1';
        if (!ab.length && typeof expandirCard === 'function') expandirCard('panel1');
        IDS_ESQ.filter(id => id !== manter).forEach(recolher);
        obsSanfona = new MutationObserver((muts) => {
            muts.forEach(m => {
                const c = m.target;
                if (c.classList.contains('collapsed')) return;          // só reage quando um painel abre
                const id = c.closest('.card') && c.closest('.card').id;
                if (!IDS_ESQ.includes(id)) return;
                IDS_ESQ.filter(o => o !== id).forEach(o => { const oc = corpo(o); if (oc && !oc.classList.contains('collapsed')) recolher(o); });
            });
        });
        IDS_ESQ.forEach(id => { const c = corpo(id); if (c) obsSanfona.observe(c, { attributes: true, attributeFilter: ['class'] }); });
    }
    function aoFocarPrincipal() {
        const tc = document.getElementById('toastContainer');
        if (tc && tc.ownerDocument !== document) document.body.appendChild(tc);
    }
    function fecharJanela() { if (jan && !jan.closed) jan.close(); }

    function devolver() {
        if (!doc2) return;
        Object.keys(dialogosOriginais).forEach(nome => { window[nome] = dialogosOriginais[nome]; });
        guardados.reverse().forEach(([el, marca]) => { if (marca.parentNode) { marca.parentNode.insertBefore(el, marca); marca.remove(); } else colLeft.appendChild(el); });
        guardados = [];
        if (gaveta) gaveta.hidden = true;
        movidos.forEach(n => { if (n.ownerDocument !== document) document.body.appendChild(n); });
        movidos = [];
        aoFocarPrincipal();
        if (obsSanfona) { obsSanfona.disconnect(); obsSanfona = null; }
        if (obsCorpo) { obsCorpo.disconnect(); obsCorpo = null; }
        if (obsTema) { obsTema.disconnect(); obsTema = null; }
        window.removeEventListener('focus', aoFocarPrincipal);
        window.removeEventListener('beforeunload', fecharJanela);
        window.__docsExtras = (window.__docsExtras || []).filter(d => d !== doc2);
        document.body.classList.remove('modo-duas-janelas');
        if (chat) { chat.style.top = ''; if (chatEstadoAntes && !chat.classList.contains('ia-chat-pip')) chat.dataset.state = chatEstadoAntes; }
        doc2 = null; jan = null;
        ajustarMapa();
        marcarMenu();
    }
    function voltarClassico() {
        if (!jan) { marcarMenu(); return; }
        fecharJanela();       // dispara "pagehide" → devolver()
        setTimeout(devolver, 300);   // garantia, se o navegador não avisar
    }

    // botões do topo no modo duas janelas: 1 a 4 levam para a janela do formulário; 5 a 9 abrem a gaveta aqui
    document.querySelectorAll('.header-nav button').forEach(b => b.addEventListener('click', () => {
        if (!jan || jan.closed) return;
        if (IDS_GAVETA.includes(b.dataset.goto)) {
            criarGaveta().hidden = false;
            requestAnimationFrame(() => { if (typeof irParaCard === 'function') irParaCard(b.dataset.goto); });
        } else {
            jan.focus();
        }
    }));
    window.addEventListener('resize', posicionarChat);
    marcarMenu();

    // [NOVO] Lembrar o modo Duas janelas: ao recarregar, tenta abrir sozinho; se o navegador bloquear
    // (ele só deixa abrir janela depois de um clique), mostra um botão para reabrir.
    let botaoReabrir = null;
    function mostrarReabrir() {
        if (botaoReabrir || localStorage.getItem('modoVisualizador') !== 'duas') return;
        botaoReabrir = document.createElement('button');
        botaoReabrir.type = 'button';
        botaoReabrir.className = 'mv-reabrir';
        botaoReabrir.textContent = '🗗 Reabrir janela do formulário (Duas janelas)';
        botaoReabrir.addEventListener('click', () => abrirDuasJanelas());
        const x = document.createElement('span');
        x.className = 'mv-reabrir-x';
        x.textContent = '✕';
        x.title = 'Voltar ao Clássico';
        x.addEventListener('click', (e) => { e.stopPropagation(); localStorage.setItem('modoVisualizador', 'classico'); botaoReabrir.remove(); botaoReabrir = null; });
        botaoReabrir.appendChild(x);
        document.body.appendChild(botaoReabrir);
    }
    if (localStorage.getItem('modoVisualizador') === 'duas') setTimeout(() => abrirDuasJanelas(true), 300);
})();

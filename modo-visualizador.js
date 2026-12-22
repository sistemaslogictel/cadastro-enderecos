// ============================================
// [NOVO] MODO VISUALIZADOR: Clássico / Duas janelas
// • Clássico: tudo como sempre.
// • Duas janelas: o formulário (painéis 1 a 9) vai para uma segunda janela do navegador,
//   em duas colunas; esta janela fica com o mapa e a IA, meio a meio.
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

    // ---------- menu ----------
    function marcarMenu() {
        menu.querySelectorAll('[data-modo-vis]').forEach(b => b.classList.toggle('ativo', b.dataset.modoVis === (jan ? 'duas' : 'classico')));
        btn.classList.toggle('ativo', !!jan);
    }
    btn.addEventListener('click', (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; marcarMenu(); });
    document.addEventListener('click', (e) => { if (!menu.hidden && !e.target.closest('#modoVisMenu')) menu.hidden = true; });
    menu.querySelectorAll('[data-modo-vis]').forEach(b => b.addEventListener('click', () => {
        menu.hidden = true;
        if (b.dataset.modoVis === 'duas') abrirDuasJanelas(); else voltarClassico();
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
    function abrirDuasJanelas() {
        if (jan && !jan.closed) { jan.focus(); return; }
        const w = Math.min(1300, screen.availWidth || 1300), h = screen.availHeight || 900;
        jan = window.open('', 'cadastroSurveyFormulario', `width=${w},height=${h},left=0,top=0`);
        if (!jan) {
            toast('Janela bloqueada', 'O navegador bloqueou a segunda janela. Permita pop-ups para este site e tente de novo.', 'warning', 8000);
            return;
        }
        doc2 = jan.document;
        doc2.open();
        doc2.write('<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Cadastro do survey • LOGICTEL</title></head>' +
            '<body class="janela-formulario"><header class="jf-topo"><strong>LOGICTEL</strong><span>Cadastro do survey</span>' +
            '<small>O mapa e a IA estão na outra janela. Fechar esta janela volta para o modo Clássico.</small></header>' +
            '<main class="app-main jf-main" id="jfMain"></main></body></html>');
        doc2.close();
        copiarEstilos(doc2);
        copiarTema();
        obsTema = new MutationObserver(copiarTema);
        obsTema.observe(document.documentElement, { attributes: true });

        window.__docsExtras = (window.__docsExtras || []).filter(d => d !== doc2).concat(doc2);
        doc2.getElementById('jfMain').appendChild(colLeft);   // o formulário inteiro vai para a outra janela

        // esta janela: mapa e IA meio a meio
        document.body.classList.add('modo-duas-janelas');
        if (chat) { chatEstadoAntes = chat.dataset.state; if (!chat.classList.contains('ia-chat-pip')) chat.dataset.state = 'open'; }
        posicionarChat();
        ajustarMapa();

        // teclas (Ctrl+B, Esc...) e cliques fora da busca funcionam também na janela do formulário
        doc2.addEventListener('keydown', (e) => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, code: e.code, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, bubbles: true }));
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

        jan.addEventListener('pagehide', devolver, { once: true });
        window.addEventListener('beforeunload', fecharJanela);
        marcarMenu();
        jan.focus();
    }
    function aoFocarPrincipal() {
        const tc = document.getElementById('toastContainer');
        if (tc && tc.ownerDocument !== document) document.body.appendChild(tc);
    }
    function fecharJanela() { if (jan && !jan.closed) jan.close(); }

    function devolver() {
        if (!doc2) return;
        layout.insertBefore(colLeft, layout.firstChild);
        movidos.forEach(n => { if (n.ownerDocument !== document) document.body.appendChild(n); });
        movidos = [];
        aoFocarPrincipal();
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

    // botões 1 a 9 do topo: no modo duas janelas, levam para a janela do formulário
    document.querySelectorAll('.header-nav button').forEach(b => b.addEventListener('click', () => { if (jan && !jan.closed) jan.focus(); }));
    window.addEventListener('resize', posicionarChat);
    marcarMenu();
})();

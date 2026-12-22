// ============================================
// [NOVO] CHAT DA IA EM JANELA POP-UP
// Usa a "Document Picture-in-Picture" do Chrome/Edge (versão 116+): o chat vai para uma janelinha
// que fica sempre por cima, mas continua sendo a MESMA página. Por isso os botões do chat
// (IBGE, Linhas, Clientes...) continuam agindo no mapa da janela principal.
// Ao fechar a janela pop-up, o chat volta para o lugar de sempre.
// Carregado por último (depois de script.js e dos outros arquivos).
// ============================================
(function chatIaPopup() {
    const btn = document.getElementById('iaPopupBtn');
    const chat = document.getElementById('iaChat');
    if (!btn || !chat) return;

    let pip = null;            // janela pop-up aberta
    let lugar = null;          // onde o chat estava (para voltar)
    let aviso = null;          // etiqueta "Chat em janela separada" na tela principal
    let obsTema = null;
    let estadoAntes = null;

    // Partes do código procuram elementos do chat com document.getElementById/querySelector.
    // Enquanto o chat está no pop-up, essas buscas também olham dentro dele.
    // Vale também para a janela do formulário do "Modo visualizador" (window.__docsExtras).
    const getOrig = document.getElementById.bind(document);
    const qsOrig = document.querySelector.bind(document);
    const qsaOrig = document.querySelectorAll.bind(document);
    const extras = () => [pip && pip.document].concat(window.__docsExtras || []).filter(d => d && d !== document);
    document.getElementById = (id) => {
        const el = getOrig(id);
        if (el) return el;
        for (const d of extras()) { const x = d.getElementById(id); if (x) return x; }
        return null;
    };
    document.querySelector = (sel) => {
        const el = qsOrig(sel);
        if (el) return el;
        for (const d of extras()) { const x = d.querySelector(sel); if (x) return x; }
        return null;
    };
    document.querySelectorAll = (sel) => {
        const a = qsaOrig(sel);
        const ds = extras();
        if (!ds.length) return a;
        const mais = ds.flatMap(d => [...d.querySelectorAll(sel)]);
        return mais.length ? [...a, ...mais] : a;
    };
    window.__getElementByIdOriginal = getOrig;

    const suportado = () => 'documentPictureInPicture' in window;

    function copiarEstilos(destino) {
        [...document.styleSheets].forEach(ss => {
            try {
                const css = [...ss.cssRules].map(r => r.cssText).join('\n');
                const st = destino.createElement('style');
                st.textContent = css;
                destino.head.appendChild(st);
            } catch (e) {   // folha de outro domínio (ex.: CDN): copia o link
                if (!ss.href) return;
                const link = destino.createElement('link');
                link.rel = 'stylesheet';
                link.href = ss.href;
                destino.head.appendChild(link);
            }
        });
    }
    function copiarTema(destino) {
        [...document.documentElement.attributes].forEach(a => destino.documentElement.setAttribute(a.name, a.value));
    }

    function atualizarBotao() {
        btn.title = pip ? 'Voltar o chat para a tela' : 'Abrir em janela pop-up';
        btn.setAttribute('aria-label', btn.title);
    }

    async function abrir() {
        if (!suportado()) {
            if (typeof showToast === 'function') {
                showToast('Pop-up indisponível', 'Seu navegador não permite o chat em janela separada. Use o Google Chrome ou o Microsoft Edge atualizados.', 'warning', 8000);
            }
            return;
        }
        try {
            const largura = Math.max(420, Math.round(chat.getBoundingClientRect().width) || 600);
            pip = await window.documentPictureInPicture.requestWindow({ width: largura, height: 640 });
        } catch (e) {
            console.warn('[IA pop-up]', e);
            pip = null;
            return;
        }
        copiarEstilos(pip.document);
        copiarTema(pip.document);
        pip.document.title = 'IA Logictel';
        pip.document.body.style.margin = '0';
        obsTema = new MutationObserver(() => pip && copiarTema(pip.document));
        obsTema.observe(document.documentElement, { attributes: true });

        lugar = { pai: chat.parentNode, proximo: chat.nextSibling };
        estadoAntes = chat.dataset.state;
        chat.dataset.state = 'open';
        chat.classList.add('ia-chat-pip');
        pip.document.body.appendChild(chat);

        // aviso na tela principal: clicar traz o chat de volta
        aviso = document.createElement('div');
        aviso.className = 'ia-chat-pip-aviso';
        aviso.textContent = '🤖 Chat da IA em janela separada • clique para trazer de volta';
        aviso.addEventListener('click', fechar);
        document.body.appendChild(aviso);

        pip.addEventListener('pagehide', devolver, { once: true });
        atualizarBotao();
        const body = pip.document.getElementById('iaChatBody');
        if (body) body.scrollTop = body.scrollHeight;
    }

    function devolver() {
        if (!lugar) return;
        chat.classList.remove('ia-chat-pip');
        lugar.pai.insertBefore(chat, lugar.proximo && lugar.proximo.parentNode === lugar.pai ? lugar.proximo : null);
        chat.dataset.state = estadoAntes === 'minimized' ? 'open' : (estadoAntes || 'open');
        lugar = null;
        if (obsTema) { obsTema.disconnect(); obsTema = null; }
        if (aviso) { aviso.remove(); aviso = null; }
        pip = null;
        atualizarBotao();
    }

    function fechar() {
        if (pip) pip.close();   // dispara "pagehide" → devolver()
        else devolver();
    }

    btn.addEventListener('click', (e) => {
        e.stopPropagation();    // o clique no cabeçalho não deve minimizar
        if (pip) fechar(); else abrir();
    });
    if (!suportado()) btn.title = 'Abrir em janela pop-up (Chrome ou Edge)';
})();

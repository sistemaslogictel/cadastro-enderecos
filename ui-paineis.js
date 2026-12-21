// ============================================
// PAINÉIS DE FERRAMENTAS (5 a 9): RECOLHIDOS E LEMBRADOS
// Arquivo novo, carregado depois de script.js e editor-zip.js.
//
// - As ferramentas começam recolhidas (já vêm assim no index.html, sem "piscar" na tela).
// - O que você abrir ou fechar fica salvo neste navegador (localStorage) e volta igual no próximo acesso.
// - Funciona com qualquer forma de abrir: clique no cabeçalho, na setinha ou nos botões 5-9 do topo.
// - "Recolher todas" fecha as ferramentas de uma vez.
// Os passos 1 a 4 (fluxo do survey) não são afetados: continuam abrindo/fechando como antes.
// ============================================
(function uiPaineis() {
    const FERRAMENTAS = ['uploadPanel', 'ibgePanel', 'editZipPanel', 'clientesPanel', 'ceosPanel'];
    const CHAVE = 'paineisFerramentasAbertos';

    let abertos = {};
    try { abertos = JSON.parse(localStorage.getItem(CHAVE) || '{}') || {}; } catch (e) { abertos = {}; }
    const salvar = () => { try { localStorage.setItem(CHAVE, JSON.stringify(abertos)); } catch (e) { /* modo privado */ } };

    function definirAberto(panel, aberto) {
        const body = panel.querySelector('.card-body');
        const toggle = panel.querySelector('.toggle-btn');
        if (!body) return;
        body.classList.toggle('collapsed', !aberto);
        if (toggle) {
            toggle.classList.toggle('collapsed', !aberto);
            toggle.setAttribute('aria-expanded', String(aberto));
        }
    }

    FERRAMENTAS.forEach(id => {
        const panel = document.getElementById(id);
        const body = panel && panel.querySelector('.card-body');
        if (!body) return;

        // restaura o último estado (padrão: recolhido)
        definirAberto(panel, abertos[id] === true);

        // observa a classe "collapsed" do corpo: pega todas as formas de abrir/fechar do script.js
        new MutationObserver(() => {
            const aberto = !body.classList.contains('collapsed');
            if (abertos[id] !== aberto) { abertos[id] = aberto; salvar(); }
        }).observe(body, { attributes: true, attributeFilter: ['class'] });
    });

    document.getElementById('recolherFerramentasBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        FERRAMENTAS.forEach(id => { const p = document.getElementById(id); if (p) definirAberto(p, false); });
    });

    // Esconde o divisor "Ferramentas" quando nenhum painel de ferramenta está visível para o usuário
    function atualizarDivisor() {
        const div = document.getElementById('secaoFerramentas');
        if (!div) return;
        const algumVisivel = FERRAMENTAS.some(id => {
            const p = document.getElementById(id);
            return p && p.style.display !== 'none';
        });
        div.style.display = algumVisivel ? '' : 'none';
    }
    FERRAMENTAS.forEach(id => {
        const p = document.getElementById(id);
        if (p) new MutationObserver(atualizarDivisor).observe(p, { attributes: true, attributeFilter: ['style'] });
    });
    atualizarDivisor();
})();

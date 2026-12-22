// ============================================
// [NOVO] 9. LOGINS E TÉCNICOS
// - Carrega o técnico do Netwin do login atual (window.tecnicoLogin), usado no XML do ZIP.
// - Painel 9, visível só para o ATR757584: cria/edita logins (login, senha, nome, técnico no Netwin).
//   A permissão é conferida no banco (funções admin_*); esconder o painel é só conforto visual.
// Carregado depois de script.js. Precisa do SQL 2_logins_e_tecnicos.sql.
// ============================================
(function loginsETecnicos() {
    const $ = (id) => document.getElementById(id);
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const toast = (t, m, tipo = 'info', ms = 5000) => (typeof showToast === 'function' ? showToast(t, m, tipo, ms) : console.log(t, m));
    const sb = () => (typeof supabaseClient !== 'undefined' && supabaseClient) ? supabaseClient : (window.supabaseClient || null);
    const loginAtual = () => (sessionStorage.getItem('usuarioLogado') || '').trim().toUpperCase();
    const ehAdminLogins = () => loginAtual() === 'ATR757584';
    const semFuncao = (e) => /function .* does not exist|PGRST202|Could not find the function/i.test(((e && e.message) || '') + ((e && e.code) || ''));
    const fmtData = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '-');

    // ---------- técnico do login atual ----------
    async function carregarMeuTecnico() {
        if (!sb()) return;
        try {
            const { data, error } = await sb().rpc('meu_tecnico');
            if (error) { if (!semFuncao(error)) console.warn('[TÉCNICO]', error); return; }
            const t = Array.isArray(data) ? data[0] : data;
            window.tecnicoLogin = t && t.tecnico_nome ? { nome: t.tecnico_nome, id: t.tecnico_id || '' } : null;
        } catch (e) { console.warn('[TÉCNICO]', e); }
    }

    // ---------- painel 9 ----------
    let logins = [];

    function status(msg, erro) {
        const el = $('lgStatus');
        if (!el) return;
        el.textContent = msg || '';
        el.style.color = erro ? '#dc2626' : '';
    }

    function renderLista() {
        const el = $('lgLista');
        if (!el) return;
        if (!logins.length) { el.innerHTML = '<small>Nenhum login encontrado.</small>'; return; }
        el.innerHTML = `
            <table class="logins-tabela">
                <thead><tr><th>Login</th><th>Nome</th><th>Técnico no Netwin</th><th>ID</th><th>Último acesso</th></tr></thead>
                <tbody>${logins.map((l, i) => `
                    <tr data-i="${i}" title="Clique para editar">
                        <td><strong>${esc(l.login)}</strong></td>
                        <td>${esc(l.nome || '-')}</td>
                        <td>${l.tecnico_nome ? esc(l.tecnico_nome) : (/^ATR/.test(l.login) ? '<span class="lg-falta">não cadastrado</span>' : '-')}</td>
                        <td>${l.tecnico_id ? esc(l.tecnico_id) : (l.tecnico_nome ? '<span class="lg-falta">sem ID</span>' : '-')}</td>
                        <td>${esc(fmtData(l.ultimo_acesso))}</td>
                    </tr>`).join('')}
                </tbody>
            </table>`;
        el.querySelectorAll('tr[data-i]').forEach(tr => tr.addEventListener('click', () => preencher(logins[Number(tr.dataset.i)])));
        if ($('loginsHint')) $('loginsHint').textContent = `${logins.length} login(s)`;
    }

    function preencher(l) {
        $('lgLogin').value = l.login || '';
        $('lgSenha').value = '';
        $('lgSenha').placeholder = 'Em branco = mantém a senha atual';
        $('lgNome').value = l.nome || '';
        $('lgTecnico').value = l.tecnico_nome || '';
        $('lgTecnicoId').value = l.tecnico_id || '';
        status(`Editando ${l.login}. Deixe a senha em branco para manter a atual.`);
        $('lgNome').focus();
    }

    function limpar() {
        $('loginsForm').reset();
        $('lgSenha').placeholder = 'Mínimo 6 caracteres';
        status('');
    }

    async function carregarLista() {
        const el = $('lgLista');
        try {
            const { data, error } = await sb().rpc('admin_listar_logins');
            if (error) throw error;
            logins = data || [];
            renderLista();
        } catch (e) {
            if (el) el.innerHTML = semFuncao(e)
                ? '<small>Rode o SQL <strong>2_logins_e_tecnicos.sql</strong> no Supabase para usar este painel.</small>'
                : `<small>Erro ao carregar os logins: ${esc(e.message || e)}</small>`;
        }
    }

    async function salvar(ev) {
        ev.preventDefault();
        const login = $('lgLogin').value.trim().toUpperCase();
        const senha = $('lgSenha').value;
        const nome = $('lgNome').value.trim();
        const tecnico = $('lgTecnico').value.trim();
        const tecnicoId = $('lgTecnicoId').value.trim();
        const existe = logins.some(l => l.login === login);
        if (!/^[A-Z]{2,}\d+$/.test(login)) { status('Login inválido: use letras seguidas de números (ex.: ATR682238).', true); return; }
        if (!existe && senha.length < 6) { status('Login novo: a senha precisa ter pelo menos 6 caracteres.', true); return; }
        if (senha && senha.length < 6) { status('A senha precisa ter pelo menos 6 caracteres (ou deixe em branco para manter).', true); return; }
        if (!nome || !tecnico) { status('Preencha o nome e o nome do técnico no Netwin.', true); return; }
        if (tecnicoId && !/^\d+$/.test(tecnicoId)) { status('O ID do técnico deve ter só números.', true); return; }

        const btn = $('lgSalvar');
        btn.disabled = true;
        status('Salvando...');
        try {
            const { data, error } = await sb().rpc('admin_salvar_login', {
                p_login: login, p_senha: senha, p_nome: nome, p_tecnico_nome: tecnico, p_tecnico_id: tecnicoId || null
            });
            if (error) throw error;
            toast('Login salvo', data || `Login ${login} salvo.`, 'success', 5000);
            limpar();
            status(data || 'Salvo.');
            await carregarLista();
            if (login === loginAtual()) carregarMeuTecnico();
        } catch (e) {
            status('Erro: ' + (semFuncao(e) ? 'rode o SQL 2_logins_e_tecnicos.sql no Supabase.' : (e.message || e)), true);
        } finally {
            btn.disabled = false;
        }
    }

    function iniciar() {
        carregarMeuTecnico();
        const adm = ehAdminLogins();
        ['loginsPanel', 'navLoginsBtn'].forEach(id => { if ($(id)) $(id).style.display = adm ? '' : 'none'; });
        if (!adm || !$('loginsForm')) return;
        $('loginsForm').addEventListener('submit', salvar);
        $('lgLimpar').addEventListener('click', limpar);
        carregarLista();
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar);
    else iniciar();
})();

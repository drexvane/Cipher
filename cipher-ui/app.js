/** Cipher - NAMI-style agent workspace controller. */
document.addEventListener('DOMContentLoaded', () => {
    const $ = selector => document.querySelector(selector);
    const $$ = selector => [...document.querySelectorAll(selector)];
    const state = { status: null, sessions: [], selectedSession: null, answer: null, workspace: null, openFolders: new Set(['.']), openFiles: [], loadingFiles: new Set(), activeFile: null, activeSidebarTab: 'sessions' };

    const sidebarTabButtons = $$('.sidebar-tab');
    const sidebarViews = $$('.sidebar-view');
    const loadingLine = $('#loading-line');
    const sessionList = $('#session-list');
    const sessionCount = $('#session-count');
    const sessionHeading = $('#sessions-heading');
    const sessionContext = $('#session-context');
    const analysisGrid = $('#analysis-grid');
    const metricStrip = $('#metric-strip');
    const mainPlot = $('#main-plot');
    const plotCaption = $('#plot-caption');
    const answerSummary = $('#answer-summary');
    const answerModel = $('#answer-model');
    const planOutput = $('#plan-output');
    const togglePlan = $('#toggle-plan');
    const takeawaysCard = $('#takeaways-card');
    const promptForm = $('#prompt-form');
    const promptInput = $('#prompt-input');
    const settingsButton = $('#settings-button');
    const profileButton = $('#profile-button');
    const settingsMenu = $('#settings-menu');
    const profileMenu = $('#profile-menu');
    const fileUploadInput = $('#file-upload-input');
    const sessionsView = $('#sessions-view');
    const workspaceEditor = $('#workspace-editor');
    const editorTabstrip = $('#editor-tabstrip');
    const editorPanel = $('#editor-panel');
    const sidebarResizer = $('.sidebar-resizer');
    const sidebarToggle = $('#sidebar-toggle');
    const namiShell = $('.nami-shell');
    const sidecar = $('.sidecar');
    const themeOptions = $$('.theme-option');
    const themeStorageKey = 'cipher-theme';
    const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
    let preferredTheme = 'system';

    // Sidebar resize functionality
    let isResizing = false;
    let startX = 0;
    let startWidth = 0;

    function initSidebarResize() {
        const storedWidth = localStorage.getItem('cipher-sidebar-width');
        if (storedWidth) {
            document.documentElement.style.setProperty('--sidebar-width', storedWidth + 'px');
        }

        sidebarResizer.addEventListener('mousedown', (e) => {
            isResizing = true;
            startX = e.clientX;
            startWidth = sidecar.offsetWidth;
            sidebarResizer.classList.add('resizing');
            document.body.style.cursor = 'col-resize';
            document.body.style.userSelect = 'none';
            e.preventDefault();
        });

        document.addEventListener('mousemove', (e) => {
            if (!isResizing) return;
            const delta = e.clientX - startX;
            const newWidth = Math.max(200, Math.min(600, startWidth + delta));
            document.documentElement.style.setProperty('--sidebar-width', newWidth + 'px');
        });

        document.addEventListener('mouseup', () => {
            if (isResizing) {
                isResizing = false;
                sidebarResizer.classList.remove('resizing');
                document.body.style.cursor = '';
                document.body.style.userSelect = '';
                const currentWidth = sidecar.offsetWidth;
                localStorage.setItem('cipher-sidebar-width', currentWidth);
            }
        });
    }

    function toggleSidebar() {
        const isMinimized = namiShell.classList.toggle('sidebar-minimized');
        localStorage.setItem('cipher-sidebar-minimized', isMinimized ? 'true' : 'false');
        sidebarToggle.setAttribute('aria-label', isMinimized ? 'Show sidebar' : 'Hide sidebar');
    }

    function initSidebarState() {
        const isMinimized = localStorage.getItem('cipher-sidebar-minimized') === 'true';
        if (isMinimized) {
            namiShell.classList.add('sidebar-minimized');
            sidebarToggle.setAttribute('aria-label', 'Show sidebar');
        }
    }

    function storedTheme() {
        try { return localStorage.getItem(themeStorageKey) || 'system'; }
        catch (_) { return 'system'; }
    }
    function applyTheme(theme) {
        preferredTheme = ['light', 'dark', 'system'].includes(theme) ? theme : 'system';
        const resolved = preferredTheme === 'system' ? (systemTheme.matches ? 'dark' : 'light') : preferredTheme;
        document.documentElement.dataset.theme = resolved;
        themeOptions.forEach(option => option.setAttribute('aria-pressed', String(option.dataset.themeOption === preferredTheme)));
        if (state.answer) plot(state.answer.primary_chart || state.answer.figure);
    }
    function saveTheme(theme) {
        try { localStorage.setItem(themeStorageKey, theme); } catch (_) { /* Storage may be disabled. */ }
        applyTheme(theme);
    }

    function showLoading() { loadingLine.classList.remove('hidden'); }
    function hideLoading() { loadingLine.classList.add('hidden'); }
    function esc(value) {
        const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
        return String(value ?? '').replace(/[&<>"']/g, character => entities[character]);
    }
    function fmt(value) { return value == null ? '-' : typeof value === 'number' ? value.toLocaleString() : String(value); }
    function short(value, length = 60) { const text = String(value || '').trim(); return text.length > length ? `${text.slice(0, length - 1).trimEnd()}...` : text; }
    function timeAgo(iso) {
        const timestamp = Date.parse(iso);
        if (Number.isNaN(timestamp)) return 'now';
        const minutes = Math.max(0, Math.round((Date.now() - timestamp) / 60000));
        if (minutes < 1) return 'now';
        if (minutes < 60) return `${minutes}m ago`;
        if (minutes < 1440) return `${Math.round(minutes / 60)}h ago`;
        return new Date(timestamp).toLocaleDateString([], { month: 'short', day: 'numeric' });
    }
    const apiBase = (window.CIPHER_CONFIG?.API_BASE_URL || '').replace(/\/$/, '');
    let conversationId = null;
    let workInProgress = false;
    let workspaceReady = false;

    async function api(method, path, body) {
        const options = { method, headers: {}, credentials: 'include' };
        if (body instanceof FormData) options.body = body;
        else if (body !== undefined) { options.headers['Content-Type'] = 'application/json'; options.body = JSON.stringify(body); }
        const response = await fetch(apiBase + path, options);
        if (!response.ok) { const error = await response.json().catch(() => ({ detail: response.statusText })); throw new Error(error.detail || response.statusText); }
        return response.json();
    }
    function setStatus(text, ready = false) {
        const status = $('#status-text');
        status.textContent = text;
        status.classList.toggle('is-ready', ready);
    }

    function plotTheme() {
        const dark = document.documentElement.dataset.theme === 'dark';
        return {
            paper_bgcolor: dark ? '#262626' : '#f5f5f5',
            plot_bgcolor: dark ? '#262626' : '#f5f5f5',
            font: { family: 'DM Sans, sans-serif', color: dark ? '#fafafa' : '#171717', size: 12 },
            margin: { l: 42, r: 18, t: 22, b: 38 },
            xaxis: { gridcolor: dark ? 'rgba(250,250,250,.15)' : 'rgba(23,23,23,.15)', linecolor: dark ? 'rgba(250,250,250,.28)' : 'rgba(23,23,23,.28)', tickfont: { family: 'DM Mono, monospace', color: dark ? '#a3a3a3' : '#737373', size: 9 } },
            yaxis: { gridcolor: dark ? 'rgba(250,250,250,.15)' : 'rgba(23,23,23,.15)', linecolor: dark ? 'rgba(250,250,250,.28)' : 'rgba(23,23,23,.28)', tickfont: { family: 'DM Mono, monospace', color: dark ? '#a3a3a3' : '#737373', size: 9 } },
            hoverlabel: { bgcolor: dark ? '#171717' : '#171717', bordercolor: dark ? '#171717' : '#171717', font: { family: 'DM Sans, sans-serif', color: '#fafafa', size: 12 } },
            trace: dark ? '#a3a3a3' : '#525252',
        };
    }
    function plot(spec) {
        if (!spec || !spec.data || !window.Plotly) { mainPlot.innerHTML = '<p class="plot-empty">No chart was returned for this question.</p>'; return; }
        const theme = plotTheme();
        const layout = Object.assign({}, theme, spec.layout || {});
        layout.paper_bgcolor = theme.paper_bgcolor;
        layout.plot_bgcolor = theme.plot_bgcolor;
        layout.font = theme.font;
        layout.hoverlabel = theme.hoverlabel;
        ['xaxis', 'yaxis'].forEach(axis => { if (layout[axis]) Object.assign(layout[axis], theme[axis]); });
        (spec.data || []).forEach(trace => {
            if (trace.marker) { trace.marker.color = trace.marker.color || theme.trace; if (trace.marker.line) trace.marker.line.color = theme.paper_bgcolor; }
            if (trace.line) trace.line.color = theme.trace;
        });
        Plotly.newPlot(mainPlot, spec.data, layout, { responsive: true, displayModeBar: false });
    }

    function switchSidebarTab(tab) {
        state.activeSidebarTab = tab;
        sidebarTabButtons.forEach(button => {
            const selected = button.dataset.sidebarTab === tab;
            button.classList.toggle('active', selected);
            button.setAttribute('aria-selected', String(selected));
        });
        sidebarViews.forEach(view => {
            const active = view.id === `sidebar-${tab}-view`;
            view.classList.toggle('active', active);
            view.hidden = !active;
        });
        if (tab === 'sessions') hideWorkspaceEditor();
        if (tab === 'workspace' && !state.workspace) loadWorkspace();
        if (tab === 'agents') renderLibrarySidebar();
    }

    function renderSessions() {
        const filter = $('#session-search').value.trim().toLowerCase();
        const sessions = [...state.sessions].reverse().filter(item =>
            [item.subject, item.question, item.result?.dataset_name].some(value => (value || '').toLowerCase().includes(filter)));
        sessionCount.textContent = filter ? sessions.length + '/' + state.sessions.length : state.sessions.length;
        if (!sessions.length) { sessionList.innerHTML = '<p class="session-list-empty">No matching questions.</p>'; return; }
        sessionList.innerHTML = sessions.map(item => `
            <div class="session-item-row ${item.id === state.selectedSession ? 'active' : ''}">
                <button type="button" class="session-item" data-session-id="${esc(item.id)}">
                    <span class="session-item-subject">${esc(short(item.subject, 44))}</span>
                    <span class="session-item-time">${esc(timeAgo(item.time))}</span>
                </button>
                <button type="button" class="session-delete-btn" data-delete-session-id="${esc(item.id)}" aria-label="Delete chat" title="Delete chat">
                    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" width="13" height="13">
                        <line x1="18" y1="6" x2="6" y2="18"></line>
                        <line x1="6" y1="6" x2="18" y2="18"></line>
                    </svg>
                </button>
            </div>`).join('');
        $$('.session-item').forEach(item => item.addEventListener('click', () => selectSession(item.dataset.sessionId)));
        $$('.session-delete-btn').forEach(btn => btn.addEventListener('click', (e) => {
            e.stopPropagation();
            deleteSession(btn.dataset.deleteSessionId);
        }));
    }

    async function deleteSession(id) {
        showLoading();
        try {
            await api('DELETE', `/api/sessions/${encodeURIComponent(id)}`);
            state.sessions = state.sessions.filter(s => String(s.id) !== String(id));
            if (state.selectedSession === id) {
                if (state.sessions.length > 0) {
                    selectSession(state.sessions[state.sessions.length - 1].id);
                } else {
                    resetStage();
                }
            } else {
                renderSessions();
            }
        } catch (error) {
            window.alert(`Could not delete session: ${error.message}`);
        } finally {
            hideLoading();
        }
    }

    function clearResultDetails() {
        analysisGrid.classList.add('hidden');
        mainPlot.replaceChildren();
        state.answer = null;
    }
    function resetStage() {
        state.selectedSession = null;
        conversationId = null;
        sessionHeading.textContent = 'What would you like to know?';
        sessionContext.textContent = '';
        sessionContext.hidden = true;
        clearResultDetails();
        renderSuggestions(state.status?.starter_prompts);
        renderSessions();
    }

    function renderSuggestions(suggestions = []) {
        const target = $('#question-suggestions');
        target.replaceChildren();
        suggestions.slice(0, 5).forEach(question => {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = question;
            button.addEventListener('click', () => {
                promptInput.value = question;
                promptInput.focus();
            });
            target.append(button);
        });
    }

    function showNotice(message) {
        const notice = $('#workspace-notice');
        notice.textContent = message || '';
        notice.hidden = !message;
    }

    function selectSession(id) {
        hideWorkspaceEditor();
        state.selectedSession = id;
        const selected = state.sessions.find(item => item.id === id);
        renderSessions();
        if (!selected) return;
        conversationId = selected.conversation_id;
        sessionHeading.textContent = selected.subject || selected.question || 'Analysis Session';
        if (selected.question) {
            sessionContext.textContent = `“${selected.question}”`;
            sessionContext.hidden = false;
        } else {
            sessionContext.textContent = '';
            sessionContext.hidden = true;
        }
        if (selected.result) {
            renderAnswer(selected.result);
        } else if (!state.answer || state.answer.question !== (selected.question || selected.subject)) {
            clearResultDetails();
            sessionContext.textContent = selected.summary || selected.question;
            sessionContext.hidden = !sessionContext.textContent;
            renderSuggestions(selected.suggestions || state.status?.starter_prompts);
        }
    }

    function renderAnswer(result) {
        state.answer = result;
        analysisGrid.classList.remove('hidden');
        metricStrip.innerHTML = (result.tiles || []).slice(0, 5).map(tile => `<article class="metric"><span class="metric-label">${esc(tile.label)}</span><strong class="metric-value">${esc(tile.value)}</strong><span class="metric-note">${esc(tile.note || tile.about || '')}</span></article>`).join('');
        if (!metricStrip.children.length) metricStrip.innerHTML = '<article class="metric"><span class="metric-label">RESULT</span><strong class="metric-value">READY</strong></article>';
        answerSummary.textContent = result.summary || 'Cipher completed this analysis.';
        answerModel.textContent = `${result.model || 'Cipher engine'} / ${result.snapshot_id || 'current workspace'}`;
        plotCaption.textContent = result.caption || 'Computed from the active dataset';
        renderEvidence(result);
        renderSuggestions(result.follow_ups);
        planOutput.textContent = JSON.stringify(result.plan || {}, null, 2);
        planOutput.hidden = true; togglePlan.textContent = 'QUERY PLAN'; togglePlan.setAttribute('aria-expanded', 'false');
        const takeaways = result.takeaways || [];
        takeawaysCard.innerHTML = takeaways.length ? `<h2>What to notice</h2><ul>${takeaways.map(item => `<li>${esc(item)}</li>`).join('')}</ul>` : '';
        plot(result.primary_chart || result.figure);
    }
    function renderEvidence(result) {
        const target = $('#answer-evidence');
        const columns = result.columns || [];
        const rows = result.records || [];
        const link = format => 'api/export/' + format + '?answer_id=' + encodeURIComponent(result.id);
        target.replaceChildren();

        const source = document.createElement('p');
        source.textContent = [result.dataset_name, result.table_name, result.snapshot_id || 'Live import']
            .filter(Boolean).join(' · ');
        target.append(source);

        const summary = document.createElement('p');
        summary.textContent = result.plan_summary || '';
        target.append(summary);
        if (result.evidence?.notes?.length) {
            const details = document.createElement('details');
            const label = document.createElement('summary');
            label.textContent = 'How this was calculated';
            const notes = document.createElement('ul');
            result.evidence.notes.forEach(text => {
                const note = document.createElement('li');
                note.textContent = text;
                notes.append(note);
            });
            details.append(label, notes);
            target.append(details);
        }

        if (columns.length) {
            const details = document.createElement('details');
            const label = document.createElement('summary');
            label.textContent = 'Result rows (' + rows.length + ' of ' + result.result_rows + ')';
            const table = document.createElement('table');
            const header = table.createTHead().insertRow();
            columns.forEach(column => {
                const cell = document.createElement('th');
                cell.textContent = column;
                header.append(cell);
            });
            const body = table.createTBody();
            rows.forEach(record => {
                const row = body.insertRow();
                columns.forEach(column => { row.insertCell().textContent = record[column] ?? ''; });
            });
            details.append(label, table);
            target.append(details);
        }

        const exports = document.createElement('nav');
        (result.exports || ['csv', 'markdown', 'html']).forEach(format => {
            const href = apiBase + '/' + link(format);
            const anchor = document.createElement('a');
            anchor.href = href;
            anchor.textContent = 'Export ' + format.toUpperCase();
            exports.append(anchor);
        });
        if (result.evidence && result.exports.includes('csv') && result.exports.includes('json')) {
            const bundle = document.createElement('a');
            bundle.href = apiBase + '/' + link('data-bundle');
            bundle.textContent = 'CSV with calculation details';
            exports.append(bundle);
        }
        const pin = document.createElement('button');
        pin.type = 'button';
        pin.textContent = 'Save analysis';
        pin.addEventListener('click', async () => {
            const name = window.prompt('Name this analysis', result.question);
            if (name === null) return;
            try {
                await api('POST', '/api/analyses', { answer_id: result.id, name });
                showNotice('Analysis saved. Open Workspace → Analysis tools to refresh it.');
            } catch (error) { showNotice(error.message); }
        });
        exports.append(pin);
        target.append(exports);
    }

    async function loadSessions() {
        const response = await api('GET', '/api/sessions');
        state.sessions = response.sessions || [];
        if (state.selectedSession && !state.sessions.some(item => item.id === state.selectedSession)) state.selectedSession = null;
        renderSessions();
    }

    function directoryIsOpen(path) {
        return state.openFolders.has(path);
    }

    function renderWorkspaceTree(nodes, depth = 0) {
        return (nodes || []).map(node => {
            const isDirectory = node.type === 'directory';
            const isOpen = isDirectory && directoryIsOpen(node.path);
            const depthStyle = `--tree-depth:${depth}`;
            const disclosure = isDirectory ? `<span class="tree-disclosure" aria-hidden="true">${isOpen ? '⌄' : '›'}</span>` : '<span class="tree-disclosure tree-disclosure-empty" aria-hidden="true"></span>';
            return `<div class="workspace-tree-node" style="${depthStyle}">
                <button type="button" class="workspace-tree-item ${isDirectory ? 'workspace-tree-folder' : 'workspace-tree-file'} ${node.path === state.activeFile ? 'active' : ''}" role="treeitem" ${isDirectory ? `aria-expanded="${isOpen}"` : ''} data-path="${esc(node.path)}" data-kind="${esc(node.type)}" title="${esc(node.path)}">
                    ${disclosure}<span class="workspace-tree-label">${esc(node.name)}</span>
                </button>${isDirectory && isOpen ? `<div class="workspace-tree-children" role="group">${renderWorkspaceTree(node.children, depth + 1)}</div>` : ''}
            </div>`;
        }).join('');
    }

    function bindWorkspaceTree(container) {
        container.querySelectorAll('.workspace-tree-item').forEach(button => button.addEventListener('click', async () => {
            const { path, kind } = button.dataset;
            if (kind === 'directory') {
                state.openFolders.has(path) ? state.openFolders.delete(path) : state.openFolders.add(path);
                renderWorkspaceSidebar();
                return;
            }
            await openWorkspaceFile(path);
        }));
    }

    function renderWorkspaceSidebar() {
        if (!state.workspace) return;
        $('#tree-status-sidebar').textContent = state.workspace.validation_status || 'ready';
        const sidebarTree = $('#workspace-tree-sidebar');
        sidebarTree.innerHTML = renderWorkspaceTree(state.workspace.tree);
        bindWorkspaceTree(sidebarTree);
    }

    function showWorkspaceEditor() {
        sessionsView.hidden = true;
        sessionsView.classList.remove('active');
        workspaceEditor.hidden = false;
        document.body.classList.add('workspace-editor-open');
    }

    function hideWorkspaceEditor() {
        workspaceEditor.hidden = true;
        sessionsView.hidden = false;
        sessionsView.classList.add('active');
        document.body.classList.remove('workspace-editor-open');
    }

    function renderEditor() {
        const activeFile = state.openFiles.find(file => file.path === state.activeFile);
        editorTabstrip.innerHTML = state.openFiles.map((file, index) => {
            const active = file.path === state.activeFile;
            const tabId = `editor-tab-${index}`;
            return `<div class="editor-tab ${active ? 'active' : ''}">
                <button type="button" class="editor-tab-button" id="${tabId}" role="tab" aria-selected="${active}" aria-controls="editor-panel" tabindex="${active ? '0' : '-1'}" data-path="${esc(file.path)}" title="${esc(file.path)}">${esc(file.name || file.path)}</button>
                <button type="button" class="editor-tab-close" aria-label="Close ${esc(file.name || file.path)}" data-path="${esc(file.path)}">×</button>
            </div>`;
        }).join('');
        editorTabstrip.hidden = !state.openFiles.length;

        if (!activeFile) {
            editorPanel.setAttribute('aria-labelledby', '');
            editorPanel.innerHTML = `<div class="editor-empty-state"><h2>No file open</h2><p>Select a file from the Workspace sidebar to open it here.</p></div>`;
            return;
        }

        const tabIndex = state.openFiles.indexOf(activeFile);
        const loadable = ['.csv', '.tsv', '.xlsx', '.xls', '.json'].includes(activeFile.extension);
        editorPanel.setAttribute('aria-labelledby', `editor-tab-${tabIndex}`);
        editorPanel.innerHTML = `
            <div class="editor-file-view">
                <div class="editor-file-header">
                    <div><h2>${esc(activeFile.name || activeFile.path)}</h2><p>${esc(activeFile.path)}</p></div>
                    <div class="editor-file-meta"><span>${esc(activeFile.extension || 'FILE')}</span><span>${esc(activeFile.size_formatted)}</span>${activeFile.lines_count ? `<span>${esc(activeFile.lines_count)} lines</span>` : ''}</div>
                </div>
                <pre class="editor-file-content">${esc(activeFile.content)}</pre>
                ${loadable ? '<div class="file-actions"><button type="button" class="file-action-button" id="load-workspace-file">USE AS ACTIVE DATASET</button></div>' : ''}
            </div>`;
        const loadButton = $('#load-workspace-file');
        if (loadButton) loadButton.addEventListener('click', () => loadWorkspaceDataset(activeFile.path));

        editorTabstrip.querySelectorAll('.editor-tab-button').forEach(button => button.addEventListener('click', () => activateWorkspaceFile(button.dataset.path)));
        editorTabstrip.querySelectorAll('.editor-tab-close').forEach(button => button.addEventListener('click', () => closeWorkspaceFile(button.dataset.path)));
    }

    function activateWorkspaceFile(path) {
        state.activeFile = path;
        renderWorkspaceSidebar();
        renderEditor();
    }

    function closeWorkspaceFile(path) {
        const closingIndex = state.openFiles.findIndex(file => file.path === path);
        if (closingIndex < 0) return;
        const wasActive = state.activeFile === path;
        state.openFiles.splice(closingIndex, 1);
        if (wasActive) state.activeFile = state.openFiles[Math.min(closingIndex, state.openFiles.length - 1)]?.path || null;
        renderWorkspaceSidebar();
        if (state.openFiles.length) renderEditor();
        else hideWorkspaceEditor();
    }

    async function openWorkspaceFile(path) {
        const existing = state.openFiles.find(file => file.path === path);
        if (existing) {
            showWorkspaceEditor();
            activateWorkspaceFile(path);
            return;
        }
        if (state.loadingFiles.has(path)) return;

        state.loadingFiles.add(path);
        showLoading();
        state.activeFile = path;
        showWorkspaceEditor();
        renderWorkspaceSidebar();
        editorPanel.innerHTML = `<div class="editor-empty-state"><h2>Opening file</h2><p>${esc(path)}</p></div>`;
        try {
            const file = await api('GET', `/api/workspace/file?path=${encodeURIComponent(path)}`);
            if (!state.openFiles.some(openFile => openFile.path === path)) state.openFiles.push(file);
            if (state.activeFile === path) activateWorkspaceFile(path);
        } catch (error) {
            if (state.activeFile === path) {
                state.activeFile = state.openFiles.at(-1)?.path || null;
                renderWorkspaceSidebar();
                if (state.activeFile) renderEditor();
                else editorPanel.innerHTML = `<div class="editor-empty-state"><h2>Could not open file</h2><p>${esc(error.message)}</p></div>`;
            }
        } finally {
            state.loadingFiles.delete(path);
            hideLoading();
        }
    }

    async function loadWorkspaceDataset(path) {
        if (!workspaceReady || workInProgress) return;
        workInProgress = true;
        showLoading();
        try {
            await api('POST', '/api/workspace/load', { path });
            await refreshStatus();
            await loadWorkspace();
            resetStage();
            switchSidebarTab('sessions');
        } catch (error) {
            window.alert(`Could not load this dataset: ${error.message}`);
        } finally {
            workInProgress = false;
            hideLoading();
        }
    }

    function renderLibrarySidebar() {
        const target = $('#library-list-sidebar');
        const label = document.createElement('p');
        label.textContent = 'Ask Cipher about ' + (state.status?.dataset_name || 'an open dataset') + '.';
        const action = document.createElement('button');
        action.type = 'button';
        action.textContent = 'Open suggested questions';
        action.addEventListener('click', () => {
            hideWorkspaceEditor();
            switchSidebarTab('sessions');
            renderSuggestions(state.status?.starter_prompts);
            promptInput.focus();
        });
        target.replaceChildren(label, action);
    }

    async function refreshStatus() {
        state.status = await api('GET', '/api/status?compact=true');
        const ready = ['passed', 'warning'].includes(state.status.validation_status);
        const score = state.status.quality_score;
        const status = state.status.validation_status || 'unvalidated';
        const scope = (state.status.profile?.tables?.length || 0) > 1 ? state.status.table_name + ' · ' : '';
        setStatus(scope + (score == null ? status : status + ' · ' + score + '% complete'), ready);
        showNotice(state.status.recovery_message);
        if (!state.selectedSession) renderSuggestions(state.status.starter_prompts);
        renderLibrarySidebar();
    }

    const dataView = { page: 1, sort: '', direction: 'asc', search: '', revision: 0 };

    function drawTable(target, columns, rows, sort) {
        const table = document.createElement('table');
        const heading = table.createTHead().insertRow();
        columns.forEach(column => {
            const cell = document.createElement('th');
            cell.scope = 'col';
            if (sort) {
                const button = document.createElement('button');
                button.type = 'button';
                button.textContent = column;
                if (dataView.sort === column) cell.setAttribute('aria-sort', dataView.direction === 'asc' ? 'ascending' : 'descending');
                button.addEventListener('click', () => sort(column));
                cell.append(button);
            } else {
                cell.textContent = column;
            }
            heading.append(cell);
        });
        const body = table.createTBody();
        rows.forEach(record => {
            const row = body.insertRow();
            columns.forEach(column => { row.insertCell().textContent = fmt(record[column]); });
        });
        target.replaceChildren(table);
    }

    async function fetchTable() {
        const request = ++dataView.revision;
        const tableName = $('#data-table-select').value;
        const analyze = $('#analyze-table');
        analyze.disabled = !tableName || tableName === state.status?.table_name;
        analyze.textContent = analyze.disabled ? 'Active for analysis' : 'Analyze this table';
        const status = $('#data-state');
        const results = $('#data-results');
        const previous = $('#data-prev');
        const next = $('#data-next');
        previous.disabled = next.disabled = true;
        status.textContent = 'Loading rows…';
        const query = new URLSearchParams({ table_name: tableName, page: dataView.page, search: dataView.search });
        if (dataView.sort) {
            query.set('sort_col', dataView.sort);
            query.set('sort_dir', dataView.direction);
        }
        try {
            const result = await api('GET', '/api/table/data?' + query);
            if (request !== dataView.revision) return;
            dataView.page = result.page;
            status.textContent = result.total_rows ? fmt(result.total_rows) + ' rows · Page ' + result.page + ' of ' + result.total_pages : 'No matching rows.';
            drawTable(results, result.columns, result.rows, column => {
                dataView.direction = dataView.sort === column && dataView.direction === 'asc' ? 'desc' : 'asc';
                dataView.sort = column;
                dataView.page = 1;
                fetchTable();
            });
            previous.disabled = result.page <= 1;
            next.disabled = result.page >= result.total_pages;
        } catch (error) {
            if (request !== dataView.revision) return;
            status.textContent = error.message;
            results.replaceChildren();
        }
    }

    async function openData() {
        if (!workspaceReady || workInProgress) return;
        const options = $('#data-table-select');
        const fields = $('#data-dictionary');
        fields.replaceChildren();
        options.replaceChildren();
        (state.status.profile?.tables || [state.status.table_name]).filter(Boolean).forEach(table => {
            options.add(new Option(table, table));
        });
        options.value = state.status.table_name || '';
        $('#data-search').value = '';
        Object.assign(dataView, { page: 1, sort: '', direction: 'asc', search: '' });
        $('#data-dialog').showModal();
        fetchTable();
        const relationships = $('#dataset-relationship-list');
        relationships.replaceChildren();
        (state.status.candidate_joins || []).slice(0, 8).forEach(candidate => {
            const row = document.createElement('li');
            row.textContent = candidate.label + ' · ' + candidate.reason;
            relationships.append(row);
        });
        $('#dataset-relationships').hidden = !relationships.children.length;
        const notes = $('#dataset-import-note-list');
        notes.replaceChildren();
        (state.status.profile?.import_warnings || []).forEach(message => {
            const row = document.createElement('li');
            row.textContent = message;
            notes.append(row);
        });
        $('#dataset-import-notes').hidden = !notes.children.length;
        try {
            const dictionary = await api('GET', '/api/pipeline/dictionary');
            drawTable(fields, ['table', 'column', 'type', 'role', '% missing'], (dictionary.fields || []).map(field => ({
                table: field.table, column: field.name, type: field.dtype, role: field.role, '% missing': field.missing_pct,
            })));
        } catch (error) {
            fields.textContent = error.message;
        }
    }

    async function openSnapshots() {
        if (!workspaceReady || workInProgress) return;
        const dialog = $('#snapshots-dialog');
        const status = $('#snapshots-state');
        const list = $('#snapshots-list');
        list.replaceChildren();
        status.textContent = 'Loading snapshots…';
        dialog.showModal();
        try {
            const { snapshots } = await api('GET', '/api/snapshots');
            status.textContent = snapshots.length ? '' : 'Run the cleaning pipeline to save a snapshot.';
            snapshots.forEach(snapshot => {
                const row = document.createElement('article');
                row.className = 'snapshot-row';
                const detail = document.createElement('p');
                const names = snapshot.sources.map(path => path.split('/').at(-1)).join(', ');
                detail.textContent = [names || snapshot.id, snapshot.created_at.replace('T', ' '),
                    fmt(snapshot.rows) + ' rows', snapshot.validation_status].join(' · ');
                const action = document.createElement('button');
                action.type = 'button';
                action.textContent = snapshot.active ? 'Active' : 'Open snapshot';
                action.disabled = snapshot.active;
                action.addEventListener('click', async () => {
                    if (workInProgress) return;
                    workInProgress = true;
                    action.disabled = true;
                    try {
                        await api('POST', '/api/snapshots/' + encodeURIComponent(snapshot.id) + '/open');
                        await refreshStatus();
                        await loadWorkspace();
                        resetStage();
                        dialog.close();
                    } catch (error) {
                        status.textContent = error.message;
                        action.disabled = false;
                    } finally { workInProgress = false; }
                });
                row.append(detail, action);
                list.append(row);
            });
        } catch (error) { status.textContent = error.message; }
    }

    function closeMenus() { settingsMenu.hidden = true; profileMenu.hidden = true; settingsButton.setAttribute('aria-expanded', 'false'); profileButton.setAttribute('aria-expanded', 'false'); }
    let activeJob = null;

    async function runWorkspaceJob(endpoint, body) {
        if (activeJob) throw new Error('Wait for the current job.');
        const panel = $('#background-job');
        const cancel = $('#cancel-background-job');
        const status = $('#background-job-status');
        activeJob = { id: null };
        panel.hidden = false;
        cancel.disabled = true;
        status.textContent = 'Submitting…';
        try {
            let job = await api('POST', endpoint, body);
            activeJob.id = job.id;
            while (job.status === 'running') {
                status.textContent = job.stage;
                cancel.disabled = !job.can_cancel;
                await new Promise(resolve => window.setTimeout(resolve, 300));
                job = await api('GET', '/api/jobs/' + job.id);
            }
            if (job.status !== 'completed') throw new Error(job.detail || job.stage);
            return job.result;
        } finally {
            activeJob = null;
            panel.hidden = true;
        }
    }

    $('#cancel-background-job').addEventListener('click', async event => {
        if (!activeJob?.id) return;
        event.target.disabled = true;
        try { await api('DELETE', '/api/jobs/' + activeJob.id); }
        catch (error) { showNotice(error.message); }
    });

    async function runPipeline() {
        if (!workspaceReady || workInProgress || activeJob) return;
        closeMenus();
        const dialog = $('#pipeline-dialog');
        const summary = $('#pipeline-outcome');
        const checks = $('#pipeline-checks');
        try {
            const result = await runWorkspaceJob('/api/jobs/pipeline', {});
            if (result.version_id) resetStage();
            await refreshStatus();
            summary.textContent = [result.verdict, (result.sources || []).join(', '),
                result.active_snapshot_id ? 'Active snapshot ' + result.active_snapshot_id : 'Live import']
                .filter(Boolean).join(' · ');
            checks.replaceChildren();
            (result.validation?.results || []).forEach(rule => {
                const row = document.createElement('li');
                row.textContent = [rule.table, rule.status, rule.detail,
                    rule.violations ? fmt(rule.violations) + ' flagged' : ''].filter(Boolean).join(' · ');
                checks.append(row);
            });
            (result.changes || []).filter(change => change.status !== 'unchanged').forEach(change => {
                const row = document.createElement('li');
                row.textContent = [change.table, change.status,
                    change.rows_before === change.rows_after ? '' : fmt(change.rows_before) + ' → ' + fmt(change.rows_after) + ' rows',
                    change.columns_added.length ? 'Added: ' + change.columns_added.join(', ') : '',
                    change.columns_removed.length ? 'Removed: ' + change.columns_removed.join(', ') : '']
                    .filter(Boolean).join(' · ');
                checks.append(row);
            });
            dialog.showModal();
        } catch (error) {
            summary.textContent = error.message;
            checks.replaceChildren();
            dialog.showModal();
        }
    }
    async function clearSessions() {
        if (!workspaceReady || workInProgress || !window.confirm('Clear all saved questions and exports in this workspace?')) return;
        closeMenus(); showLoading();
        try { await api('POST', '/api/reset', {}); state.sessions = []; resetStage(); setStatus('sessions cleared', state.status?.validation_status === 'passed'); }
        catch (error) { window.alert(`Could not clear sessions: ${error.message}`); }
        finally { hideLoading(); }
    }
    async function loadWorkspace() {
        showLoading();
        try {
            state.workspace = await api('GET', '/api/workspace/tree');
            renderWorkspaceSidebar();
        } catch (error) {
            $('#workspace-tree-sidebar').innerHTML = `<p class="session-list-empty">${esc(error.message)}</p>`;
        } finally {
            hideLoading();
        }
    }

    async function submitQuestion(question) {
        const value = question.trim();
        if (!value || !workspaceReady || workInProgress) return;
        workInProgress = true;
        state.selectedSession = null;
        sessionHeading.textContent = value;
        sessionContext.textContent = 'Analyzing dataset...';
        sessionContext.hidden = false;
        clearResultDetails();
        renderSessions();
        showLoading();
        try {
            const result = await api('POST', '/api/ask', { question: value, conversation_id: conversationId });
            await loadSessions();
            const latest = state.sessions.find(turn => turn.id === result.id);
            if (latest) {
                if (result.ok) latest.result = result;
                selectSession(latest.id);
            }
            if (result.ok) {
                renderAnswer(result);
            } else {
                sessionHeading.textContent = 'Could not answer question';
                sessionContext.textContent = result.refusal || 'Cipher could not answer this question.';
                sessionContext.hidden = false;
                renderSuggestions(result.suggestions);
            }
        } catch (error) {
            promptInput.value = value;
            sessionHeading.textContent = 'Could not run analysis';
            sessionContext.textContent = `Analysis error: ${error.message}`;
            sessionContext.hidden = false;
        } finally {
            workInProgress = false;
            hideLoading();
        }
    }

    themeOptions.forEach(option => option.addEventListener('click', async () => {
        const theme = option.dataset.themeOption;
        saveTheme(theme);
        if (!workspaceReady) return;
        try { await api('PUT', '/api/preferences', { theme }); }
        catch (error) { showNotice(error.message); }
    }));
    $('#session-search').addEventListener('input', renderSessions);
    $('#browse-data-button').addEventListener('click', openData);
    $('#snapshots-button').addEventListener('click', openSnapshots);
    $('#validate-data-button').addEventListener('click', runPipeline);
    $('#data-search-form').addEventListener('submit', event => {
        event.preventDefault();
        dataView.search = $('#data-search').value.trim();
        dataView.page = 1;
        fetchTable();
    });
    $('#data-table-select').addEventListener('change', () => {
        Object.assign(dataView, { page: 1, sort: '', direction: 'asc' });
        fetchTable();
    });
    $('#analyze-table').addEventListener('click', async () => {
        if (!workspaceReady || workInProgress) return;
        const button = $('#analyze-table');
        const name = $('#data-table-select').value;
        workInProgress = true;
        button.disabled = true;
        try {
            await api('PUT', '/api/table/active', { table_name: name });
            await refreshStatus();
            await loadWorkspace();
            $('#data-dialog').close();
            switchSidebarTab('sessions');
            resetStage();
            showNotice('Analyzing table: ' + name);
            promptInput.focus();
        } catch (error) {
            $('#data-state').textContent = error.message;
            button.disabled = false;
        } finally { workInProgress = false; }
    });
    $('#data-prev').addEventListener('click', () => { dataView.page -= 1; fetchTable(); });
    $('#data-next').addEventListener('click', () => { dataView.page += 1; fetchTable(); });
    systemTheme.addEventListener('change', () => { if (preferredTheme === 'system') applyTheme('system'); });
    applyTheme(storedTheme());

    sidebarTabButtons.forEach(button => button.addEventListener('click', () => switchSidebarTab(button.dataset.sidebarTab)));
    sidebarToggle.addEventListener('click', toggleSidebar);
    editorTabstrip.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        const tabs = [...editorTabstrip.querySelectorAll('.editor-tab-button')];
        const currentIndex = tabs.indexOf(document.activeElement);
        if (currentIndex < 0 || !tabs.length) return;
        event.preventDefault();
        const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
        tabs[nextIndex].focus();
        activateWorkspaceFile(tabs[nextIndex].dataset.path);
    });
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !state.activeFile) return;
        const treeItem = $(`.workspace-tree-item[data-path="${CSS.escape(state.activeFile)}"]`);
        if (treeItem) treeItem.focus();
    });
    $('#new-session-button').addEventListener('click', async () => {
        if (!workspaceReady || workInProgress) return;
        workInProgress = true;
        try {
            await api('POST', '/api/sessions/new');
            hideWorkspaceEditor();
            switchSidebarTab('sessions');
            resetStage();
            promptInput.focus();
        } catch (error) {
            setStatus(error.message);
        } finally { workInProgress = false; }
    });
    settingsButton.addEventListener('click', event => { event.stopPropagation(); const open = settingsMenu.hidden; closeMenus(); settingsMenu.hidden = !open; settingsButton.setAttribute('aria-expanded', String(open)); });
    profileButton.addEventListener('click', event => { event.stopPropagation(); const open = profileMenu.hidden; closeMenus(); profileMenu.hidden = !open; profileButton.setAttribute('aria-expanded', String(open)); });
    document.addEventListener('click', event => { if (!event.target.closest('.menu-popover') && !event.target.closest('.mini-button') && !event.target.closest('.profile-button')) closeMenus(); });
    $('#run-pipeline-button').addEventListener('click', runPipeline);
    $('#reset-button').addEventListener('click', clearSessions);
    promptForm.addEventListener('submit', event => { event.preventDefault(); const question = promptInput.value; if (!workspaceReady || workInProgress) return; promptInput.value = ''; submitQuestion(question); });
    togglePlan.addEventListener('click', () => { const visible = planOutput.hidden; planOutput.hidden = !visible; togglePlan.textContent = visible ? 'HIDE PLAN' : 'QUERY PLAN'; togglePlan.setAttribute('aria-expanded', String(visible)); });
    async function importFiles(selected, options = {}) {
        const files = [...selected];
        if (!workspaceReady || workInProgress || !files.length || activeJob) return;
        if (files.length > 10 || files.reduce((bytes, file) => bytes + file.size, 0) > 50 * 1024 * 1024 ||
            files.some(file => !/\.(csv|tsv|xlsx)$/i.test(file.name))) {
            showNotice('Choose up to 10 CSV, TSV, or XLSX files totaling 50 MB or less.');
            return;
        }
        const body = new FormData();
        files.forEach(file => body.append('files', file));
        body.append('options', JSON.stringify(options));
        try {
            const result = await runWorkspaceJob('/api/jobs/import', body);
            await refreshStatus();
            resetStage();
            state.workspace = null;
            await loadWorkspace();
            if (result.profile?.import_warnings?.some(warning => warning.includes('kept as text'))) {
                showNotice('Some numeric columns were kept as text. See Browse data → Import notes.');
            }
        } catch (error) {
            showNotice('Import failed: ' + error.message);
        }
    }
    fileUploadInput.addEventListener('change', async event => {
        try { await importFiles(event.target.files); }
        finally { fileUploadInput.value = ''; }
    });
    document.addEventListener('dragover', event => {
        if ([...event.dataTransfer.types].includes('Files')) event.preventDefault();
    });
    document.addEventListener('drop', event => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        importFiles(event.dataTransfer.files);
    });

    const toolsDialog = $('#analysis-tools-dialog');
    const toolsStatus = $('#analysis-tools-status');
    const optionsFor = (select, entries, emptyLabel) => {
        select.replaceChildren();
        if (emptyLabel !== undefined) select.add(new Option(emptyLabel, ''));
        entries.forEach(([value, label]) => select.add(new Option(label, value)));
    };

    async function renderSavedAnalyses() {
        const target = $('#saved-analyses-list');
        const { analyses } = await api('GET', '/api/analyses');
        target.replaceChildren();
        if (!analyses.length) target.textContent = 'Save an answer to compare it with a newer snapshot.';
        for (const item of analyses) {
            const row = document.createElement('article');
            row.className = 'snapshot-row';
            const title = document.createElement('p');
            title.textContent = item.name + ' · ' + item.table;
            const refresh = document.createElement('button');
            refresh.textContent = 'Refresh and compare';
            refresh.addEventListener('click', async () => {
                const table = state.status?.table_name;
                if (!table || (table !== item.table && !window.confirm('Compare ' + item.table + ' against ' + table + '?'))) return;
                refresh.disabled = true;
                try {
                    const result = await api('POST', '/api/analyses/' + item.id + '/refresh', { table_name: table });
                    if (!result.ok) throw new Error(result.refusal);
                    const comparison = $('#analysis-comparison-label');
                    comparison.replaceChildren();
                    for (const [caption, snapshot] of [['Baseline', result.baseline_snapshot], ['Current', result.current_snapshot]]) {
                        if (!snapshot) {
                            comparison.append(document.createTextNode(caption + ': live import  '));
                            continue;
                        }
                        const open = document.createElement('button');
                        open.textContent = caption + ': ' + snapshot;
                        open.addEventListener('click', async () => {
                            try {
                                await api('POST', '/api/snapshots/' + encodeURIComponent(snapshot) + '/open');
                                await refreshStatus();
                                await loadWorkspace();
                                resetStage();
                                toolsDialog.close();
                            } catch (error) { toolsStatus.textContent = error.message; }
                        });
                        comparison.append(open);
                    }
                    drawTable($('#analysis-comparison'), ['group', 'metric', 'baseline', 'current', 'change'],
                        result.changes.map(row => ({ ...row, group: Object.values(row.group).join(' / ') || 'Total' })));
                    await loadSessions();
                    showNotice('Refreshed answer added to sessions.');
                } catch (error) { toolsStatus.textContent = error.message; }
                finally { refresh.disabled = false; }
            });
            const remove = document.createElement('button');
            remove.textContent = 'Remove';
            remove.addEventListener('click', async () => {
                if (!window.confirm('Remove this saved analysis?')) return;
                try {
                    await api('DELETE', '/api/analyses/' + item.id);
                    await renderSavedAnalyses();
                } catch (error) { toolsStatus.textContent = error.message; }
            });
            row.append(title, refresh);
            if (item.chart && window.Plotly) {
                const chart = document.createElement('button');
                chart.textContent = 'View saved chart';
                chart.addEventListener('click', () => {
                    const target = $('#saved-analysis-chart');
                    target.hidden = false;
                    Plotly.react(target, item.chart.data, { ...item.chart.layout, autosize: true }, { responsive: true });
                });
                row.append(chart);
            }
            row.append(remove);
            target.append(row);
        }
    }

    let joinFields = [];
    let checkedJoin = null;

    function updateJoinKeys(side) {
        const table = $('#join-' + side).value;
        optionsFor($('#join-' + side + '-key'), joinFields.filter(field => field.table === table)
            .map(field => [field.name, field.name]), 'Select a key');
    }

    $('#open-analysis-tools').addEventListener('click', async () => {
        if (!workspaceReady) return;
        toolsStatus.textContent = '';
        toolsDialog.showModal();
        try {
            const [catalog, dictionary] = await Promise.all([
                api('GET', '/api/analysis/catalog'), api('GET', '/api/pipeline/dictionary'), renderSavedAnalyses(),
            ]);
            optionsFor($('#builder-metric'), Object.entries(catalog.metrics), 'Select a metric');
            optionsFor($('#builder-group'), Object.entries(catalog.dimensions), 'No grouping');
            optionsFor($('#builder-filter'), Object.entries(catalog.dimensions), 'No filter');
            joinFields = dictionary.fields || [];
            const tables = (state.status.profile?.tables || []).map(table => [table, table]);
            for (const side of ['left', 'right']) {
                optionsFor($('#join-' + side), tables, 'Select a table');
                updateJoinKeys(side);
            }
            checkedJoin = null;
            $('#join-apply').disabled = true;
            $('#join-preview').textContent = tables.length < 2 ? 'Import two tables to preview a join.' : '';
        } catch (error) { toolsStatus.textContent = error.message; }
    });

    $('#analysis-builder').addEventListener('submit', async event => {
        event.preventDefault();
        const metric = $('#builder-metric');
        const by = $('#builder-group').value;
        const filter = $('#builder-filter').value;
        const value = $('#builder-value').value;
        if (filter && !value.trim()) { toolsStatus.textContent = 'Enter a value for the filter.'; return; }
        const plan = { metrics: [metric.value] };
        if (by) plan.by = [by];
        if (filter) plan.where = { [filter]: [value] };
        if ($('#builder-from').value) plan.date_from = $('#builder-from').value;
        if ($('#builder-to').value) plan.date_to = $('#builder-to').value;
        if ($('#builder-limit').value) plan.limit = Number($('#builder-limit').value);
        try {
            const answer = await api('POST', '/api/ask', { question: metric.selectedOptions[0].textContent, plan });
            if (!answer.ok) throw new Error(answer.refusal);
            await loadSessions();
            toolsDialog.close();
            switchSidebarTab('sessions');
            selectSession(answer.id);
        } catch (error) { toolsStatus.textContent = error.message; }
    });

    $('#join-builder').addEventListener('change', event => {
        if (event.target.id === 'join-left') updateJoinKeys('left');
        if (event.target.id === 'join-right') updateJoinKeys('right');
        checkedJoin = null;
        $('#join-apply').disabled = true;
        $('#join-preview').textContent = '';
    });
    $('#join-builder').addEventListener('submit', async event => {
        event.preventDefault();
        const request = { left: $('#join-left').value, right: $('#join-right').value,
                          left_key: $('#join-left-key').value, right_key: $('#join-right-key').value,
                          kind: $('#join-kind').value };
        try {
            const stats = await api('POST', '/api/joins/preview', request);
            checkedJoin = request;
            $('#join-apply').disabled = !stats.output_rows || stats.output_rows > 250000;
            $('#join-preview').textContent = fmt(stats.output_rows) + ' output rows · '
                + fmt(stats.unmatched_left) + ' unmatched left rows · ' + fmt(stats.unmatched_right) + ' unmatched right rows · '
                + stats.duplicate_left_keys + ' duplicate left keys · ' + stats.duplicate_right_keys + ' duplicate right keys'
                + (stats.left_rows_repeated ? ' · Left rows repeat, so totals could increase.' : '');
        } catch (error) { $('#join-preview').textContent = error.message; }
    });
    $('#join-apply').addEventListener('click', async () => {
        if (!checkedJoin || !window.confirm('Create a new dataset from this join?')) return;
        try {
            await api('POST', '/api/joins/apply', checkedJoin);
            await refreshStatus();
            await loadWorkspace();
            resetStage();
            toolsDialog.close();
        } catch (error) { $('#join-preview').textContent = error.message; }
    });

    async function showStorage() {
        const target = $('#workspace-storage-list');
        try {
            const report = await api('GET', '/api/workspace/storage');
            target.replaceChildren();
            const label = document.createElement('p');
            label.textContent = fmt(report.bytes) + ' bytes in uploads, snapshots and reports';
            target.append(label);
            for (const item of report.items) {
                const row = document.createElement('article');
                row.className = 'snapshot-row';
                const name = document.createElement('p');
                name.textContent = [item.group, item.name, fmt(item.bytes) + ' bytes',
                    item.active ? 'Active' : '', ...item.dependencies].filter(Boolean).join(' · ');
                const remove = document.createElement('button');
                remove.textContent = 'Delete';
                remove.disabled = item.active || Boolean(item.dependencies.length);
                remove.addEventListener('click', async () => {
                    if (!window.confirm('Permanently delete ' + item.name + '?')) return;
                    try {
                        await api('DELETE', '/api/workspace/storage/' + item.group + '/' + encodeURIComponent(item.name));
                        await showStorage();
                        await loadWorkspace();
                        await loadSessions();
                        if (state.selectedSession) selectSession(state.selectedSession);
                    } catch (error) { toolsStatus.textContent = error.message; }
                });
                row.append(name, remove);
                target.append(row);
            }
        } catch (error) { toolsStatus.textContent = error.message; }
    }
    $('#list-storage').addEventListener('click', showStorage);
    $('#workspace-backup-link').href = apiBase + '/api/workspace/backup';
    $('#restore-backup-trigger').addEventListener('click', () => $('#restore-backup-input').click());
    $('#restore-backup-input').addEventListener('change', async event => {
        const file = event.target.files[0];
        event.target.value = '';
        if (!file || !window.confirm('Replace this workspace with the selected backup?')) return;
        const body = new FormData();
        body.append('backup', file);
        try {
            await api('POST', '/api/workspace/restore', body);
            window.location.reload();
        } catch (error) { toolsStatus.textContent = error.message; }
    });

    let reviewFiles = [];
    const reviewOptions = Object.create(null);
    const reviewDialog = $('#import-review-dialog');
    const reviewStatus = $('#import-review-status');
    function reviewChoice() {
        const file = reviewFiles[Number($('#review-file').value)];
        return reviewOptions[file.name] ||= { column_types: {} };
    }

    async function loadReview() {
        const file = reviewFiles[Number($('#review-file').value)];
        if (!file) return;
        const body = new FormData();
        body.append('file', file);
        body.append('options', JSON.stringify(reviewOptions));
        reviewStatus.textContent = 'Reading file…';
        try {
            const result = await api('POST', '/api/import/preview', body);
            const current = reviewChoice();
            optionsFor($('#review-sheet'), result.sheets.map(sheet => [sheet, sheet]));
            $('#review-sheet-label').hidden = !result.sheets.length;
            if (result.sheets.length) $('#review-sheet').value = current.sheet_name || result.sheets[0];
            const column = $('#review-column').value;
            optionsFor($('#review-column'), result.columns.map(name => [name, name]), 'Select a column');
            if (result.columns.includes(column)) $('#review-column').value = column;
            $('#review-type').value = current.column_types[$('#review-column').value] || '';
            drawTable($('#import-before'), Object.keys(result.before[0] || {}), result.before);
            drawTable($('#import-after'), result.columns, result.after);
            reviewStatus.textContent = fmt(result.rows) + ' rows · ' + (result.warnings.join(' · ') || 'No cleaning warnings');
        } catch (error) { reviewStatus.textContent = error.message; }
    }
    $('#review-import-trigger').addEventListener('click', () => $('#review-import-input').click());
    $('#review-import-input').addEventListener('change', event => {
        reviewFiles = [...event.target.files];
        event.target.value = '';
        if (!reviewFiles.length) return;
        for (const key of Object.keys(reviewOptions)) delete reviewOptions[key];
        optionsFor($('#review-file'), reviewFiles.map((file, index) => [String(index), file.name]));
        reviewDialog.showModal();
        loadReview();
    });
    $('#review-file').addEventListener('change', loadReview);
    $('#review-sheet').addEventListener('change', () => {
        const current = reviewChoice();
        current.sheet_name = $('#review-sheet').value;
        current.column_types = {};
        loadReview();
    });
    $('#review-column').addEventListener('change', () => {
        $('#review-type').value = reviewChoice().column_types[$('#review-column').value] || '';
    });
    $('#import-preview-form').addEventListener('submit', event => {
        event.preventDefault();
        const current = reviewChoice();
        const column = $('#review-column').value;
        const datatype = $('#review-type').value;
        if (column && datatype) current.column_types[column] = datatype;
        else delete current.column_types[column];
        loadReview();
    });
    $('#apply-reviewed-import').addEventListener('click', () => {
        reviewDialog.close();
        importFiles(reviewFiles, reviewOptions);
    });

    (async function boot() {
        showLoading();
        initSidebarResize();
        initSidebarState();
        try {
            await refreshStatus();
            workspaceReady = true;
            const [preferences] = await Promise.all([api('GET', '/api/preferences'), loadSessions(), loadWorkspace()]);
            if (preferences.theme) saveTheme(preferences.theme);
            const latest = [...state.sessions].reverse().find(turn => turn.conversation_id === state.status.conversation_id);
            if (latest) selectSession(latest.id);
        }
        catch (error) { setStatus('offline'); sessionContext.textContent = `Cipher could not reach the local API: ${error.message}`; }
        finally { hideLoading(); }
    }());
});

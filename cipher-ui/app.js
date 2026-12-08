/** Cipher workspace controller. */
document.addEventListener('DOMContentLoaded', () => {
    const $ = selector => document.querySelector(selector);
    const $$ = selector => [...document.querySelectorAll(selector)];
    const state = { status: null, sessions: [], selectedSession: null, answer: null, workspace: null, openFolders: new Set(['.']), openFiles: [], loadingFiles: new Set(), activeFile: null, view: 'home', chartId: null };

    const sidebarTabButtons = $$('.sidebar-tab');
    const appViews = $$('.app-view');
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
    const editorTabstrip = $('#editor-tabstrip');
    const editorPanel = $('#editor-panel');
    const sidebarResizer = $('.sidebar-resizer');
    const sidebarToggle = $('#sidebar-toggle');
    const appShell = $('.app-shell');
    const sidecar = $('.sidecar');
    const themeOptions = $$('.theme-option');
    const themeStorageKey = 'cipher-theme';
    const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
    const narrowLayout = window.matchMedia('(max-width: 680px)');
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let preferredTheme = 'dark';
    let sidebarPreference = null;
    const taglines = [
        'What would you like to explore?',
        'Find the pattern in your data.',
        'What changed, and where?',
        'Give your numbers a closer look.',
    ];
    const tagline = $('#home-tagline');
    const taglineToggle = $('#tagline-toggle');
    const taglineInterval = 7000;
    let taglineIndex = 0;
    let taglineTimer;
    let taglinePaused = reduceMotion.matches;

    function syncTaglineRotation() {
        clearInterval(taglineTimer);
        const title = taglinePaused ? 'Resume tagline rotation' : 'Pause tagline rotation';
        taglineToggle.toggleAttribute('data-paused', taglinePaused);
        taglineToggle.setAttribute('aria-label', title);
        taglineToggle.title = title;
        if (taglinePaused || document.hidden || state.view !== 'home') return;
        taglineTimer = setInterval(() => {
            taglineIndex = (taglineIndex + 1) % taglines.length;
            tagline.textContent = taglines[taglineIndex];
            if (!reduceMotion.matches) {
                tagline.animate([{ opacity: 0, translate: '0 4px' }, { opacity: 1, translate: '0 0' }],
                    { duration: 200, easing: 'ease-out' });
            }
        }, taglineInterval);
    }

    taglineToggle.addEventListener('click', () => {
        taglinePaused = !taglinePaused;
        syncTaglineRotation();
    });
    reduceMotion.addEventListener('change', event => {
        taglinePaused = event.matches;
        syncTaglineRotation();
    });
    document.addEventListener('visibilitychange', syncTaglineRotation);

    function refractionMap(width, height, radius) {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        const map = context.createImageData(width, height);
        const bevel = 10;
        // R and G offset the backdrop in two axes. The center of the lens stays clear.
        for (let y = 0; y < height; y++) {
            const dy = Math.max(radius, Math.min(height - radius, y + .5)) - (y + .5);
            for (let x = 0; x < width; x++) {
                const dx = Math.max(radius, Math.min(width - radius, x + .5)) - (x + .5);
                const distance = Math.hypot(dx, dy);
                const depth = Math.max(0, radius - distance);
                const bend = distance && Math.max(0, 1 - depth / bevel) ** 2 / distance;
                const pixel = (y * width + x) * 4;
                map.data[pixel] = 128 + dx * bend * 120;
                map.data[pixel + 1] = 128 + dy * bend * 120;
                map.data[pixel + 3] = 255;
            }
        }
        context.putImageData(map, 0, 0);
        return canvas.toDataURL();
    }

    function initPromptRefraction() {
        if (!CSS.supports('backdrop-filter', 'url("#lens") blur(2px)')) return;
        const svg = (tag, attrs) => {
            const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
            Object.entries(attrs).forEach(([key, value]) => element.setAttribute(key, value));
            return element;
        };
        const filters = svg('svg', { width: 0, height: 0, 'aria-hidden': true, style: 'position: absolute' });
        document.body.append(filters);
        for (const prompt of $$('.prompt-bar')) {
            const id = prompt.id + '-lens';
            const filter = svg('filter', { id, x: 0, y: 0, width: '100%', height: '100%', 'color-interpolation-filters': 'sRGB' });
            const map = svg('feImage', { x: 0, y: 0, width: '100%', height: '100%', preserveAspectRatio: 'none', result: 'bevel' });
            const displacement = svg('feDisplacementMap', {
                in: 'SourceGraphic', in2: 'bevel', scale: 24, xChannelSelector: 'R', yChannelSelector: 'G',
            });
            filter.append(map, displacement);
            filters.append(filter);
            let lensUpdate;
            let lastSize;
            new ResizeObserver(([entry]) => {
                clearTimeout(lensUpdate);
                const { inlineSize, blockSize } = entry.borderBoxSize[0];
                const width = Math.ceil(inlineSize);
                const height = Math.ceil(blockSize);
                const size = width + 'x' + height;
                if (!width || !height || size === lastSize) return;
                lensUpdate = setTimeout(() => {
                    const radius = parseFloat(getComputedStyle(prompt).borderTopLeftRadius);
                    map.setAttribute('href', refractionMap(width, height, radius));
                    prompt.style.setProperty('--prompt-optics', `url("#${id}") blur(2px)`);
                    lastSize = size;
                }, 80);
            }).observe(prompt, { box: 'border-box' });
        }
    }

    function observeChartSize() {
        let resizeTimer;
        new ResizeObserver(() => {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                const plot = $('.app-view:not([hidden]) .js-plotly-plot');
                if (plot?.offsetWidth) {
                    Plotly.Plots.resize(plot).catch(() => { /* The chart may be hidden before resizing. */ });
                }
            }, 80);
        }).observe($('.workbench'));
    }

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
            appShell.classList.add('sidebar-resizing');
            document.body.style.cursor = 'col-resize';
            document.body.style.userSelect = 'none';
            e.preventDefault();
        });

        document.addEventListener('mousemove', (e) => {
            if (!isResizing) return;
            const delta = e.clientX - startX;
            const newWidth = Math.max(200, Math.min(380, startWidth + delta));
            document.documentElement.style.setProperty('--sidebar-width', newWidth + 'px');
        });

        document.addEventListener('mouseup', () => {
            if (isResizing) {
                isResizing = false;
                sidebarResizer.classList.remove('resizing');
                appShell.classList.remove('sidebar-resizing');
                document.body.style.cursor = '';
                document.body.style.userSelect = '';
                const currentWidth = sidecar.offsetWidth;
                localStorage.setItem('cipher-sidebar-width', currentWidth);
            }
        });
    }

    function toggleSidebar() {
        const isMinimized = !appShell.classList.contains('sidebar-minimized');
        sidebarPreference = isMinimized;
        localStorage.setItem('cipher-sidebar-minimized', isMinimized ? 'true' : 'false');
        setSidebarCollapsed(isMinimized);
    }

    function setSidebarCollapsed(collapsed) {
        appShell.classList.toggle('sidebar-minimized', collapsed);
        $('#sidebar-context').inert = collapsed;
        sidebarToggle.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
        sidebarToggle.title = sidebarToggle.getAttribute('aria-label');
        sidebarToggle.setAttribute('aria-expanded', String(!collapsed));
        sidebarToggle.querySelector('.nav-text').textContent = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
    }

    function storedTheme() {
        try { return localStorage.getItem(themeStorageKey) || 'dark'; }
        catch (_) { return 'dark'; }
    }
    function applyTheme(theme) {
        preferredTheme = ['light', 'dark', 'system'].includes(theme) ? theme : 'system';
        const resolved = preferredTheme === 'system' ? (systemTheme.matches ? 'dark' : 'light') : preferredTheme;
        document.documentElement.dataset.theme = resolved;
        $('meta[name="theme-color"]').content = resolved === 'dark' ? '#0b0b0b' : '#efefef';
        themeOptions.forEach(option => option.setAttribute('aria-pressed', String(option.dataset.themeOption === preferredTheme)));
        if (state.view === 'analysis' && state.answer) plot(chartFor(state.answer));
        if (state.view === 'charts') renderCharts();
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

    // Keep the meaning of each source color when recoloring older and saved charts.
    const chartColors = {
        '#0072b2': ['#606060', '#a6a6a6'],
        '#e69f00': ['#414141', '#d0d0d0'],
        '#009e73': ['#737373', '#b5b5b5'],
        '#d55e00': ['#262626', '#f0f0f0'],
        '#cc79a7': ['#818181', '#858585'],
        '#56b4e9': ['#075283', '#0075bc'],
        '#c9d1d9': ['#c9c9c9', '#5c5c5c'],
        '#f2f6fa': ['#f1f1f1', '#262626'],
    };
    function chartColor(color, themeIndex) {
        if (Array.isArray(color)) return color.map(value => chartColor(value, themeIndex));
        return typeof color === 'string' ? chartColors[color.toLowerCase()]?.[themeIndex] ?? color : color;
    }
    function plotTheme(dark) {
        return {
            paper_bgcolor: dark ? '#191919' : '#ffffff',
            plot_bgcolor: dark ? '#191919' : '#ffffff',
            font: { family: 'Segoe UI, sans-serif', color: dark ? '#f5f5f5' : '#171717', size: 13 },
            margin: { l: 54, r: 26, t: 32, b: 53 },
            hoverlabel: { bgcolor: '#171717', bordercolor: '#747474', font: { family: 'Segoe UI, sans-serif', color: '#f5f5f5', size: 12 } },
            colorway: Object.values(chartColors).slice(0, 6).map(pair => pair[Number(dark)]),
        };
    }
    function chartFor(answer) {
        const spec = answer?.primary_chart || answer?.figure;
        return spec?.data?.length ? spec : null;
    }
    function plot(spec, target = mainPlot, expanded = false) {
        if (!spec?.data?.length || !window.Plotly) {
            target.textContent = spec ? 'Chart rendering is unavailable.' : 'No chart was returned for this question.';
            return;
        }
        const { data, layout: storedLayout } = structuredClone(spec);
        const dark = document.documentElement.dataset.theme === 'dark';
        const theme = plotTheme(dark);
        const muted = dark ? '#b1b1b1' : '#555555';
        const layout = { ...storedLayout, ...theme, margin: { ...theme.margin, ...storedLayout?.margin }, autosize: true };
        delete layout.width;
        delete layout.height;
        if (layout.title?.font) layout.title.font.color = theme.font.color;
        for (const [key, axis] of Object.entries(layout)) {
            if (!/^[xy]axis\d*$/.test(key)) continue;
            axis.gridcolor = dark ? '#363636' : '#dedede';
            axis.linecolor = dark ? '#585858' : '#ababab';
            axis.tickfont = { ...axis.tickfont, family: 'Consolas, monospace', color: muted, size: 11 };
            if (axis.title?.font) axis.title.font.color = muted;
            axis.automargin = true;
        }
        for (const trace of data) {
            for (const part of [trace.marker, trace.marker?.line, trace.line, trace.textfont]) {
                if (part?.color != null) part.color = chartColor(part.color, Number(dark));
            }
            if (Array.isArray(trace.colorscale)) {
                trace.colorscale = trace.colorscale.map(([stop, color]) => [stop, chartColor(color, Number(dark))]);
            }
        }
        Plotly.react(target, data, layout, { responsive: true, displayModeBar: expanded, displaylogo: false });
    }

    function switchView(view, focus = false) {
        const activeTab = sidebarTabButtons.find(button => button.dataset.view === view);
        state.view = view;
        syncTaglineRotation();
        closeMenus();
        setSidebarCollapsed(sidebarPreference ?? (view === 'home'));
        sidebarTabButtons.forEach(button => {
            const selected = button === activeTab;
            button.setAttribute('aria-selected', String(selected));
            button.tabIndex = selected ? 0 : -1;
        });
        const panel = $('#' + activeTab.getAttribute('aria-controls'));
        appViews.forEach(section => { section.hidden = section !== panel; });
        $('#sidebar-sessions-view').hidden = view !== 'analysis';
        $('#sidebar-workspace-view').hidden = view !== 'workspace';
        if (view === 'datasets') openData();
        if (view === 'pipelines') loadPipeline();
        if (view === 'studio') loadStudio();
        if (view === 'workspace' && !state.workspace && workspaceReady) loadWorkspace();
        if (view === 'charts') renderCharts();
        if (view === 'analysis' && state.answer) plot(chartFor(state.answer));
        if (focus) panel.focus();
    }

    function renderCharts() {
        const choices = [...state.sessions].reverse().filter(entry => chartFor(entry.result));
        const select = $('#chart-select');
        select.replaceChildren(...choices.map(entry => new Option(entry.subject || entry.question, entry.id)));
        $('#charts-panel').hidden = !choices.length;
        $('#charts-empty').hidden = Boolean(choices.length);
        if (!choices.length) {
            state.chartId = null;
            return;
        }
        const choice = choices.find(entry => entry.id === state.chartId) || choices[0];
        state.chartId = select.value = choice.id;
        const result = choice.result;
        $('#chart-source').textContent = [result.dataset_name, result.table_name, result.snapshot_id].filter(Boolean).join(' · ');
        plot(chartFor(result), $('#gallery-plot'), true);
    }

    function renderSessions() {
        if (state.view === 'charts') renderCharts();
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
                <button type="button" class="session-delete-btn" data-delete-session-id="${esc(item.id)}" aria-label="Delete session" title="Delete session">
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
        if (mainPlot.classList.contains('js-plotly-plot')) Plotly.purge(mainPlot);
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

    function selectSession(id, navigate = true) {
        if (navigate && state.view !== 'analysis') switchView('analysis', true);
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
        $('#view-answer-chart').hidden = !chartFor(result);
        renderEvidence(result);
        renderSuggestions(result.follow_ups);
        planOutput.textContent = JSON.stringify(result.plan || {}, null, 2);
        planOutput.hidden = true; togglePlan.textContent = 'Query plan'; togglePlan.setAttribute('aria-expanded', 'false');
        const takeaways = result.takeaways || [];
        takeawaysCard.innerHTML = takeaways.length ? `<h2>What to notice</h2><ul>${takeaways.map(item => `<li>${esc(item)}</li>`).join('')}</ul>` : '';
        if (state.view === 'analysis') plot(chartFor(result));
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
        const formats = result.exports || ['csv', 'markdown', 'html'];
        formats.forEach(format => {
            const href = apiBase + '/' + link(format);
            const anchor = document.createElement('a');
            anchor.href = href;
            anchor.textContent = 'Export ' + format.toUpperCase();
            exports.append(anchor);
        });
        if (result.evidence && formats.includes('csv') && formats.includes('json')) {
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
                showNotice('Analysis saved. Open Saved analyses to refresh it.');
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
        const sidebarTree = $('#workspace-tree-sidebar');
        sidebarTree.innerHTML = renderWorkspaceTree(state.workspace.tree);
        bindWorkspaceTree(sidebarTree);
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
            editorPanel.innerHTML = `<div class="editor-empty-state"><h2>Workspace files</h2><p>Select a file from the sidebar to preview it here.</p></div>`;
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
        renderEditor();
    }

    async function openWorkspaceFile(path) {
        const existing = state.openFiles.find(file => file.path === path);
        if (existing) {
            activateWorkspaceFile(path);
            return;
        }
        if (state.loadingFiles.has(path)) return;

        state.loadingFiles.add(path);
        showLoading();
        state.activeFile = path;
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
            switchView('analysis', true);
        } catch (error) {
            window.alert(`Could not load this dataset: ${error.message}`);
        } finally {
            workInProgress = false;
            hideLoading();
        }
    }

    async function refreshStatus() {
        state.status = await api('GET', '/api/status?compact=true');
        const ready = ['passed', 'warning'].includes(state.status.validation_status);
        const score = state.status.quality_score;
        const status = state.status.validation_status || 'unvalidated';
        const scope = state.status.table_name ? state.status.table_name + ' · ' : '';
        setStatus(scope + (score == null ? status : status + ' · ' + score + '% complete'), ready);
        showNotice(state.status.recovery_message);
        if (!state.selectedSession) renderSuggestions(state.status.starter_prompts);
        const context = $('#home-context');
        context.textContent = state.status.table_name || state.status.dataset_name || 'Browse datasets';
        context.parentElement.title = context.textContent;
        if (state.view === 'datasets') openData();
        if (state.view === 'pipelines') loadPipeline();
    }

    const pipelineView = { runs: [], revision: 0, profileRevision: 0, page: 1 };
    const pipelineStages = {
        clean: 'Clean inputs', validate: 'Validate data', snapshot: 'Save snapshot',
        dictionary: 'Build dictionary', monitor: 'Compare snapshots',
    };
    const sourceLabel = paths => (paths || []).map(path => path.split('/').at(-1)).join(', ');

    let openingStudio = false;

    async function loadStudio() {
        if (!workspaceReady || openingStudio) return;
        const status = $('#studio-status');
        const grid = $('#studio-views');
        try {
            const studio = await api('GET', '/api/studio');
            grid.replaceChildren();
            status.textContent = studio.ready ? 'Studio opens in a local browser window.' :
                studio.available ? 'Run Install-Studio.ps1 from the Cipher folder to set up Studio.' :
                    'Open the Cipher Windows app to launch Studio.';
            $('#studio-share-label').hidden = !studio.ready;
            for (const view of studio.views) {
                const card = document.createElement('article');
                card.className = 'panel studio-card';
                const heading = document.createElement('h2');
                heading.textContent = view.name;
                const description = document.createElement('p');
                description.textContent = view.description;
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'button';
                button.textContent = 'Prepare ' + view.name;
                button.disabled = !studio.ready;
                button.addEventListener('click', () => openStudio(view));
                card.append(heading, description, button);
                grid.append(card);
            }
        } catch (error) { status.textContent = error.message; }
    }

    async function openStudio(view) {
        if (openingStudio) return;
        openingStudio = true;
        const buttons = $$('#studio-views button');
        const status = $('#studio-status');
        const link = $('#studio-launch-link');
        buttons.forEach(button => { button.disabled = true; });
        link.hidden = true;
        status.textContent = 'Starting ' + view.name + '…';
        try {
            const launch = await api('POST', '/api/studio/open', {
                view: view.id, use_active: $('#studio-share').checked,
            });
            link.href = launch.url;
            link.textContent = 'Open ' + view.name;
            link.hidden = false;
            status.textContent = view.name + ' is ready.';
            if (state.view === 'studio') link.focus();
        } catch (error) { status.textContent = error.message; }
        finally {
            buttons.forEach(button => { button.disabled = false; });
            openingStudio = false;
        }
    }

    function pipelineList(target, values) {
        target.replaceChildren(...values.map(value => {
            const item = document.createElement('li');
            item.textContent = value;
            return item;
        }));
    }

    function showPipelineRun() {
        const id = $('#pipeline-run-select').value;
        const run = pipelineView.runs.find(item => item.id === id);
        const stageStatus = new Map((run?.stages || []).map(stage => [stage.name, stage.ok]));
        const counts = run?.validation_counts;
        $('#pipeline-run-summary').textContent = counts?.passed !== undefined
            ? [
                fmt(counts.passed) + ' passed',
                counts.warned ? fmt(counts.warned) + (counts.warned === 1 ? ' warning' : ' warnings') : '',
                counts.failed ? fmt(counts.failed) + ' failed' : '',
            ].filter(Boolean).join(' · ')
            : run?.verdict || 'Run a pipeline to inspect its steps.';
        const join = run?.join;
        $('#pipeline-run-sources').textContent = run
            ? [sourceLabel(join?.sources || run.sources), run.snapshot_id].filter(Boolean).join(' · ') : '';
        const stages = Object.entries(pipelineStages).map(([name, label]) => {
            const item = document.createElement('li');
            const ok = stageStatus.get(name);
            item.dataset.state = ok === undefined ? 'pending' : ok ? 'complete' : 'failed';
            const marker = document.createElement('span');
            marker.textContent = ok === undefined ? '–' : ok ? '✓' : '×';
            marker.setAttribute('aria-hidden', 'true');
            item.setAttribute('aria-label', label + ', ' + (ok === undefined ? 'not run' : item.dataset.state));
            item.append(marker, label);
            return item;
        });
        $('#pipeline-stages').replaceChildren(...stages);
        pipelineList($('#pipeline-changes'), (run?.changes || [])
            .filter(change => change.status !== 'unchanged')
            .map(change => [
                change.table, change.status,
                change.rows_before === change.rows_after ? '' : fmt(change.rows_before) + ' → ' + fmt(change.rows_after) + ' rows',
                change.columns_added.length ? 'Added: ' + change.columns_added.join(', ') : '',
                change.columns_removed.length ? 'Removed: ' + change.columns_removed.join(', ') : '',
            ].filter(Boolean).join(' · ')));
        $('#pipeline-open-snapshot').hidden = !run?.snapshot_available;
    }

    async function loadPipeline() {
        if (!workspaceReady) return;
        const request = ++pipelineView.revision;
        const status = $('#pipeline-workbench-status');
        status.textContent = 'Loading pipeline…';
        try {
            const overview = await api('GET', '/api/pipeline/workbench');
            if (request !== pipelineView.revision) return;
            $('#pipeline-dataset').textContent = overview.table
                ? [overview.dataset, overview.table, overview.snapshot_id].filter(Boolean).join(' · ')
                : 'Import a dataset to start a pipeline.';
            $('#pipeline-run').disabled = !overview.sources.length;
            pipelineList($('#pipeline-inputs'), overview.sources.map(path => sourceLabel([path])));
            const join = overview.join;
            $('#pipeline-join').textContent = join
                ? `${join.kind === 'left' ? 'Left' : 'Inner'} join on ${join.left}.${join.left_key} and ${join.right}.${join.right_key} · ${fmt(join.rows)} rows`
                    + (join.sources.length ? ' · ' + sourceLabel(join.sources) : '')
                : '';
            const runs = $('#pipeline-run-select');
            const chosenRun = runs.value;
            pipelineView.runs = overview.runs;
            optionsFor(runs, overview.runs.map(run => [
                run.id, (run.created_at ? new Date(run.created_at).toLocaleString() : 'Previous run')
                    + (run.id === overview.runs[0].id ? ' · Latest' : ''),
            ]));
            if (overview.runs.some(run => run.id === chosenRun)) runs.value = chosenRun;
            runs.disabled = !overview.runs.length;
            showPipelineRun();
            const profile = $('#pipeline-profile-table');
            const selected = overview.tables.includes(profile.value) ? profile.value : overview.table;
            optionsFor(profile, overview.tables.map(table => [table, table]));
            profile.value = selected || '';
            profile.disabled = !overview.tables.length;
            pipelineView.page = 1;
            status.textContent = '';
            loadPipelineProfile();
        } catch (error) {
            if (request === pipelineView.revision) status.textContent = error.message;
        }
    }

    async function loadPipelineProfile() {
        const request = ++pipelineView.profileRevision;
        const table = $('#pipeline-profile-table').value;
        const status = $('#pipeline-profile-status');
        const target = $('#pipeline-profile-data');
        const previous = $('#pipeline-profile-prev');
        const next = $('#pipeline-profile-next');
        previous.disabled = next.disabled = true;
        target.replaceChildren();
        status.textContent = table ? 'Inspecting column values…' : 'Choose a dataset to inspect its columns.';
        if (!table) return;
        const query = new URLSearchParams({ table_name: table, page: pipelineView.page });
        try {
            const profile = await api('GET', '/api/pipeline/profile?' + query);
            if (request !== pipelineView.profileRevision) return;
            pipelineView.page = profile.page;
            previous.disabled = profile.page <= 1;
            next.disabled = profile.page >= profile.pages;
            status.textContent = (profile.inspected_rows === profile.row_count
                ? fmt(profile.row_count) + ' rows inspected'
                : fmt(profile.inspected_rows) + ' of ' + fmt(profile.row_count) + ' rows inspected · Preview')
                + ' · Column page ' + profile.page + ' of ' + profile.pages;
            drawTable(target, ['Column', 'Type', 'Missing', 'Distinct', 'Min', 'Mean', 'Max'], profile.columns.map(col => ({
                Column: col.name, Type: col.type,
                Missing: col.missing_pct == null ? null : fmt(col.missing) + ' (' + fmt(col.missing_pct) + '%)',
                Distinct: col.distinct, Min: col.min, Mean: col.mean, Max: col.max,
            })));
        } catch (error) {
            if (request === pipelineView.profileRevision) status.textContent = error.message;
        }
    }

    $('#pipeline-run-select').addEventListener('change', showPipelineRun);
    $('#pipeline-profile-table').addEventListener('change', () => {
        pipelineView.page = 1;
        loadPipelineProfile();
    });
    $('#pipeline-profile-prev').addEventListener('click', () => { pipelineView.page--; loadPipelineProfile(); });
    $('#pipeline-profile-next').addEventListener('click', () => { pipelineView.page++; loadPipelineProfile(); });
    $('#pipeline-open-snapshot').addEventListener('click', async () => {
        if (workInProgress || activeJob) return;
        const run = pipelineView.runs.find(item => item.id === $('#pipeline-run-select').value);
        if (!run?.snapshot_available) return;
        workInProgress = true;
        try {
            await api('POST', '/api/snapshots/' + encodeURIComponent(run.snapshot_id) + '/open');
            resetStage();
            await refreshStatus();
            await loadWorkspace();
        } catch (error) { $('#pipeline-workbench-status').textContent = error.message; }
        finally { workInProgress = false; }
    });

    const dataView = { page: 1, sort: '', direction: 'asc', search: '', revision: 0, source: null };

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
        if (!workspaceReady || dataView.source === state.status) return;
        const source = state.status;
        dataView.source = source;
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
            if (dataView.source !== source) return;
            drawTable(fields, ['table', 'column', 'type', 'role', '% missing'], (dictionary.fields || []).map(field => ({
                table: field.table, column: field.name, type: field.dtype, role: field.role, '% missing': field.missing_pct,
            })));
        } catch (error) {
            if (dataView.source === source) fields.textContent = error.message;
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

    function closeMenus() {
        for (const menu of [settingsMenu, profileMenu]) {
            menu.inert = true;
            menu.hidden = true;
        }
        settingsButton.setAttribute('aria-expanded', 'false');
        profileButton.setAttribute('aria-expanded', 'false');
    }
    function toggleMenu(button, menu) {
        const opening = menu.hidden;
        closeMenus();
        if (!opening) return;
        menu.hidden = false;
        menu.inert = false;
        button.setAttribute('aria-expanded', 'true');
        (menu.querySelector('button') || menu).focus();
    }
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
            $('#pipeline-run-select').value = '';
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
        try { await api('POST', '/api/reset', {}); state.sessions = []; resetStage(); showNotice('Sessions cleared.'); }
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

    async function submitQuestion(question, newConversation = false) {
        const value = question.trim();
        if (!value || !workspaceReady || workInProgress) return;
        workInProgress = true;
        state.selectedSession = null;
        sessionHeading.textContent = value;
        sessionContext.textContent = 'Analyzing dataset...';
        sessionContext.hidden = false;
        clearResultDetails();
        renderSessions();
        if (newConversation) switchView('analysis', true);
        showLoading();
        try {
            if (newConversation) {
                await api('POST', '/api/sessions/new');
                conversationId = null;
            }
            const result = await api('POST', '/api/ask', { question: value, conversation_id: conversationId });
            await loadSessions();
            const latest = state.sessions.find(turn => turn.id === result.id);
            if (latest) {
                if (result.ok) latest.result = result;
                selectSession(latest.id, false);
            } else if (result.ok) {
                renderAnswer(result);
            }
            if (!result.ok) {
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
    $('#snapshots-button').addEventListener('click', openSnapshots);
    $('#validate-data-button').addEventListener('click', runPipeline);
    $('#pipeline-run').addEventListener('click', runPipeline);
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
            switchView('analysis');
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

    sidebarTabButtons.forEach(button => {
        button.title = button.querySelector('.nav-text').textContent;
        button.addEventListener('click', () => switchView(button.dataset.view));
    });
    $$('[data-open-view]').forEach(button => button.addEventListener('click', () => switchView(button.dataset.openView, true)));
    $$('[data-import]').forEach(button => button.addEventListener('click', () => fileUploadInput.click()));
    const viewTabs = $('.sidebar-tabs');
    const updateTabOrientation = () => viewTabs.setAttribute('aria-orientation', narrowLayout.matches ? 'horizontal' : 'vertical');
    narrowLayout.addEventListener('change', updateTabOrientation);
    updateTabOrientation();
    viewTabs.addEventListener('keydown', event => {
        const directions = narrowLayout.matches ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
        if (![...directions, 'Home', 'End'].includes(event.key)) return;
        const current = sidebarTabButtons.indexOf(event.target);
        if (current < 0) return;
        event.preventDefault();
        const count = sidebarTabButtons.length;
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 :
            (current + (event.key === directions[0] ? -1 : 1) + count) % count;
        sidebarTabButtons[next].focus();
        switchView(sidebarTabButtons[next].dataset.view);
    });
    sidebarToggle.addEventListener('click', toggleSidebar);
    $('#chart-select').addEventListener('change', event => {
        state.chartId = event.target.value;
        renderCharts();
    });
    $('#view-answer-chart').addEventListener('click', () => {
        state.chartId = state.answer?.id;
        switchView('charts', true);
    });
    $('#open-chart-analysis').addEventListener('click', () => selectSession(state.chartId));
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
        if (event.key !== 'Escape' || $('dialog[open]')) return;
        const menuButton = !settingsMenu.hidden ? settingsButton : !profileMenu.hidden ? profileButton : null;
        if (menuButton) {
            closeMenus();
            menuButton.focus();
            return;
        }
        if (state.view !== 'workspace' || !state.activeFile) return;
        const treeItem = $(`.workspace-tree-item[data-path="${CSS.escape(state.activeFile)}"]`);
        if (treeItem) treeItem.focus();
    });
    $('#new-session-button').addEventListener('click', async () => {
        if (!workspaceReady || workInProgress) return;
        workInProgress = true;
        try {
            await api('POST', '/api/sessions/new');
            switchView('analysis');
            resetStage();
            promptInput.focus();
        } catch (error) {
            showNotice(error.message);
        } finally { workInProgress = false; }
    });
    settingsButton.addEventListener('click', () => toggleMenu(settingsButton, settingsMenu));
    profileButton.addEventListener('click', () => toggleMenu(profileButton, profileMenu));
    document.addEventListener('click', event => {
        if (!event.target.closest('.menu-popover, #settings-button, #profile-button')) closeMenus();
    });
    $('#run-pipeline-button').addEventListener('click', runPipeline);
    $('#reset-button').addEventListener('click', clearSessions);
    function bindPrompt(form, input, newConversation = false) {
        form.addEventListener('submit', event => {
            event.preventDefault();
            if (!workspaceReady || workInProgress || !input.value.trim()) return;
            const question = input.value;
            input.value = '';
            submitQuestion(question, newConversation);
        });
    }
    bindPrompt(promptForm, promptInput);
    bindPrompt($('#home-prompt-form'), $('#home-prompt-input'), true);
    togglePlan.addEventListener('click', () => { const visible = planOutput.hidden; planOutput.hidden = !visible; togglePlan.textContent = visible ? 'Hide plan' : 'Query plan'; togglePlan.setAttribute('aria-expanded', String(visible)); });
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
            const warning = result.profile?.import_warnings?.some(note => note.includes('kept as text'));
            showNotice(warning ? 'Import complete. See Datasets → Import notes for columns kept as text.' : 'Import complete.');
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
                    plot(item.chart, target);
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

    async function openAnalysisTool(tool) {
        if (!workspaceReady) return;
        const toolPanel = $(`[data-tool-panel="${tool}"]`);
        $('#analysis-tools-heading').textContent = toolPanel.dataset.label;
        $$('[data-tool-panel]').forEach(panel => {
            panel.hidden = panel !== toolPanel;
        });
        toolsStatus.textContent = '';
        toolsDialog.showModal();
        try {
            if (tool === 'saved') {
                await renderSavedAnalyses();
                return;
            }
            if (tool === 'builder') {
                const catalog = await api('GET', '/api/analysis/catalog');
                optionsFor($('#builder-metric'), Object.entries(catalog.metrics), 'Select a metric');
                optionsFor($('#builder-group'), Object.entries(catalog.dimensions), 'No grouping');
                optionsFor($('#builder-filter'), Object.entries(catalog.dimensions), 'No filter');
                return;
            }
            const dictionary = await api('GET', '/api/pipeline/dictionary');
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
    }
    $$('[data-tool]').forEach(button => button.addEventListener('click', () => openAnalysisTool(button.dataset.tool)));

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
                        if (state.selectedSession) selectSession(state.selectedSession, false);
                    } catch (error) { showNotice(error.message); }
                });
                row.append(name, remove);
                target.append(row);
            }
        } catch (error) { showNotice(error.message); }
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
        } catch (error) { showNotice(error.message); }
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
        initPromptRefraction();
        observeChartSize();
        syncTaglineRotation();
        const storedSidebar = localStorage.getItem('cipher-sidebar-minimized');
        if (storedSidebar !== null) sidebarPreference = storedSidebar === 'true';
        setSidebarCollapsed(sidebarPreference ?? true);
        requestAnimationFrame(() => appShell.classList.add('motion-ready'));
        try {
            await refreshStatus();
            workspaceReady = true;
            if (state.view === 'datasets') openData();
            if (state.view === 'pipelines') loadPipeline();
            if (state.view === 'studio') loadStudio();
            const [preferences] = await Promise.all([api('GET', '/api/preferences'), loadSessions(), loadWorkspace()]);
            if (preferences.theme) saveTheme(preferences.theme);
            const latest = [...state.sessions].reverse().find(turn => turn.conversation_id === state.status.conversation_id);
            if (latest) selectSession(latest.id, false);
        }
        catch (error) {
            setStatus('Offline');
            $('#home-context').textContent = 'Workspace offline';
            showNotice(`Cipher could not reach the local API: ${error.message}`);
        }
        finally { hideLoading(); }
    }());
});

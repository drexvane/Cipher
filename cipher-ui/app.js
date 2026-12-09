/** Cipher workspace controller. */
document.addEventListener('DOMContentLoaded', () => {
    const $ = selector => document.querySelector(selector);
    const $$ = selector => [...document.querySelectorAll(selector)];
    const state = { status: null, sessions: [], chats: {}, selectedSession: null, answer: null, workspace: null, openFolders: new Set(['.']), openFiles: [], loadingFiles: new Set(), activeFile: null, view: 'home', chartId: null };

    const viewTabs = $('.sidebar-tabs');
    const sidebarTabButtons = $$('.sidebar-tab');
    const sidebarHighlight = $('.sidebar-highlight');
    const appViews = $$('.app-view');
    const loadingLine = $('#loading-line');
    const sessionList = $('#session-list');
    const sessionCount = $('#session-count');
    const chatMenu = $('#chat-menu');
    const chatDialog = $('#chat-dialog');
    const chatDialogInput = $('#chat-dialog-input');
    const contextSidebar = $('#context-sidebar');
    const chatPanel = $('#chats-panel');
    const datasetsPanel = $('#datasets-panel');
    const filesPanel = $('#files-panel');
    const contextPanels = {
        home: {panel: chatPanel, label: 'chats', key: 'cipher-chats-minimized', collapsed: null},
        datasets: {panel: datasetsPanel, label: 'datasets', key: 'cipher-datasets-minimized', collapsed: false},
        workspace: {panel: filesPanel, label: 'Explorer', key: 'cipher-explorer-minimized', collapsed: false},
    };
    const homeIntro = $('.home-intro');
    const homeThread = $('#home-thread');
    const chatMessages = $('#chat-messages');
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
    const promptForm = $('#home-prompt-form');
    const promptInput = $('#home-prompt-input');
    const sendPrompt = promptForm.querySelector('.prompt-send');
    const newChatButton = $('#new-session-button');
    const settingsButton = $('#settings-button');
    const profileButton = $('#profile-button');
    const settingsMenu = $('#settings-menu');
    const profileMenu = $('#profile-menu');
    const fileUploadInput = $('#file-upload-input');
    const editorTabstrip = $('#editor-tabstrip');
    const editorPanel = $('#editor-panel');
    const sidebarResizer = $('.sidebar-resizer');
    const sidebarToggle = $('#sidebar-toggle');
    const sidebarToggleLabel = sidebarToggle.querySelector('.sidebar-label');
    let toggleHintShown = false;
    const appShell = $('.app-shell');
    const themeOptions = $$('.theme-option');
    const themeStorageKey = 'cipher-theme';
    const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
    const narrowLayout = window.matchMedia('(max-width: 680px)');
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let preferredTheme = 'dark';
    const folderChildren = new Map();
    const loadingFolders = new Set();
    let folderRevision = 0;
    let folderDatasets = null;
    let folderDatasetRequest = null;
    const taglines = [
        'What would you like to explore?',
        'Find the pattern in your data.',
        'What changed, and where?',
        'Give your numbers a closer look.',
    ];
    const tagline = $('#home-tagline');
    const taglineCookie = 'cipher_home_headline=';
    // Cookies survive the desktop server choosing a new port on the next launch.
    const savedTagline = document.cookie.split('; ').find(cookie => cookie.startsWith(taglineCookie));
    const previousTagline = Number(savedTagline?.slice(taglineCookie.length));
    if (taglines[previousTagline]) tagline.textContent = taglines[previousTagline];
    let launchHeadlinePending = true;

    function advanceHomeHeadline() {
        const current = taglines.indexOf(tagline.textContent);
        const next = (current + 1) % taglines.length;
        tagline.textContent = taglines[next];
        document.cookie = `${taglineCookie}${next}; Max-Age=31536000; Path=/; SameSite=Strict`;
        if (!reduceMotion.matches) {
            tagline.animate([{ opacity: 0, translate: '0 4px' }, { opacity: 1, translate: '0 0' }],
                { duration: 200, easing: 'ease-out' });
        }
    }

    function setLaunchHeadline() {
        if (!launchHeadlinePending || state.view !== 'home' || homeIntro.hidden) return;
        if (document.hidden) {
            document.addEventListener('visibilitychange', setLaunchHeadline, {once: true});
            return;
        }
        launchHeadlinePending = false;
        advanceHomeHeadline();
    }

    function refractionMap(width, height, radius, bevel) {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext('2d');
        const map = context.createImageData(width, height);
        // Trace a vertical ray through a quarter-round glass rim. Encode the
        // sampling offset along its inward normal in the red and green channels.
        const indexOfRefraction = 1.5;
        for (let y = 0; y < height; y++) {
            const dy = Math.max(radius, Math.min(height - radius, y + .5)) - (y + .5);
            for (let x = 0; x < width; x++) {
                const dx = Math.max(radius, Math.min(width - radius, x + .5)) - (x + .5);
                const distance = Math.hypot(dx, dy);
                const rim = Math.min(1, Math.max(0, (distance - radius + bevel) / bevel));
                let bend = 0;
                if (rim > 0 && distance > 0) {
                    const incident = Math.asin(rim);
                    const refracted = Math.asin(rim / indexOfRefraction);
                    bend = Math.tan(incident - refracted) / distance;
                }
                const pixel = (y * width + x) * 4;
                map.data[pixel] = 128 + dx * bend * 110;
                map.data[pixel + 1] = 128 + dy * bend * 110;
                map.data[pixel + 3] = 255;
            }
        }
        context.putImageData(map, 0, 0);
        return canvas.toDataURL();
    }

    function initGlassRefraction() {
        if (!CSS.supports('backdrop-filter', 'url("#lens") blur(2px)')) return;
        const svg = (tag, attrs) => {
            const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
            Object.entries(attrs).forEach(([key, value]) => element.setAttribute(key, value));
            return element;
        };
        const filters = svg('svg', { width: 0, height: 0, 'aria-hidden': true, style: 'position: absolute' });
        document.body.append(filters);
        const controls = $$('.prompt-bar, .glass-action-button, .glass-control');
        for (const [index, control] of controls.entries()) {
            const id = (control.id || 'cipher-glass-' + index) + '-lens';
            const filter = svg('filter', { id, x: 0, y: 0, filterUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' });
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
                    const radius = parseFloat(getComputedStyle(control).borderTopLeftRadius);
                    const bevel = Math.max(1, Math.min(radius, height / 4, 18));
                    for (const layer of [filter, map]) {
                        layer.setAttribute('width', width);
                        layer.setAttribute('height', height);
                    }
                    displacement.setAttribute('scale', String(bevel * 3));
                    map.setAttribute('href', refractionMap(width, height, radius, bevel));
                    control.style.setProperty('--glass-optics', `url("#${id}") blur(.65px)`);
                    lastSize = size;
                }, 80);
            }).observe(control, { box: 'border-box' });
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
            document.documentElement.style.setProperty('--chat-width', storedWidth + 'px');
        }

        sidebarResizer.addEventListener('mousedown', (e) => {
            isResizing = true;
            startX = e.clientX;
            startWidth = contextSidebar.offsetWidth;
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
            document.documentElement.style.setProperty('--chat-width', newWidth + 'px');
        });

        document.addEventListener('mouseup', () => {
            if (isResizing) {
                isResizing = false;
                sidebarResizer.classList.remove('resizing');
                appShell.classList.remove('sidebar-resizing');
                document.body.style.cursor = '';
                document.body.style.userSelect = '';
                const currentWidth = contextSidebar.offsetWidth;
                localStorage.setItem('cipher-sidebar-width', currentWidth);
            }
        });
    }

    function recordToggleHint() {
        const appearance = getComputedStyle(sidebarToggleLabel);
        if (appearance.display !== 'none' && appearance.pointerEvents === 'auto') toggleHintShown = true;
    }

    function dismissToggleHint() {
        if (toggleHintShown) sidebarToggle.dataset.labelDismissed = '';
    }

    function toggleContextSidebar() {
        const context = contextPanels[state.view];
        if (!context) return;
        context.collapsed = !contextSidebar.inert;
        if (context.collapsed) closeChatMenu();
        localStorage.setItem(context.key, String(context.collapsed));
        updateContextSidebar();
    }

    function updateContextSidebar() {
        const context = contextPanels[state.view];
        const showToggle = Boolean(context);
        const collapsed = context?.collapsed ?? narrowLayout.matches;
        const panel = collapsed ? null : context?.panel;
        const focused = document.activeElement;
        if ((contextSidebar.contains(focused) && !panel?.contains(focused)) || (!showToggle && focused === sidebarToggle)) {
            (showToggle ? sidebarToggle : viewTabs.querySelector('[aria-selected="true"]'))?.focus();
        }
        for (const section of [chatPanel, datasetsPanel, filesPanel]) section.hidden = section !== panel;
        appShell.classList.toggle('context-hidden', !panel);
        contextSidebar.inert = !panel;
        contextSidebar.setAttribute('aria-label', panel === datasetsPanel ? 'Datasets' :
            panel === filesPanel ? 'Workspace files' : 'Recent chats');
        if (!showToggle) dismissToggleHint();
        sidebarToggle.setAttribute('aria-hidden', String(!showToggle));
        sidebarToggle.tabIndex = showToggle ? 0 : -1;
        sidebarToggle.inert = !showToggle;
        sidebarToggle.setAttribute('aria-expanded', String(Boolean(panel)));
        if (context) {
            sidebarToggle.setAttribute('aria-controls', context.panel.id);
            const label = (collapsed ? 'Show ' : 'Hide ') + context.label;
            sidebarToggle.setAttribute('aria-label', label);
        } else sidebarToggle.removeAttribute('aria-controls');
    }

    function storedTheme() {
        try { return localStorage.getItem(themeStorageKey) || 'dark'; }
        catch (_) { return 'dark'; }
    }
    function applyTheme(theme) {
        preferredTheme = ['light', 'dark', 'system'].includes(theme) ? theme : 'system';
        const resolved = preferredTheme === 'system' ? (systemTheme.matches ? 'dark' : 'light') : preferredTheme;
        document.documentElement.dataset.theme = resolved;
        $('meta[name="theme-color"]').content = getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim();
        themeOptions.forEach(option => option.setAttribute('aria-pressed', String(option.dataset.themeOption === preferredTheme)));
        if (state.view === 'home' && chartFor(state.answer)) plot(chartFor(state.answer));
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
    let pendingQuestion = '';
    let workInProgress = false;
    let workspaceReady = false;
    let chatMenuContext = null;

    async function api(method, path, body) {
        const options = { method, headers: {}, credentials: 'include' };
        if (body instanceof FormData) options.body = body;
        else if (body !== undefined) { options.headers['Content-Type'] = 'application/json'; options.body = JSON.stringify(body); }
        const response = await fetch(apiBase + path, options);
        if (!response.ok) { const error = await response.json().catch(() => ({ detail: response.statusText })); throw new Error(error.detail || response.statusText); }
        return response.json();
    }
    function setStatus(text) {
        const status = $('#status-text');
        status.textContent = text;
        status.title = text;
    }

    // Keep the meaning of each source color when recoloring older and saved charts.
    const chartColors = {
        '#0072b2': ['#456479', '#93AFBF'],
        '#e69f00': ['#354B60', '#B8D0DE'],
        '#009e73': ['#58798D', '#A5C1D1'],
        '#d55e00': ['#243543', '#F0F5F7'],
        '#cc79a7': ['#647F90', '#819EB0'],
        '#56b4e9': ['#29495F', '#7394AC'],
        '#c9d1d9': ['#B8D0DE', '#506B80'],
        '#f2f6fa': ['#E6EFF3', '#243543'],
    };
    function chartColor(color, themeIndex) {
        if (Array.isArray(color)) return color.map(value => chartColor(value, themeIndex));
        return typeof color === 'string' ? chartColors[color.toLowerCase()]?.[themeIndex] ?? color : color;
    }
    function plotTheme(dark, token) {
        return {
            paper_bgcolor: token('--panel'),
            plot_bgcolor: token('--panel'),
            font: { family: 'Segoe UI, sans-serif', color: token('--ink'), size: 13 },
            margin: { l: 54, r: 26, t: 32, b: 53 },
            hoverlabel: { bgcolor: '#101820', bordercolor: '#7394AC', font: { family: 'Segoe UI, sans-serif', color: '#F0F5F7', size: 12 } },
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
        const style = getComputedStyle(document.documentElement);
        const token = name => style.getPropertyValue(name).trim();
        const theme = plotTheme(dark, token);
        const muted = token('--muted');
        const layout = { ...storedLayout, ...theme, margin: { ...theme.margin, ...storedLayout?.margin }, autosize: true };
        delete layout.width;
        delete layout.height;
        if (layout.title?.font) layout.title.font.color = theme.font.color;
        for (const [key, axis] of Object.entries(layout)) {
            if (!/^[xy]axis\d*$/.test(key)) continue;
            axis.gridcolor = dark ? token('--line') : '#D7E5EC';
            axis.linecolor = dark ? '#555555' : '#7394AC';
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

    function positionSidebarHighlight(animate = false) {
        const tab = viewTabs.querySelector('[aria-selected="true"]');
        const previous = animate && !reduceMotion.matches && !sidebarHighlight.hidden
            ? sidebarHighlight.getBoundingClientRect() : null;
        sidebarHighlight.getAnimations().forEach(animation => animation.cancel());

        const bounds = viewTabs.getBoundingClientRect();
        const target = tab.getBoundingClientRect();
        sidebarHighlight.style.left = (target.left - bounds.left) + 'px';
        sidebarHighlight.style.top = (target.top - bounds.top) + 'px';
        sidebarHighlight.style.width = target.width + 'px';
        sidebarHighlight.style.height = target.height + 'px';
        sidebarHighlight.hidden = false;
        viewTabs.setAttribute('data-highlight-ready', '');

        if (previous) {
            sidebarHighlight.animate([
                { transform: `translate(${previous.left - target.left}px, ${previous.top - target.top}px)` },
                { transform: 'translate(0, 0)' },
            ], { duration: 240, easing: 'cubic-bezier(.2, .75, .25, 1)' });
        }
    }

    function switchView(view, focus = false) {
        const activeTab = sidebarTabButtons.find(button => button.dataset.view === view);
        const changed = view !== state.view;
        state.view = view;
        closeMenus();
        closeChatMenu();
        sidebarTabButtons.forEach(button => {
            const selected = button === activeTab;
            button.setAttribute('aria-selected', String(selected));
            button.tabIndex = selected ? 0 : -1;
        });
        updateContextSidebar();
        if (changed) positionSidebarHighlight(true);
        const panel = $('#' + activeTab.getAttribute('aria-controls'));
        appViews.forEach(section => { section.hidden = section !== panel; });
        $$('.view-tools[open]').forEach(menu => { menu.open = false; });
        if (view === 'datasets') {
            openData();
            refreshFolderDatasets();
        }
        if (view === 'pipelines') loadPipeline();
        if (view === 'studio') loadStudio();
        if (view === 'workspace' && workspaceReady) {
            if (state.workspace) renderWorkspaceSidebar();
            else loadWorkspace();
        }
        if (view === 'charts') renderCharts();
        if (view === 'home' && chartFor(state.answer)) plot(chartFor(state.answer));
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

    const chatId = turn => turn.conversation_id || turn.id;

    function chatRow(chat) {
        const row = document.createElement('div');
        row.className = 'session-row';
        row.innerHTML = `<button type="button" class="session-item">
            <span class="session-item-subject"></span><span class="session-item-time"></span></button>
            <button type="button" class="session-options" aria-expanded="false" aria-controls="chat-menu"><span aria-hidden="true">···</span></button>`;
        const button = row.querySelector('.session-item');
        const options = row.querySelector('.session-options');
        const last = chat.turns.at(-1);
        if (chat.id === (conversationId || state.selectedSession)) button.setAttribute('aria-current', 'true');
        button.toggleAttribute('data-unread', Boolean(chat.metadata.unread));
        button.title = chat.title;
        button.querySelector('.session-item-subject').textContent = chat.title;
        button.querySelector('.session-item-time').textContent = timeAgo(last.time);
        button.setAttribute('aria-label', `${chat.title}${chat.metadata.unread ? ', unread' : ''}`);
        options.dataset.chatId = chat.id;
        options.setAttribute('aria-label', 'Options for ' + chat.title);
        options.title = 'Chat options';
        button.addEventListener('click', () => selectSession(last.id));
        options.addEventListener('click', () => {
            if (chatMenuContext?.trigger === options) closeChatMenu(true);
            else openChatMenu(chat, options);
        });
        row.addEventListener('contextmenu', event => {
            event.preventDefault();
            openChatMenu(chat, options);
        });
        return row;
    }

    function chatGroup(title, chats, collapsible = false) {
        const group = document.createElement(collapsible ? 'details' : 'section');
        const name = document.createElement(collapsible ? 'summary' : 'h3');
        name.className = 'session-group-title';
        name.textContent = title;
        group.className = 'session-group';
        group.append(name, ...chats.map(chatRow));
        return group;
    }

    function renderSessions() {
        closeChatMenu();
        $('#home-analyses').textContent = state.sessions.length;
        $('#home-charts').textContent = state.sessions.filter(entry => chartFor(entry.result)).length;
        if (state.view === 'charts') renderCharts();
        const filter = $('#session-search').value.trim().toLowerCase();
        const chats = new Map();
        for (const turn of state.sessions) {
            const id = chatId(turn);
            if (!chats.has(id)) chats.set(id, []);
            chats.get(id).push(turn);
        }
        const visible = [...chats].map(([id, turns]) => {
            const metadata = state.chats[id] || {};
            const title = metadata.title || turns[0].subject || turns[0].question || 'Chat';
            return {id, turns, metadata, title};
        }).filter(({title, metadata, turns}) => [title, metadata.project, metadata.section,
            ...turns.flatMap(turn => [turn.subject, turn.question, turn.result?.dataset_name])]
            .some(value => (value || '').toLowerCase().includes(filter)));
        visible.sort((a, b) => (b.turns.at(-1).time || '').localeCompare(a.turns.at(-1).time || ''));
        sessionCount.textContent = filter ? visible.length + '/' + chats.size : chats.size;
        if (!visible.length) {
            sessionList.innerHTML = filter ? '<p class="session-list-empty">No matching chats.</p>' :
                '<p class="session-list-empty">Your chats will appear here.</p>';
            return;
        }
        const pinned = [], recent = [], archived = [], sections = new Map();
        for (const chat of visible) {
            const {pinned: isPinned, archived: isArchived, project, section} = chat.metadata;
            const label = [project, section].filter(Boolean).join(' / ');
            if (isArchived) archived.push(chat);
            else if (isPinned) pinned.push(chat);
            else if (!label) recent.push(chat);
            else {
                if (!sections.has(label)) sections.set(label, []);
                sections.get(label).push(chat);
            }
        }
        const groups = [];
        if (pinned.length) groups.push(chatGroup('Pinned', pinned));
        for (const [label, entries] of sections) groups.push(chatGroup(label, entries));
        if (recent.length) groups.push(chatGroup('Recent', recent));
        if (archived.length) {
            const group = chatGroup('Archived', archived, true);
            group.open = Boolean(filter || sessionList.querySelector('details[open]'));
            groups.push(group);
        }
        sessionList.replaceChildren(...groups);
    }

    function closeChatMenu(restoreFocus = false) {
        if (!chatMenuContext) return;
        const {trigger} = chatMenuContext;
        chatMenuContext = null;
        if (chatMenu.matches(':popover-open')) chatMenu.hidePopover();
        trigger.setAttribute('aria-expanded', 'false');
        if (restoreFocus) trigger.focus({preventScroll: true});
    }

    function openChatMenu(chat, trigger) {
        closeChatMenu();
        chatMenuContext = {chat, trigger};
        trigger.setAttribute('aria-expanded', 'true');
        chatMenu.querySelector('[data-action="pinned"] span').textContent = chat.metadata.pinned ? 'Unpin' : 'Pin';
        chatMenu.querySelector('[data-action="unread"] span').textContent = chat.metadata.unread ? 'Mark as read' : 'Mark as unread';
        chatMenu.querySelector('[data-action="archived"] span').textContent = chat.metadata.archived ? 'Unarchive' : 'Archive';
        chatMenu.showPopover({source: trigger});
        positionChatMenu();
        if (chatMenuContext) chatMenu.querySelector('button').focus({preventScroll: true});
    }

    function positionChatMenu() {
        if (!chatMenuContext || !chatMenu.matches(':popover-open')) return;
        const rect = chatMenuContext.trigger.getBoundingClientRect();
        const list = sessionList.getBoundingClientRect();
        if (!rect.width || rect.bottom <= Math.max(0, list.top) || rect.top >= Math.min(window.innerHeight, list.bottom)) {
            closeChatMenu();
            return;
        }
        const left = Math.min(rect.right + 5, document.documentElement.clientWidth - chatMenu.offsetWidth - 8);
        const top = Math.min(rect.top, window.innerHeight - chatMenu.offsetHeight - 8);
        chatMenu.style.left = `${Math.max(8, left)}px`;
        chatMenu.style.top = `${Math.max(8, top)}px`;
    }

    function chatPath(id) { return '/api/chats/' + encodeURIComponent(id); }

    async function saveChat(id, changes) {
        state.chats[id] = await api('PATCH', chatPath(id), changes);
        renderSessions();
    }

    function promptChatAction(title, help, value, maxLength = 120) {
        const deleting = value === null;
        $('#chat-dialog-heading').textContent = title;
        $('#chat-dialog-help').textContent = help;
        const confirm = $('#chat-dialog-confirm');
        confirm.textContent = deleting ? 'Permanently delete' : 'Save';
        confirm.classList.toggle('primary', !deleting);
        chatDialogInput.hidden = chatDialogInput.disabled = deleting;
        chatDialogInput.value = value ?? '';
        chatDialogInput.maxLength = maxLength;
        chatDialog.returnValue = '';
        const result = new Promise(resolve => {
            chatDialog.addEventListener('close', () => {
                resolve(chatDialog.returnValue === 'confirm' ? chatDialogInput.value.trim() : null);
            }, {once: true});
        });
        chatDialog.showModal();
        if (deleting) chatDialog.querySelector('[value="cancel"]').focus();
        else {
            chatDialogInput.focus();
            chatDialogInput.select();
        }
        return result;
    }

    function chatTranscript(chat) {
        const parts = chat.turns.map(turn => `## You\n\n${turn.question || turn.subject}\n\n## Cipher\n\n${turn.summary || turn.result?.summary || ''}`);
        return `# ${chat.title}\n\n${parts.join('\n\n---\n\n')}\n`;
    }

    async function openChatWindow(id) {
        const openNative = window.pywebview?.api?.open_chat_window;
        if (openNative) {
            if (!await openNative(id)) throw new Error('Could not open a new Cipher window.');
            return;
        }
        const url = new URL(window.location.href);
        url.searchParams.set('chat', id);
        window.open(url, '_blank', 'noopener');
    }

    async function runChatAction(chat, action) {
        if (workInProgress) return;
        workInProgress = true;
        try {
            if (action === 'window') await openChatWindow(chat.id);
            else if (action === 'copy') {
                await navigator.clipboard.writeText(chatTranscript(chat));
                showNotice('Chat transcript copied.');
            } else if (action === 'share') {
                const url = URL.createObjectURL(new Blob([chatTranscript(chat)], {type: 'text/markdown;charset=utf-8'}));
                const link = document.createElement('a');
                link.href = url;
                link.download = `cipher-chat-${chat.id.slice(0, 8)}.md`;
                link.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
            } else if (action === 'branch') {
                const branch = await api('POST', chatPath(chat.id) + '/branch');
                await loadSessions();
                selectSession(branch.turn_id, false);
                homeThread.focus();
                showNotice('Chat branch created.');
                return;
            } else if (action === 'delete') {
                const confirm = await promptChatAction('Permanently delete chat?', `“${chat.title}” and all its turns and chat exports will be deleted.`, null);
                if (confirm === null) return;
                const wasCurrent = chat.id === (conversationId || state.selectedSession);
                await api('DELETE', chatPath(chat.id));
                await loadSessions();
                if (wasCurrent) resetStage();
                showNotice('Chat deleted.');
            } else if (['pinned', 'unread', 'archived'].includes(action)) {
                const enabled = !chat.metadata[action];
                await saveChat(chat.id, {[action]: enabled});
                if (action === 'archived') {
                    if (enabled && chat.id === (conversationId || state.selectedSession)) resetStage();
                    showNotice(enabled ? 'Chat moved to Archived.' : 'Chat unarchived.');
                }
            } else {
                const fields = {
                    title: ['Rename chat', 'Clear the name to use the first question again.', chat.title],
                    project: ['Set project', 'Group this chat under a project name in the sidebar.', chat.metadata.project || ''],
                    section: ['Move to section', 'Enter a section name or leave it blank to remove the section.', chat.metadata.section || ''],
                };
                const [title, help, value] = fields[action];
                const updated = await promptChatAction(title, help, value, action === 'title' ? 120 : 60);
                if (updated === null) return;
                await saveChat(chat.id, {[action]: updated});
            }
            const options = sessionList.querySelector(`[data-chat-id="${CSS.escape(chat.id)}"]`);
            if (options?.offsetWidth) options.focus({preventScroll: true});
            else (sessionList.querySelector('summary') || $('#session-search')).focus({preventScroll: true});
        } catch (error) {
            showNotice(error.message || 'Could not update this chat.');
        } finally {
            workInProgress = false;
        }
    }

    chatMenu.addEventListener('toggle', () => {
        if (!chatMenu.matches(':popover-open')) closeChatMenu();
    });
    chatMenu.addEventListener('click', event => {
        const action = event.target.closest('[data-action]')?.dataset.action;
        if (!action || !chatMenuContext) return;
        const {chat} = chatMenuContext;
        closeChatMenu(true);
        runChatAction(chat, action);
    });
    chatMenu.addEventListener('keydown', event => {
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const buttons = [...chatMenu.querySelectorAll('button')];
        const index = buttons.indexOf(document.activeElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
            (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length;
        buttons[next].focus();
    });
    window.addEventListener('scroll', positionChatMenu, {capture: true, passive: true});
    window.addEventListener('resize', positionChatMenu);

    async function deleteSession(id) {
        if (workInProgress || !window.confirm('Delete this question and its result?')) return;
        workInProgress = true;
        showLoading();
        try {
            await api('DELETE', '/api/sessions/' + encodeURIComponent(id));
            const deleted = state.sessions.find(turn => turn.id === id);
            state.sessions = state.sessions.filter(turn => turn.id !== id);
            const remaining = deleted ? state.sessions.filter(turn => chatId(turn) === chatId(deleted)) : [];
            if (deleted && !remaining.length) delete state.chats[chatId(deleted)];
            if (state.selectedSession === id) {
                if (remaining.length) selectSession(remaining.at(-1).id, false);
                else resetStage();
            } else {
                renderChat();
                renderSessions();
            }
        } catch (error) {
            showNotice('Could not delete this question. ' + error.message);
        } finally {
            workInProgress = false;
            hideLoading();
        }
    }

    function clearResultDetails() {
        analysisGrid.classList.add('hidden');
        if (mainPlot.classList.contains('js-plotly-plot')) Plotly.purge(mainPlot);
        mainPlot.replaceChildren();
        state.answer = null;
    }

    function renderChat(scroll = false) {
        const current = conversationId || state.selectedSession;
        const turns = current ? state.sessions.filter(turn => chatId(turn) === current) : [];
        const visible = Boolean(turns.length || pendingQuestion || !sessionContext.hidden);
        if (visible !== homeIntro.hidden) {
            homeIntro.hidden = visible;
            homeThread.hidden = !visible;
            $('.home-canvas').classList.toggle('has-chat', visible);
            promptInput.placeholder = visible ? 'Ask a follow-up' : 'Ask Cipher about your data';
        }
        clearResultDetails();
        chatMessages.replaceChildren();
        let anchor;
        const questionNode = text => {
            const bubble = document.createElement('p');
            bubble.className = 'chat-question';
            bubble.textContent = text;
            return bubble;
        };
        for (const turn of turns) {
            const row = document.createElement('article');
            row.className = 'chat-turn';
            row.append(questionNode(turn.question || turn.subject || 'Question'));
            chatMessages.append(row);
            const selected = turn.id === state.selectedSession;
            if (selected) anchor = row;
            if (selected && turn.result) {
                row.append(analysisGrid);
                renderAnswer(turn.result);
            } else {
                const summary = document.createElement('p');
                summary.className = 'chat-reply';
                summary.textContent = turn.summary || turn.result?.summary || 'Cipher could not answer this question.';
                row.append(summary);
            }
            const actions = document.createElement('div');
            actions.className = 'chat-turn-actions';
            if (!selected && turn.result) {
                const show = document.createElement('button');
                show.type = 'button';
                show.className = 'button';
                show.textContent = 'View result';
                show.addEventListener('click', () => selectSession(turn.id));
                actions.append(show);
            }
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'chat-delete';
            remove.textContent = 'Delete';
            remove.setAttribute('aria-label', 'Delete question: ' + (turn.subject || turn.question));
            remove.addEventListener('click', () => deleteSession(turn.id));
            actions.append(remove);
            row.append(actions);
        }
        if (pendingQuestion) {
            anchor = questionNode(pendingQuestion);
            chatMessages.append(anchor);
        }
        if (scroll && anchor) homeThread.scrollTop = anchor.offsetTop;
    }

    function resetStage() {
        state.selectedSession = null;
        conversationId = null;
        pendingQuestion = '';
        sessionContext.textContent = '';
        sessionContext.hidden = true;
        renderSuggestions();
        renderChat();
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
        if (navigate && workInProgress) return;
        const selected = state.sessions.find(turn => turn.id === id);
        if (!selected) return;
        state.selectedSession = id;
        conversationId = selected.conversation_id || null;
        pendingQuestion = '';
        sessionContext.hidden = true;
        if (navigate) switchView('home');
        renderSuggestions(selected.result?.follow_ups || selected.suggestions || []);
        renderChat(true);
        renderSessions();
        if (navigate) {
            homeThread.focus();
            const chat = chatId(selected);
            if (state.chats[chat]?.unread) saveChat(chat, {unread: false}).catch(error => showNotice(error.message));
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
        planOutput.textContent = JSON.stringify(result.plan || {}, null, 2);
        planOutput.hidden = true; togglePlan.textContent = 'Query plan'; togglePlan.setAttribute('aria-expanded', 'false');
        const takeaways = result.takeaways || [];
        takeawaysCard.innerHTML = takeaways.length ? `<h2>What to notice</h2><ul>${takeaways.map(item => `<li>${esc(item)}</li>`).join('')}</ul>` : '';
        const chart = chartFor(result);
        $('#plot-wrap').hidden = !chart;
        if (state.view === 'home' && chart) plot(chart);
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
        state.chats = response.chats || {};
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
            const children = node.children ?? folderChildren.get(node.path);
            if (isOpen && !children) loadFolderDirectory(node.path);
            const depthStyle = `--tree-depth:${depth}`;
            const disclosure = isDirectory
                ? '<svg class="tree-disclosure nav-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg>'
                : '';
            const icon = isDirectory ? '<use href="#icon-workspace"/>' :
                '<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6"/>';
            return `<div class="workspace-tree-node" style="${depthStyle}">
                <button type="button" class="workspace-tree-item ${isDirectory ? 'workspace-tree-folder' : 'workspace-tree-file'} ${node.path === state.activeFile ? 'active' : ''}" role="treeitem" ${isDirectory ? `aria-expanded="${isOpen}"` : ''} data-path="${esc(node.path)}" data-kind="${esc(node.type)}" title="${esc(node.path)}">
                    ${disclosure}<svg class="tree-icon nav-icon" viewBox="0 0 24 24" aria-hidden="true">${icon}</svg><span class="workspace-tree-label">${esc(node.name)}</span>
                </button>${isOpen ? `<div class="workspace-tree-children" role="group">${children ? renderWorkspaceTree(children, depth + 1) : '<p class="session-list-empty">Loading folder…</p>'}</div>` : ''}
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
        const focused = sidebarTree.contains(document.activeElement) ? document.activeElement.dataset.path : null;
        sidebarTree.innerHTML = renderWorkspaceTree(state.workspace.tree);
        bindWorkspaceTree(sidebarTree);
        if (focused) sidebarTree.querySelector(`[data-path="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    }

    async function loadFolderDirectory(path) {
        if (loadingFolders.has(path) || !path.startsWith('folder')) return;
        const revision = folderRevision;
        loadingFolders.add(path);
        try {
            const { children } = await api('GET', '/api/workspace/folder/tree?path=' + encodeURIComponent(path));
            if (revision === folderRevision) folderChildren.set(path, children);
        } catch (error) {
            if (revision !== folderRevision) return;
            folderChildren.set(path, []);
            showNotice(error.message);
        } finally {
            if (revision === folderRevision) {
                loadingFolders.delete(path);
                renderWorkspaceSidebar();
            }
        }
    }

    function renderDatasetSidebar() {
        const list = $('#dataset-sidebar-list');
        const workspace = state.workspace;
        if (!workspace) return;
        list.replaceChildren();
        function group(title, files, empty = '') {
            if (!files.length && !empty) return;
            const section = document.createElement('section');
            section.className = 'dataset-file-group';
            const heading = document.createElement('h3');
            heading.textContent = title;
            section.append(heading);
            for (const file of files) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'session-item dataset-file';
                button.title = file.path;
                if (file.path === (workspace.folder_source || workspace.active_file)) button.setAttribute('aria-current', 'true');
                const name = document.createElement('span');
                name.className = 'session-item-subject';
                name.textContent = file.name;
                button.append(name);
                if (file.directory && file.directory !== '.') {
                    const directory = document.createElement('span');
                    directory.className = 'workspace-tree-label dataset-file-directory';
                    directory.textContent = file.directory;
                    button.append(directory);
                }
                button.addEventListener('click', () => loadWorkspaceDataset(file.path, 'datasets'));
                section.append(button);
            }
            if (!files.length) {
                const status = document.createElement('p');
                status.className = 'session-list-empty';
                status.textContent = empty;
                section.append(status);
            }
            list.append(section);
        }
        if (workspace.working_folder) {
            group(workspace.working_folder, folderDatasets || [], folderDatasets ? 'No supported datasets in this folder.' : 'Finding datasets…');
        }
        const managed = workspace.tree.find(node => node.path === '.');
        for (const entry of managed?.children || []) {
            if (entry.path !== 'documents') group(entry.name, entry.children);
        }
    }

    async function refreshFolderDatasets() {
        if (!state.workspace?.working_folder || folderDatasets || folderDatasetRequest !== null) return;
        const revision = folderRevision;
        folderDatasetRequest = revision;
        try {
            const { datasets } = await api('GET', '/api/workspace/folder/datasets');
            if (revision === folderRevision) folderDatasets = datasets;
        } catch (error) {
            if (revision !== folderRevision) return;
            folderDatasets = [];
            showNotice(error.message);
        } finally {
            if (revision === folderRevision) {
                folderDatasetRequest = null;
                renderDatasetSidebar();
            }
        }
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
            editorPanel.removeAttribute('aria-labelledby');
            editorPanel.innerHTML = '<div class="editor-empty-state"><p>Select a file to open it in a tab.</p></div>';
            return;
        }

        const tabIndex = state.openFiles.indexOf(activeFile);
        const loadable = activeFile.is_tabular;
        const media = apiBase + '/api/workspace/document-content?path=' + encodeURIComponent(activeFile.path);
        const preview = activeFile.media_type === 'application/pdf'
            ? `<iframe class="editor-document" src="${esc(media)}" title="${esc(activeFile.name)}"></iframe>`
            : activeFile.media_type?.startsWith('image/')
                ? `<img class="editor-image" src="${esc(media)}" alt="${esc(activeFile.name)}">`
                : `<pre class="editor-file-content">${esc(activeFile.content)}</pre>`;
        editorPanel.setAttribute('aria-labelledby', `editor-tab-${tabIndex}`);
        editorPanel.innerHTML = `
            <div class="editor-file-view">
                <div class="editor-file-header">
                    <p title="${esc(activeFile.path)}">${esc(activeFile.path)}</p>
                    <div class="editor-file-meta"><span>${esc(activeFile.extension || 'FILE')}</span><span>${esc(activeFile.size_formatted)}</span>${activeFile.lines_count ? `<span>${esc(activeFile.lines_count)} lines</span>` : ''}</div>
                </div>
                ${preview}
                ${loadable ? '<div class="file-actions"><button type="button" class="file-action-button" id="load-workspace-file">USE AS ACTIVE DATASET</button></div>' : ''}
            </div>`;
        const loadButton = $('#load-workspace-file');
        if (loadButton) loadButton.addEventListener('click', () => loadWorkspaceDataset(activeFile.path));

    }

    function activateWorkspaceFile(path) {
        const keepFocus = editorTabstrip.contains(document.activeElement);
        state.activeFile = path;
        renderWorkspaceSidebar();
        renderEditor();
        if (keepFocus) editorTabstrip.querySelector('[aria-selected="true"]')?.focus();
    }

    function closeWorkspaceFile(path) {
        const closingIndex = state.openFiles.findIndex(file => file.path === path);
        if (closingIndex < 0) return;
        const wasActive = state.activeFile === path;
        state.openFiles.splice(closingIndex, 1);
        if (wasActive) state.activeFile = state.openFiles[Math.min(closingIndex, state.openFiles.length - 1)]?.path || null;
        renderWorkspaceSidebar();
        renderEditor();
        (editorTabstrip.querySelector('[aria-selected="true"]') || $('#add-workspace-document')).focus();
    }

    async function openWorkspaceFile(path) {
        const existing = state.openFiles.find(file => file.path === path);
        if (existing) {
            activateWorkspaceFile(path);
            return;
        }
        if (state.loadingFiles.has(path)) return;

        state.loadingFiles.add(path);
        const revision = folderRevision;
        showLoading();
        state.activeFile = path;
        renderWorkspaceSidebar();
        editorPanel.innerHTML = `<div class="editor-empty-state"><h2>Opening file</h2><p>${esc(path)}</p></div>`;
        try {
            const file = await api('GET', `/api/workspace/file?path=${encodeURIComponent(path)}`);
            if (path.startsWith('folder/') && revision !== folderRevision) return;
            if (!state.openFiles.some(openFile => openFile.path === path)) state.openFiles.push(file);
            if (state.activeFile === path) activateWorkspaceFile(path);
            else if (!state.loadingFiles.has(state.activeFile)) renderEditor();
        } catch (error) {
            if (path.startsWith('folder/') && revision !== folderRevision) return;
            if (state.activeFile === path) {
                state.activeFile = state.openFiles.at(-1)?.path || null;
                renderWorkspaceSidebar();
                if (state.activeFile) renderEditor();
                else editorPanel.innerHTML = `<div class="editor-empty-state"><h2>Could not open file</h2><p>${esc(error.message)}</p></div>`;
            }
        } finally {
            if (!path.startsWith('folder/') || revision === folderRevision) state.loadingFiles.delete(path);
            hideLoading();
        }
    }

    async function loadWorkspaceDataset(path, destination = 'home') {
        if (!workspaceReady || workInProgress) return;
        workInProgress = true;
        showLoading();
        try {
            await api('POST', '/api/workspace/load', { path });
            await refreshStatus();
            await loadWorkspace();
            resetStage();
            if (state.view !== destination) switchView(destination, true);
        } catch (error) {
            window.alert(`Could not load this dataset: ${error.message}`);
        } finally {
            workInProgress = false;
            hideLoading();
        }
    }

    async function refreshStatus() {
        state.status = await api('GET', '/api/status?compact=true');
        const score = state.status.quality_score;
        const status = state.status.validation_status || 'unvalidated';
        $('#home-validation').textContent = status;
        const scope = state.status.table_name ? state.status.table_name + ' · ' : '';
        setStatus(scope + (score == null ? status : status + ' · ' + score + '% complete'));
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

    const studioDesign = {
        pipelines: {input: 'Workflow input', action: 'Run workflow', output: 'Workflow runs',
            prompt: 'Describe the steps you want to run', presets: ['Describe the active dataset using descriptive statistics.', 'Clean the dataset and summarize missing values.']},
        explore: {input: 'Dataset profile', action: 'Explore data', output: 'Exploration reports',
            prompt: 'What would you like to investigate?', presets: ['Call describe_dataset and summarize the descriptive statistics.', 'Show the pattern of missing values.']},
        data: {input: 'Source rows', action: 'Run analysis', output: 'Analysis results',
            prompt: 'Describe a calculation, transformation, or chart', presets: ['Count the rows and return the count in a table.', 'Summarize the numeric columns in a table.']},
        sql: {input: 'Database schema', action: 'Query database', output: 'Query results',
            prompt: 'Ask a question about these tables', presets: ['Count the rows in the first table and return the count.', 'Return five rows from the first table.']},
    };
    let studioLoaded = false;
    let studioLoading = false;
    const studioChooser = $('#studio-views');
    const studioDashboards = new Map();
    function studioTable(table) {
        const wrap = document.createElement('div');
        wrap.className = 'studio-table-scroll';
        wrap.innerHTML = '<table><thead><tr>' + table.columns.map(c => '<th>' + esc(String(c)) + '</th>').join('') +
            '</tr></thead><tbody>' + table.data.map(row => '<tr>' + row.map(v => '<td>' +
                esc(String(v ?? '—')) + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
        return wrap;
    }

    function renderStudioResult(output, question, result) {
        const article = document.createElement('article');
        article.className = 'studio-result';
        const add = (tag, text) => {
            const el = document.createElement(tag);
            el.textContent = text;
            article.append(el);
            return el;
        };
        add('h4', question);
        if (result.steps?.length) {
            const list = add('ol', '');
            list.className = 'studio-trace';
            for (const step of result.steps) {
                const item = document.createElement('li');
                item.textContent = String(step).replaceAll('_', ' ');
                list.append(item);
            }
        }
        if (result.text) add('p', result.text);
        if (result.code) {
            add('h5', output.closest('#native-studio-sql') ? 'Generated SQL' : 'Transformation code');
            add('pre', result.code);
        }
        if (result.table) {
            add('p', fmt(result.total) + ' result rows' + (result.total > 200 ? ' · first 200 shown' : ''));
            article.append(studioTable(result.table));
        }
        for (const encoded of result.images || []) {
            const img = document.createElement('img');
            img.alt = 'Missing-value analysis';
            img.src = 'data:image/png;base64,' + encoded.replace(/^data:image\/png;base64,/, '');
            article.append(img);
        }
        if (result.report) {
            const report = document.createElement('iframe');
            report.setAttribute('sandbox', 'allow-scripts');
            report.title = 'Exploration report';
            report.srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'">` + result.report;
            article.append(report);
        }
        output.prepend(article);
        if (result.chart) {
            const target = add('div', '');
            target.className = 'plot';
            plot(result.chart, target, true);
        }
        const reuse = document.createElement('button');
        reuse.type = 'button';
        reuse.className = 'button';
        reuse.textContent = 'Edit request';
        reuse.onclick = () => {
            const editor = output.closest('.studio-dashboard').querySelector('textarea');
            editor.value = question;
            editor.focus();
        };
        article.append(reuse);
    }

    function createStudioDashboard(view, runtime) {
        const design = studioDesign[view.id];
        const panel = document.createElement('section');
        panel.id = 'native-studio-' + view.id;
        panel.className = 'studio-dashboard';
        panel.hidden = true;
        panel.setAttribute('aria-labelledby', panel.id + '-heading');
        panel.innerHTML = `<h2 id="${panel.id}-heading" class="sr-only">${esc(view.name)}</h2>
            <div class="studio-body"><section class="panel studio-source">
            <h3>${design.input}</h3><label>Data source<select class="source"><option value="sample">Studio sample</option>
            <option value="active">Active Cipher table</option></select></label><div class="input-info" aria-live="polite"></div></section>
            <section class="panel"><form><label>${design.prompt}<textarea required maxlength="4000" rows="3"></textarea></label>
            <div class="studio-presets"></div><details><summary>Model settings</summary>
            <label>Provider<select class="provider"><option>Ollama</option><option>OpenAI</option><option>NVIDIA</option></select></label>
            <label>Model<input class="model" required maxlength="128" value="qwen3:4b"></label>
            <label class="key-label" hidden><span class="key-provider">API key</span><input type="password" class="key" autocomplete="off"></label>
            </details><button class="button primary submit" type="submit">${design.action}</button>
            <p class="run-state" role="status"></p></form></section></div>
            <section class="panel studio-output"><h3>${design.output}</h3><div class="results"></div></section>`;
        $('#studio-dashboards').append(panel);
        const find = selector => panel.querySelector(selector);
        const inputInfo = find('.input-info');
        let revision = 0, hasInput = false, busy = false;
        const updateButton = () => { find('.submit').disabled = !runtime.ready || busy || !hasInput; };
        async function preview() {
            const current = ++revision;
            hasInput = false;
            updateButton();
            inputInfo.textContent = 'Loading input…';
            try {
                const input = await api('GET', '/api/studio/input?view=' + view.id + '&use_active=' + (find('.source').value === 'active'));
                if (revision !== current) return;
                inputInfo.innerHTML = '<strong>' + esc(input.name) + '</strong><p>' + fmt(input.rows) + ' rows · ' +
                    fmt(input.columns.length) + ' columns' + (view.id === 'explore' ? ' · ' + fmt(input.missing) + ' missing values' : '') + '</p>';
                if (view.id === 'sql') {
                    const schema = document.createElement('div');
                    schema.className = 'studio-presets';
                    for (const table of input.tables) {
                        const button = document.createElement('button');
                        button.type = 'button';
                        button.className = 'button';
                        button.textContent = table;
                        button.onclick = () => {
                            find('textarea').value = 'Return five rows from the table "' + table + '".';
                            find('textarea').focus();
                        };
                        schema.append(button);
                    }
                    inputInfo.append('Tables', schema);
                } else if (view.id === 'explore') {
                    inputInfo.append(studioTable({columns: ['Field', 'Type', 'Missing'],
                        data: input.fields.map(field => [field.name, field.type, field.missing])}));
                }
                if (view.id !== 'explore') inputInfo.append(studioTable(input.preview));
                hasInput = true;
            } catch (error) { if (revision === current) inputInfo.textContent = error.message; }
            updateButton();
        }
        find('.source').onchange = preview;
        if (view.id === 'sql') {
            const label = document.createElement('label');
            label.className = 'sql-chart-option';
            label.innerHTML = '<input type="checkbox" class="with-chart"> Include a chart in the answer';
            find('.submit').before(label);
        }
        if (view.id === 'pipelines') {
            const builder = document.createElement('div');
            builder.className = 'studio-presets';
            builder.setAttribute('role', 'group');
            builder.setAttribute('aria-label', 'Append workflow steps');
            for (const [name, instruction] of Object.entries({
                Profile: 'Profile the active dataset.', Clean: 'Clean missing and duplicate values.',
                Transform: 'Transform the data and summarize the changes.', Chart: 'Visualize the result.'
            })) {
                const step = document.createElement('button');
                step.type = 'button';
                step.className = 'button';
                step.textContent = '+ ' + name;
                step.onclick = () => {
                    const editor = find('textarea');
                    editor.value = [editor.value.trimEnd(), instruction].filter(Boolean).join('\n');
                    editor.focus();
                };
                builder.append(step);
            }
            find('form').prepend(builder);
        }
        find('.provider').onchange = () => {
            const provider = find('.provider').value;
            find('.key-label').hidden = provider === 'Ollama';
            find('.key-provider').textContent = provider + ' API key';
            find('.key').value = '';
            find('.model').value = {Ollama: 'qwen3:4b', OpenAI: 'gpt-4o-mini',
                NVIDIA: 'nvidia/nemotron-3-ultra-550b-a55b'}[provider];
        };
        for (const prompt of design.presets) {
            const chip = document.createElement('button');
            chip.className = 'button';
            chip.type = 'button';
            chip.textContent = prompt;
            chip.onclick = () => { find('textarea').value = prompt; find('textarea').focus(); };
            find('.studio-presets').append(chip);
        }
        find('form').onsubmit = async event => {
            event.preventDefault();
            if (!hasInput || busy) return;
            busy = true;
            updateButton();
            const question = find('textarea').value.trim();
            const status = find('.run-state');
            status.textContent = 'Running…';
            try {
                const result = await runWorkspaceJob('/api/jobs/studio', {view: view.id, question,
                    provider: find('.provider').value, model: find('.model').value.trim(),
                    key: find('.provider').value !== 'Ollama' ? find('.key').value || null : null,
                    charts: Boolean(find('.with-chart')?.checked), use_active: find('.source').value === 'active'});
                renderStudioResult(find('.results'), question, result);
                status.textContent = 'Complete';
            } catch (error) { status.textContent = error.message; }
            finally { busy = false; updateButton(); }
        };
        studioDashboards.set(view.id, {panel, preview});
    }

    function showStudioDashboard() {
        for (const [id, {panel, preview}] of studioDashboards) {
            panel.hidden = id !== studioChooser.value;
            if (panel.hidden) continue;
            preview();
            panel.querySelectorAll('.js-plotly-plot').forEach(el => {
                Plotly.Plots.resize(el).catch(() => { /* A dashboard may be hidden while resizing. */ });
            });
        }
    }
    studioChooser.addEventListener('change', showStudioDashboard);

    async function loadStudio() {
        if (!workspaceReady || studioLoading) return;
        if (studioLoaded) {
            showStudioDashboard();
            return;
        }
        studioLoading = true;
        try {
            const runtime = await api('GET', '/api/studio');
            for (const view of runtime.views) createStudioDashboard(view, runtime);
            studioChooser.replaceChildren(...runtime.views.map(view => new Option(view.name, view.id)));
            studioChooser.disabled = !runtime.views.length;
            $('#studio-status').textContent = runtime.ready ? '' : runtime.available ?
                'Install the local agents with Install-Studio.ps1 to run a workflow.' : 'Agent runs require the local Cipher desktop workspace.';
            studioLoaded = true;
            showStudioDashboard();
        } catch (error) { $('#studio-status').textContent = error.message; }
        finally { studioLoading = false; }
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
            const dataset = $('#pipeline-dataset');
            dataset.textContent = overview.table
                ? [overview.dataset, overview.table, overview.snapshot_id].filter(Boolean).join(' · ')
                : 'Import a dataset to start a pipeline.';
            dataset.title = dataset.textContent;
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
        if (!workspaceReady || workInProgress || !window.confirm('Clear all chats and their exports in this workspace?')) return;
        closeMenus(); showLoading();
        try { await api('POST', '/api/reset', {}); state.sessions = []; state.chats = {}; resetStage(); showNotice('Chats cleared.'); }
        catch (error) { window.alert(`Could not clear chats: ${error.message}`); }
        finally { hideLoading(); }
    }
    async function loadWorkspace() {
        showLoading();
        try {
            const workspace = await api('GET', '/api/workspace/tree');
            if (workspace.working_folder && !state.workspace?.working_folder) state.openFolders.add('folder');
            state.workspace = workspace;
            renderWorkspaceSidebar();
            renderDatasetSidebar();
            if (state.view === 'datasets') refreshFolderDatasets();
        } catch (error) {
            $('#workspace-tree-sidebar').innerHTML = `<p class="session-list-empty">${esc(error.message)}</p>`;
            $('#dataset-sidebar-list').textContent = error.message;
        } finally {
            hideLoading();
        }
    }

    function invalidateFolderView() {
        folderRevision += 1;
        folderChildren.clear();
        loadingFolders.clear();
        folderDatasets = null;
        folderDatasetRequest = null;
        for (const path of state.loadingFiles) {
            if (path.startsWith('folder/')) state.loadingFiles.delete(path);
        }
    }

    const folderButtons = $$('[data-choose-folder]');
    function enableFolderPicker() {
        const available = typeof window.pywebview?.api?.choose_workspace_folder === 'function';
        folderButtons.forEach(button => { button.hidden = !available; });
    }
    window.addEventListener('pywebviewready', enableFolderPicker);
    enableFolderPicker();

    folderButtons.forEach(button => button.addEventListener('click', async () => {
        if (!workspaceReady || workInProgress) return;
        workInProgress = true;
        folderButtons.forEach(control => { control.disabled = true; });
        try {
            const ticket = await window.pywebview.api.choose_workspace_folder();
            if (!ticket) return;
            await api('POST', '/api/workspace/folder', { ticket });
            invalidateFolderView();
            state.openFolders = new Set([...state.openFolders].filter(path => !path.startsWith('folder/')));
            state.openFolders.add('folder');
            state.openFiles = state.openFiles.filter(file => !file.path.startsWith('folder/'));
            if (state.activeFile?.startsWith('folder/')) state.activeFile = state.openFiles.at(-1)?.path || null;
            renderEditor();
            await loadWorkspace();
        } catch (error) {
            showNotice(error.message || String(error));
        } finally {
            workInProgress = false;
            folderButtons.forEach(control => { control.disabled = false; });
        }
    }));
    $$('[data-refresh-context]').forEach(button => button.addEventListener('click', async () => {
        if (!workspaceReady || workInProgress) return;
        invalidateFolderView();
        await loadWorkspace();
    }));

    async function submitQuestion(question) {
        const value = question.trim();
        if (!value || !workspaceReady || workInProgress) return;
        workInProgress = true;
        sendPrompt.disabled = newChatButton.disabled = true;
        state.selectedSession = null;
        pendingQuestion = value;
        sessionContext.textContent = 'Analyzing dataset…';
        sessionContext.hidden = false;
        renderSuggestions();
        renderChat(true);
        showLoading();
        try {
            if (!conversationId) await api('POST', '/api/sessions/new');
            const result = await api('POST', '/api/ask', { question: value, conversation_id: conversationId });
            await loadSessions();
            const latest = state.sessions.find(turn => turn.id === result.id);
            if (!latest) throw new Error('Reload Home to recover the saved answer.');
            if (result.ok) latest.result = result;
            selectSession(latest.id, false);
        } catch (error) {
            if (!promptInput.value) promptInput.value = value;
            sessionContext.textContent = error.message;
            renderChat(true);
        } finally {
            workInProgress = false;
            sendPrompt.disabled = newChatButton.disabled = false;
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
            switchView('home');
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
        button.addEventListener('click', () => switchView(button.dataset.view));
    });
    for (const label of $$('.sidecar .sidebar-label')) {
        const button = label.parentElement;
        if (button === sidebarToggle) continue;
        const resetDismissal = () => button.removeAttribute('data-label-dismissed');
        button.addEventListener('pointerleave', resetDismissal);
        button.addEventListener('blur', resetDismissal);
    }
    sidebarToggle.addEventListener('pointerenter', recordToggleHint);
    sidebarToggle.addEventListener('focus', recordToggleHint);
    sidebarToggle.addEventListener('pointerleave', dismissToggleHint);
    sidebarToggle.addEventListener('blur', dismissToggleHint);
    $$('[data-open-view]').forEach(button => button.addEventListener('click', () => switchView(button.dataset.openView, true)));
    $$('[data-import]').forEach(button => button.addEventListener('click', () => fileUploadInput.click()));
    const updateTabOrientation = () => viewTabs.setAttribute('aria-orientation', narrowLayout.matches ? 'horizontal' : 'vertical');
    narrowLayout.addEventListener('change', () => {
        updateTabOrientation();
        updateContextSidebar();
    });
    reduceMotion.addEventListener('change', () => positionSidebarHighlight());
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
    sidebarToggle.addEventListener('click', toggleContextSidebar);
    $('#chart-select').addEventListener('change', event => {
        state.chartId = event.target.value;
        renderCharts();
    });
    $('#view-answer-chart').addEventListener('click', () => {
        state.chartId = state.answer?.id;
        switchView('charts', true);
    });
    $('#open-chart-analysis').addEventListener('click', () => selectSession(state.chartId));
    editorTabstrip.addEventListener('click', event => {
        const button = event.target.closest('button[data-path]');
        if (!button) return;
        if (button.classList.contains('editor-tab-close')) closeWorkspaceFile(button.dataset.path);
        else activateWorkspaceFile(button.dataset.path);
    });
    editorTabstrip.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Delete'].includes(event.key)) return;
        const tabs = [...editorTabstrip.querySelectorAll('.editor-tab-button')];
        const currentIndex = tabs.indexOf(document.activeElement);
        if (currentIndex < 0 || !tabs.length) return;
        event.preventDefault();
        if (event.key === 'Delete') {
            closeWorkspaceFile(tabs[currentIndex].dataset.path);
            return;
        }
        const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
        activateWorkspaceFile(tabs[nextIndex].dataset.path);
    });
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || $('dialog[open]')) return;
        if (chatMenu.matches(':popover-open')) {
            event.preventDefault();
            closeChatMenu(true);
            return;
        }
        const tools = $('.view-tools[open]');
        if (tools) {
            tools.open = false;
            tools.querySelector('summary').focus();
            return;
        }
        const menuButton = !settingsMenu.hidden ? settingsButton : !profileMenu.hidden ? profileButton : null;
        if (menuButton) {
            closeMenus();
            menuButton.focus();
            return;
        }
        const label = $('.sidecar :hover > .sidebar-label') ?? $('.sidecar :focus-visible > .sidebar-label');
        if (!narrowLayout.matches && label && getComputedStyle(label).pointerEvents === 'auto') {
            label.parentElement.dataset.labelDismissed = '';
            return;
        }
        if (state.view !== 'workspace' || !state.activeFile) return;
        const treeItem = $(`.workspace-tree-item[data-path="${CSS.escape(state.activeFile)}"]`);
        if (treeItem) treeItem.focus();
    });
    newChatButton.addEventListener('click', async () => {
        if (!workspaceReady || workInProgress) return;
        workInProgress = true;
        try {
            await api('POST', '/api/sessions/new');
            switchView('home');
            resetStage();
            launchHeadlinePending = false;
            advanceHomeHeadline();
            promptInput.value = '';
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
    promptForm.addEventListener('submit', event => {
        event.preventDefault();
        if (!workspaceReady || workInProgress || !promptInput.value.trim()) return;
        const question = promptInput.value;
        promptInput.value = '';
        promptInput.focus({ preventScroll: true });
        submitQuestion(question);
    });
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
            label.textContent = fmt(report.bytes) + ' bytes in workspace storage';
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
                        const prefix = {documents: 'documents/', uploads: 'data/raw/'}[item.group];
                        if (prefix) closeWorkspaceFile(prefix + item.name);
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
    document.addEventListener('click', event => {
        for (const menu of $$('.view-tools[open]')) {
            if (!menu.contains(event.target) || event.target.closest('.tool-popover :is(button,a)')) menu.open = false;
        }
    });
    const workspaceDocumentInput = $('#workspace-document-input');
    $('#add-workspace-document').addEventListener('click', () => workspaceDocumentInput.click());
    workspaceDocumentInput.addEventListener('change', async () => {
        if (!workspaceDocumentInput.files.length) return;
        const body = new FormData();
        for (const file of workspaceDocumentInput.files) body.append('files', file);
        workspaceDocumentInput.value = '';
        try {
            const {paths} = await api('POST', '/api/workspace/documents', body);
            state.openFolders.add('documents');
            await loadWorkspace();
            for (const path of paths) await openWorkspaceFile(path);
        } catch (error) { showNotice(error.message); }
    });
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
        initGlassRefraction();
        observeChartSize();
        const legacyChats = localStorage.getItem('cipher-sidebar-minimized');
        if (legacyChats !== null) contextPanels.home.collapsed = legacyChats === 'true';
        for (const context of Object.values(contextPanels)) {
            const stored = localStorage.getItem(context.key);
            if (stored !== null) context.collapsed = stored === 'true';
        }
        updateContextSidebar();
        positionSidebarHighlight();
        const highlightObserver = new ResizeObserver(() => positionSidebarHighlight());
        highlightObserver.observe(viewTabs);
        sidebarTabButtons.forEach(tab => highlightObserver.observe(tab));
        requestAnimationFrame(() => appShell.classList.add('motion-ready'));
        try {
            await refreshStatus();
            workspaceReady = true;
            if (state.view === 'datasets') openData();
            if (state.view === 'pipelines') loadPipeline();
            if (state.view === 'studio') loadStudio();
            const [preferences] = await Promise.all([api('GET', '/api/preferences'), loadSessions(), loadWorkspace()]);
            if (preferences.theme) saveTheme(preferences.theme);
            const requestedChat = new URLSearchParams(window.location.search).get('chat');
            const activeChat = requestedChat || state.status.conversation_id;
            const latest = [...state.sessions].reverse().find(turn => chatId(turn) === activeChat);
            if (latest && (requestedChat || !state.chats[activeChat]?.archived)) {
                selectSession(latest.id, false);
                if (requestedChat && state.chats[requestedChat]?.unread) {
                    saveChat(requestedChat, {unread: false}).catch(error => showNotice(error.message));
                }
            } else if (requestedChat) showNotice('This chat is no longer available.');
        }
        catch (error) {
            setStatus('Offline');
            $('#home-context').textContent = 'Workspace offline';
            showNotice(`Cipher could not reach the local API: ${error.message}`);
        }
        finally {
            hideLoading();
            setLaunchHeadline();
        }
    }());
});

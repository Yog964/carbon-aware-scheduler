// Guided 3-Step Auto-DAA Simulation & Work Sight Controller

const CUSTOM_REGION_TEMPLATES = [
    { region_id: 'region_us_west', label: 'US-West', short: 'us_west', pue: 1.10 },
    { region_id: 'region_eu_west', label: 'EU-West', short: 'eu_west', pue: 1.15 },
    { region_id: 'region_us_east', label: 'US-East', short: 'us_east', pue: 1.25 },
    { region_id: 'region_asia_pac', label: 'Asia-Pac', short: 'asia_pac', pue: 1.40 }
];

const CUSTOM_CPU_CHOICES = [32, 64, 48, 64];

let customNodes = [];
let customCurrentStep = 1;
let customViewMode = 'dashboard';
let customPollTimer = null;
let customEmissionsChart = null;
let customSplitChart = null;
let cleanEmissionsChart = null;
let cleanRegionPieChart = null;
let cleanTrendHistory = [];
let lastTimestampPlotted = -1;
let lastDecisionSeenId = '';
let lastCustomData = null;

function buildDefaultNodes(count) {
    const list = [];
    const regionCounters = {};
    for (let i = 0; i < count; i++) {
        const tmpl = CUSTOM_REGION_TEMPLATES[i % CUSTOM_REGION_TEMPLATES.length];
        regionCounters[tmpl.short] = (regionCounters[tmpl.short] || 0) + 1;
        const tier = Math.floor(i / CUSTOM_REGION_TEMPLATES.length);
        const cpu = CUSTOM_CPU_CHOICES[tier % CUSTOM_CPU_CHOICES.length];
        const ram = cpu * 2;
        list.push({
            node_id: `node_${tmpl.short}_${regionCounters[tmpl.short]}`,
            region_id: tmpl.region_id,
            cpu_capacity: cpu,
            ram_capacity: ram,
            pue: tmpl.pue,
            is_available: true
        });
    }
    return list;
}

function renderCustomNodesTable() {
    const tbody = document.getElementById('custom-nodes-tbody');
    if (!tbody) return;
    tbody.innerHTML = '';

    customNodes.forEach((node, idx) => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td style="color:#6b7280; font-weight:600;">${idx + 1}</td>
            <td><input type="text" value="${escapeHtml(node.node_id)}" onchange="updateCustomNode(${idx}, 'node_id', this.value)"></td>
            <td>
                <select onchange="updateCustomNode(${idx}, 'region_id', this.value)">
                    ${CUSTOM_REGION_TEMPLATES.map(r => `<option value="${r.region_id}" ${node.region_id === r.region_id ? 'selected' : ''}>${r.label} (${r.region_id})</option>`).join('')}
                </select>
            </td>
            <td><input type="number" min="1" max="512" step="1" value="${node.cpu_capacity}" onchange="updateCustomNode(${idx}, 'cpu_capacity', parseFloat(this.value) || 16)"></td>
            <td><input type="number" min="1" max="2048" step="1" value="${node.ram_capacity}" onchange="updateCustomNode(${idx}, 'ram_capacity', parseFloat(this.value) || 32)"></td>
            <td><input type="number" min="1.0" max="2.5" step="0.05" value="${node.pue}" onchange="updateCustomNode(${idx}, 'pue', parseFloat(this.value) || 1.2)"></td>
            <td style="text-align:center;">
                <input type="checkbox" ${node.is_available ? 'checked' : ''} onchange="updateCustomNode(${idx}, 'is_available', this.checked)">
            </td>
            <td>
                <button class="btn-sm btn-secondary" onclick="removeCustomNode(${idx})" title="Remove node">✕</button>
            </td>
        `;
        tbody.appendChild(tr);
    });

    updateClusterSummary();
}

function updateCustomNode(idx, field, value) {
    if (!customNodes[idx]) return;
    customNodes[idx][field] = value;
    updateClusterSummary();
}

function removeCustomNode(idx) {
    if (customNodes.length <= 1) {
        alert('At least 1 node is required.');
        return;
    }
    customNodes.splice(idx, 1);
    const countInput = document.getElementById('custom-node-count');
    if (countInput) countInput.value = customNodes.length;
    renderCustomNodesTable();
}

function addSingleCustomNode() {
    if (customNodes.length >= 24) {
        alert('Maximum 24 custom nodes supported in this wizard.');
        return;
    }
    const idx = customNodes.length;
    const tmpl = CUSTOM_REGION_TEMPLATES[idx % CUSTOM_REGION_TEMPLATES.length];
    customNodes.push({
        node_id: `node_${tmpl.short}_custom_${idx + 1}`,
        region_id: tmpl.region_id,
        cpu_capacity: 32,
        ram_capacity: 64,
        pue: tmpl.pue,
        is_available: true
    });
    const countInput = document.getElementById('custom-node-count');
    if (countInput) countInput.value = customNodes.length;
    renderCustomNodesTable();
}

function generateCustomNodes() {
    const countInput = document.getElementById('custom-node-count');
    let count = parseInt(countInput?.value, 10) || 8;
    count = Math.max(1, Math.min(24, count));
    if (countInput) countInput.value = count;
    customNodes = buildDefaultNodes(count);
    renderCustomNodesTable();
}

function applyNodePreset(count) {
    const countInput = document.getElementById('custom-node-count');
    if (countInput) countInput.value = count;
    customNodes = buildDefaultNodes(count);
    renderCustomNodesTable();
}

function updateClusterSummary() {
    const onlineNodes = customNodes.filter(n => n.is_available);
    const totalCpu = onlineNodes.reduce((s, n) => s + (Number(n.cpu_capacity) || 0), 0);
    const totalRam = onlineNodes.reduce((s, n) => s + (Number(n.ram_capacity) || 0), 0);
    const regions = new Set(onlineNodes.map(n => n.region_id));
    const text = `${onlineNodes.length} Online Nodes (${customNodes.length} total) · ${totalCpu} CPU Cores · ${totalRam} GB RAM · ${regions.size} Region(s)`;
    const s1 = document.getElementById('cluster-capacity-summary');
    const s2 = document.getElementById('step2-cluster-summary');
    if (s1) s1.textContent = text;
    if (s2) s2.textContent = text;
}

function goToCustomStep(step) {
    if (step >= 2) {
        const online = customNodes.filter(n => n.is_available);
        if (online.length === 0) {
            alert('Please enable at least one available node before continuing.');
            return;
        }
    }
    customCurrentStep = step;

    for (let i = 1; i <= 3; i++) {
        const panel = document.getElementById(`custom-step-${i}`);
        const pill = document.getElementById(`stepper-${i}`);
        if (panel) panel.style.display = (i === step) ? 'block' : 'none';
        if (pill) {
            pill.classList.remove('active', 'done');
            if (i === step) pill.classList.add('active');
            else if (i < step) pill.classList.add('done');
        }
    }
    updateClusterSummary();

    // Auto-collapse heavy demo preset cards on Step 3 so running view stays clean
    const demoSec = document.getElementById('demo-cases-section');
    const toggleBtn = document.getElementById('cw-btn-toggle-presets');
    if (demoSec) {
        demoSec.style.display = (step === 3) ? 'none' : 'block';
    }
    if (toggleBtn) {
        toggleBtn.textContent = '🎯 Demo Presets ▾';
    }

    if (step === 3) {
        setCustomViewMode(customViewMode);
    }
}

function toggleDemoPresetsInStep3() {
    const demoSec = document.getElementById('demo-cases-section');
    const toggleBtn = document.getElementById('cw-btn-toggle-presets');
    if (!demoSec) return;
    const isHidden = demoSec.style.display === 'none';
    demoSec.style.display = isHidden ? 'block' : 'none';
    if (toggleBtn) {
        toggleBtn.textContent = isHidden ? '🎯 Hide Presets ▴' : '🎯 Demo Presets ▾';
    }
}

function setCustomViewMode(mode) {
    customViewMode = (mode === 'worksight') ? 'worksight' : 'dashboard';
    const dashView = document.getElementById('cw-clean-dashboard-view');
    const wsView = document.getElementById('cw-worksight-view');
    const btnDash = document.getElementById('cw-btn-mode-dashboard');
    const btnWs = document.getElementById('cw-btn-mode-worksight');

    if (dashView) dashView.style.display = (customViewMode === 'dashboard') ? 'block' : 'none';
    if (wsView) wsView.style.display = (customViewMode === 'worksight') ? 'block' : 'none';
    if (btnDash) btnDash.classList.toggle('active', customViewMode === 'dashboard');
    if (btnWs) btnWs.classList.toggle('active', customViewMode === 'worksight');

    initCustomCharts();
    if (customViewMode === 'dashboard') {
        if (cleanEmissionsChart) cleanEmissionsChart.resize();
        if (cleanRegionPieChart) cleanRegionPieChart.resize();
    } else {
        if (customEmissionsChart) customEmissionsChart.resize();
        if (customSplitChart) customSplitChart.resize();
    }
    if (lastCustomData) {
        renderCustomMetrics(lastCustomData);
    }
}

function setWorkloadPreset(preset) {
    const rateEl = document.getElementById('cw-arrival-rate');
    const tasksEl = document.getElementById('cw-total-tasks');
    const urgentEl = document.getElementById('cw-urgent-ratio');
    if (preset === 'light') {
        rateEl.value = 10; tasksEl.value = 100; urgentEl.value = 30;
    } else if (preset === 'moderate') {
        rateEl.value = 40; tasksEl.value = 180; urgentEl.value = 40;
    } else if (preset === 'heavy') {
        rateEl.value = 150; tasksEl.value = 300; urgentEl.value = 50;
    } else if (preset === 'stress') {
        rateEl.value = 350; tasksEl.value = 500; urgentEl.value = 60;
    }
    updateUrgentMixLabel();
}

function updateUrgentMixLabel() {
    const val = parseInt(document.getElementById('cw-urgent-ratio')?.value ?? '40', 10);
    const label = document.getElementById('cw-urgent-label');
    if (label) {
        label.textContent = `${val}% Urgent (Greedy+Heap) / ${100 - val}% Flexible (MCMF+Dijkstra)`;
    }
}

function createEmissionsLineChart(ctx, daaLabel) {
    return new Chart(ctx, {
        type: 'line',
        data: {
            labels: [],
            datasets: [
                {
                    label: 'Baseline (gCO₂)',
                    data: [],
                    borderColor: '#3b82f6',
                    backgroundColor: 'rgba(59, 130, 246, 0.10)',
                    borderWidth: 2,
                    tension: 0.35,
                    fill: true,
                    pointRadius: 0
                },
                {
                    label: daaLabel,
                    data: [],
                    borderColor: '#10b981',
                    backgroundColor: 'rgba(16, 185, 129, 0.12)',
                    borderWidth: 2,
                    tension: 0.35,
                    fill: true,
                    pointRadius: 0
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { position: 'top', align: 'end', labels: { boxWidth: 12, usePointStyle: true } } },
            scales: { y: { beginAtZero: true }, x: { grid: { display: false } } }
        }
    });
}

function initCustomCharts() {
    if (customViewMode === 'dashboard') {
        const ctxCE = document.getElementById('cleanEmissionsChart')?.getContext('2d');
        if (ctxCE && !cleanEmissionsChart) {
            cleanEmissionsChart = createEmissionsLineChart(ctxCE, 'CarbonGrid Auto-DAA (gCO₂)');
        }
        const ctxCP = document.getElementById('cleanRegionPieChart')?.getContext('2d');
        if (ctxCP && !cleanRegionPieChart) {
            cleanRegionPieChart = new Chart(ctxCP, {
                type: 'doughnut',
                data: {
                    labels: ['US-West', 'EU-West', 'US-East', 'Asia-Pac'],
                    datasets: [{
                        data: [0, 0, 0, 0],
                        backgroundColor: ['#10b981', '#3b82f6', '#f59e0b', '#ef4444'],
                        borderWidth: 0,
                        cutout: '70%'
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: { legend: { position: 'right', labels: { boxWidth: 12, usePointStyle: true } } }
                }
            });
        }
    }

    if (customViewMode === 'worksight') {
        const ctxE = document.getElementById('customEmissionsChart')?.getContext('2d');
        if (ctxE && !customEmissionsChart) {
            customEmissionsChart = createEmissionsLineChart(ctxE, 'Auto-DAA (gCO₂)');
        }
        const ctxS = document.getElementById('customSplitChart')?.getContext('2d');
        if (ctxS && !customSplitChart) {
            customSplitChart = new Chart(ctxS, {
                type: 'doughnut',
                data: {
                    labels: ['Greedy+Heap (Fast Urgent)', 'MCMF+Dijkstra (Carbon Batch)'],
                    datasets: [{
                        data: [0, 0],
                        backgroundColor: ['#f59e0b', '#10b981'],
                        borderWidth: 0,
                        cutout: '70%'
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: { legend: { position: 'right', labels: { boxWidth: 12 } } }
                }
            });
        }
    }
}

function resetCustomVisuals() {
    lastTimestampPlotted = -1;
    lastDecisionSeenId = '';
    lastCustomData = null;
    cleanTrendHistory = [];
    [customEmissionsChart, cleanEmissionsChart].forEach(ch => {
        if (!ch) return;
        ch.data.labels = [];
        ch.data.datasets[0].data = [];
        ch.data.datasets[1].data = [];
        ch.update('none');
    });
    if (customSplitChart) {
        customSplitChart.data.datasets[0].data = [0, 0];
        customSplitChart.update('none');
    }
    if (cleanRegionPieChart) {
        cleanRegionPieChart.data.datasets[0].data = [0, 0, 0, 0];
        cleanRegionPieChart.update('none');
    }
    const decBody = document.getElementById('cw-decisions-tbody');
    if (decBody) decBody.innerHTML = '';
    const candBody = document.getElementById('cw-candidates-tbody');
    if (candBody) candBody.innerHTML = '';
    const latestBox = document.getElementById('cw-latest-decision-box');
    if (latestBox) latestBox.textContent = 'Starting C++ Auto-DAA engine with your nodes and workload...';
    const finalBanner = document.getElementById('cw-final-summary');
    if (finalBanner) finalBanner.style.display = 'none';
}

function launchCustomSimulation() {
    if (window.location.protocol === 'file:') {
        alert("Please run 'python dashboard/server.py' and open http://localhost:8080 to run the C++ engine.");
        return;
    }

    const online = customNodes.filter(n => n.is_available);
    if (online.length === 0) {
        alert('At least one node must be marked available.');
        goToCustomStep(1);
        return;
    }

    const cpuMin = parseFloat(document.getElementById('cw-cpu-min')?.value) || 2;
    const cpuMax = Math.max(cpuMin, parseFloat(document.getElementById('cw-cpu-max')?.value) || 8);
    const ramMin = parseFloat(document.getElementById('cw-ram-min')?.value) || 4;
    const ramMax = Math.max(ramMin, parseFloat(document.getElementById('cw-ram-max')?.value) || 16);
    const durMin = parseFloat(document.getElementById('cw-dur-min')?.value) || 8;
    const durMax = Math.max(durMin, parseFloat(document.getElementById('cw-dur-max')?.value) || 30);

    const payload = {
        nodes: customNodes,
        workload: {
            total_tasks: parseInt(document.getElementById('cw-total-tasks')?.value, 10) || 180,
            arrival_rate: parseFloat(document.getElementById('cw-arrival-rate')?.value) || 35,
            delay_ms: parseInt(document.getElementById('cw-delay')?.value, 10) || 20,
            batch_window: parseInt(document.getElementById('cw-batch-window')?.value, 10) || 8,
            urgency_threshold: parseFloat(document.getElementById('cw-urgency-threshold')?.value) || 30,
            urgent_ratio: (parseFloat(document.getElementById('cw-urgent-ratio')?.value) || 40) / 100.0,
            cpu_min: cpuMin,
            cpu_max: cpuMax,
            ram_min: ramMin,
            ram_max: ramMax,
            duration_min: durMin,
            duration_max: durMax,
            w_carbon: parseFloat(document.getElementById('cw-w-carbon')?.value) || 0.40,
            w_cost: parseFloat(document.getElementById('cw-w-cost')?.value) || 0.20,
            w_load: parseFloat(document.getElementById('cw-w-load')?.value) || 0.25,
            w_deadline: parseFloat(document.getElementById('cw-w-deadline')?.value) || 0.15
        }
    };

    goToCustomStep(3);
    setCustomViewMode('dashboard');
    resetCustomVisuals();

    fetch('/api/custom/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    })
    .then(r => r.json())
    .then(res => {
        if (res.error) {
            alert(res.error);
            return;
        }
        setCustomRunningUI(true);
        startCustomPolling();
    })
    .catch(() => alert('Failed to start custom simulation. Ensure dashboard/server.py is running.'));
}

function stopCustomSimulation() {
    fetch('/api/custom/stop', { method: 'POST' })
        .then(() => {
            setCustomRunningUI(false);
            pollCustomData();
        })
        .catch(() => {});
}

function setCustomRunningUI(isRunning) {
    const badge = document.getElementById('custom-status-badge');
    const btnStop = document.getElementById('cw-btn-stop');
    const btnRerun = document.getElementById('cw-btn-rerun');
    if (badge) {
        badge.textContent = isRunning ? 'Running Auto-DAA' : 'Completed / Idle';
        badge.className = isRunning ? 'status-badge running' : 'status-badge';
    }
    if (btnStop) btnStop.disabled = !isRunning;
    if (btnRerun) btnRerun.disabled = isRunning;
}

function startCustomPolling() {
    if (customPollTimer) clearInterval(customPollTimer);
    customPollTimer = setInterval(pollCustomData, 400);
    pollCustomData();
}

function pollCustomData() {
    fetch('/api/custom/data')
        .then(r => r.json())
        .then(data => {
            if (!data || !data.type) return;
            renderCustomMetrics(data);
            const stillRunning = Boolean(data.running) && Boolean(data.process_running);
            setCustomRunningUI(stillRunning);
            if (!stillRunning && customPollTimer) {
                clearInterval(customPollTimer);
                customPollTimer = null;
            }
        })
        .catch(() => {});
}

function renderCustomMetrics(data) {
    lastCustomData = data;
    const gen = data.generated_count || 0;
    const total = data.total_target || 0;
    const progEl = document.getElementById('cw-run-progress');
    if (progEl) {
        progEl.textContent = `Tasks Generated: ${gen.toLocaleString()} / ${total.toLocaleString()} · Sim Time: ${(data.timestamp || 0).toFixed(1)}s`;
    }

    const batchEl = document.getElementById('cw-batch-buffer');
    if (batchEl) {
        batchEl.textContent = `MCMF Batch Buffer: ${data.batch_buffer_count || 0} / ${data.batch_window_size || 8}`;
    }

    const gCount = data.greedy_count || 0;
    const mCount = data.mcmf_count || 0;
    document.getElementById('cw-total-routed').textContent = `${gCount + mCount} Tasks Routed`;
    document.getElementById('cw-classifier-sub').textContent =
        `Slack ≤ ${(data.urgency_threshold || 30).toFixed(0)}s → Greedy+Heap | > ${(data.urgency_threshold || 30).toFixed(0)}s → MCMF+Dijkstra`;

    document.getElementById('cw-greedy-count').textContent = `${gCount} Tasks`;
    document.getElementById('cw-greedy-sub').textContent = `${(data.greedy_carbon || 0).toFixed(2)} gCO₂ via Fast Path`;
    document.getElementById('cw-mcmf-count').textContent = `${mCount} Tasks`;
    document.getElementById('cw-mcmf-sub').textContent = `${(data.mcmf_carbon || 0).toFixed(2)} gCO₂ via Carbon Flow`;

    // Highlight active algorithm card when latest decision changes
    const decisions = data.recent_decisions || [];
    const latest = decisions[0];
    const cardG = document.getElementById('cw-card-greedy');
    const cardM = document.getElementById('cw-card-mcmf');
    if (cardG && cardM && latest && latest.task_id !== lastDecisionSeenId) {
        lastDecisionSeenId = latest.task_id;
        cardG.classList.toggle('active-greedy', latest.algorithm === 'Greedy+Heap');
        cardM.classList.toggle('active-mcmf', latest.algorithm === 'MCMF+Dijkstra');
    }

    // KPI Cards & Clean Dashboard Values
    const processActive = ('process_running' in data) ? Boolean(data.process_running) : true;
    const isRunningNow = Boolean(data.running) && processActive;
    const isFinished = !isRunningNow && ((data.completed_count || 0) > 0 || (data.scheduled_count || 0) > 0);
    const baseC = data.baseline_carbon || 0;
    const cgC = data.carbongrid_carbon || 0;
    const savedG = Math.max(0, baseC - cgC);

    document.getElementById('cw-carbon-pct').textContent = `${(data.carbon_reduction || 0).toFixed(1)}%`;
    document.getElementById('cw-carbon-abs').textContent =
        `${cgC.toFixed(2)} vs ${baseC.toFixed(2)} gCO₂ baseline (${savedG.toFixed(2)}g saved)`;

    const completed = data.completed_count || 0;
    const failed = data.failed_count || 0;
    const missed = data.deadline_violations || 0;
    const target = Math.max(1, data.total_target || 1);
    const completionPct = (completed / target) * 100.0;
    document.getElementById('cw-sla-pct').textContent = `${completionPct.toFixed(1)}%`;
    document.getElementById('cw-sla-sub').textContent = `${completed} done · ${missed} missed · ${failed} failed`;

    const loadTitle = document.getElementById('cw-load-title');
    if (isFinished) {
        if (loadTitle) loadTitle.textContent = 'Peak Cluster Load';
        document.getElementById('cw-avg-cpu').textContent = `${(data.peak_avg_cpu || 0).toFixed(1)}%`;
        document.getElementById('cw-exec-counts').textContent =
            `Active avg ${(data.active_avg_cpu || 0).toFixed(1)}% · Peak ${data.peak_running_count || 0} pods`;
    } else {
        if (loadTitle) loadTitle.textContent = 'Cluster Load';
        document.getElementById('cw-avg-cpu').textContent = `${(data.avg_cpu || 0).toFixed(1)}%`;
        document.getElementById('cw-exec-counts').textContent =
            `${data.running_count || 0} running · ${data.pending_count || 0} queued · ${completed} done`;
    }

    document.getElementById('cw-sched-ms').textContent = `${(data.avg_scheduling_time || 0).toFixed(2)}ms`;
    document.getElementById('cw-perf-sub').textContent =
        `${(data.throughput || 0).toFixed(2)} tasks/s · ${missed} missed · ${failed} failed`;

    // Update Clean Dashboard KPIs & Regional Contribution
    const cdCarbPct = document.getElementById('cd-carbon-pct');
    if (cdCarbPct) {
        cdCarbPct.textContent = `${(data.carbon_reduction || 0).toFixed(1)}%`;
        document.getElementById('cd-carbon-abs').textContent =
            `${savedG.toFixed(2)} gCO₂ saved (${cgC.toFixed(1)} vs ${baseC.toFixed(1)}g)`;
        document.getElementById('cd-workloads-total').textContent = (data.scheduled_count || 0).toLocaleString();
        document.getElementById('cd-workloads-sub').textContent =
            `${completed.toLocaleString()} done · ${data.running_count || 0} running · ${data.pending_count || 0} queued`;
        const cdLoadTitle = document.getElementById('cd-load-title');
        if (isFinished) {
            if (cdLoadTitle) cdLoadTitle.textContent = 'Peak Load';
            document.getElementById('cd-load-pct').textContent = `${(data.peak_avg_cpu || 0).toFixed(1)}%`;
            document.getElementById('cd-load-sub').textContent =
                `Active avg ${(data.active_avg_cpu || 0).toFixed(1)}% · Peak ${data.peak_running_count || 0} pods`;
        } else {
            if (cdLoadTitle) cdLoadTitle.textContent = 'Current Load';
            document.getElementById('cd-load-pct').textContent = `${(data.avg_cpu || 0).toFixed(1)}%`;
            document.getElementById('cd-load-sub').textContent =
                `${data.running_count || 0} active pods · Peak ${(data.peak_avg_cpu || 0).toFixed(1)}%`;
        }
        document.getElementById('cd-algo-split').textContent = `${gCount} Greedy / ${mCount} MCMF`;
        document.getElementById('cd-algo-sub').textContent =
            `${(data.avg_scheduling_time || 0).toFixed(2)}ms avg · ${missed} missed`;
    }
    renderCleanRegionCards(data.regions || [], isFinished);

    // Final Overall Result Banner (locked on completion)
    const finalBanner = document.getElementById('cw-final-summary');
    if (finalBanner) {
        if (isFinished) {
            finalBanner.style.display = 'block';
            document.getElementById('cw-final-duration').textContent =
                `Finished ${completed}/${data.total_target || completed} tasks in ${(data.timestamp || 0).toFixed(1)}s sim time`;
            document.getElementById('cw-final-carbon').textContent =
                `${(data.carbon_reduction || 0).toFixed(1)}% Saved (${savedG.toFixed(2)} gCO₂)`;
            document.getElementById('cw-final-carbon-sub').textContent =
                `Auto-DAA: ${cgC.toFixed(2)} gCO₂ vs Baseline: ${baseC.toFixed(2)} gCO₂`;
            document.getElementById('cw-final-split').textContent =
                `${gCount} Greedy · ${mCount} MCMF`;
            document.getElementById('cw-final-split-sub').textContent =
                `Fast Path: ${(data.greedy_carbon || 0).toFixed(2)}g | Carbon Flow: ${(data.mcmf_carbon || 0).toFixed(2)}g`;
            document.getElementById('cw-final-sla').textContent =
                `${completed} / ${data.total_target || completed} Completed`;
            document.getElementById('cw-final-sla-sub').textContent =
                `Peak CPU ${(data.peak_avg_cpu || 0).toFixed(1)}% · ${missed} Missed · Avg ${((data.avg_scheduling_time) || 0).toFixed(2)}ms`;
        } else {
            finalBanner.style.display = 'none';
        }
    }

    // Topology title reflects Live vs Final Peak
    const topoTitle = document.getElementById('cw-topology-title');
    const topoSub = document.getElementById('cw-topology-subtitle');
    if (topoTitle && topoSub) {
        if (isFinished) {
            topoTitle.textContent = 'FINAL CLUSTER WORK SIGHT — PEAK LOAD & TASKS PER NODE';
            topoSub.textContent = 'Locked peak CPU/RAM utilization, total tasks handled & CO₂ per node';
        } else {
            topoTitle.textContent = 'LIVE CLUSTER WORK SIGHT — YOUR SELECTED NODES';
            topoSub.textContent = 'Real-time CPU/RAM utilization & carbon intensity per region';
        }
    }

    // Live / Final Topology Grid for user's nodes
    renderCustomTopology(data.nodes || [], data.regions || [], latest ? latest.node_id : '', isFinished);

    // Work Sight: Latest Decision & Candidate Scoring
    renderWorkSightInspector(latest, data.last_candidates || []);

    // Decisions table
    renderWorkSightTable(decisions);

    // Charts (sync buffered history so switching between Dashboard & Work Sight shows full trend)
    if ((data.timestamp || 0) > lastTimestampPlotted) {
        lastTimestampPlotted = data.timestamp || 0;
        cleanTrendHistory.push({
            label: `${lastTimestampPlotted.toFixed(1)}s`,
            baseline: data.baseline_carbon || 0,
            daa: data.carbongrid_carbon || 0
        });
        if (cleanTrendHistory.length > 25) cleanTrendHistory.shift();
    }

    const syncLineChart = (ch) => {
        if (!ch) return;
        ch.data.labels = cleanTrendHistory.map(p => p.label);
        ch.data.datasets[0].data = cleanTrendHistory.map(p => p.baseline);
        ch.data.datasets[1].data = cleanTrendHistory.map(p => p.daa);
        ch.update('none');
    };
    syncLineChart(cleanEmissionsChart);
    syncLineChart(customEmissionsChart);

    if (cleanRegionPieChart) {
        const regCounts = { region_us_west: 0, region_eu_west: 0, region_us_east: 0, region_asia_pac: 0 };
        (data.regions || []).forEach(r => {
            if (r.region_id in regCounts) regCounts[r.region_id] = r.task_count || 0;
        });
        cleanRegionPieChart.data.datasets[0].data = [
            regCounts.region_us_west,
            regCounts.region_eu_west,
            regCounts.region_us_east,
            regCounts.region_asia_pac
        ];
        cleanRegionPieChart.update('none');
    }

    if (customSplitChart) {
        customSplitChart.data.datasets[0].data = [gCount, mCount];
        customSplitChart.update('none');
    }
}

function renderCleanRegionCards(regions, isFinished) {
    const grid = document.getElementById('cd-region-contrib-grid');
    if (!grid) return;

    const totalTasks = regions.reduce((s, r) => s + (r.task_count || 0), 0);
    const byId = {};
    regions.forEach(r => { byId[r.region_id] = r; });

    grid.innerHTML = '';
    CUSTOM_REGION_TEMPLATES.forEach(tmpl => {
        const r = byId[tmpl.region_id];
        if (!r) return;
        const tCount = r.task_count || 0;
        const sharePct = totalTasks > 0 ? (tCount / totalTasks) * 100.0 : 0.0;
        const loadPct = Math.min(100, (isFinished ? (r.peak_cpu_pct || 0) : (r.avg_cpu_pct || 0)));
        const ci = Math.round(r.carbon_intensity || 0);
        const badgeClass = ci <= 250 ? 'green' : (ci <= 400 ? 'yellow' : 'red');
        const dot = ci <= 250 ? '🟢' : (ci <= 400 ? '🟡' : '🔴');
        const loadLabel = isFinished ? 'Peak Load' : 'Current Load';

        const card = document.createElement('div');
        card.className = 'region-contrib-card';
        card.innerHTML = `
            <div class="region-contrib-top">
                <span>📍 ${escapeHtml(tmpl.label)}</span>
                <span class="carbon-indicator ${badgeClass}">${dot} ${ci} gCO₂</span>
            </div>
            <div class="region-contrib-row">
                <span>Contribution</span>
                <strong>${sharePct.toFixed(1)}% (${tCount.toLocaleString()} tasks)</strong>
            </div>
            <div class="region-contrib-row">
                <span>${loadLabel} (${r.node_count} nodes)</span>
                <strong>${loadPct.toFixed(1)}%</strong>
            </div>
            <div class="progress-bar" style="margin-top:6px;">
                <div class="progress-fill ${sharePct > 0 ? 'green' : 'blue'}" style="width:${Math.round(loadPct)}%"></div>
            </div>
        `;
        grid.appendChild(card);
    });
}

function renderCustomTopology(nodes, regions, highlightedNodeId, isFinished) {
    const container = document.getElementById('custom-topology-grid');
    if (!container) return;

    const regionInfo = {};
    regions.forEach(r => { regionInfo[r.region_id] = r; });

    const grouped = {};
    nodes.forEach(n => {
        if (!grouped[n.region_id]) grouped[n.region_id] = [];
        grouped[n.region_id].push(n);
    });

    container.innerHTML = '';
    Object.keys(grouped).sort().forEach(regId => {
        const regNodes = grouped[regId];
        const rMeta = regionInfo[regId] || { carbon_intensity: regNodes[0].carbon_intensity, renewable_pct: regNodes[0].renewable_pct, task_count: 0 };
        const ci = Math.round(rMeta.carbon_intensity || 0);
        const badgeClass = ci <= 250 ? 'green' : (ci <= 400 ? 'yellow' : 'red');
        const dot = ci <= 250 ? '🟢' : (ci <= 400 ? '🟡' : '🔴');
        const label = CUSTOM_REGION_TEMPLATES.find(t => t.region_id === regId)?.label || regId;

        const box = document.createElement('div');
        box.className = 'region-box';
        box.innerHTML = `
            <div class="reg-header" style="margin-bottom:8px;">
                <span>📍 ${escapeHtml(label)}</span>
                <span class="carbon-indicator ${badgeClass}">${dot} ${ci} gCO₂</span>
            </div>
            <div style="font-size:10px; color:#94a3b8; margin-bottom:10px; display:flex; justify-content:space-between;">
                <span>🌿 ${Math.round(rMeta.renewable_pct || 0)}% Renewables</span>
                <span>📦 ${rMeta.task_count || 0} Routed</span>
            </div>
            <div class="custom-nodes-list">
                ${regNodes.map(n => {
                    const cpuPct = Math.min(100, Math.round((isFinished ? n.peak_cpu_pct : n.cpu_pct) || 0));
                    const ramPct = Math.min(100, Math.round((isFinished ? n.peak_ram_pct : n.ram_pct) || 0));
                    const isHit = n.node_id === highlightedNodeId;
                    let cls = 'cloud-node ';
                    if (!n.is_available) cls += 'node-offline';
                    else if (cpuPct > 85 || ramPct > 85) cls += 'status-overload';
                    else if (cpuPct > 50 || ramPct > 50) cls += 'status-busy';
                    else cls += 'status-ready';
                    if (isHit) cls += ' node-hit';
                    const footerLeft = isFinished
                        ? `Peak ${cpuPct}%c · ${n.tasks_handled || 0} tasks`
                        : `${Number(n.cpu_used).toFixed(1)}/${n.cpu_capacity}c · ${Number(n.ram_used).toFixed(0)}/${n.ram_capacity}G`;
                    const footerRight = isFinished
                        ? `${Number(n.carbon_emitted || 0).toFixed(1)}g CO₂`
                        : `${n.running_tasks || 0} pods`;
                    return `
                        <div class="${cls}">
                            <div class="cnode-title" style="display:flex; justify-content:space-between; gap:6px; align-items:center;">
                                <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">🖥️ ${escapeHtml(n.node_id)}</span>
                                <span style="color:#94a3b8; font-weight:400; flex-shrink:0;">PUE ${Number(n.pue).toFixed(2)}</span>
                            </div>
                            <div class="cnode-metric">
                                <span>CPU</span>
                                <div class="cnode-bar"><div class="cnode-fill cpu-fill" style="width:${cpuPct}%"></div></div>
                                <span class="cnode-pct">${cpuPct}%</span>
                            </div>
                            <div class="cnode-metric">
                                <span>RAM</span>
                                <div class="cnode-bar"><div class="cnode-fill ram-fill" style="width:${ramPct}%"></div></div>
                                <span class="cnode-pct">${ramPct}%</span>
                            </div>
                            <div style="font-size:9px; color:#94a3b8; display:flex; justify-content:space-between; margin-top:2px;">
                                <span>${footerLeft}</span>
                                <span>${footerRight}</span>
                            </div>
                        </div>
                    `;
                }).join('')}
            </div>
        `;
        container.appendChild(box);
    });
}

function renderWorkSightInspector(latest, candidates) {
    const box = document.getElementById('cw-latest-decision-box');
    const candBody = document.getElementById('cw-candidates-tbody');
    if (box && latest) {
        const algoBadge = latest.algorithm === 'Greedy+Heap'
            ? '<span class="algo-pill greedy">⚡ Greedy+Heap</span>'
            : (latest.algorithm === 'MCMF+Dijkstra'
                ? '<span class="algo-pill mcmf">🌱 MCMF+Dijkstra</span>'
                : `<span class="algo-pill fail">${escapeHtml(latest.algorithm)}</span>`);
        box.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
                <strong>📦 ${escapeHtml(latest.task_id)} (${Number(latest.cpu).toFixed(1)} CPU · ${Number(latest.ram).toFixed(1)} GB · ${Number(latest.duration).toFixed(0)}s)</strong>
                ${algoBadge}
            </div>
            <div style="color:#cbd5e1;"><strong>Why Auto-Selected:</strong> ${escapeHtml(latest.reason)}</div>
            <div style="color:#94a3b8; margin-top:4px;">
                Placed on <strong style="color:#34d399;">${escapeHtml(latest.node_id || '-')}</strong> (${escapeHtml(latest.region_id || '-')})
                · Slot ${latest.time_slot >= 0 ? latest.time_slot : '-'}
                · Carbon: <strong>${Number(latest.carbon_cost || 0).toFixed(3)} gCO₂</strong> (Baseline: ${Number(latest.baseline_carbon || 0).toFixed(3)} gCO₂)
            </div>
        `;
    }

    if (candBody) {
        candBody.innerHTML = '';
        candidates.forEach(c => {
            const tr = document.createElement('tr');
            if (c.selected) tr.className = 'candidate-row-winner';
            tr.innerHTML = `
                <td style="font-family:monospace;">${escapeHtml(c.node_id)} ${c.selected ? '✅' : ''}</td>
                <td>${escapeHtml(c.region_id)}</td>
                <td>${Number(c.carbon_score).toFixed(3)}</td>
                <td>${Number(c.cost_score).toFixed(3)}</td>
                <td>${Number(c.load_score).toFixed(3)}</td>
                <td style="font-weight:700; color:${c.selected ? '#34d399' : '#cbd5e1'};">${Number(c.total_score).toFixed(3)}</td>
            `;
            candBody.appendChild(tr);
        });
    }
}

function renderWorkSightTable(decisions) {
    const tbody = document.getElementById('cw-decisions-tbody');
    if (!tbody) return;
    tbody.innerHTML = '';

    decisions.forEach(d => {
        let pillClass = 'fail';
        if (d.algorithm === 'Greedy+Heap') pillClass = 'greedy';
        else if (d.algorithm === 'MCMF+Dijkstra') pillClass = 'mcmf';

        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td style="font-family:monospace; font-weight:600;">${escapeHtml(d.task_id)}</td>
            <td>${Number(d.cpu).toFixed(1)}c / ${Number(d.ram).toFixed(1)}G</td>
            <td>${Number(d.slack).toFixed(1)}s <span style="color:#94a3b8; font-size:10px;">(${escapeHtml(d.urgency)})</span></td>
            <td><span class="algo-pill ${pillClass}">${escapeHtml(d.algorithm)}</span></td>
            <td style="font-size:11px; color:#94a3b8;">${escapeHtml(d.reason)}</td>
            <td style="font-family:monospace;">${escapeHtml(d.node_id || '-')}</td>
            <td>${d.success ? Number(d.score).toFixed(3) : '-'}</td>
            <td>${d.success ? Number(d.carbon_cost).toFixed(3) + 'g' : '-'}</td>
        `;
        tbody.appendChild(tr);
    });
}

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

const DEMO_TEST_CASES = {
    1: {
        name: 'Test Case 1: Optimal Green Cloud',
        nodes: [
            { node_id: 'node_us_west_1', region_id: 'region_us_west', cpu_capacity: 64, ram_capacity: 128, pue: 1.05, is_available: true },
            { node_id: 'node_us_west_2', region_id: 'region_us_west', cpu_capacity: 64, ram_capacity: 128, pue: 1.05, is_available: true },
            { node_id: 'node_us_west_3', region_id: 'region_us_west', cpu_capacity: 64, ram_capacity: 128, pue: 1.05, is_available: true },
            { node_id: 'node_eu_west_1', region_id: 'region_eu_west', cpu_capacity: 64, ram_capacity: 128, pue: 1.10, is_available: true },
            { node_id: 'node_eu_west_2', region_id: 'region_eu_west', cpu_capacity: 64, ram_capacity: 128, pue: 1.10, is_available: true },
            { node_id: 'node_us_east_1', region_id: 'region_us_east', cpu_capacity: 64, ram_capacity: 128, pue: 1.45, is_available: true },
            { node_id: 'node_us_east_2', region_id: 'region_us_east', cpu_capacity: 64, ram_capacity: 128, pue: 1.45, is_available: true },
            { node_id: 'node_asia_pac_1', region_id: 'region_asia_pac', cpu_capacity: 64, ram_capacity: 128, pue: 1.65, is_available: true }
        ],
        workload: {
            total_tasks: 100000, arrival_rate: 8, delay_ms: 15, batch_window: 6, urgency_threshold: 30,
            urgent_ratio: 40, cpu_min: 2, cpu_max: 5, ram_min: 4, ram_max: 10, dur_min: 5, dur_max: 11,
            w_carbon: 0.70, w_cost: 0.15, w_load: 0.05, w_deadline: 0.10
        }
    },
    2: {
        name: 'Test Case 2: Urgent Burst + Carbon',
        nodes: [
            { node_id: 'node_us_west_1', region_id: 'region_us_west', cpu_capacity: 64, ram_capacity: 128, pue: 1.10, is_available: true },
            { node_id: 'node_us_west_2', region_id: 'region_us_west', cpu_capacity: 64, ram_capacity: 128, pue: 1.10, is_available: true },
            { node_id: 'node_us_west_3', region_id: 'region_us_west', cpu_capacity: 64, ram_capacity: 128, pue: 1.10, is_available: true },
            { node_id: 'node_eu_west_1', region_id: 'region_eu_west', cpu_capacity: 64, ram_capacity: 128, pue: 1.15, is_available: true },
            { node_id: 'node_eu_west_2', region_id: 'region_eu_west', cpu_capacity: 64, ram_capacity: 128, pue: 1.15, is_available: true },
            { node_id: 'node_eu_west_3', region_id: 'region_eu_west', cpu_capacity: 64, ram_capacity: 128, pue: 1.15, is_available: true },
            { node_id: 'node_us_east_1', region_id: 'region_us_east', cpu_capacity: 64, ram_capacity: 128, pue: 1.25, is_available: true },
            { node_id: 'node_us_east_2', region_id: 'region_us_east', cpu_capacity: 64, ram_capacity: 128, pue: 1.25, is_available: true },
            { node_id: 'node_asia_pac_1', region_id: 'region_asia_pac', cpu_capacity: 64, ram_capacity: 128, pue: 1.40, is_available: true },
            { node_id: 'node_asia_pac_2', region_id: 'region_asia_pac', cpu_capacity: 64, ram_capacity: 128, pue: 1.40, is_available: true }
        ],
        workload: {
            total_tasks: 120000, arrival_rate: 14, delay_ms: 10, batch_window: 6, urgency_threshold: 30,
            urgent_ratio: 65, cpu_min: 2, cpu_max: 6, ram_min: 4, ram_max: 12, dur_min: 4, dur_max: 8,
            w_carbon: 0.70, w_cost: 0.10, w_load: 0.10, w_deadline: 0.10
        }
    },
    3: {
        name: 'Test Case 3: Carbon-First Batch ML',
        nodes: [
            { node_id: 'node_us_west_1', region_id: 'region_us_west', cpu_capacity: 96, ram_capacity: 192, pue: 1.08, is_available: true },
            { node_id: 'node_us_west_2', region_id: 'region_us_west', cpu_capacity: 96, ram_capacity: 192, pue: 1.08, is_available: true },
            { node_id: 'node_us_west_3', region_id: 'region_us_west', cpu_capacity: 96, ram_capacity: 192, pue: 1.10, is_available: true },
            { node_id: 'node_eu_west_1', region_id: 'region_eu_west', cpu_capacity: 96, ram_capacity: 192, pue: 1.12, is_available: true },
            { node_id: 'node_eu_west_2', region_id: 'region_eu_west', cpu_capacity: 96, ram_capacity: 192, pue: 1.12, is_available: true },
            { node_id: 'node_us_east_1', region_id: 'region_us_east', cpu_capacity: 64, ram_capacity: 128, pue: 1.25, is_available: true },
            { node_id: 'node_us_east_2', region_id: 'region_us_east', cpu_capacity: 64, ram_capacity: 128, pue: 1.25, is_available: true },
            { node_id: 'node_asia_pac_1', region_id: 'region_asia_pac', cpu_capacity: 32, ram_capacity: 64, pue: 1.45, is_available: true }
        ],
        workload: {
            total_tasks: 100000, arrival_rate: 10, delay_ms: 15, batch_window: 8, urgency_threshold: 30,
            urgent_ratio: 15, cpu_min: 3, cpu_max: 7, ram_min: 6, ram_max: 14, dur_min: 6, dur_max: 12,
            w_carbon: 0.80, w_cost: 0.05, w_load: 0.05, w_deadline: 0.10
        }
    }
};

function runDemoTestCase(caseId, runImmediately) {
    const tc = DEMO_TEST_CASES[caseId];
    if (!tc) return;

    customNodes = tc.nodes.map(n => ({ ...n }));
    const countInput = document.getElementById('custom-node-count');
    if (countInput) countInput.value = customNodes.length;
    renderCustomNodesTable();

    const w = tc.workload;
    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    setVal('cw-total-tasks', w.total_tasks);
    setVal('cw-arrival-rate', w.arrival_rate);
    setVal('cw-batch-window', w.batch_window);
    setVal('cw-urgency-threshold', w.urgency_threshold);
    setVal('cw-urgent-ratio', w.urgent_ratio);
    setVal('cw-cpu-min', w.cpu_min);
    setVal('cw-cpu-max', w.cpu_max);
    setVal('cw-ram-min', w.ram_min);
    setVal('cw-ram-max', w.ram_max);
    setVal('cw-dur-min', w.dur_min);
    setVal('cw-dur-max', w.dur_max);
    setVal('cw-w-carbon', w.w_carbon);
    setVal('cw-w-cost', w.w_cost);
    setVal('cw-w-load', w.w_load);
    setVal('cw-w-deadline', w.w_deadline);

    // Ensure pacing select can represent custom preset delay
    const delaySelect = document.getElementById('cw-delay');
    if (delaySelect) {
        let matched = false;
        for (const opt of delaySelect.options) {
            if (parseInt(opt.value, 10) === w.delay_ms) matched = true;
        }
        if (!matched) {
            const opt = document.createElement('option');
            opt.value = String(w.delay_ms);
            opt.textContent = `Demo Preset (${w.delay_ms}ms / tick)`;
            delaySelect.appendChild(opt);
        }
        delaySelect.value = String(w.delay_ms);
    }

    updateUrgentMixLabel();
    updateClusterSummary();

    if (runImmediately) {
        launchCustomSimulation();
    } else {
        goToCustomStep(1);
    }
}

document.addEventListener('DOMContentLoaded', () => {
    customNodes = buildDefaultNodes(8);
    renderCustomNodesTable();
    updateUrgentMixLabel();
});

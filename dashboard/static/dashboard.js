/* ================================================================
   Argus Dashboard — D3.js Visualizations
   ================================================================ */

// --------------- Constants & Colors ---------------

const CATEGORIES = ['Work', 'Leisure', 'Break', 'AFK', 'OFF', 'UNKNOWN', 'Other'];

const CATEGORY_COLORS = {
    Work:    '#2d5be3',
    Leisure: '#d4622b',
    Break:   '#4a9e7a',
    AFK:     '#999999',
    OFF:     '#cccccc',
    UNKNOWN: '#b8960c',
    Other:   '#7c4dff',
};

const CATEGORY_LABELS = {
    Work:    'Work',
    Leisure: 'Leisure',
    Break:   'Break',
    AFK:     'Away',
    OFF:     'Off',
    UNKNOWN: 'Unknown',
    Other:   'Other',
};

// --------------- State ---------------

let currentTab = 'day';
let currentDayDate = new Date();  // date being viewed in Day tab
let currentWeekStart = startOfWeek(new Date());  // Monday of selected week
let currentMonthDate = startOfMonth(new Date());  // first day of selected month
let dayStartHour = parseInt(localStorage.getItem('argus-day-start') || '6', 10);  // customizable day start
let activitiesCache = {};   // keyed by range
let classificationsCache = null;
let classFilterCategory = null;
let detailSort = { col: 'start', asc: false };  // newest first by default
let classSort = { col: 'key', asc: true };

// --------------- Data Fetching ---------------

async function fetchActivities(range) {
    if (activitiesCache[range]) return activitiesCache[range];
    try {
        const res = await fetch(`/api/activities?range=${range}`);
        if (!res.ok) throw new Error(res.statusText);
        const data = await res.json();
        activitiesCache[range] = data;
        return data;
    } catch (err) {
        console.error('Failed to fetch activities:', err);
        return [];
    }
}

async function fetchClassifications() {
    if (classificationsCache) return classificationsCache;
    try {
        const res = await fetch('/api/classifications');
        if (!res.ok) throw new Error(res.statusText);
        classificationsCache = await res.json();
        return classificationsCache;
    } catch (err) {
        console.error('Failed to fetch classifications:', err);
        return {};
    }
}

async function fetchDayActivities(dateStr) {
    const todayStr = toLocalDateStr(new Date());
    const cacheKey = 'day-' + dateStr + '-s' + dayStartHour;
    if (dateStr !== todayStr && activitiesCache[cacheKey]) return activitiesCache[cacheKey];
    try {
        // Fetch both this date and next date to cover the shifted window
        const nextDate = new Date(dateStr + 'T12:00:00');
        nextDate.setDate(nextDate.getDate() + 1);
        const nextStr = toLocalDateStr(nextDate);
        const res = await fetch(`/api/activities?range=custom&start=${dateStr}&end=${nextStr}`);
        if (!res.ok) throw new Error(res.statusText);
        const allData = await res.json();

        // Filter to [dateStr @ dayStartHour, nextStr @ dayStartHour)
        const windowStart = new Date(dateStr + 'T00:00:00');
        windowStart.setHours(dayStartHour, 0, 0, 0);
        const windowEnd = new Date(nextStr + 'T00:00:00');
        windowEnd.setHours(dayStartHour, 0, 0, 0);

        const data = allData.filter(a => {
            const end = new Date(a.end);
            const start = new Date(a.start);
            return end > windowStart && start < windowEnd;
        });

        if (dateStr !== todayStr) activitiesCache[cacheKey] = data;
        return data;
    } catch (err) {
        console.error('Failed to fetch day activities:', err);
        return [];
    }
}

async function fetchWindowActivities(startDate, endDate, cachePrefix) {
    const windowStart = windowStartForDate(startDate);
    const windowEnd = windowStartForDate(endDate);
    const fetchStart = toLocalDateStr(startDate);
    const fetchEnd = toLocalDateStr(endDate);
    const cacheKey = `${cachePrefix}-${fetchStart}-${fetchEnd}-s${dayStartHour}`;
    const isPastWindow = windowEnd <= new Date();
    if (isPastWindow && activitiesCache[cacheKey]) return activitiesCache[cacheKey];

    try {
        const res = await fetch(`/api/activities?range=custom&start=${fetchStart}&end=${fetchEnd}`);
        if (!res.ok) throw new Error(res.statusText);
        const allData = await res.json();
        const data = allData.filter(a => {
            const end = new Date(a.end);
            const start = new Date(a.start);
            return end > windowStart && start < windowEnd;
        });
        if (isPastWindow) activitiesCache[cacheKey] = data;
        return data;
    } catch (err) {
        console.error('Failed to fetch window activities:', err);
        return [];
    }
}

async function fetchWeekActivities() {
    return fetchWindowActivities(currentWeekStart, addDays(currentWeekStart, 7), 'week');
}

async function fetchMonthActivities() {
    return fetchWindowActivities(currentMonthDate, addMonths(currentMonthDate, 1), 'month');
}

async function updateClassification(key, activity, subcategory) {
    try {
        const res = await fetch('/api/classifications/update', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ key, activity, subcategory }),
        });
        if (res.ok) {
            classificationsCache = null;  // invalidate
        }
        return res.ok;
    } catch (err) {
        console.error('Failed to update classification:', err);
        return false;
    }
}

// --------------- App Display Names ---------------

const APP_DISPLAY_NAMES = {
    'stable': 'Warp',
    'sublime_text': 'Sublime Text',
    'Google Chrome': 'Chrome',
    'Code': 'VS Code',
    'com.apple.Safari': 'Safari',
};

function getAppDisplayName(app) {
    return APP_DISPLAY_NAMES[app] || app || '--';
}

const APP_PALETTE = [
    '#4a7c94',  // slate blue
    '#c4784a',  // burnt sienna
    '#6d9a73',  // sage
    '#9b7aab',  // lavender
    '#c46b6b',  // dusty rose
    '#5a9e96',  // teal
    '#a08850',  // ochre
    '#7b8bb0',  // periwinkle
    '#b0885a',  // caramel
    '#858585',  // grey (for Other)
];

// --------------- Utilities ---------------

function getCategoryColor(cat) {
    return CATEGORY_COLORS[cat] || '#555b6e';
}

function formatDuration(minutes) {
    if (minutes == null || minutes < 0) return '0m';
    const h = Math.floor(minutes / 60);
    const m = Math.round(minutes % 60);
    if (h === 0) return `${m}m`;
    return `${h}h ${m}m`;
}

function formatDurationLong(minutes) {
    if (minutes == null || minutes < 0) return '0 minutes';
    const h = Math.floor(minutes / 60);
    const m = Math.round(minutes % 60);
    if (h === 0) return `${m} min`;
    if (m === 0) return `${h}h`;
    return `${h}h ${m}m`;
}

function formatHoursMinutes(minutes) {
    const h = Math.floor(minutes / 60);
    const m = Math.round(minutes % 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function formatTime(isoStr) {
    if (!isoStr) return '--:--';
    const d = new Date(isoStr);
    return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
}

function formatTimeShort(isoStr) {
    if (!isoStr) return '--:--';
    const d = new Date(isoStr);
    return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
}

function formatDate(isoStr) {
    const d = new Date(isoStr);
    return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

function formatDateFull(date) {
    return date.toLocaleDateString('en-US', {
        weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
    });
}

function parseISO(s) {
    return new Date(s);
}

function toLocalDateStr(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function startOfWeek(date) {
    const d = new Date(date);
    d.setHours(12, 0, 0, 0);
    const daysSinceMonday = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - daysSinceMonday);
    d.setHours(0, 0, 0, 0);
    return d;
}

function startOfMonth(date) {
    return new Date(date.getFullYear(), date.getMonth(), 1);
}

function addDays(date, days) {
    const d = new Date(date);
    d.setDate(d.getDate() + days);
    return d;
}

function addMonths(date, months) {
    return new Date(date.getFullYear(), date.getMonth() + months, 1);
}

function windowStartForDate(date) {
    const d = new Date(date);
    d.setHours(dayStartHour, 0, 0, 0);
    return d;
}

function groupByDay(activities) {
    const groups = {};
    for (const a of activities) {
        const dt = new Date(a.start);
        let key;
        if (dt.getHours() < dayStartHour) {
            const prev = new Date(dt);
            prev.setDate(prev.getDate() - 1);
            key = toLocalDateStr(prev);
        } else {
            key = toLocalDateStr(dt);
        }
        if (!groups[key]) groups[key] = [];
        groups[key].push(a);
    }
    return groups;
}

function sumMinutesByCategory(activities) {
    const sums = {};
    for (const cat of CATEGORIES) sums[cat] = 0;
    for (const a of activities) {
        const cat = a.activity || 'UNKNOWN';
        sums[cat] = (sums[cat] || 0) + (a.duration_minutes || 0);
    }
    return sums;
}

function computeStats(activities) {
    const catMins = sumMinutesByCategory(activities);
    const workMin = catMins['Work'] || 0;
    const leisureMin = catMins['Leisure'] || 0;
    const afkMin = catMins['AFK'] || 0;
    const totalTracked = Object.values(catMins).reduce((s, v) => s + v, 0) - (catMins['OFF'] || 0);

    // Longest work streak
    let maxStreak = 0, streak = 0;
    const sorted = [...activities].sort((a, b) => a.start.localeCompare(b.start));
    for (const a of sorted) {
        if (a.activity === 'Work') {
            streak += (a.duration_minutes || 0);
        } else {
            if (streak > maxStreak) maxStreak = streak;
            streak = 0;
        }
    }
    if (streak > maxStreak) maxStreak = streak;

    // Most used app
    const appMins = {};
    for (const a of activities) {
        if (a.app && a.activity !== 'AFK' && a.activity !== 'OFF') {
            appMins[a.app] = (appMins[a.app] || 0) + (a.duration_minutes || 0);
        }
    }
    const topApp = Object.entries(appMins).sort((a, b) => b[1] - a[1])[0];

    const ratio = leisureMin > 0 ? (workMin / leisureMin) : (workMin > 0 ? Infinity : 0);

    return {
        workMin,
        leisureMin,
        afkMin,
        totalTracked,
        maxStreak,
        topApp: topApp ? topApp[0] : 'None',
        topAppMin: topApp ? topApp[1] : 0,
        ratio,
        catMins,
    };
}

// --------------- Tooltip ---------------

const tooltip = document.getElementById('tooltip');

function showTooltip(evt, html) {
    tooltip.innerHTML = html;
    tooltip.classList.add('visible');
    positionTooltip(evt);
}

function moveTooltip(evt) {
    positionTooltip(evt);
}

function hideTooltip() {
    tooltip.classList.remove('visible');
}

function positionTooltip(evt) {
    const pad = 12;
    let x = evt.clientX + pad;
    let y = evt.clientY + pad;
    const rect = tooltip.getBoundingClientRect();
    if (x + rect.width > window.innerWidth - pad) {
        x = evt.clientX - rect.width - pad;
    }
    if (y + rect.height > window.innerHeight - pad) {
        y = evt.clientY - rect.height - pad;
    }
    tooltip.style.left = x + 'px';
    tooltip.style.top = y + 'px';
}

// --------------- Animated Counter ---------------

function animateValue(el, start, end, duration, formatter) {
    const startTime = performance.now();
    function update(now) {
        const elapsed = now - startTime;
        const progress = Math.min(elapsed / duration, 1);
        // ease-out quad
        const eased = 1 - (1 - progress) * (1 - progress);
        const current = start + (end - start) * eased;
        el.textContent = formatter ? formatter(current) : Math.round(current).toString();
        if (progress < 1) requestAnimationFrame(update);
    }
    requestAnimationFrame(update);
}

// --------------- Empty State ---------------

function emptyStateHTML(message, subtext) {
    return `
        <div class="empty-state">
            <svg class="empty-state-icon" viewBox="0 0 64 64" fill="none" stroke="#555b6e" stroke-width="1.5">
                <circle cx="32" cy="32" r="28"/>
                <circle cx="24" cy="28" r="3"/>
                <circle cx="40" cy="28" r="3"/>
                <path d="M22 42 c4 -4 16 -4 20 0" stroke-linecap="round"/>
            </svg>
            <h3>${message}</h3>
            <p>${subtext || ''}</p>
        </div>`;
}

// ================================================================
//  RENDER: Stats Cards
// ================================================================

function renderStats(activities, containerId) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = '';

    const stats = computeStats(activities);
    const isMultiDay = containerId !== 'stats-day';

    let workCard, leisureCard;
    if (isMultiDay) {
        const byDay = groupByDay(activities);
        const dailyWork = [], dailyLeisure = [];
        for (const dayActs of Object.values(byDay)) {
            const cm = sumMinutesByCategory(dayActs);
            const tracked = Object.values(cm).reduce((s, v) => s + v, 0) - (cm['OFF'] || 0);
            if (tracked <= 0) continue;
            dailyWork.push(cm['Work'] || 0);
            dailyLeisure.push(cm['Leisure'] || 0);
        }
        const avg = arr => arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : 0;
        const med = arr => {
            if (!arr.length) return 0;
            const s = [...arr].sort((a, b) => a - b);
            const m = Math.floor(s.length / 2);
            return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
        };
        const n = dailyWork.length;
        const fmtDur = v => formatDuration(Math.round(v));
        workCard = {
            value: avg(dailyWork), formatter: fmtDur,
            label: 'Work / Day',
            detail: `median ${formatDuration(Math.round(med(dailyWork)))} · ${n} days`,
            accent: '#2d5be3',
        };
        leisureCard = {
            value: avg(dailyLeisure), formatter: fmtDur,
            label: 'Leisure / Day',
            detail: `median ${formatDuration(Math.round(med(dailyLeisure)))} · ${n} days`,
            accent: '#d4622b',
        };
    } else {
        workCard = {
            value: stats.workMin, formatter: formatHoursMinutes,
            label: 'Work', detail: formatDurationLong(stats.workMin),
            accent: '#2d5be3',
        };
        leisureCard = {
            value: stats.leisureMin, formatter: formatHoursMinutes,
            label: 'Leisure', detail: formatDurationLong(stats.leisureMin),
            accent: '#d4622b',
        };
    }

    const cards = [
        workCard,
        leisureCard,
        {
            value: stats.ratio === Infinity ? 99.9 : stats.ratio,
            formatter: v => stats.ratio === Infinity ? '--' : v.toFixed(1) + ':1',
            label: 'Work / Leisure',
            detail: stats.ratio === Infinity ? 'No leisure tracked' : '',
            accent: '#111',
        },
        {
            value: stats.maxStreak,
            formatter: v => formatDuration(Math.round(v)),
            label: 'Longest Focus',
            detail: 'Consecutive work time',
            accent: '#7c4dff',
        },
        {
            value: 0,
            formatter: () => stats.topApp === 'None' ? '--' : getAppDisplayName(stats.topApp),
            label: 'Top App',
            detail: stats.topAppMin > 0 ? formatDuration(stats.topAppMin) : 'No app data',
            accent: '#2d5be3',
            isText: true,
        },
        {
            value: stats.afkMin,
            formatter: v => formatDuration(Math.round(v)),
            label: 'AFK',
            detail: formatDurationLong(stats.afkMin),
            accent: '#999',
        },
    ];

    for (const c of cards) {
        const div = document.createElement('div');
        div.className = 'stat-card';
        div.style.setProperty('--stat-accent', c.accent);

        const valEl = document.createElement('div');
        valEl.className = 'stat-value' + (c.isGold ? ' gold' : '') + (c.isText ? ' stat-value-text' : '');
        valEl.textContent = c.formatter(0);
        div.appendChild(valEl);

        const labelEl = document.createElement('div');
        labelEl.className = 'stat-label';
        labelEl.textContent = c.label;
        div.appendChild(labelEl);

        if (c.detail) {
            const detEl = document.createElement('div');
            detEl.className = 'stat-detail';
            detEl.textContent = c.detail;
            div.appendChild(detEl);
        }

        container.appendChild(div);

        // Animate
        animateValue(valEl, 0, c.value, 800, v => c.formatter(v));
    }
}

// ================================================================
//  RENDER: Timeline Strip
// ================================================================

function renderTimeline(activities, containerId) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = '';

    if (!activities.length) {
        container.innerHTML = emptyStateHTML('No activity data', 'Activities will appear here once Argus starts tracking.');
        return;
    }

    // Group by shifted day — overlap-based so blocks spanning the boundary appear on both days
    const byDay = {};
    for (const a of activities) {
        const aStart = new Date(a.start);
        const aEnd = new Date(a.end);
        const d = new Date(aStart);
        if (d.getHours() < dayStartHour) d.setDate(d.getDate() - 1);
        // Walk through shifted days until past the activity's end
        while (true) {
            const dKey = toLocalDateStr(d);
            const wS = new Date(dKey + 'T00:00:00');
            wS.setHours(dayStartHour, 0, 0, 0);
            const wE = new Date(wS);
            wE.setDate(wE.getDate() + 1);
            if (aStart < wE && aEnd > wS) {
                if (!byDay[dKey]) byDay[dKey] = [];
                byDay[dKey].push(a);
            }
            if (wE >= aEnd) break;
            d.setDate(d.getDate() + 1);
        }
    }
    const days = Object.keys(byDay).sort().reverse();

    const margin = { top: 10, right: 24, bottom: 28, left: 100 };
    const rowHeight = 32;
    const rowGap = 8;
    const width = container.clientWidth || 800;
    const height = margin.top + days.length * (rowHeight + rowGap) + margin.bottom;

    const svg = d3.select(container)
        .append('svg')
        .attr('width', width)
        .attr('height', height);

    // Stripe pattern for OFF blocks (unique per container to avoid SVG ID collisions)
    const patternId = 'off-stripes-' + containerId;
    const defs = svg.append('defs');
    const pattern = defs.append('pattern')
        .attr('id', patternId)
        .attr('width', 6).attr('height', 6)
        .attr('patternUnits', 'userSpaceOnUse')
        .attr('patternTransform', 'rotate(45)');
    pattern.append('rect').attr('width', 6).attr('height', 6).attr('fill', '#e4e2dd');
    pattern.append('line').attr('x1', 0).attr('y1', 0).attr('x2', 0).attr('y2', 6)
        .attr('stroke', '#c8c5be').attr('stroke-width', 2.5);

    // x-axis maps dayStartHour..dayStartHour+24 onto the strip
    const xScale = d3.scaleLinear()
        .domain([dayStartHour, dayStartHour + 24])
        .range([margin.left, width - margin.right]);

    // Hour gridlines and labels
    for (let offset = 0; offset <= 24; offset += 3) {
        const h = (dayStartHour + offset) % 24;
        const xVal = dayStartHour + offset;
        svg.append('line')
            .attr('class', 'timeline-gridline')
            .attr('x1', xScale(xVal)).attr('x2', xScale(xVal))
            .attr('y1', margin.top).attr('y2', height - margin.bottom);

        svg.append('text')
            .attr('class', 'timeline-hour-label')
            .attr('x', xScale(xVal))
            .attr('y', height - margin.bottom + 16)
            .attr('text-anchor', 'middle')
            .text(h === 0 ? '12a' : h === 12 ? '12p' : h < 12 ? h + 'a' : (h - 12) + 'p');
    }

    // Rows
    days.forEach((day, i) => {
        const y = margin.top + i * (rowHeight + rowGap);
        const dayActivities = byDay[day];

        // Date label
        const dateObj = new Date(day + 'T12:00:00');
        svg.append('text')
            .attr('class', 'timeline-date-label')
            .attr('x', margin.left - 12)
            .attr('y', y + rowHeight / 2 + 4)
            .attr('text-anchor', 'end')
            .text(formatDate(day + 'T00:00:00'));

        // Background track
        svg.append('rect')
            .attr('x', xScale(dayStartHour))
            .attr('y', y)
            .attr('width', xScale(dayStartHour + 24) - xScale(dayStartHour))
            .attr('height', rowHeight)
            .attr('fill', '#eceae5')
            .attr('opacity', 0.5);

        // Activity blocks
        const windowStart = new Date(day + 'T00:00:00');
        windowStart.setHours(dayStartHour, 0, 0, 0);
        const windowEnd = new Date(windowStart);
        windowEnd.setDate(windowEnd.getDate() + 1);

        for (const a of dayActivities) {
            const startDt = new Date(a.start);
            const endDt = new Date(a.end);
            // Clamp to the day window
            const s = new Date(Math.max(startDt, windowStart));
            const e = new Date(Math.min(endDt, windowEnd));
            if (e <= s) continue;

            // Convert to shifted hour scale
            let startHour = (s - windowStart) / 3600000 + dayStartHour;
            let endHour = (e - windowStart) / 3600000 + dayStartHour;

            if (endHour <= startHour) continue;

            const x1 = xScale(startHour);
            const x2 = xScale(endHour);
            const blockWidth = Math.max(x2 - x1, 2);

            svg.append('rect')
                .attr('class', 'timeline-block')
                .attr('x', x1)
                .attr('y', y + 2)
                .attr('width', blockWidth)
                .attr('height', rowHeight - 4)
                .attr('fill', a.activity === 'OFF' ? `url(#${patternId})` : getCategoryColor(a.activity))
                .attr('opacity', 0.85)
                .on('mouseenter', function(evt) {
                    d3.select(this).attr('opacity', 1).attr('filter', 'brightness(1.2)');
                    showTooltip(evt, `
                        <div class="tooltip-app">${a.app ? getAppDisplayName(a.app) : a.activity}</div>
                        ${a.domain ? `<div class="tooltip-domain">${a.domain}</div>` : ''}
                        ${a.window_title ? `<div class="tooltip-title">${escapeHtml(a.window_title)}</div>` : ''}
                        <div class="tooltip-row">
                            <span class="tooltip-label">Time</span>
                            <span class="tooltip-value">${formatTimeShort(a.start)} - ${formatTimeShort(a.end)}</span>
                        </div>
                        <div class="tooltip-row">
                            <span class="tooltip-label">Duration</span>
                            <span class="tooltip-value">${formatDurationLong(a.duration_minutes)}</span>
                        </div>
                        <div class="tooltip-row">
                            <span class="tooltip-label">Category</span>
                            <span class="tooltip-value" style="color:${getCategoryColor(a.activity)}">${a.activity}${a.subcategory ? ' / ' + a.subcategory : ''}</span>
                        </div>
                    `);
                })
                .on('mousemove', moveTooltip)
                .on('mouseleave', function() {
                    d3.select(this).attr('opacity', 0.85).attr('filter', null);
                    hideTooltip();
                });
        }

        // Current time indicator (only for today's shifted day)
        const nowDt = new Date();
        const todayShifted = nowDt.getHours() < dayStartHour
            ? toLocalDateStr(new Date(nowDt.getFullYear(), nowDt.getMonth(), nowDt.getDate() - 1))
            : toLocalDateStr(nowDt);
        if (day === todayShifted) {
            const now = new Date();
            const nowHour = (now - windowStart) / 3600000 + dayStartHour;
            const nx = xScale(nowHour);

            svg.append('line')
                .attr('class', 'timeline-now')
                .attr('x1', nx).attr('x2', nx)
                .attr('y1', y - 2).attr('y2', y + rowHeight + 2);

            svg.append('circle')
                .attr('class', 'timeline-now-dot')
                .attr('cx', nx).attr('cy', y - 4)
                .attr('r', 3);
        }
    });
}

// ================================================================
//  RENDER: App Donut (for Day view)
// ================================================================

function renderAppDonut(activities, containerId) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = '';

    if (!activities.length) {
        container.innerHTML = emptyStateHTML('No data yet', 'App usage will appear once activities are tracked.');
        return;
    }

    // Aggregate time by app (exclude AFK/OFF)
    const appMins = {};
    for (const a of activities) {
        if (a.activity === 'AFK' || a.activity === 'OFF') continue;
        const app = a.app || 'Unknown';
        appMins[app] = (appMins[app] || 0) + (a.duration_minutes || 0);
    }

    const sorted = Object.entries(appMins)
        .map(([app, minutes]) => ({ app, displayName: getAppDisplayName(app), minutes }))
        .sort((a, b) => b.minutes - a.minutes);

    // Top 8 apps, rest grouped into "Other"
    const maxSlices = 8;
    let data;
    if (sorted.length <= maxSlices) {
        data = sorted;
    } else {
        data = sorted.slice(0, maxSlices);
        const otherMins = sorted.slice(maxSlices).reduce((s, d) => s + d.minutes, 0);
        if (otherMins > 0) {
            data.push({ app: 'Other', displayName: 'Other', minutes: otherMins });
        }
    }

    if (!data.length || d3.sum(data, d => d.minutes) === 0) {
        container.innerHTML = emptyStateHTML('No app data');
        return;
    }

    const totalMinutes = d3.sum(data, d => d.minutes);

    const size = Math.min(container.clientWidth || 300, 280);
    const radius = size / 2;
    const innerRadius = radius * 0.58;

    const svg = d3.select(container)
        .append('svg')
        .attr('width', size)
        .attr('height', size)
        .append('g')
        .attr('transform', `translate(${radius},${radius})`);

    const pie = d3.pie()
        .value(d => d.minutes)
        .sort(null)
        .padAngle(0.02);

    const arc = d3.arc()
        .innerRadius(innerRadius)
        .outerRadius(radius - 8);

    const arcHover = d3.arc()
        .innerRadius(innerRadius - 2)
        .outerRadius(radius - 2);

    const colorFn = (d, i) => APP_PALETTE[i % APP_PALETTE.length];

    const arcs = svg.selectAll('.arc')
        .data(pie(data))
        .enter()
        .append('g')
        .attr('class', 'arc');

    arcs.append('path')
        .attr('d', arc)
        .attr('fill', (d, i) => colorFn(d, i))
        .attr('stroke', '#ffffff')
        .attr('stroke-width', 2)
        .attr('opacity', 0)
        .style('cursor', 'pointer')
        .on('mouseenter', function(evt, d) {
            d3.select(this)
                .transition().duration(150)
                .attr('d', arcHover);
            showTooltip(evt, `
                <div class="tooltip-app">${d.data.displayName}</div>
                <div class="tooltip-row">
                    <span class="tooltip-label">Time</span>
                    <span class="tooltip-value">${formatDurationLong(d.data.minutes)}</span>
                </div>
                <div class="tooltip-row">
                    <span class="tooltip-label">Share</span>
                    <span class="tooltip-value">${((d.data.minutes / totalMinutes) * 100).toFixed(1)}%</span>
                </div>
            `);
        })
        .on('mousemove', moveTooltip)
        .on('mouseleave', function() {
            d3.select(this)
                .transition().duration(150)
                .attr('d', arc);
            hideTooltip();
        })
        .transition()
        .duration(400)
        .attr('opacity', 1);

    // Center text
    svg.append('text')
        .attr('class', 'donut-center-text')
        .attr('text-anchor', 'middle')
        .attr('dy', '-0.1em')
        .attr('font-size', '1.3rem')
        .text(formatHoursMinutes(totalMinutes));

    svg.append('text')
        .attr('class', 'donut-center-label')
        .attr('text-anchor', 'middle')
        .attr('dy', '1.3em')
        .text('active');

    // Legend
    const legendDiv = document.createElement('div');
    legendDiv.className = 'donut-legend';
    data.forEach((d, i) => {
        legendDiv.innerHTML += `
            <div class="legend-item">
                <span class="legend-dot" style="background:${APP_PALETTE[i % APP_PALETTE.length]}"></span>
                ${d.displayName}
                <span class="legend-time">${formatDuration(d.minutes)}</span>
            </div>`;
    });
    container.appendChild(legendDiv);
}

// ================================================================
//  RENDER: Subcategory Bars
// ================================================================

function renderSubcategoryBars(activities, containerId) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = '';

    if (!activities.length) {
        container.innerHTML = emptyStateHTML('No data yet', 'Subcategory breakdown will appear here.');
        return;
    }

    // Aggregate by subcategory, tracking per-app breakdown within each
    const subData = {};   // subcategory -> { total, apps: { app -> minutes } }
    for (const a of activities) {
        if (a.activity === 'AFK' || a.activity === 'OFF') continue;
        const key = a.subcategory || a.activity;
        const app = a.app || 'Unknown';
        if (!subData[key]) subData[key] = { total: 0, apps: {}, category: a.activity };
        subData[key].total += (a.duration_minutes || 0);
        subData[key].apps[app] = (subData[key].apps[app] || 0) + (a.duration_minutes || 0);
    }

    const data = Object.entries(subData)
        .map(([name, d]) => {
            // Sort apps within this subcategory by time
            const appList = Object.entries(d.apps)
                .map(([app, mins]) => ({ app, displayName: getAppDisplayName(app), minutes: mins }))
                .sort((a, b) => b.minutes - a.minutes);
            return { name, minutes: d.total, category: d.category, apps: appList };
        })
        .sort((a, b) => b.minutes - a.minutes)
        .slice(0, 12);

    if (!data.length) {
        container.innerHTML = emptyStateHTML('No subcategories');
        return;
    }

    const margin = { top: 8, right: 80, bottom: 8, left: 140 };
    const barHeight = 28;
    const barGap = 6;
    const height = margin.top + data.length * (barHeight + barGap) + margin.bottom;
    const width = container.clientWidth || 500;

    const svg = d3.select(container)
        .append('svg')
        .attr('width', width)
        .attr('height', height);

    const maxVal = d3.max(data, d => d.minutes);
    const xScale = d3.scaleLinear()
        .domain([0, maxVal])
        .range([margin.left, width - margin.right]);

    data.forEach((d, i) => {
        const y = margin.top + i * (barHeight + barGap);

        // Label
        svg.append('text')
            .attr('class', 'bar-label')
            .attr('x', margin.left - 8)
            .attr('y', y + barHeight / 2 + 4)
            .attr('text-anchor', 'end')
            .text(d.name);

        // Background track
        svg.append('rect')
            .attr('x', margin.left)
            .attr('y', y)
            .attr('width', xScale(maxVal) - margin.left)
            .attr('height', barHeight)
            .attr('fill', '#eceae5')
            .attr('opacity', 0.4);

        // Stacked app segments
        let xOffset = margin.left;
        const totalBarWidth = Math.max(xScale(d.minutes) - margin.left, 2);

        const catColor = getCategoryColor(d.category);
        d.apps.forEach((appEntry, ai) => {
            const segWidth = (appEntry.minutes / d.minutes) * totalBarWidth;
            // Shade category color: first app = full, subsequent = progressively lighter
            const opacity = Math.max(0.4, 1 - ai * 0.2);
            const color = catColor;

            svg.append('rect')
                .attr('x', xOffset)
                .attr('y', y)
                .attr('width', 0)
                .attr('height', barHeight)
                .attr('fill', color)
                .attr('stroke', '#fff')
                .attr('stroke-width', segWidth > 3 ? 0.5 : 0)
                .attr('opacity', opacity)
                .style('cursor', 'pointer')
                .on('mouseenter', function(evt) {
                    d3.select(this).attr('opacity', 1);
                    showTooltip(evt, `
                        <div class="tooltip-app">${appEntry.displayName}</div>
                        <div class="tooltip-row">
                            <span class="tooltip-label">Time</span>
                            <span class="tooltip-value">${formatDurationLong(appEntry.minutes)}</span>
                        </div>
                        <div class="tooltip-row">
                            <span class="tooltip-label">Share of ${d.name}</span>
                            <span class="tooltip-value">${((appEntry.minutes / d.minutes) * 100).toFixed(0)}%</span>
                        </div>
                    `);
                })
                .on('mousemove', moveTooltip)
                .on('mouseleave', function() {
                    d3.select(this).attr('opacity', opacity);
                    hideTooltip();
                })
                .transition()
                .duration(600)
                .delay(i * 40)
                .attr('width', Math.max(segWidth, 1));

            xOffset += segWidth;
        });

        // Value
        svg.append('text')
            .attr('class', 'bar-value')
            .attr('x', width - margin.right + 8)
            .attr('y', y + barHeight / 2 + 4)
            .attr('text-anchor', 'start')
            .text(formatDuration(d.minutes));
    });
}

// ================================================================
//  RENDER: Trends (Stacked Area)
// ================================================================

function renderTrends(activities, containerId) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = '';

    if (!activities.length) {
        container.innerHTML = emptyStateHTML('Not enough data', 'Trends appear after multiple days of tracking.');
        return;
    }

    const byDay = groupByDay(activities);
    const allDays = Object.keys(byDay).sort();

    if (allDays.length < 2) {
        container.innerHTML = emptyStateHTML('Need at least 2 days', 'Check back once you have more data.');
        return;
    }

    const stackCategories = ['Work', 'Leisure', 'Other', 'UNKNOWN', 'AFK'];

    // Build daily data
    const dailyData = allDays.map(day => {
        const cats = sumMinutesByCategory(byDay[day]);
        const entry = { date: new Date(day + 'T12:00:00') };
        for (const cat of stackCategories) {
            entry[cat] = (cats[cat] || 0) / 60;  // hours
        }
        return entry;
    });

    const margin = { top: 16, right: 24, bottom: 40, left: 48 };
    const width = container.clientWidth || 700;
    const height = 280;

    const svg = d3.select(container)
        .append('svg')
        .attr('width', width)
        .attr('height', height);

    const xScale = d3.scaleTime()
        .domain(d3.extent(dailyData, d => d.date))
        .range([margin.left, width - margin.right]);

    const stack = d3.stack()
        .keys(stackCategories)
        .order(d3.stackOrderNone)
        .offset(d3.stackOffsetNone);

    const series = stack(dailyData);
    const yMax = d3.max(series, s => d3.max(s, d => d[1])) || 8;

    const yScale = d3.scaleLinear()
        .domain([0, yMax])
        .range([height - margin.bottom, margin.top])
        .nice();

    // Grid lines
    const yTicks = yScale.ticks(5);
    for (const t of yTicks) {
        svg.append('line')
            .attr('class', 'grid-line')
            .attr('x1', margin.left).attr('x2', width - margin.right)
            .attr('y1', yScale(t)).attr('y2', yScale(t));
    }

    // Areas
    const area = d3.area()
        .x(d => xScale(d.data.date))
        .y0(d => yScale(d[0]))
        .y1(d => yScale(d[1]))
        .curve(d3.curveMonotoneX);

    const line = d3.line()
        .x(d => xScale(d.data.date))
        .y(d => yScale(d[1]))
        .curve(d3.curveMonotoneX);

    for (const s of series) {
        const color = getCategoryColor(s.key);

        svg.append('path')
            .attr('class', 'area-path')
            .attr('d', area(s))
            .attr('fill', color)
            .attr('opacity', 0)
            .transition().duration(800)
            .attr('opacity', 0.4);

        svg.append('path')
            .attr('class', 'area-line')
            .attr('d', line(s))
            .attr('stroke', color);
    }

    // Average work line
    const avgWork = d3.mean(dailyData, d => d.Work);
    if (avgWork > 0) {
        svg.append('line')
            .attr('class', 'avg-line')
            .attr('stroke', CATEGORY_COLORS.Work)
            .attr('x1', margin.left).attr('x2', width - margin.right)
            .attr('y1', yScale(avgWork)).attr('y2', yScale(avgWork));

        svg.append('text')
            .attr('x', width - margin.right + 4)
            .attr('y', yScale(avgWork) + 4)
            .attr('font-size', '0.68rem')
            .attr('fill', CATEGORY_COLORS.Work)
            .attr('opacity', 0.6)
            .text(`avg ${avgWork.toFixed(1)}h`);
    }

    // X axis
    const xAxis = d3.axisBottom(xScale)
        .ticks(Math.min(allDays.length, 7))
        .tickFormat(d3.timeFormat('%b %d'));

    svg.append('g')
        .attr('transform', `translate(0,${height - margin.bottom})`)
        .call(xAxis)
        .selectAll('text')
        .attr('class', 'axis-label');

    svg.selectAll('.domain').attr('stroke', '#ddd');
    svg.selectAll('.tick line').attr('stroke', '#ddd');

    // Y axis
    const yAxis = d3.axisLeft(yScale)
        .ticks(5)
        .tickFormat(d => d + 'h');

    svg.append('g')
        .attr('transform', `translate(${margin.left},0)`)
        .call(yAxis)
        .selectAll('text')
        .attr('class', 'axis-label');

    svg.selectAll('.domain').attr('stroke', '#ddd');

    // Legend
    const legendG = svg.append('g')
        .attr('transform', `translate(${margin.left + 8}, ${margin.top + 4})`);

    stackCategories.forEach((cat, i) => {
        const lg = legendG.append('g').attr('transform', `translate(${i * 80}, 0)`);
        lg.append('rect').attr('width', 10).attr('height', 10).attr('rx', 2)
            .attr('fill', getCategoryColor(cat)).attr('opacity', 0.7);
        lg.append('text').attr('x', 14).attr('y', 9)
            .attr('font-size', '0.68rem').attr('fill', '#999')
            .text(CATEGORY_LABELS[cat]);
    });
}

// ================================================================
//  RENDER: Heatmap
// ================================================================

function renderHeatmap(activities, containerId) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = '';

    if (!activities.length) {
        container.innerHTML = emptyStateHTML('No data for heatmap');
        return;
    }

    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

    // Build matrix: [dayOfWeek][hour] = total minutes
    const matrix = Array.from({ length: 7 }, () => Array(24).fill(0));

    for (const a of activities) {
        if (a.activity === 'OFF') continue;
        const start = new Date(a.start);
        const end = new Date(a.end);
        // Distribute minutes across hours
        let cursor = new Date(start);
        while (cursor < end) {
            const dow = cursor.getDay();
            const hour = cursor.getHours();
            const nextHour = new Date(cursor);
            nextHour.setMinutes(0, 0, 0);
            nextHour.setHours(nextHour.getHours() + 1);
            const blockEnd = nextHour < end ? nextHour : end;
            const mins = (blockEnd - cursor) / 60000;
            matrix[dow][hour] += mins;
            cursor = blockEnd;
        }
    }

    const maxVal = d3.max(matrix.flat()) || 1;

    const cellSize = 22;
    const cellGap = 3;
    const margin = { top: 28, right: 12, bottom: 12, left: 40 };
    const width = margin.left + 24 * (cellSize + cellGap) + margin.right;
    const height = margin.top + 7 * (cellSize + cellGap) + margin.bottom;

    const svg = d3.select(container)
        .append('svg')
        .attr('width', width)
        .attr('height', height);

    const colorScale = d3.scaleSequential()
        .domain([0, maxVal])
        .interpolator(d3.interpolateRgb('#f0eeea', '#2d5be3'));

    // Hour labels
    for (let h = 0; h < 24; h += 3) {
        svg.append('text')
            .attr('class', 'heatmap-label')
            .attr('x', margin.left + h * (cellSize + cellGap) + cellSize / 2)
            .attr('y', margin.top - 8)
            .attr('text-anchor', 'middle')
            .text(h === 0 ? '12a' : h === 12 ? '12p' : h < 12 ? h + 'a' : (h - 12) + 'p');
    }

    // Day labels and cells
    for (let d = 0; d < 7; d++) {
        const y = margin.top + d * (cellSize + cellGap);

        svg.append('text')
            .attr('class', 'heatmap-label')
            .attr('x', margin.left - 8)
            .attr('y', y + cellSize / 2 + 4)
            .attr('text-anchor', 'end')
            .text(dayNames[d]);

        for (let h = 0; h < 24; h++) {
            const x = margin.left + h * (cellSize + cellGap);
            const val = matrix[d][h];

            svg.append('rect')
                .attr('x', x).attr('y', y)
                .attr('width', cellSize).attr('height', cellSize)
                .attr('rx', 4)
                .attr('fill', val > 0 ? colorScale(val) : '#eceae5')
                .attr('stroke', '#eee')
                .attr('stroke-width', 1)
                .style('cursor', 'pointer')
                .on('mouseenter', function(evt) {
                    d3.select(this).attr('stroke', '#111').attr('stroke-width', 1);
                    showTooltip(evt, `
                        <div class="tooltip-app">${dayNames[d]}, ${h === 0 ? '12' : h > 12 ? h - 12 : h}:00 ${h < 12 ? 'AM' : 'PM'}</div>
                        <div class="tooltip-row">
                            <span class="tooltip-label">Activity</span>
                            <span class="tooltip-value">${formatDuration(Math.round(val))}</span>
                        </div>
                    `);
                })
                .on('mousemove', moveTooltip)
                .on('mouseleave', function() {
                    d3.select(this).attr('stroke', '#eee').attr('stroke-width', 1);
                    hideTooltip();
                });
        }
    }
}

// ================================================================
//  RENDER: Classifications Table
// ================================================================

function renderClassifications(classifications, containerId) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = '';

    const entries = Object.entries(classifications);
    if (!entries.length) {
        container.innerHTML = emptyStateHTML('No classifications yet', 'Classifications will appear as Argus learns your apps.');
        return;
    }

    // Filters
    const filtersDiv = document.getElementById('classifications-filters');
    if (filtersDiv) {
        filtersDiv.innerHTML = '';
        const allChip = document.createElement('button');
        allChip.className = 'filter-chip' + (!classFilterCategory ? ' active' : '');
        allChip.textContent = `All (${entries.length})`;
        allChip.onclick = () => { classFilterCategory = null; renderClassifications(classifications, containerId); };
        filtersDiv.appendChild(allChip);

        const catCounts = {};
        for (const [, v] of entries) {
            catCounts[v.activity] = (catCounts[v.activity] || 0) + 1;
        }
        for (const cat of CATEGORIES) {
            if (!catCounts[cat]) continue;
            const chip = document.createElement('button');
            chip.className = 'filter-chip' + (classFilterCategory === cat ? ' active' : '');
            chip.textContent = `${cat} (${catCounts[cat]})`;
            chip.onclick = () => { classFilterCategory = cat; renderClassifications(classifications, containerId); };
            filtersDiv.appendChild(chip);
        }
    }

    // Filter
    let filtered = entries;
    if (classFilterCategory) {
        filtered = filtered.filter(([, v]) => v.activity === classFilterCategory);
    }

    const searchInput = document.getElementById('search-classifications');
    if (searchInput && searchInput.value.trim()) {
        const q = searchInput.value.trim().toLowerCase();
        filtered = filtered.filter(([k, v]) =>
            k.toLowerCase().includes(q) ||
            v.activity.toLowerCase().includes(q) ||
            (v.subcategory && v.subcategory.toLowerCase().includes(q))
        );
    }

    // Sort
    filtered.sort((a, b) => {
        let result = 0;

        if (classSort.col === 'key') {
            result = a[0].localeCompare(b[0]);
        } else if (classSort.col === 'activity') {
            result = a[1].activity.localeCompare(b[1].activity);
        } else if (classSort.col === 'source') {
            const srcA = a[1].classified_by || 'unknown';
            const srcB = b[1].classified_by || 'unknown';
            result = srcA.localeCompare(srcB);
        } else if (classSort.col === 'date') {
            const dateA = a[1].date_added || '';
            const dateB = b[1].date_added || '';
            result = dateA.localeCompare(dateB);
        }

        // UNKNOWN float to top by default (when default sort is active)
        if (classSort.col === 'key' && classSort.asc === true) {
            if (a[1].activity === 'UNKNOWN' && b[1].activity !== 'UNKNOWN') return -1;
            if (a[1].activity !== 'UNKNOWN' && b[1].activity === 'UNKNOWN') return 1;
        }

        return classSort.asc ? result : -result;
    });

    const table = document.createElement('table');
    table.className = 'class-table';

    const thead = document.createElement('thead');
    const headerRow = document.createElement('tr');

    const headers = [
        { label: 'Key', col: 'key' },
        { label: 'Activity', col: 'activity' },
        { label: 'Subcategory', col: null },
        { label: 'Source', col: 'source' },
        { label: 'Date Added', col: 'date' },
    ];

    for (const h of headers) {
        const th = document.createElement('th');
        if (h.col) {
            th.style.cursor = 'pointer';
            th.onclick = () => {
                if (classSort.col === h.col) {
                    classSort.asc = !classSort.asc;
                } else {
                    classSort.col = h.col;
                    classSort.asc = true;
                }
                renderClassifications(classifications, containerId);
            };
            const arrow = classSort.col === h.col ? (classSort.asc ? ' ▲' : ' ▼') : '';
            th.textContent = h.label + arrow;
        } else {
            th.textContent = h.label;
        }
        headerRow.appendChild(th);
    }

    thead.appendChild(headerRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');

    for (const [key, val] of filtered) {
        const tr = document.createElement('tr');
        if (val.activity === 'UNKNOWN') tr.className = 'class-row-unknown';

        const tdKey = document.createElement('td');
        tdKey.className = 'td-key';
        tdKey.textContent = key;
        tdKey.title = key;
        tr.appendChild(tdKey);

        // Activity (editable select)
        const tdActivity = document.createElement('td');
        const select = document.createElement('select');
        select.className = 'inline-select';
        for (const cat of CATEGORIES) {
            const opt = document.createElement('option');
            opt.value = cat;
            opt.textContent = cat;
            if (cat === val.activity) opt.selected = true;
            select.appendChild(opt);
        }
        select.onchange = async () => {
            const ok = await updateClassification(key, select.value, subInput.value || val.subcategory);
            if (ok) {
                classifications[key].activity = select.value;
                classifications[key].classified_by = 'manual';
                renderClassifications(classifications, containerId);
            }
        };
        tdActivity.appendChild(select);
        tr.appendChild(tdActivity);

        // Subcategory (editable input)
        const tdSub = document.createElement('td');
        const subInput = document.createElement('input');
        subInput.className = 'inline-edit';
        subInput.type = 'text';
        subInput.value = val.subcategory || '';
        subInput.placeholder = 'Subcategory...';
        let subTimeout = null;
        subInput.oninput = () => {
            clearTimeout(subTimeout);
            subTimeout = setTimeout(async () => {
                const ok = await updateClassification(key, select.value, subInput.value);
                if (ok) {
                    classifications[key].subcategory = subInput.value;
                    classifications[key].classified_by = 'manual';
                }
            }, 800);
        };
        tdSub.appendChild(subInput);
        tr.appendChild(tdSub);

        // Source
        const tdSource = document.createElement('td');
        tdSource.className = 'td-source';
        const sourceClass = val.classified_by === 'gemini' ? 'source-gemini' : 'source-manual';
        tdSource.innerHTML = `<span class="${sourceClass}">${val.classified_by || 'unknown'}</span>`;
        tr.appendChild(tdSource);

        // Date
        const tdDate = document.createElement('td');
        tdDate.className = 'td-date';
        tdDate.textContent = val.date_added || '--';
        tr.appendChild(tdDate);

        tbody.appendChild(tr);
    }

    table.appendChild(tbody);
    container.appendChild(table);
}

// ================================================================
//  RENDER: Detail Table
// ================================================================

function renderDetailTable(activities, containerId, searchId) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = '';

    if (!activities.length) {
        container.innerHTML = emptyStateHTML('No activities recorded', 'Your activity log will appear here.');
        return;
    }

    // Filter
    let filtered = [...activities];
    const searchInput = searchId ? document.getElementById(searchId) : null;
    if (searchInput && searchInput.value.trim()) {
        const q = searchInput.value.trim().toLowerCase();
        filtered = filtered.filter(a =>
            (a.app && a.app.toLowerCase().includes(q)) ||
            (a.domain && a.domain.toLowerCase().includes(q)) ||
            (a.activity && a.activity.toLowerCase().includes(q)) ||
            (a.subcategory && a.subcategory.toLowerCase().includes(q)) ||
            (a.window_title && a.window_title.toLowerCase().includes(q))
        );
    }

    // Sort
    filtered.sort((a, b) => {
        let result = 0;

        if (detailSort.col === 'start') {
            result = a.start.localeCompare(b.start);
        } else if (detailSort.col === 'duration') {
            result = (a.duration_minutes || 0) - (b.duration_minutes || 0);
        } else if (detailSort.col === 'activity') {
            result = (a.activity || 'UNKNOWN').localeCompare(b.activity || 'UNKNOWN');
        } else if (detailSort.col === 'app') {
            result = (a.app || '').localeCompare(b.app || '');
        } else if (detailSort.col === 'domain') {
            result = (a.domain || '').localeCompare(b.domain || '');
        }

        return detailSort.asc ? result : -result;
    });

    // Limit to 200 rows for performance
    const limited = filtered.slice(0, 200);

    const table = document.createElement('table');
    table.className = 'detail-table';

    const thead = document.createElement('thead');
    const headerRow = document.createElement('tr');

    const headers = [
        { label: 'Time', col: 'start' },
        { label: 'Duration', col: 'duration' },
        { label: 'Activity', col: 'activity' },
        { label: 'App', col: 'app' },
        { label: 'Domain', col: 'domain' },
    ];

    for (const h of headers) {
        const th = document.createElement('th');
        th.style.cursor = 'pointer';
        th.onclick = () => {
            if (detailSort.col === h.col) {
                detailSort.asc = !detailSort.asc;
            } else {
                detailSort.col = h.col;
                detailSort.asc = true;
            }
            renderDetailTable(activities, containerId, searchId);
        };
        const arrow = detailSort.col === h.col ? (detailSort.asc ? ' ▲' : ' ▼') : '';
        th.textContent = h.label + arrow;
        headerRow.appendChild(th);
    }

    thead.appendChild(headerRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    let expandedRow = null;

    for (const a of limited) {
        const tr = document.createElement('tr');

        // Time
        const tdTime = document.createElement('td');
        tdTime.textContent = formatTimeShort(a.start);
        tr.appendChild(tdTime);

        // Duration
        const tdDur = document.createElement('td');
        tdDur.className = 'td-duration';
        tdDur.textContent = formatDuration(a.duration_minutes);
        tr.appendChild(tdDur);

        // Activity badge
        const tdAct = document.createElement('td');
        const badgeClass = 'badge badge-' + (a.activity || 'unknown').toLowerCase();
        tdAct.innerHTML = `<span class="${badgeClass}"><span class="badge-dot"></span>${a.activity || 'UNKNOWN'}${a.subcategory ? ' / ' + a.subcategory : ''}</span>`;
        tr.appendChild(tdAct);

        // App
        const tdApp = document.createElement('td');
        tdApp.className = 'td-app';
        tdApp.textContent = a.app ? getAppDisplayName(a.app) : '--';
        tr.appendChild(tdApp);

        // Domain
        const tdDomain = document.createElement('td');
        tdDomain.className = 'td-domain';
        tdDomain.textContent = a.domain || '--';
        tr.appendChild(tdDomain);

        // Click to expand
        tr.onclick = () => {
            if (expandedRow) {
                expandedRow.detailRow.remove();
                expandedRow.tr.classList.remove('detail-expanded');
                if (expandedRow.tr === tr) { expandedRow = null; return; }
            }
            tr.classList.add('detail-expanded');
            const detailTr = document.createElement('tr');
            detailTr.className = 'detail-expanded';
            const detailTd = document.createElement('td');
            detailTd.colSpan = 5;
            detailTd.innerHTML = `<div class="detail-expanded-content">
                <span>Window</span> ${escapeHtml(a.window_title || 'None')}<br>
                <span>Time</span> ${formatTime(a.start)} - ${formatTime(a.end)}<br>
                <span>Duration</span> ${formatDurationLong(a.duration_minutes)}
            </div>`;
            detailTr.appendChild(detailTd);
            tr.after(detailTr);
            expandedRow = { tr, detailRow: detailTr };
        };

        tbody.appendChild(tr);
    }

    table.appendChild(tbody);
    container.appendChild(table);

    if (filtered.length > 200) {
        const note = document.createElement('div');
        note.style.cssText = 'text-align:center; padding:12px; font-size:0.78rem; color:#555b6e;';
        note.textContent = `Showing 200 of ${filtered.length} activities. Use search to narrow results.`;
        container.appendChild(note);
    }
}

// ================================================================
//  HTML Escape
// ================================================================

function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ================================================================
//  Tab Navigation
// ================================================================

function switchTab(tab) {
    currentTab = tab;

    // Update tab buttons
    document.querySelectorAll('.tab').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.tab === tab);
    });

    // Update views
    document.querySelectorAll('.view').forEach(view => {
        view.classList.toggle('active', view.id === 'view-' + tab);
    });

    // Load data for the new tab
    loadTabData(tab);
}

async function loadTabData(tab) {
    if (tab === 'classifications') {
        const data = await fetchClassifications();
        renderClassifications(data, 'classifications-table');
        return;
    }

    let activities;
    if (tab === 'day') {
        const dateStr = toLocalDateStr(currentDayDate);
        activities = await fetchDayActivities(dateStr);
    } else if (tab === 'week') {
        activities = await fetchWeekActivities();
    } else if (tab === 'month') {
        activities = await fetchMonthActivities();
    } else {
        activities = await fetchActivities(tab);
    }

    // Update footer count
    const footerCount = document.getElementById('footer-count');
    if (footerCount) footerCount.textContent = `${activities.length} activities tracked`;

    // Render based on tab
    if (tab === 'day') {
        updateDayNav();
        renderStats(activities, 'stats-day');
        renderTimeline(activities, 'timeline-day');
        renderAppDonut(activities, 'donut-day');
        renderSubcategoryBars(activities, 'bars-day');
        renderDetailTable(activities, 'table-day', 'search-day');
    } else if (tab === 'week') {
        updatePeriodNav('week');
        renderStats(activities, 'stats-week');
        renderTrends(activities, 'trends-week');
        renderTimeline(activities, 'timeline-week');
        renderAppDonut(activities, 'donut-week');
        renderHeatmap(activities, 'heatmap-week');
    } else if (tab === 'month') {
        updatePeriodNav('month');
        renderStats(activities, 'stats-month');
        renderTrends(activities, 'trends-month');
        renderTimeline(activities, 'timeline-month');
        renderAppDonut(activities, 'donut-month');
        renderHeatmap(activities, 'heatmap-month');
    } else if (tab === 'all') {
        renderStats(activities, 'stats-all');
        renderTrends(activities, 'trends-all');
        renderAppDonut(activities, 'donut-all');
        renderHeatmap(activities, 'heatmap-all');
        renderSubcategoryBars(activities, 'bars-all');
    }
}

// ================================================================
//  Day Navigation
// ================================================================

function formatDayNavDate(date) {
    return date.toLocaleDateString('en-US', {
        weekday: 'short', month: 'short', day: 'numeric', year: 'numeric'
    }).toUpperCase();
}

function isToday(date) {
    return toLocalDateStr(date) === toLocalDateStr(new Date());
}

function updateDayNav() {
    const dateEl = document.getElementById('day-nav-date');
    const todayBtn = document.getElementById('day-nav-today');
    const nextBtn = document.getElementById('day-next');
    if (dateEl) {
        dateEl.textContent = formatDayNavDate(currentDayDate);
    }
    // Hide "TODAY" button when already viewing today
    if (todayBtn) {
        todayBtn.classList.toggle('hidden', isToday(currentDayDate));
    }
    // Disable next button when at today
    if (nextBtn) {
        nextBtn.disabled = isToday(currentDayDate);
        nextBtn.style.opacity = isToday(currentDayDate) ? '0.3' : '1';
    }
}

function navigateDay(offset) {
    const newDate = new Date(currentDayDate);
    newDate.setDate(newDate.getDate() + offset);
    // Don't go into the future
    if (newDate > new Date()) return;
    currentDayDate = newDate;
    loadTabData('day');
}

function navigateDayToToday() {
    currentDayDate = new Date();
    loadTabData('day');
}

// ================================================================
//  Week / Month Navigation
// ================================================================

function formatWeekNavDate(startDate) {
    const endDate = addDays(startDate, 6);
    const startLabel = startDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const endLabel = endDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    return `${startLabel} - ${endLabel}`.toUpperCase();
}

function formatMonthNavDate(date) {
    return date.toLocaleDateString('en-US', {
        month: 'long', year: 'numeric'
    }).toUpperCase();
}

function isCurrentWeek(startDate) {
    return toLocalDateStr(startDate) === toLocalDateStr(startOfWeek(new Date()));
}

function isCurrentMonth(date) {
    const current = startOfMonth(new Date());
    return date.getFullYear() === current.getFullYear() && date.getMonth() === current.getMonth();
}

function updatePeriodNav(period) {
    const isWeek = period === 'week';
    const currentDate = isWeek ? currentWeekStart : currentMonthDate;
    const dateEl = document.getElementById(isWeek ? 'week-nav-date' : 'month-nav-date');
    const currentBtn = document.getElementById(isWeek ? 'week-nav-current' : 'month-nav-current');
    const nextBtn = document.getElementById(isWeek ? 'week-next' : 'month-next');
    const atCurrent = isWeek ? isCurrentWeek(currentDate) : isCurrentMonth(currentDate);

    if (dateEl) {
        dateEl.textContent = isWeek ? formatWeekNavDate(currentDate) : formatMonthNavDate(currentDate);
    }
    if (currentBtn) {
        currentBtn.classList.toggle('hidden', atCurrent);
    }
    if (nextBtn) {
        nextBtn.disabled = atCurrent;
        nextBtn.style.opacity = atCurrent ? '0.3' : '1';
    }
}

function navigateWeek(offset) {
    const newStart = addDays(currentWeekStart, offset * 7);
    if (newStart > startOfWeek(new Date())) return;
    currentWeekStart = newStart;
    loadTabData('week');
}

function navigateWeekToCurrent() {
    currentWeekStart = startOfWeek(new Date());
    loadTabData('week');
}

function navigateMonth(offset) {
    const newMonth = addMonths(currentMonthDate, offset);
    if (newMonth > startOfMonth(new Date())) return;
    currentMonthDate = newMonth;
    loadTabData('month');
}

function navigateMonthToCurrent() {
    currentMonthDate = startOfMonth(new Date());
    loadTabData('month');
}

// ================================================================
//  Initialization
// ================================================================

async function init() {
    // Set current date in header
    const dateEl = document.getElementById('header-date');
    if (dateEl) {
        dateEl.textContent = formatDateFull(new Date());
    }

    // Status indicator click → toggle armed
    const statusIndicator = document.getElementById('status-indicator');
    if (statusIndicator) {
        statusIndicator.style.cursor = 'pointer';
        statusIndicator.addEventListener('click', toggleArmed);
    }

    // Tab clicks
    document.querySelectorAll('.tab').forEach(btn => {
        btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Day navigation buttons
    const dayPrev = document.getElementById('day-prev');
    const dayNext = document.getElementById('day-next');
    const dayToday = document.getElementById('day-nav-today');
    if (dayPrev) dayPrev.addEventListener('click', () => navigateDay(-1));
    if (dayNext) dayNext.addEventListener('click', () => navigateDay(1));
    if (dayToday) dayToday.addEventListener('click', () => navigateDayToToday());

    // Week/month navigation buttons
    const weekPrev = document.getElementById('week-prev');
    const weekNext = document.getElementById('week-next');
    const weekCurrent = document.getElementById('week-nav-current');
    const monthPrev = document.getElementById('month-prev');
    const monthNext = document.getElementById('month-next');
    const monthCurrent = document.getElementById('month-nav-current');
    if (weekPrev) weekPrev.addEventListener('click', () => navigateWeek(-1));
    if (weekNext) weekNext.addEventListener('click', () => navigateWeek(1));
    if (weekCurrent) weekCurrent.addEventListener('click', () => navigateWeekToCurrent());
    if (monthPrev) monthPrev.addEventListener('click', () => navigateMonth(-1));
    if (monthNext) monthNext.addEventListener('click', () => navigateMonth(1));
    if (monthCurrent) monthCurrent.addEventListener('click', () => navigateMonthToCurrent());

    // Day start hour selector
    const dayStartSelect = document.getElementById('day-start-select');
    if (dayStartSelect) {
        for (let h = 0; h < 24; h++) {
            const opt = document.createElement('option');
            opt.value = h;
            const label = h === 0 ? '12:00 AM' : h === 12 ? '12:00 PM' : h < 12 ? h + ':00 AM' : (h - 12) + ':00 PM';
            opt.textContent = 'Day starts ' + label;
            if (h === dayStartHour) opt.selected = true;
            dayStartSelect.appendChild(opt);
        }
        dayStartSelect.addEventListener('change', () => {
            dayStartHour = parseInt(dayStartSelect.value, 10);
            localStorage.setItem('argus-day-start', dayStartHour);
            activitiesCache = {};  // clear cache for new window
            loadTabData(currentTab);
        });
    }

    // Search inputs: debounced re-render
    const searchDay = document.getElementById('search-day');
    if (searchDay) {
        let debounce = null;
        searchDay.addEventListener('input', () => {
            clearTimeout(debounce);
            debounce = setTimeout(async () => {
                const dateStr = toLocalDateStr(currentDayDate);
                const activities = await fetchDayActivities(dateStr);
                renderDetailTable(activities, 'table-day', 'search-day');
            }, 300);
        });
    }

    const searchClass = document.getElementById('search-classifications');
    if (searchClass) {
        let debounce = null;
        searchClass.addEventListener('input', () => {
            clearTimeout(debounce);
            debounce = setTimeout(async () => {
                const data = await fetchClassifications();
                renderClassifications(data, 'classifications-table');
            }, 300);
        });
    }

    // Load initial data
    const overlay = document.getElementById('loading-overlay');
    try {
        await loadTabData('day');
        await pollStatus();
    } catch (err) {
        console.error('Init error:', err);
        setStatus('error');
    } finally {
        if (overlay) overlay.classList.add('hidden');
    }

    // Auto-refresh every 60s
    setInterval(async () => {
        // Clear caches to force fresh data
        activitiesCache = {};
        classificationsCache = null;
        try {
            await loadTabData(currentTab);
            await pollStatus();
        } catch {
            setStatus('error');
        }
    }, 60000);

    // Resize handling
    let resizeTimeout = null;
    window.addEventListener('resize', () => {
        clearTimeout(resizeTimeout);
        resizeTimeout = setTimeout(() => loadTabData(currentTab), 250);
    });
}

function setStatus(state, breakRemaining) {
    const indicator = document.getElementById('status-indicator');
    if (!indicator) return;
    indicator.className = 'status-indicator ' + state;
    const text = indicator.querySelector('.status-text');
    if (text) {
        if (state === 'break') {
            const mins = breakRemaining != null ? Math.ceil(breakRemaining / 60) : '?';
            text.textContent = `◉ BREAK (${mins}m)`;
        } else if (state === 'live') text.textContent = '● ARMED';
        else if (state === 'paused') text.textContent = '○ OFF';
        else if (state === 'error') text.textContent = '○ OFFLINE';
        else text.textContent = '○ CONNECTING';
    }
}

async function toggleArmed() {
    try {
        const res = await fetch('/api/toggle', { method: 'POST' });
        if (!res.ok) throw new Error(res.statusText);
        const data = await res.json();
        setStatus(data.armed ? 'live' : 'paused');
    } catch (err) {
        console.error('Toggle failed:', err);
    }
}

async function pollStatus() {
    try {
        const res = await fetch('/api/status');
        if (!res.ok) throw new Error(res.statusText);
        const data = await res.json();
        if (data.on_break) {
            setStatus('break', data.break_remaining);
        } else {
            setStatus(data.armed ? 'live' : 'paused');
        }
    } catch {
        setStatus('error');
    }
}

// ================================================================
//  Boot
// ================================================================

document.addEventListener('DOMContentLoaded', init);

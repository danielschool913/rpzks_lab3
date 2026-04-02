const SPEED_OF_LIGHT = 300000; // km/s
const SAT_TIMEOUT_MS = 5000;   // drop a satelite if we havent heard from it in 5s

// latest reading per satellite id
const satellites = {};

let analyticalPos = null;
let numericalPos  = null;
let dirty         = false; // flag to tell the render loop somthing changed

const layout = {
    title: 'GPS Emulator Visualization',
    xaxis: { title: 'X Coordinate (km)' },
    yaxis: { title: 'Y Coordinate (km)', scaleanchor: 'x' },
    legend: { x: 1, xanchor: 'right', y: 1 }
};

Plotly.newPlot('plot', [], layout);

// render loop — only redraws when dirty, decouples data updates from plotly callls
// this fixes the frozen visual bug caused by calling react() on every single maessage
function renderLoop() {
    if (dirty) {
        drawChart();
        dirty = false;
    }
    requestAnimationFrame(renderLoop);
}
requestAnimationFrame(renderLoop);

// prune satellites we havent heard from recently, then flag a redraw
function pruneOldSatellites() {
    const now = Date.now();
    let changed = false;
    for (const id in satellites) {
        if (now - satellites[id].lastSeen > SAT_TIMEOUT_MS) {
            delete satellites[id];
            changed = true;
        }
    }
    if (changed) {
        recalculate();
        dirty = true;
    }
}
setInterval(pruneOldSatellites, 1000);

// analytical trilateration — subtracts pairs of circle equations to eliminate x² y²
// leaves a clean 2x2 linear system, solved with Cramer's rule
function calculateAnalytical(sats) {
    const [s1, s2, s3] = sats;

    const A1 = 2 * (s1.x - s2.x), B1 = 2 * (s1.y - s2.y);
    const C1 = (s2.d**2 - s1.d**2) + (s1.x**2 - s2.x**2) + (s1.y**2 - s2.y**2);

    const A2 = 2 * (s1.x - s3.x), B2 = 2 * (s1.y - s3.y);
    const C2 = (s3.d**2 - s1.d**2) + (s1.x**2 - s3.x**2) + (s1.y**2 - s3.y**2);

    const det = A1 * B2 - A2 * B1;
    if (Math.abs(det) < 1e-10) return null; // colinear satellites, cant solve

    return {
        x: (C1 * B2 - C2 * B1) / det,
        y: (A1 * C2 - A2 * C1) / det
    };
}

// numerical trilateration — minimizs total squared distance error across all satelites
// numeric.uncmin() handles the optimization, centroid is the initaal guesss
function calculateNumerical(sats) {
    const loss = (pos) => sats.reduce((sum, s) => {
        const d = Math.sqrt((pos[0] - s.x)**2 + (pos[1] - s.y)**2);
        return sum + (d - s.d)**2;
    }, 0);

    const x0 = sats.reduce((a, s) => a + s.x, 0) / sats.length;
    const y0 = sats.reduce((a, s) => a + s.y, 0) / sats.length;

    const result = numeric.uncmin(loss, [x0, y0]);
    return { x: result.solution[0], y: result.solution[1] };
}

function recalculate() {
    const sats = Object.values(satellites);
    if (sats.length >= 3) {
        analyticalPos = calculateAnalytical(sats);
        numericalPos  = calculateNumerical(sats);
    } else {
        analyticalPos = null;
        numericalPos  = null;
    }
}

function drawChart() {
    const sats = Object.values(satellites);
    const traces = [];

    sats.forEach(sat => {
        const shortId = sat.id.slice(0, 8);
        traces.push({
            type: 'scatter',
            x: [sat.x], y: [sat.y],
            mode: 'markers',
            name: `Satellite ${sat.num} (${shortId})`,
            marker: { size: 12 }
        });
    });

    if (analyticalPos) {
        traces.push({
            type: 'scatter',
            x: [analyticalPos.x], y: [analyticalPos.y],
            mode: 'markers',
            name: 'Object (Analytical)',
            marker: { size: 14, color: 'red', symbol: 'circle' }
        });
    }

    if (numericalPos) {
        traces.push({
            type: 'scatter',
            x: [numericalPos.x], y: [numericalPos.y],
            mode: 'markers',
            name: 'Object (Numerical)',
            marker: { size: 14, color: 'purple', symbol: 'cross-thin-open', line: { width: 3, color: 'purple' } }
        });
    }

    Plotly.react('plot', traces, layout);
}

const socket = new WebSocket('ws://localhost:4001');

socket.onopen = () => console.log('Connected to WebSocket server');

socket.onmessage = (event) => {
    const data = JSON.parse(event.data);

    const d = ((data.receivedAt - data.sentAt) / 1000) * SPEED_OF_LIGHT;

    const isNew = !satellites[data.id];
    const num   = isNew
        ? Object.keys(satellites).length + 1
        : satellites[data.id].num;

    satellites[data.id] = { id: data.id, x: data.x, y: data.y, d, num, lastSeen: Date.now() };

    recalculate();
    dirty = true; // dont draw here, let the rAF loop pick it upp
};

socket.onclose = () => console.log('Connection closed');
socket.onerror = (err) => console.error('WebSocket error:', err);

function updateConfig() {
    const config = {
        emulationZoneSize: parseInt(document.getElementById('zoneSize').value),
        messageFrequency:  parseInt(document.getElementById('msgFreq').value),
        satelliteSpeed:    parseInt(document.getElementById('satSpeed').value),
        objectSpeed:       parseInt(document.getElementById('objSpeed').value)
    };
    const status = document.getElementById('status');

    Object.keys(satellites).forEach(k => delete satellites[k]);
    analyticalPos = null;
    numericalPos  = null;
    dirty = true;

    fetch('http://localhost:4001/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config)
    })
    .then(res => {
        status.textContent = res.ok ? 'Config applied.' : 'Error: ' + res.status;
        status.style.color = res.ok ? 'green' : 'red';
    })
    .catch(() => {
        status.textContent = 'Request failed.';
        status.style.color = 'red';
    });
}

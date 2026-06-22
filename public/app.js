// State
let activeCollection = null;
let currentSources = [];
let currentEvaluations = [];

// DOM Elements
const views = {
    upload: document.getElementById('upload-view'),
    loader: document.getElementById('loader-view'),
    chat: document.getElementById('chat-view')
};

const dropZone = document.getElementById('drop-zone');
const fileInput = document.getElementById('file-input');
const browseBtn = document.getElementById('browse-btn');
const activeFilename = document.getElementById('active-filename');
const chunkCount = document.getElementById('chunk-count');
const switchDocBtn = document.getElementById('switch-doc-btn');

const chatFeed = document.getElementById('chat-feed');
const chatForm = document.getElementById('chat-form');
const chatInput = document.getElementById('chat-input');
const suggestionChips = document.getElementById('suggestion-chips');

const sourceDrawer = document.getElementById('source-drawer');
const drawerBackdrop = document.getElementById('drawer-backdrop');
const closeDrawerBtn = document.getElementById('close-drawer');
const drawerContent = document.getElementById('drawer-content');

// Helper: Switch Views
function switchView(viewName) {
    Object.values(views).forEach(v => v.classList.remove('active'));
    Object.values(views).forEach(v => v.classList.add('hidden'));
    
    views[viewName].classList.remove('hidden');
    // slight delay for transition
    setTimeout(() => views[viewName].classList.add('active'), 50);
}

// Helper: Render Markdown
function renderMarkdown(text) {
    if (!text) return '';
    return marked.parse(text);
}

// Upload Logic
browseBtn.addEventListener('click', () => fileInput.click());

dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('dragover');
});

dropZone.addEventListener('dragleave', () => {
    dropZone.classList.remove('dragover');
});

dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
    if (e.dataTransfer.files.length) {
        handleUpload(e.dataTransfer.files[0]);
    }
});

fileInput.addEventListener('change', (e) => {
    if (e.target.files.length) {
        handleUpload(e.target.files[0]);
    }
});

async function handleUpload(file) {
    if (file.type !== 'application/pdf' && file.type !== 'text/plain') {
        alert('Only PDF and TXT files are supported.');
        return;
    }

    switchView('loader');
    
    const formData = new FormData();
    formData.append('document', file);

    try {
        const response = await fetch('/api/upload', {
            method: 'POST',
            body: formData
        });

        if (!response.ok) {
            const err = await response.json();
            throw new Error(err.error || 'Upload failed');
        }

        const data = await response.json();
        
        // Update state
        activeCollection = data.collectionName;
        activeFilename.textContent = data.originalname;
        chunkCount.textContent = `${data.numChunks} chunks`;

        // Populate chips
        suggestionChips.innerHTML = '';
        data.chips.forEach(chipText => {
            const chip = document.createElement('div');
            chip.className = 'chip';
            chip.textContent = chipText;
            chip.onclick = () => {
                chatInput.value = chipText;
                chatForm.dispatchEvent(new Event('submit'));
            };
            suggestionChips.appendChild(chip);
        });

        // Simulate steps for UI flair
        await simulateSteps();

        switchView('chat');
    } catch (err) {
        alert(err.message);
        switchView('upload');
    }
}

async function simulateSteps() {
    const steps = ['step-ingest', 'step-chunk', 'step-embed', 'step-index'];
    for (const stepId of steps) {
        const el = document.getElementById(stepId);
        el.classList.add('active');
        await new Promise(r => setTimeout(r, 600)); // fake delay
        el.classList.remove('active');
        el.classList.add('done');
    }
    await new Promise(r => setTimeout(r, 500));
}

switchDocBtn.addEventListener('click', () => {
    activeCollection = null;
    // reset steps
    ['step-ingest', 'step-chunk', 'step-embed', 'step-index'].forEach(id => {
        const el = document.getElementById(id);
        el.className = '';
    });
    chatFeed.querySelectorAll('.message, .crag-trace, .typing-indicator').forEach(el => el.remove());
    document.getElementById('welcome-screen').style.display = 'block';
    switchView('upload');
});

// Chat Logic
chatForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const query = chatInput.value.trim();
    if (!query || !activeCollection) return;

    chatInput.value = '';
    document.getElementById('welcome-screen').style.display = 'none';

    // Render User Message
    appendMessage('user', query);

    // Render Typing Indicator
    const indicatorId = 'typing-' + Date.now();
    const indicatorHtml = `
        <div class="typing-indicator" id="${indicatorId}">
            <div class="dots"><span></span><span></span><span></span></div>
            <div class="progress-text" id="${indicatorId}-text">Initiating...</div>
        </div>
    `;
    chatFeed.insertAdjacentHTML('beforeend', indicatorHtml);
    chatFeed.scrollTop = chatFeed.scrollHeight;

    try {
        const response = await fetch('/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ collectionName: activeCollection, query })
        });

        const reader = response.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const parts = buffer.split('\n\n');
            buffer = parts.pop(); // keep incomplete chunk in buffer

            for (const part of parts) {
                if (part.startsWith('data: ')) {
                    const dataStr = part.replace('data: ', '').trim();
                    if (!dataStr) continue;

                    const data = JSON.parse(dataStr);
                    
                    if (data.type === 'progress') {
                        document.getElementById(`${indicatorId}-text`).textContent = data.message;
                    } else if (data.type === 'result') {
                        document.getElementById(indicatorId).remove();
                        renderAIResponse(data);
                    } else if (data.type === 'error') {
                        document.getElementById(indicatorId).remove();
                        appendMessage('ai', `**Error:** ${data.message}`);
                    }
                }
            }
        }
    } catch (err) {
        document.getElementById(indicatorId)?.remove();
        appendMessage('ai', `**Error:** ${err.message}`);
    }
});

function appendMessage(role, content) {
    const div = document.createElement('div');
    div.className = `message ${role}`;
    div.innerHTML = `<div class="message-content">${renderMarkdown(content)}</div>`;
    chatFeed.appendChild(div);
    chatFeed.scrollTop = chatFeed.scrollHeight;
    return div;
}

function renderAIResponse(data) {
    currentSources = data.sources || [];
    currentEvaluations = data.evaluations || [];

    // Parse Citations
    let htmlContent = renderMarkdown(data.answer);
    
    // Replace [Source Document Chunk X | Page Y] with interactive badges
    htmlContent = htmlContent.replace(/\[Source Document Chunk (\d+) \| Page (\d+)\]/g, (match, chunkId, pageNum) => {
        return `<span class="citation-badge" onclick="openDrawer(${chunkId})">[Doc Page ${pageNum}]</span>`;
    });

    const msgDiv = document.createElement('div');
    msgDiv.className = 'message ai';
    
    msgDiv.innerHTML = `
        <div class="message-content">${htmlContent}</div>
        
        <!-- Source Cards -->
        ${data.sources.length > 0 ? `
            <div class="source-cards">
                ${data.sources.map(s => `
                    <div class="source-card" onclick="openDrawer(${s.index})">
                        📄 Page ${s.page}
                    </div>
                `).join('')}
            </div>
        ` : ''}

        <!-- CRAG Trace Expandable -->
        <details class="crag-trace">
            <summary>
                <svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>
                CRAG Reasoning Trace
            </summary>
            <div class="crag-trace-content">
                <span class="pathway-badge ${data.path}">${data.path}</span>
                
                <h4>Source Evaluation</h4>
                <div class="eval-grid">
                    ${data.evaluations.map(e => `
                        <div class="eval-card ${e.grade}" onclick="openDrawer(${e.index})">
                            <strong>Chunk ${e.index} (Pg ${e.page})</strong>
                            <span>${e.grade}</span>
                        </div>
                    `).join('')}
                </div>

                ${data.searchQuery ? `
                    <h4>Optimized Search Query</h4>
                    <div class="search-query-box">${data.searchQuery}</div>
                ` : ''}

                ${data.webResults && data.webResults.length > 0 ? `
                    <h4>Web Search Results</h4>
                    <ul class="web-results-list">
                        ${data.webResults.map(r => `
                            <li>
                                <a href="${r.url}" target="_blank">${r.title}</a>
                                <p style="font-size: 0.75rem; color: var(--text-secondary);">${r.snippet}</p>
                            </li>
                        `).join('')}
                    </ul>
                ` : ''}
            </div>
        </details>
    `;

    chatFeed.appendChild(msgDiv);
    chatFeed.scrollTop = chatFeed.scrollHeight;
}

// Drawer Logic
window.openDrawer = function(chunkIndex) {
    const chunkEval = currentEvaluations.find(e => e.index == chunkIndex);
    if (!chunkEval) return;

    drawerContent.innerHTML = `
        <div style="margin-bottom: 1rem;">
            <span class="pathway-badge ${chunkEval.grade === 'CORRECT' ? 'DOCUMENT_ONLY' : chunkEval.grade === 'AMBIGUOUS' ? 'DOCUMENT_AND_SEARCH' : 'SEARCH_ONLY'}">${chunkEval.grade}</span>
            <span style="color: var(--text-secondary); margin-left: 1rem;">Chunk ${chunkEval.index} | Page ${chunkEval.page}</span>
        </div>
        <h4>Grader Reason</h4>
        <div class="reason">${chunkEval.reason}</div>
        <h4>Source Content</h4>
        <div class="chunk-text">${chunkEval.text}</div>
    `;

    drawerBackdrop.classList.remove('hidden');
    sourceDrawer.classList.remove('hidden');
};

function closeDrawer() {
    drawerBackdrop.classList.add('hidden');
    sourceDrawer.classList.add('hidden');
}

closeDrawerBtn.addEventListener('click', closeDrawer);
drawerBackdrop.addEventListener('click', closeDrawer);

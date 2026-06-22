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

const reasoningStream = document.getElementById('reasoning-stream');
const emptyTraceMsg = document.getElementById('empty-trace-msg');

const sourceModal = document.getElementById('source-drawer');
const modalBackdrop = document.getElementById('drawer-backdrop');
const closeModalBtn = document.getElementById('close-drawer');
const modalContent = document.getElementById('drawer-content');

// Helper: Switch Views
function switchView(viewName) {
    Object.values(views).forEach(v => v.classList.remove('active'));
    Object.values(views).forEach(v => v.classList.add('hidden'));
    
    views[viewName].classList.remove('hidden');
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
        chunkCount.textContent = `${data.numChunks} chunks indexed`;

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
    chatFeed.querySelectorAll('.message, .typing-indicator').forEach(el => el.remove());
    reasoningStream.querySelectorAll('.trace-card').forEach(el => el.remove());
    if(emptyTraceMsg) emptyTraceMsg.style.display = 'block';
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
            buffer = parts.pop(); 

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
    // Append evaluations globally so modal can access them
    currentEvaluations = [...currentEvaluations, ...(data.evaluations || [])];

    // Replace [Source Document Chunk X | Page Y] with interactive badges
    let htmlContent = renderMarkdown(data.answer);
    htmlContent = htmlContent.replace(/\[Source Document Chunk (\d+) \| Page (\d+)\]/g, (match, chunkId, pageNum) => {
        return `<span class="citation-badge" onclick="openDrawer(${chunkId})">[Page ${pageNum}]</span>`;
    });

    appendMessage('ai', htmlContent);

    // Append trace to sidebar
    if (emptyTraceMsg) emptyTraceMsg.style.display = 'none';
    
    const traceDiv = document.createElement('div');
    traceDiv.className = 'trace-card';
    traceDiv.innerHTML = `
        <div class="trace-header">
            <span class="trace-title">Query Evaluation</span>
            <span class="pathway-badge ${data.path}">${data.path}</span>
        </div>
        <div class="trace-body">
            <h5>Chunk Grading</h5>
            ${data.evaluations.map(e => `
                <div class="eval-item ${e.grade}" onclick="openDrawer(${e.index})">
                    <span style="font-size: 0.8rem;">📄 Chunk ${e.index} (Pg ${e.page})</span>
                    <span class="grade">${e.grade}</span>
                </div>
            `).join('')}

            ${data.searchQuery ? `
                <h5>Optimized Search</h5>
                <div class="query-box">${data.searchQuery}</div>
            ` : ''}
        </div>
    `;
    reasoningStream.appendChild(traceDiv);
    reasoningStream.scrollTop = reasoningStream.scrollHeight;
}

// Modal Logic
window.openDrawer = function(chunkIndex) {
    const chunkEval = currentEvaluations.find(e => e.index == chunkIndex);
    if (!chunkEval) return;

    modalContent.innerHTML = `
        <div style="margin-bottom: 1rem; display: flex; align-items: center; gap: 1rem;">
            <span class="pathway-badge ${chunkEval.grade === 'CORRECT' ? 'DOCUMENT_ONLY' : chunkEval.grade === 'AMBIGUOUS' ? 'DOCUMENT_AND_SEARCH' : 'SEARCH_ONLY'}">${chunkEval.grade}</span>
            <span style="color: var(--text-secondary); font-size: 0.9rem;">Chunk ${chunkEval.index} | Page ${chunkEval.page}</span>
        </div>
        <h4>Grader Reason</h4>
        <div class="reason">${chunkEval.reason}</div>
        <h4>Source Content</h4>
        <div class="chunk-text">${chunkEval.text}</div>
    `;

    modalBackdrop.classList.remove('hidden');
};

function closeModal() {
    modalBackdrop.classList.add('hidden');
}

closeModalBtn.addEventListener('click', closeModal);
modalBackdrop.addEventListener('click', (e) => {
    if (e.target === modalBackdrop) closeModal();
});

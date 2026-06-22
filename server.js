import express from 'express';
import cors from 'cors';
import multer from 'multer';
import dotenv from 'dotenv';
import { v4 as uuidv4 } from 'uuid';
import { PDFLoader } from '@langchain/community/document_loaders/fs/pdf';
import { Document } from '@langchain/core/documents';
import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';
import { QdrantVectorStore } from '@langchain/qdrant';
import { ChatOpenAI, OpenAIEmbeddings } from '@langchain/openai';
import { PromptTemplate } from '@langchain/core/prompts';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Ensure uploads directory exists
if (!fs.existsSync('uploads/')) {
    fs.mkdirSync('uploads/');
}

const upload = multer({ dest: 'uploads/' });

// Initialize LLM and Embeddings
const llm = new ChatOpenAI({
  modelName: 'llama-3.1-8b-instant',
  apiKey: process.env.GROQ_API_KEY,
  configuration: {
    baseURL: 'https://api.groq.com/openai/v1',
  },
  temperature: 0,
});

// Note: Groq does not provide embeddings, so we use OpenRouter for this.
const embeddings = new OpenAIEmbeddings({
  modelName: 'openai/text-embedding-3-small',
  apiKey: process.env.OPENROUTER_API_KEY,
  configuration: {
    baseURL: 'https://openrouter.ai/api/v1',
  },
});

// Helper for Web Search
async function searchWeb(query) {
  if (process.env.TAVILY_API_KEY) {
    try {
      const response = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: process.env.TAVILY_API_KEY, query, max_results: 5 }),
      });
      const data = await response.json();
      return data.results.map(r => ({ title: r.title, url: r.url, snippet: r.content }));
    } catch (e) {
      console.error('Tavily search failed:', e);
    }
  }
  
  // Fallback DDG HTML Scraper
  try {
    console.log("Using DuckDuckGo fallback scraper");
    const response = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`);
    const html = await response.text();
    const results = [];
    
    // Simplistic regex for DuckDuckGo HTML results
    const resultRegex = /<a class="result__url" href="([^"]+)".*?>.*?<h2 class="result__title">.*?<a[^>]*>(.*?)<\/a>.*?<a class="result__snippet[^>]*>(.*?)<\/a>/gs;
    let match;
    let count = 0;
    while ((match = resultRegex.exec(html)) !== null && count < 5) {
      let url = match[1];
      if(url.includes('uddg=')) {
          const uMatch = url.match(/uddg=([^&]+)/);
          if (uMatch) url = decodeURIComponent(uMatch[1]);
      } else if (url.startsWith('//')) {
          url = 'https:' + url;
      }
      
      results.push({
        url: url,
        title: match[2].replace(/<[^>]+>/g, '').trim(),
        snippet: match[3].replace(/<[^>]+>/g, '').trim(),
      });
      count++;
    }
    return results;
  } catch (e) {
    console.error('DDG Search failed:', e);
    return [];
  }
}

// Memory store for vector store configurations
const vectorStores = {};

app.post('/api/upload', upload.single('document'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const { path: filePath, originalname, mimetype } = req.file;

    let docs = [];
    if (mimetype === 'application/pdf') {
      const loader = new PDFLoader(filePath, { splitPages: true });
      docs = await loader.load();
    } else if (mimetype === 'text/plain') {
      const text = fs.readFileSync(filePath, 'utf-8');
      docs = [new Document({ pageContent: text, metadata: { source: originalname, loc: { pageNumber: 1 } } })];
    } else {
      fs.unlinkSync(filePath);
      return res.status(400).json({ error: 'Unsupported file type. Please upload PDF or TXT.' });
    }
    const splitter = new RecursiveCharacterTextSplitter({ chunkSize: 1000, chunkOverlap: 200 });
    const chunks = await splitter.splitDocuments(docs);
    
    // Tag with metadata
    chunks.forEach((chunk, idx) => {
      chunk.metadata.chunkIndex = idx;
      chunk.metadata.source = originalname;
      if (!chunk.metadata.loc) chunk.metadata.loc = { pageNumber: 1 };
    });

    const collectionName = `doc-${uuidv4()}`;
    const qdrantUrl = process.env.QDRANT_URL;
    const qdrantApiKey = process.env.QDRANT_API_KEY || "";

    if (!qdrantUrl) {
      return res.status(500).json({ error: 'QDRANT_URL is not set in environment variables.' });
    }

    const vectorStore = await QdrantVectorStore.fromDocuments(chunks, embeddings, {
      url: qdrantUrl,
      apiKey: qdrantApiKey,
      collectionName,
    });
    vectorStores[collectionName] = vectorStore;

    // Generate suggestion chips
    const sampleText = chunks.slice(0, 3).map(c => c.pageContent).join('\n\n');
    const suggestionPrompt = PromptTemplate.fromTemplate(`Based on the following document excerpt, generate 3 specific, diverse, and relevant questions that can be asked about this document. Output ONLY a clean JSON array of strings.\n\nExcerpt:\n{text}`);
    const suggestionResponse = await llm.invoke(await suggestionPrompt.format({ text: sampleText }));
    
    let chips = [];
    try {
      const content = suggestionResponse.content.replace(/```json/g, '').replace(/```/g, '').trim();
      chips = JSON.parse(content);
      if (!Array.isArray(chips)) throw new Error("Not an array");
    } catch (e) {
      console.error('Failed to parse suggestions:', e);
      chips = ['What is the main topic?', 'Summarize this document.', 'What are the key points?'];
    }

    fs.unlinkSync(filePath); // cleanup

    res.json({ collectionName, chips, originalname, numChunks: chunks.length });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/chat', async (req, res) => {
  const { collectionName, query } = req.body;
  if (!collectionName || !query) {
    return res.status(400).json({ error: 'Missing collectionName or query' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const streamProgress = (msg) => res.write(`data: ${JSON.stringify({ type: 'progress', message: msg })}\n\n`);
  
  try {
    streamProgress('Retrieving relevant chunks from vector store...');
    let vectorStore = vectorStores[collectionName];
    let chunks = [];
    
    if (!vectorStore) {
       // if not in memory, reinitialize
       const qdrantUrl = process.env.QDRANT_URL;
       if (qdrantUrl) {
           vectorStore = new QdrantVectorStore(embeddings, { url: qdrantUrl, apiKey: process.env.QDRANT_API_KEY || "", collectionName });
           vectorStores[collectionName] = vectorStore;
       }
    }
    
    if (vectorStore) {
        chunks = await vectorStore.similaritySearch(query, 5);
    } else {
        throw new Error("Vector store not found and could not be initialized");
    }

    streamProgress('Grading chunk relevance with 3-state evaluator...');
    const evaluations = [];
    for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        const gradePrompt = PromptTemplate.fromTemplate(`You are a grader assessing relevance of a retrieved document to a user question. 
Here is the retrieved document: \n\n {document} \n\n
Here is the user question: {question} \n
If the document contains keyword(s) or semantic meaning related to the user question, grade it as "CORRECT".
If the document is tangentially related or you are unsure if it fully answers the question, grade it as "AMBIGUOUS".
If the document is completely irrelevant to the user question, grade it as "INCORRECT".
Output ONLY a JSON object with two keys: "grade" (string: "CORRECT", "AMBIGUOUS", or "INCORRECT") and "reason" (string: one sentence explanation).`);
        const gradeRes = await llm.invoke(await gradePrompt.format({ document: chunk.pageContent, question: query }));
        
        let gradeData = { grade: 'INCORRECT', reason: 'Failed to parse evaluator response' };
        try {
            const parsed = JSON.parse(gradeRes.content.replace(/```json/g, '').replace(/```/g, '').trim());
            if (['CORRECT', 'AMBIGUOUS', 'INCORRECT'].includes(parsed.grade)) {
                gradeData = parsed;
            }
        } catch(e) {}
        
        evaluations.push({
            index: chunk.metadata.chunkIndex || i,
            text: chunk.pageContent,
            page: chunk.metadata.loc?.pageNumber || 1,
            grade: gradeData.grade,
            reason: gradeData.reason
        });
    }

    let pathway = 'SEARCH_ONLY';
    if (evaluations.some(e => e.grade === 'CORRECT') && !evaluations.some(e => e.grade === 'AMBIGUOUS')) {
        pathway = 'DOCUMENT_ONLY';
    } else if (evaluations.some(e => e.grade === 'AMBIGUOUS') || evaluations.some(e => e.grade === 'CORRECT')) {
        pathway = 'DOCUMENT_AND_SEARCH';
    }
    if (evaluations.length === 0) pathway = 'SEARCH_ONLY';

    let optimizedQuery = query;
    let webResults = [];

    if (pathway === 'DOCUMENT_AND_SEARCH' || pathway === 'SEARCH_ONLY') {
        streamProgress('Formulating optimized search query for web search...');
        const queryPrompt = PromptTemplate.fromTemplate(`Rewrite the following user query into a highly optimized search engine keyword string. Output ONLY the string.\nUser Query: {query}`);
        const queryRes = await llm.invoke(await queryPrompt.format({ query }));
        optimizedQuery = queryRes.content.trim();

        streamProgress(`Executing corrective search for: ${optimizedQuery}...`);
        webResults = await searchWeb(optimizedQuery);
    }

    streamProgress('Synthesizing final response...');
    
    let contextStr = '';
    const sources = [];

    if (pathway === 'DOCUMENT_ONLY') {
        const correctEvals = evaluations.filter(e => e.grade === 'CORRECT');
        contextStr = correctEvals.map(e => `[Source Document Chunk ${e.index} | Page ${e.page}]\n${e.text}`).join('\n\n');
        correctEvals.forEach(e => sources.push({ page: e.page, preview: e.text.substring(0, 100)+'...', text: e.text, index: e.index }));
    } else if (pathway === 'DOCUMENT_AND_SEARCH') {
        const keptEvals = evaluations.filter(e => e.grade === 'CORRECT' || e.grade === 'AMBIGUOUS');
        contextStr = keptEvals.map(e => `[Source Document Chunk ${e.index} | Page ${e.page}]\n${e.text}`).join('\n\n');
        keptEvals.forEach(e => sources.push({ page: e.page, preview: e.text.substring(0, 100)+'...', text: e.text, index: e.index }));
        contextStr += '\n\n=== WEB SEARCH RESULTS ===\n\n' + webResults.map(r => `[${r.title}](${r.url})\n${r.snippet}`).join('\n\n');
    } else {
        contextStr = '=== WEB SEARCH RESULTS ===\n\n' + webResults.map(r => `[${r.title}](${r.url})\n${r.snippet}`).join('\n\n');
    }

    const synthesisPrompt = PromptTemplate.fromTemplate(`You are a helpful AI assistant. Answer the user's question based strictly on the provided context.
If the context does not contain the answer, say "I cannot answer this based on the provided context."
When using information from the local document, cite it EXACTLY as: [Source Document Chunk X | Page Y] with the exact chunk index and page number from the context block.
When using information from web search results, cite it as an inline markdown link using the EXACT web result title as anchor text: [Web Result Title](URL).
Ensure citations are placed at the end of the sentence or fact they support.

Context:
{context}

Question: {question}`);

    const finalRes = await llm.invoke(await synthesisPrompt.format({ context: contextStr, question: query }));
    
    const finalObj = {
        type: 'result',
        answer: finalRes.content,
        path: pathway,
        searchQuery: pathway !== 'DOCUMENT_ONLY' ? optimizedQuery : null,
        webResults,
        evaluations,
        sources
    };

    res.write(`data: ${JSON.stringify(finalObj)}\n\n`);
    res.end();
  } catch (err) {
    console.error(err);
    res.write(`data: ${JSON.stringify({ type: 'error', message: err.message })}\n\n`);
    res.end();
  }
});

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`NotebookLM Better server running on port ${port}`);
});
